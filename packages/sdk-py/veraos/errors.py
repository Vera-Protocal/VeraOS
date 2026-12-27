from __future__ import annotations

from typing import Any


class VeraError(Exception):
    """Base exception for all VeraOS Python SDK errors."""

    def __init__(
        self,
        message: str,
        *,
        code: str = "VERA_ERROR",
        status_code: int | None = None,
        details: Any = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code
        self.details = details


class VeraApiError(VeraError):
    """Raised when the VeraOS API returns an HTTP 4xx/5xx response."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int,
        code: str | None = None,
        response_body: Any = None,
        issues: list[dict[str, Any]] | None = None,
    ) -> None:
        super().__init__(
            message,
            code=code or f"HTTP_{status_code}",
            status_code=status_code,
            details=response_body,
        )
        self.response_body = response_body
        self.issues = issues


class VeraValidationError(VeraApiError):
    """Raised for invalid request payloads (HTTP 400/422 or local validation)."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int = 400,
        response_body: Any = None,
        issues: list[dict[str, Any]] | None = None,
    ) -> None:
        super().__init__(
            message,
            status_code=status_code,
            code="VALIDATION_ERROR",
            response_body=response_body,
            issues=issues,
        )


class VeraAuthenticationError(VeraApiError):
    """Raised for authentication or authorization failures (HTTP 401/403)."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int = 401,
        response_body: Any = None,
    ) -> None:
        super().__init__(
            message,
            status_code=status_code,
            code="AUTHENTICATION_ERROR",
            response_body=response_body,
        )


class VeraNotFoundError(VeraApiError):
    """Raised when a verification resource does not exist (HTTP 404)."""

    def __init__(self, message: str, *, response_body: Any = None) -> None:
        super().__init__(
            message,
            status_code=404,
            code="NOT_FOUND",
            response_body=response_body,
        )


class VeraMaxAttemptsError(VeraApiError):
    """Raised when a verification has exhausted its resubmission attempts."""

    def __init__(self, message: str, *, response_body: Any = None) -> None:
        super().__init__(
            message,
            status_code=400,
            code="MAX_ATTEMPTS_EXCEEDED",
            response_body=response_body,
        )


class VeraNetworkError(VeraError):
    """Raised on network or transport-level failures."""

    def __init__(self, message: str) -> None:
        super().__init__(message, code="NETWORK_ERROR")


class VeraTimeoutError(VeraError):
    """Raised when an HTTP request or wait_for_verdict poll times out."""

    def __init__(self, message: str) -> None:
        super().__init__(message, code="TIMEOUT_ERROR")


class VeraWebhookSignatureError(VeraError):
    """Raised when webhook HMAC signature verification fails."""

    def __init__(self, message: str) -> None:
        super().__init__(message, code="INVALID_WEBHOOK_SIGNATURE")
