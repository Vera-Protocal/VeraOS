from __future__ import annotations

import asyncio
import json
from typing import Any

import httpx
import pytest

from veraos import (
    AsyncVeraClient,
    VeraApiError,
    VeraAuthenticationError,
    VeraClient,
    VeraMaxAttemptsError,
    VeraNetworkError,
    VeraNotFoundError,
    VeraTimeoutError,
    VeraValidationError,
    VeraWebhookSignatureError,
    assert_webhook_signature,
    sign_webhook_payload,
    verify_webhook_signature,
)


def _sample_record(**overrides: Any) -> dict[str, Any]:
    record: dict[str, Any] = {
        "id": "v_run_202",
        "verificationId": "V-202",
        "displayId": "V-202",
        "task": "Send 5 USDC to GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L.",
        "worker": {
            "id": "agent-py-01",
            "name": "CrewAI Settler",
            "output": "Sent 5 USDC via tx 62256096f306726197208231b00e422628b0bb83e104dabed9a74da5186afbaf.",
        },
        "requirements": [],
        "claims": [],
        "evidence": [],
        "checks": [],
        "verdict": {
            "status": "VERIFIED",
            "passed": 1,
            "failed": 0,
            "unverifiable": 0,
            "total": 1,
            "summary": "All invariants verified.",
            "failureReasons": [],
        },
        "attempt": 1,
        "maxAttempts": 3,
        "createdAt": "2026-12-27T00:00:00Z",
    }
    record.update(overrides)
    return record


