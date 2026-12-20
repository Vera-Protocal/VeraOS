# LangGraph Audit Agent Example

Runnable end-to-end example demonstrating a LangGraph-style multi-step audit workflow (`execute` → `verify` → `remediate` → `resubmit`) calling the VeraOS REST API before approving a Stellar Testnet settlement.

## Requirements

- Python `3.10+` (standard library only — zero external packages required)
- Optional for live mode: running VeraOS API server (`npm run server`) and/or `VERA_API_URL`

## Usage

### Mock mode (offline, no server required)

```bash
python3 examples/langgraph-audit-agent/agent.py --mock
```

### Live Stellar Testnet mode

```bash
VERA_API_URL=http://localhost:5173 python3 examples/langgraph-audit-agent/agent.py --live
```

Optional environment variables:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `VERA_API_URL` | `http://localhost:5173` | Base URL for the VeraOS REST API |
| `VERA_API_KEY` | unset | Optional Bearer token sent in `Authorization` header |
| `VERA_DESTINATION` | `GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L` | Stellar Testnet destination account |
| `VERA_TX_HASH` | Testnet example hash | Initial transaction hash to audit |
| `VERA_CORRECTED_TX_HASH` | Testnet example hash | Supplemental/corrected transaction hash |

## State Graph Flow

1. `execute_node` prepares the task claim and worker output.
2. `verify_node` calls `POST /v1/verify`.
3. `remediate_node` inspects `remediation.directives` when `verdict.status != "VERIFIED"`.
4. `resubmit_node` calls `POST /v1/verify/:id/resubmit` with `correctedWorkerOutput`.
