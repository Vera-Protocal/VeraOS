from __future__ import annotations

import asyncio
import time
from typing import Any
from urllib.parse import quote

import httpx

from .errors import (
    VeraApiError,
    VeraAuthenticationError,
    VeraMaxAttemptsError,
    VeraNetworkError,
    VeraNotFoundError,
    VeraTimeoutError,
    VeraValidationError,
)
from .models import (
    ChecksResponse,
    CorrectRequest,
    EvidenceResponse,
    HealthResponse,
    ListVerificationsResponse,
    ResubmitRequest,
    VerificationRecord,
    VerifyOptions,
    VerifyRequest,
    VerifyResponse,
    WorkerInput,
)
from .webhook import verify_webhook_signature

DEFAULT_BASE_URL = "http://localhost:5173"
DEFAULT_TIMEOUT_SECONDS = 30.0
DEFAULT_MAX_RETRIES = 2
DEFAULT_RETRY_DELAY_SECONDS = 0.25
TERMINAL_VERDICT_STATUSES = frozenset({"VERIFIED", "FAILED", "PARTIAL", "UNVERIFIABLE"})


def _is_terminal_record(record: VerificationRecord) -> bool:
    if record.verdict is not None and record.verdict.status in TERMINAL_VERDICT_STATUSES:
        return True
    return record.status in {"PASSED", "FAILED", "ERROR"}


def _require_verification_id(verification_id: str) -> str:
    trimmed = (verification_id or "").strip()
    if not trimmed:
        raise VeraValidationError("Field 'verification_id' is required and cannot be blank.")
    return trimmed


def _build_verify_payload(
    task: str,
    worker_output: str | None,
    worker: WorkerInput | dict[str, Any] | None,
    worker_id: str | None,
    worker_name: str | None,
    options: VerifyOptions | dict[str, Any] | None,
    telegram_user_id: int | str | None,
    telegram_chat_id: int | str | None,
) -> dict[str, Any]:
    if not task or not task.strip():
        raise VeraValidationError("Field 'task' is required and cannot be blank.")

    if isinstance(worker, WorkerInput):
        worker_model = worker
    elif isinstance(worker, dict):
        worker_model = WorkerInput.model_validate(worker)
    else:
        worker_model = WorkerInput(
            id=worker_id,
            name=worker_name,
            output=worker_output or "",
        )

    if not worker_model.output or not worker_model.output.strip():
        raise VeraValidationError("Field 'worker.output' is required and cannot be blank.")

    options_model: VerifyOptions | None = None
    if isinstance(options, VerifyOptions):
        options_model = options
    elif isinstance(options, dict):
        options_model = VerifyOptions.model_validate(options)

    req_model = VerifyRequest(
        task=task.strip(),
        worker=worker_model,
        telegram_user_id=telegram_user_id,
        telegram_chat_id=telegram_chat_id,
        options=options_model,
    )
    return req_model.model_dump(by_alias=True, exclude_none=True)


def _map_http_error(response: httpx.Response) -> VeraApiError:
    status = response.status_code
    try:
        body: Any = response.json()
    except Exception:
        body = response.text

    payload = body if isinstance(body, dict) else {}
    error_title = str(payload.get("error") or "")
    message = str(
        payload.get("message")
        or error_title
        or f"VeraOS API request failed with status {status}"
    )
    issues = payload.get("issues") if isinstance(payload.get("issues"), list) else None

    if status in (401, 403):
        return VeraAuthenticationError(message, status_code=status, response_body=body)
    if status == 404:
        return VeraNotFoundError(message, response_body=body)
    if status == 400 and "max attempts" in error_title.lower():
        return VeraMaxAttemptsError(message, response_body=body)
    if status in (400, 422):
        return VeraValidationError(
            message, status_code=status, response_body=body, issues=issues
        )
    return VeraApiError(
        message, status_code=status, response_body=body, issues=issues
    )


def _build_default_headers(
    api_key: str | None, extra_headers: dict[str, str] | None
) -> dict[str, str]:
    headers: dict[str, str] = {"Accept": "application/json"}
    if extra_headers:
        headers.update(extra_headers)
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    return headers


