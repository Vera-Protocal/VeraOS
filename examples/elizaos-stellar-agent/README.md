# ElizaOS Stellar Settlement Agent Example

Runnable end-to-end example showing an ElizaOS-style agent submitting a Stellar Testnet payment claim to VeraOS (`POST /v1/verify`), reading deterministic remediation directives, and resubmitting corrected proof (`POST /v1/verify/:id/resubmit`) before finalizing work.

## Requirements

- Node.js `>=22.0.0` (uses built-in `fetch`, zero external dependencies)
- Optional for live mode: a running VeraOS API server (`npm run server`) and/or reachable `VERA_API_URL`

## Usage

### Mock mode (offline, no server required)

```bash
node examples/elizaos-stellar-agent/index.mjs --mock
```

### Live Stellar Testnet mode

```bash
VERA_API_URL=http://localhost:5173 node examples/elizaos-stellar-agent/index.mjs --live
```

Optional environment variables:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `VERA_API_URL` | `http://localhost:5173` | Base URL for the VeraOS REST API |
| `VERA_API_KEY` | unset | Optional Bearer token sent in `Authorization` header |
| `VERA_DESTINATION` | `GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L` | Stellar Testnet destination account |
| `VERA_TX_HASH` | Testnet example hash | Initial transaction hash submitted for verification |
| `VERA_CORRECTED_TX_HASH` | Testnet example hash | Supplemental/corrected transaction hash for resubmission |

## Flow

1. Agent constructs a verification payload matching [`docs/API_REFERENCE.md`](../../docs/API_REFERENCE.md).
2. Calls `POST /v1/verify`.
3. If `verdict.status !== "VERIFIED"`, reads `remediation.directives` and calls `POST /v1/verify/:id/resubmit` with `correctedWorkerOutput`.
4. Exits `0` when verified or `1` if verification remains incomplete.
