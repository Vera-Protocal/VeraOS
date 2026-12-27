from __future__ import annotations

import hashlib
import hmac
import re
import time

from .errors import VeraWebhookSignatureError

_HEX_64_RE = re.compile(r"^[0-9a-f]{64}$", re.IGNORECASE)


def _to_bytes(payload: str | bytes | bytearray) -> bytes:
    if isinstance(payload, bytes):
        return payload
    if isinstance(payload, bytearray):
        return bytes(payload)
    return payload.encode("utf-8")


def _constant_time_hex_equal(expected_hex: str, candidate_hex: str) -> bool:
    if not _HEX_64_RE.match(expected_hex) or not _HEX_64_RE.match(candidate_hex):
        return False
    return hmac.compare_digest(expected_hex.lower(), candidate_hex.lower())


def sign_webhook_payload(
    payload: str | bytes | bytearray,
    secret: str,
    *,
    timestamp_seconds: int | None = None,
) -> str:
    """Compute an HMAC-SHA256 signature header for a VeraOS webhook payload.

    When ``timestamp_seconds`` is provided, formats as ``t=<unix>,v1=<hex>`` over
    ``f"{timestamp_seconds}.".encode() + raw_payload``. Otherwise returns
    ``sha256=<hex>`` over the raw payload bytes.
    """
    if not secret:
        raise VeraWebhookSignatureError("Webhook secret must not be empty.")
    raw = _to_bytes(payload)
    key = secret.encode("utf-8")
    if timestamp_seconds is not None:
        signed = f"{timestamp_seconds}.".encode("utf-8") + raw
        digest = hmac.new(key, signed, hashlib.sha256).hexdigest()
        return f"t={timestamp_seconds},v1={digest}"
    digest = hmac.new(key, raw, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def verify_webhook_signature(
    payload: str | bytes | bytearray,
    signature_header: str,
    secret: str,
    *,
    tolerance_seconds: int = 300,
    now_seconds: int | None = None,
) -> bool:
    """Verify a VeraOS webhook HMAC-SHA256 signature in constant time.

    Supports:
      - Timestamped headers: ``t=<unix_seconds>,v1=<hex>`` (with replay check)
      - Prefixed headers: ``sha256=<hex>``
      - Raw 64-char hex digests
    """
    if not secret or not signature_header or not isinstance(signature_header, str):
        return False

    trimmed = signature_header.strip()
    if not trimmed:
        return False

    raw = _to_bytes(payload)
    key = secret.encode("utf-8")

    if "t=" in trimmed and "v1=" in trimmed:
        timestamp_val: int | None = None
        v1_sigs: list[str] = []
        for part in trimmed.split(","):
            part = part.strip()
            if "=" not in part:
                continue
            k, v = part.split("=", 1)
            k = k.strip()
            v = v.strip()
            if k == "t":
                if not v.isdigit():
                    return False
                timestamp_val = int(v)
            elif k == "v1":
                v1_sigs.append(v)

        if timestamp_val is None or not v1_sigs:
            return False

        if tolerance_seconds > 0:
            now = now_seconds if now_seconds is not None else int(time.time())
            if abs(now - timestamp_val) > tolerance_seconds:
                return False

        signed = f"{timestamp_val}.".encode("utf-8") + raw
        expected = hmac.new(key, signed, hashlib.sha256).hexdigest()
        return any(_constant_time_hex_equal(expected, sig) for sig in v1_sigs)

    candidate = trimmed[7:].strip() if trimmed.lower().startswith("sha256=") else trimmed
    expected = hmac.new(key, raw, hashlib.sha256).hexdigest()
    return _constant_time_hex_equal(expected, candidate)


def assert_webhook_signature(
    payload: str | bytes | bytearray,
    signature_header: str,
    secret: str,
    *,
    tolerance_seconds: int = 300,
    now_seconds: int | None = None,
) -> None:
    """Verify a webhook signature and raise ``VeraWebhookSignatureError`` on failure."""
    if not verify_webhook_signature(
        payload,
        signature_header,
        secret,
        tolerance_seconds=tolerance_seconds,
        now_seconds=now_seconds,
    ):
        raise VeraWebhookSignatureError("Webhook signature verification failed.")