class VeraClient:
    """Synchronous Python client for the VeraOS Verification REST API."""

    def __init__(
        self,
        *,
        base_url: str = DEFAULT_BASE_URL,
        api_key: str | None = None,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
        max_retries: int = DEFAULT_MAX_RETRIES,
        retry_delay: float = DEFAULT_RETRY_DELAY_SECONDS,
        headers: dict[str, str] | None = None,
        transport: httpx.BaseTransport | None = None,
        http_client: httpx.Client | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.timeout = timeout
        self.max_retries = max(0, max_retries)
        self.retry_delay = max(0.0, retry_delay)
        self._owns_client = http_client is None
        self._client = http_client or httpx.Client(
            base_url=self.base_url,
            timeout=timeout,
            headers=_build_default_headers(api_key, headers),
            transport=transport,
        )

    def __enter__(self) -> VeraClient:
        return self

    def __exit__(self, *args: object) -> None:
        self.close()

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    def health(self) -> HealthResponse:
        data = self._request("GET", "/health")
        return HealthResponse.model_validate(data)

    def verify(
        self,
        task: str,
        worker_output: str | None = None,
        *,
        worker: WorkerInput | dict[str, Any] | None = None,
        worker_id: str | None = None,
        worker_name: str | None = None,
        options: VerifyOptions | dict[str, Any] | None = None,
        telegram_user_id: int | str | None = None,
        telegram_chat_id: int | str | None = None,
    ) -> VerifyResponse:
        """Submit a task and worker output to ``POST /v1/verify``."""
        payload = _build_verify_payload(
            task=task,
            worker_output=worker_output,
            worker=worker,
            worker_id=worker_id,
            worker_name=worker_name,
            options=options,
            telegram_user_id=telegram_user_id,
            telegram_chat_id=telegram_chat_id,
        )
        data = self._request("POST", "/v1/verify", json=payload)
        return VerifyResponse.model_validate(data)

    def get_status(self, verification_id: str) -> VerificationRecord:
        """Retrieve a verification record via ``GET /v1/verify/:id``."""
        vid = _require_verification_id(verification_id)
        data = self._request("GET", f"/v1/verify/{quote(vid, safe='')}")
        return VerificationRecord.model_validate(data)

    def list_verifications(
        self,
        *,
        status: str | None = None,
        search: str | None = None,
    ) -> ListVerificationsResponse:
        """List stored verification records via ``GET /v1/verify``."""
        params: dict[str, str] = {}
        if status:
            params["status"] = status
        if search:
            params["search"] = search
        data = self._request("GET", "/v1/verify", params=params or None)
        return ListVerificationsResponse.model_validate(data)

    def get_evidence(self, verification_id: str) -> EvidenceResponse:
        """Retrieve raw evidence items via ``GET /v1/verify/:id/evidence``."""
        vid = _require_verification_id(verification_id)
        data = self._request("GET", f"/v1/verify/{quote(vid, safe='')}/evidence")
        return EvidenceResponse.model_validate(data)

    def get_checks(self, verification_id: str) -> ChecksResponse:
        """Retrieve deterministic check items via ``GET /v1/verify/:id/checks``."""
        vid = _require_verification_id(verification_id)
        data = self._request("GET", f"/v1/verify/{quote(vid, safe='')}/checks")
        return ChecksResponse.model_validate(data)

    def correct(
        self,
        verification_id: str,
        *,
        instruction: str | None = None,
        note: str | None = None,
        telegram_user_id: int | str | None = None,
    ) -> VerificationRecord:
        """Record remediation instructions via ``POST /v1/verify/:id/correct``."""
        vid = _require_verification_id(verification_id)
        req_body = CorrectRequest(
            instruction=instruction,
            note=note,
            telegram_user_id=telegram_user_id,
        ).model_dump(by_alias=True, exclude_none=True)
        data = self._request("POST", f"/v1/verify/{quote(vid, safe='')}/correct", json=req_body)
        return VerificationRecord.model_validate(data)

    def resubmit(
        self,
        verification_id: str,
        *,
        corrected_worker_output: str | None = None,
        worker_output: str | None = None,
        supplemental_tx_hash: str | None = None,
        tx_hash: str | None = None,
        telegram_user_id: int | str | None = None,
    ) -> VerificationRecord:
        """Resubmit corrected worker output or tx hash via ``POST /v1/verify/:id/resubmit``."""
        vid = _require_verification_id(verification_id)
        req_body = ResubmitRequest(
            corrected_worker_output=corrected_worker_output,
            worker_output=worker_output,
            supplemental_tx_hash=supplemental_tx_hash,
            tx_hash=tx_hash,
            telegram_user_id=telegram_user_id,
        ).model_dump(by_alias=True, exclude_none=True)
        data = self._request("POST", f"/v1/verify/{quote(vid, safe='')}/resubmit", json=req_body)
        return VerificationRecord.model_validate(data)

    def wait_for_verdict(
        self,
        verification_id: str,
        *,
        poll_interval: float = 0.5,
        timeout: float = 30.0,
    ) -> VerificationRecord:
        """Poll ``get_status`` until the verification reaches a terminal verdict."""
        vid = _require_verification_id(verification_id)
        deadline = time.monotonic() + max(0.001, timeout)
        interval = max(0.01, poll_interval)
        while True:
            record = self.get_status(vid)
            if _is_terminal_record(record):
                return record
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise VeraTimeoutError(
                    f"Timed out waiting for terminal verdict on verification '{vid}' after {timeout}s."
                )
            time.sleep(min(interval, remaining))

    def verify_webhook_signature(
        self,
        payload: str | bytes | bytearray,
        signature_header: str,
        secret: str,
        *,
        tolerance_seconds: int = 300,
        now_seconds: int | None = None,
    ) -> bool:
        """Verify an incoming VeraOS webhook signature in constant time."""
        return verify_webhook_signature(
            payload,
            signature_header,
            secret,
            tolerance_seconds=tolerance_seconds,
            now_seconds=now_seconds,
        )

    def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, str] | None = None,
        json: dict[str, Any] | None = None,
    ) -> Any:
        attempt = 0
        while True:
            try:
                response = self._client.request(method, path, params=params, json=json)
            except httpx.TimeoutException as exc:
                raise VeraTimeoutError(f"Request {method} {path} timed out: {exc}") from exc
            except httpx.HTTPError as exc:
                if attempt < self.max_retries:
                    attempt += 1
                    time.sleep(self.retry_delay * (2 ** (attempt - 1)))
                    continue
                raise VeraNetworkError(f"Network error calling {method} {path}: {exc}") from exc

            if response.is_success:
                return response.json() if response.content else {}

            err = _map_http_error(response)
            if response.status_code >= 500 and attempt < self.max_retries:
                attempt += 1
                time.sleep(self.retry_delay * (2 ** (attempt - 1)))
                continue
            raise err


