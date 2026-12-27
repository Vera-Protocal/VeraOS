# `veraos` — Official VeraOS Python SDK

Official Python SDK for **VeraOS** — the independent verification layer for autonomous AI agents (CrewAI, LangGraph, LangChain, PydanticAI).

## Features

- Sync (`VeraClient`) and async (`AsyncVeraClient`) clients powered by `httpx`.
- Pydantic v2 typed request/response models aligned with the VeraOS `/v1/verify` domain schema.
- Structured error hierarchy (`VeraValidationError`, `VeraNotFoundError`, `VeraAuthenticationError`, `VeraMaxAttemptsError`, `VeraTimeoutError`, `VeraNetworkError`, `VeraWebhookSignatureError`).
- Built-in exponential-backoff retries for transient `5xx` and transport errors.
- Constant-time HMAC-SHA256 webhook signature verification (`t=<unix>,v1=<hex>`, `sha256=<hex>`, raw hex) with replay-window protection.

## Installation

```bash
pip install -e packages/sdk-py
```

## Quick Start (Sync)

```python
from veraos import VeraClient

with VeraClient(base_url="http://localhost:5173", api_key="demo-key") as client:
    # 1. Submit worker output for verification
    result = client.verify(
        task="Send 5 USDC to GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L.",
        worker_output="Sent 5 USDC via tx 108822f67b10e3ad38db576d60712939c1bdbe372c9d4729928d613605682759.",
        worker_id="crewai-settler-01",
    )

    # 2. Apply remediation directives and resubmit if failed
    if result.verdict and result.verdict.status == "FAILED" and result.remediation and result.remediation.retryable:
        updated = client.resubmit(
            result.id,
            corrected_worker_output="Sent 5 USDC via tx 62256096f306726197208231b00e422628b0bb83e104dabed9a74da5186afbaf.",
        )
        print("Updated verdict:", updated.verdict.status if updated.verdict else None)

    # 3. Poll for terminal verdict on asynchronous verifications
    final_record = client.wait_for_verdict(result.id, poll_interval=0.5, timeout=30.0)
    print("Final status:", final_record.verdict.status if final_record.verdict else None)
```

## Async Usage (LangGraph / FastAPI)

```python
import asyncio
from veraos import AsyncVeraClient


async def main() -> None:
    async with AsyncVeraClient(base_url="http://localhost:5173") as client:
        res = await client.verify("Verify 5 USDC payment", "Sent 5 USDC tx ...")
        final_record = await client.wait_for_verdict(res.id)
        print(final_record.verdict)


asyncio.run(main())
```

## Webhook Signature Verification

```python
from veraos import assert_webhook_signature, verify_webhook_signature

is_valid = verify_webhook_signature(
    raw_body,
    request_headers["x-veraos-signature"],
    webhook_secret,
    tolerance_seconds=300,
)

# Or raise VeraWebhookSignatureError on mismatch:
assert_webhook_signature(raw_body, signature_header, webhook_secret)
```

## Running Tests

```bash
cd packages/sdk-py
pytest -v
```
