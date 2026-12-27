"""Runnable VeraOS Python SDK example for LangChain / CrewAI settlement workflows."""
from __future__ import annotations

import os
import time

from veraos import VeraClient, sign_webhook_payload


def verify_agent_settlement(task: str, worker_output: str) -> dict[str, object]:
    """Tool helper compatible with LangChain (@tool) and CrewAI BaseTool."""
    base_url = os.environ.get("VERAOS_BASE_URL", "http://localhost:5173")
    api_key = os.environ.get("VERAOS_API_KEY")

    with VeraClient(base_url=base_url, api_key=api_key) as client:
        result = client.verify(
            task=task,
            worker_output=worker_output,
            worker_id="crewai-settler-01",
            worker_name="CrewAI Settlement Agent",
        )
        verdict_status = result.verdict.status if result.verdict else "UNKNOWN"
        return {
            "verification_id": result.verification_id,
            "verdict": verdict_status,
            "retryable": bool(result.remediation and result.remediation.retryable),
            "directives": [
                d.model_dump(by_alias=True, exclude_none=True)
                for d in (result.remediation.directives if result.remediation else [])
            ],
        }


def demo_webhook_check() -> bool:
    secret = os.environ.get("VERAOS_WEBHOOK_SECRET", "demo-secret")
    payload = '{"verificationId":"V-101","status":"VERIFIED"}'
    header = sign_webhook_payload(payload, secret, timestamp_seconds=int(time.time()))
    client = VeraClient()
    return client.verify_webhook_signature(payload, header, secret)


if __name__ == "__main__":
    print("Webhook signature valid:", demo_webhook_check())