class AsyncVeraClient:
    """Asynchronous Python client for the VeraOS Verification REST API."""

    def __init__(
        self,
        *,
        base_url: str = DEFAULT_BASE_URL,
        api_key: str | None = None,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
        max_retries: int = DEFAULT_MAX_RETRIES,
        retry_delay: float = DEFAULT_RETRY_DELAY_SECONDS,
        headers: dict[str, str] | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.timeout = timeout
        self.max_retries = max(0, max_retries)
        self.retry_delay = max(0.0, retry_delay)
        self._owns_client = http_client is None
        self._client = http_client or httpx.AsyncClient(
            base_url=self.base_url,
            timeout=timeout,
            headers=_build_default_headers(api_key, headers),
            transport=transport,
        )

    async def __aenter__(self) -> AsyncVeraClient:
        return self

    async def __aexit__(self, *args: object) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def health(self) -> HealthResponse:
        data = await self._request("GET", "/health")
        return HealthResponse.model_validate(data)

    async def verify(
        self,
        task: str,
        worker_output: str | None = None,
        *,
        worker: WorkerInput | dict[str, Any] | None = None,
        worker_id: str | None = None,
        worker_name: str | None = None,
        options: VerifyOptions | dict[str, Any] | None = None,
        telegram_user_id: int | str | None = None,
        telegram_chat_id: int | str | None = None,
    ) -> VerifyResponse:
        """Submit a task and worker output to ``POST /v1/verify`` asynchronously."""
        payload = _build_verify_payload(
            task=task,
            worker_output=worker_output,
            worker=worker,
            worker_id=worker_id,
            worker_name=worker_name,
            options=options,
            telegram_user_id=telegram_user_id,
            telegram_chat_id=telegram_chat_id,
        )
        data = await self._request("POST", "/v1/verify", json=payload)
        return VerifyResponse.model_validate(data)

    async def get_status(self, verification_id: str) -> VerificationRecord:
        vid = _require_verification_id(verification_id)
        data = await self._request("GET", f"/v1/verify/{quote(vid, safe='')}")
        return VerificationRecord.model_validate(data)

    async def list_verifications(
        self,
        *,
        status: str | None = None,
        search: str | None = None,
    ) -> ListVerificationsResponse:
        params: dict[str, str] = {}
        if status:
            params["status"] = status
        if search:
            params["search"] = search
        data = await self._request("GET", "/v1/verify", params=params or None)
        return ListVerificationsResponse.model_validate(data)

    async def get_evidence(self, verification_id: str) -> EvidenceResponse:
        vid = _require_verification_id(verification_id)
        data = await self._request("GET", f"/v1/verify/{quote(vid, safe='')}/evidence")
        return EvidenceResponse.model_validate(data)

    async def get_checks(self, verification_id: str) -> ChecksResponse:
        vid = _require_verification_id(verification_id)
        data = await self._request("GET", f"/v1/verify/{quote(vid, safe='')}/checks")
        return ChecksResponse.model_validate(data)

    async def correct(
        self,
        verification_id: str,
        *,
        instruction: str | None = None,
        note: str | None = None,
        telegram_user_id: int | str | None = None,
    ) -> VerificationRecord:
        vid = _require_verification_id(verification_id)
        req_body = CorrectRequest(
            instruction=instruction,
            note=note,
            telegram_user_id=telegram_user_id,
        ).model_dump(by_alias=True, exclude_none=True)
        data = await self._request(
            "POST", f"/v1/verify/{quote(vid, safe='')}/correct", json=req_body
        )
        return VerificationRecord.model_validate(data)

    async def resubmit(
        self,
        verification_id: str,
        *,
        corrected_worker_output: str | None = None,
        worker_output: str | None = None,
        supplemental_tx_hash: str | None = None,
        tx_hash: str | None = None,
        telegram_user_id: int | str | None = None,
    ) -> VerificationRecord:
        vid = _require_verification_id(verification_id)
        req_body = ResubmitRequest(
            corrected_worker_output=corrected_worker_output,
            worker_output=worker_output,
            supplemental_tx_hash=supplemental_tx_hash,
            tx_hash=tx_hash,
            telegram_user_id=telegram_user_id,
        ).model_dump(by_alias=True, exclude_none=True)
        data = await self._request(
            "POST", f"/v1/verify/{quote(vid, safe='')}/resubmit", json=req_body
        )
        return VerificationRecord.model_validate(data)

    async def wait_for_verdict(
        self,
        verification_id: str,
        *,
        poll_interval: float = 0.5,
        timeout: float = 30.0,
    ) -> VerificationRecord:
        vid = _require_verification_id(verification_id)
        deadline = time.monotonic() + max(0.001, timeout)
        interval = max(0.01, poll_interval)
        while True:
            record = await self.get_status(vid)
            if _is_terminal_record(record):
                return record
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise VeraTimeoutError(
                    f"Timed out waiting for terminal verdict on verification '{vid}' after {timeout}s."
                )
            await asyncio.sleep(min(interval, remaining))

    def verify_webhook_signature(
        self,
        payload: str | bytes | bytearray,
        signature_header: str,
        secret: str,
        *,
        tolerance_seconds: int = 300,
        now_seconds: int | None = None,
    ) -> bool:
        return verify_webhook_signature(
            payload,
            signature_header,
            secret,
            tolerance_seconds=tolerance_seconds,
            now_seconds=now_seconds,
        )

    async def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, str] | None = None,
        json: dict[str, Any] | None = None,
    ) -> Any:
        attempt = 0
        while True:
            try:
                response = await self._client.request(method, path, params=params, json=json)
            except httpx.TimeoutException as exc:
                raise VeraTimeoutError(f"Request {method} {path} timed out: {exc}") from exc
            except httpx.HTTPError as exc:
                if attempt < self.max_retries:
                    attempt += 1
                    await asyncio.sleep(self.retry_delay * (2 ** (attempt - 1)))
                    continue
                raise VeraNetworkError(f"Network error calling {method} {path}: {exc}") from exc

            if response.is_success:
                return response.json() if response.content else {}

            err = _map_http_error(response)
            if response.status_code >= 500 and attempt < self.max_retries:
                attempt += 1
                await asyncio.sleep(self.retry_delay * (2 ** (attempt - 1)))
                continue
            raise err