def test_sync_verify_resubmit_and_endpoints() -> None:
    recorded: list[tuple[str, str, dict[str, Any] | None]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8")) if request.content else None
        recorded.append((request.method, str(request.url.raw_path.decode("utf-8")), body))

        assert request.headers.get("authorization") == "Bearer demo-key"
        assert request.headers.get("x-framework") == "crewai"

        path = request.url.path
        if path == "/health":
            return httpx.Response(
                200, json={"status": "ok", "timestamp": "2026-12-27T00:00:00Z", "version": "0.2.0"}
            )
        if path == "/v1/verify" and request.method == "POST":
            return httpx.Response(201, json=_sample_record(status="VERIFIED"))
        if path == "/v1/verify" and request.method == "GET":
            return httpx.Response(200, json={"verifications": [_sample_record()]})
        if path == "/v1/verify/V-202" and request.method == "GET":
            return httpx.Response(200, json=_sample_record())
        if path == "/v1/verify/V-202/evidence":
            return httpx.Response(200, json={"verificationId": "V-202", "id": "v_run_202", "evidence": []})
        if path == "/v1/verify/V-202/checks":
            return httpx.Response(200, json={"verificationId": "V-202", "id": "v_run_202", "checks": []})
        if path == "/v1/verify/V-202/correct":
            return httpx.Response(200, json=_sample_record(attempt=1))
        if path == "/v1/verify/V-202/resubmit":
            return httpx.Response(200, json=_sample_record(attempt=2))
        return httpx.Response(404, json={"error": "Not Found"})

    transport = httpx.MockTransport(handler)
    with VeraClient(
        base_url="https://api.veraos.example",
        api_key="demo-key",
        headers={"X-Framework": "crewai"},
        transport=transport,
    ) as client:
        health = client.health()
        assert health.status == "ok"

        res = client.verify(
            "Send 5 USDC",
            "Sent 5 USDC",
            worker_id="w-py",
            worker_name="CrewAI Worker",
            options={"max_attempts": 3},
        )
        assert res.verification_id == "V-202"
        assert res.verdict is not None
        assert res.verdict.status == "VERIFIED"

        status = client.get_status("V-202")
        assert status.id == "v_run_202"

        listed = client.list_verifications(status="VERIFIED", search="USDC")
        assert len(listed.verifications) == 1

        ev = client.get_evidence("V-202")
        assert ev.evidence == []

        chk = client.get_checks("V-202")
        assert chk.checks == []

        corr = client.correct("V-202", instruction="Provide supplemental tx hash")
        assert corr.attempt == 1

        resub = client.resubmit("V-202", corrected_worker_output="Sent 5 USDC tx abc")
        assert resub.attempt == 2

    assert [f"{m} {p}" for m, p, _ in recorded] == [
        "GET /health",
        "POST /v1/verify",
        "GET /v1/verify/V-202",
        "GET /v1/verify?status=VERIFIED&search=USDC",
        "GET /v1/verify/V-202/evidence",
        "GET /v1/verify/V-202/checks",
        "POST /v1/verify/V-202/correct",
        "POST /v1/verify/V-202/resubmit",
    ]
    assert recorded[1][2] == {
        "task": "Send 5 USDC",
        "worker": {"id": "w-py", "name": "CrewAI Worker", "output": "Sent 5 USDC"},
        "options": {"maxAttempts": 3},
    }


def test_sync_validation_guards_before_network() -> None:
    called = False

    def handler(_: httpx.Request) -> httpx.Response:
        nonlocal called
        called = True
        return httpx.Response(200, json={})

    client = VeraClient(transport=httpx.MockTransport(handler))
    with pytest.raises(VeraValidationError):
        client.verify("   ", "done")
    with pytest.raises(VeraValidationError):
        client.verify("Send 5 USDC", "")
    with pytest.raises(VeraValidationError):
        client.get_status("   ")
    assert called is False


def test_sync_wait_for_verdict_polls_and_times_out() -> None:
    polls = 0

    def handler(_: httpx.Request) -> httpx.Response:
        nonlocal polls
        polls += 1
        if polls < 3:
            pending = _sample_record(status="RUNNING")
            pending.pop("verdict")
            return httpx.Response(200, json=pending)
        return httpx.Response(200, json=_sample_record())

    client = VeraClient(transport=httpx.MockTransport(handler))
    final_rec = client.wait_for_verdict("V-202", poll_interval=0.01, timeout=2.0)
    assert polls == 3
    assert final_rec.verdict is not None
    assert final_rec.verdict.status == "VERIFIED"

    def always_pending(_: httpx.Request) -> httpx.Response:
        pending = _sample_record(status="PENDING")
        pending.pop("verdict")
        return httpx.Response(200, json=pending)

    timeout_client = VeraClient(transport=httpx.MockTransport(always_pending))
    with pytest.raises(VeraTimeoutError):
        timeout_client.wait_for_verdict("V-202", poll_interval=0.01, timeout=0.03)


def test_sync_error_mapping_and_retries() -> None:
    c400 = VeraClient(
        transport=httpx.MockTransport(
            lambda _: httpx.Response(
                400,
                json={"error": "Invalid request", "message": "Blank task", "issues": [{"message": "Required"}]},
            )
        )
    )
    with pytest.raises(VeraValidationError) as exc_info:
        c400.verify("x", "y")
    assert exc_info.value.status_code == 400
    assert exc_info.value.issues == [{"message": "Required"}]

    c_max = VeraClient(
        transport=httpx.MockTransport(
            lambda _: httpx.Response(
                400, json={"error": "Max Attempts Exceeded", "message": "Max 3 reached"}
            )
        )
    )
    with pytest.raises(VeraMaxAttemptsError):
        c_max.resubmit("V-202", corrected_worker_output="retry")

    c401 = VeraClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(401, json={"error": "Unauthorized"}))
    )
    with pytest.raises(VeraAuthenticationError):
        c401.get_status("V-202")

    c404 = VeraClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(404, json={"error": "Not Found"}))
    )
    with pytest.raises(VeraNotFoundError):
        c404.get_status("V-404")

    # Retry transient 503 then succeed
    attempts = 0

    def flaky(_: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts < 3:
            return httpx.Response(503, json={"error": "Service Unavailable"})
        return httpx.Response(200, json=_sample_record())

    retry_client = VeraClient(max_retries=2, retry_delay=0.005, transport=httpx.MockTransport(flaky))
    recovered = retry_client.get_status("V-202")
    assert attempts == 3
    assert recovered.id == "v_run_202"

    c500 = VeraClient(
        max_retries=1,
        retry_delay=0.001,
        transport=httpx.MockTransport(lambda _: httpx.Response(500, json={"error": "Internal Error"})),
    )
    with pytest.raises(VeraApiError):
        c500.get_status("V-202")

    def boom(_: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused")

    c_net = VeraClient(max_retries=0, transport=httpx.MockTransport(boom))
    with pytest.raises(VeraNetworkError):
        c_net.get_status("V-202")


def test_async_client_verify_resubmit_and_wait_for_verdict() -> None:
    async def _run() -> None:
        polls = 0

        def handler(request: httpx.Request) -> httpx.Response:
            nonlocal polls
            if request.url.path == "/v1/verify" and request.method == "POST":
                return httpx.Response(201, json=_sample_record(status="FAILED"))
            if request.url.path == "/v1/verify/V-202/resubmit":
                return httpx.Response(200, json=_sample_record(attempt=2))
            if request.url.path == "/v1/verify/V-202":
                polls += 1
                if polls < 2:
                    pending = _sample_record(status="RUNNING")
                    pending.pop("verdict")
                    return httpx.Response(200, json=pending)
                return httpx.Response(200, json=_sample_record())
            return httpx.Response(404, json={"error": "Not Found"})

        async with AsyncVeraClient(
            base_url="https://api.veraos.example",
            api_key="demo-key",
            transport=httpx.MockTransport(handler),
        ) as client:
            initial = await client.verify("Send 5 USDC", "Sent 0.5 USDC")
            assert initial.verification_id == "V-202"

            updated = await client.resubmit("V-202", corrected_worker_output="Sent 5 USDC")
            assert updated.attempt == 2

            final_rec = await client.wait_for_verdict("V-202", poll_interval=0.01, timeout=2.0)
            assert polls == 2
            assert final_rec.verdict is not None
            assert final_rec.verdict.status == "VERIFIED"

    asyncio.run(_run())


def test_webhook_signature_verification() -> None:
    payload = '{"verificationId":"V-202","status":"VERIFIED"}'
    secret = "whsec_unit_test"
    now = 1_760_000_000

    # Timestamped t=<unix>,v1=<hex>
    ts_header = sign_webhook_payload(payload, secret, timestamp_seconds=now)
    assert ts_header.startswith(f"t={now},v1=")
    assert verify_webhook_signature(payload, ts_header, secret, now_seconds=now + 45) is True

    # Expired replay window fails
    assert (
        verify_webhook_signature(
            payload, ts_header, secret, tolerance_seconds=300, now_seconds=now + 600
        )
        is False
    )

    # Tampered payload or wrong secret fails
    assert verify_webhook_signature(payload + " ", ts_header, secret, now_seconds=now) is False
    assert verify_webhook_signature(payload, ts_header, "wrong", now_seconds=now) is False

    # sha256=<hex> and raw hex formats (plus bytes input)
    sha_header = sign_webhook_payload(payload.encode("utf-8"), secret)
    assert sha_header.startswith("sha256=")
    assert verify_webhook_signature(payload, sha_header, secret) is True
    assert verify_webhook_signature(payload, sha_header[7:], secret) is True

    # Client method & assert helper
    client = VeraClient()
    assert client.verify_webhook_signature(payload, sha_header, secret) is True
    assert_webhook_signature(payload, sha_header, secret)
    with pytest.raises(VeraWebhookSignatureError):
        assert_webhook_signature(payload, "sha256=deadbeef", secret)
