#!/usr/bin/env python3
"""LangGraph-style audit agent example for VeraOS.

Uses only the Python standard library and supports offline --mock mode
as well as --live mode against a VeraOS REST API backed by Stellar Testnet.
"""

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict

DEFAULT_DESTINATION = "GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L"
DEFAULT_INITIAL_TX = "108822f67b10e3ad38db576d60712939c1bdbe372c9d4729928d613605682759"
DEFAULT_CORRECTED_TX = "62256096f306726197208231b00e422628b0bb83e104dabed9a74da5186afbaf"


def _post_json(url: str, payload: Dict[str, Any], api_key: str) -> Dict[str, Any]:
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"POST {url} failed ({exc.code}): {body}") from exc


def execute_node(state: Dict[str, Any]) -> Dict[str, Any]:
    destination = state["destination"]
    state["payload"] = {
        "task": f"Send 5 USDC to {destination}.",
        "worker": {
            "id": "langgraph-audit-agent-01",
            "name": "LangGraph Audit Agent",
            "output": f"Payment completed. Sent 5 USDC via Stellar Testnet tx {state['initial_tx']}.",
        },
    }
    return state


def verify_node(state: Dict[str, Any]) -> Dict[str, Any]:
    if state["mode"] == "mock":
        state["result"] = {
            "verificationId": "V-MOCK-202",
            "id": "v_mock_langgraph_001",
            "status": "FAILED",
            "verdict": {
                "status": "FAILED",
                "passedCount": 0,
                "failedCount": 1,
                "unverifiableCount": 0,
                "summary": "VERIFICATION FAILED: 1 of 1 invariants breached.",
                "failureReasons": ["Payment deficit: -4.50 USDC"],
            },
            "remediation": {
                "attempt": 1,
                "maxAttempts": 3,
                "directives": [
                    {
                        "id": "rem_1",
                        "type": "CORRECT_TRANSACTION",
                        "directive": (
                            "Worker must execute a supplemental transfer of "
                            f"4.50 USDC to {state['destination']}."
                        ),
                    }
                ],
            },
        }
    else:
        url = f"{state['base_url']}/v1/verify"
        state["result"] = _post_json(url, state["payload"], state["api_key"])
    return state


def remediate_node(state: Dict[str, Any]) -> Dict[str, Any]:
    directives = state["result"].get("remediation", {}).get("directives", [])
    for directive in directives:
        print(f"[remediate] {directive.get('type')}: {directive.get('directive')}")
    state["corrected_output"] = (
        f"Sent 5 USDC total via Stellar Testnet tx {state['corrected_tx']}."
    )
    return state


def resubmit_node(state: Dict[str, Any]) -> Dict[str, Any]:
    record_id = state["result"].get("id") or state["result"].get("verificationId") or "unknown"
    if state["mode"] == "mock":
        state["result"] = {
            "verificationId": record_id,
            "id": record_id,
            "status": "VERIFIED",
            "verdict": {
                "status": "VERIFIED",
                "passedCount": 1,
                "failedCount": 0,
                "unverifiableCount": 0,
                "summary": "VERIFICATION PASSED: Stellar Testnet settlement confirmed.",
                "failureReasons": [],
            },
            "correctedWorkerOutput": state["corrected_output"],
        }
    else:
        encoded = urllib.parse.quote(str(record_id), safe="")
        url = f"{state['base_url']}/v1/verify/{encoded}/resubmit"
        state["result"] = _post_json(
            url,
            {"correctedWorkerOutput": state["corrected_output"]},
            state["api_key"],
        )
    return state


def run_graph(mode: str) -> int:
    state: Dict[str, Any] = {
        "mode": mode,
        "base_url": os.environ.get("VERA_API_URL", "http://localhost:5173").rstrip("/"),
        "api_key": os.environ.get("VERA_API_KEY", ""),
        "destination": os.environ.get("VERA_DESTINATION", DEFAULT_DESTINATION),
        "initial_tx": os.environ.get("VERA_TX_HASH", DEFAULT_INITIAL_TX),
        "corrected_tx": os.environ.get("VERA_CORRECTED_TX_HASH", DEFAULT_CORRECTED_TX),
    }

    print(f"[langgraph-audit-agent] mode={mode} api={state['base_url']}")
    state = execute_node(state)
    state = verify_node(state)
    status = state["result"].get("verdict", {}).get("status") or state["result"].get("status")
    record_id = state["result"].get("id") or state["result"].get("verificationId")
    print(f"[verify] id={record_id} status={status}")

    if status != "VERIFIED":
        state = remediate_node(state)
        state = resubmit_node(state)
        status = state["result"].get("verdict", {}).get("status") or state["result"].get("status")
        print(f"[resubmit] id={record_id} status={status}")

    return 0 if status == "VERIFIED" else 1


def main() -> int:
    parser = argparse.ArgumentParser(description="LangGraph audit agent example for VeraOS")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--mock", action="store_true", help="Run offline mock flow (default)")
    group.add_argument("--live", action="store_true", help="Call live VeraOS REST API")
    args = parser.parse_args()
    mode = "live" if args.live else "mock"
    return run_graph(mode)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(f"[error] {exc}", file=sys.stderr)
        sys.exit(1)
