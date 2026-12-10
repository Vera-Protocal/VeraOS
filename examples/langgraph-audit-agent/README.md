# LangGraph Audit Agent + VeraOS Example

This runnable example demonstrates a stateful **LangGraph-style directed verification workflow** (`execute_worker` -> `verify_with_veraos` -> conditional edge: `remediate_worker` or `settle_task`) that uses **VeraOS** (`POST /v1/verify`) as an independent settlement gate before approving agent work.

## Graph Topology

```text
START
  │
  ▼
[execute_worker] ──► [verify_with_veraos] ──(VERIFIED)──► [settle_task] ──► END
                           │
                    (FAILED & retries left)
                           │
                           ▼
                    [remediate_worker] ──► (loops back to verify_with_veraos)
```

## Features

- **Stateful graph execution** mirroring LangGraph's `StateGraph` node/edge contract (`AuditGraphState`, conditional routing, bounded retry counter).
- **Mock mode (`--mock`)**: Runs completely offline with a deterministic local mock VeraOS verifier (no server or API key required).
- **Live Stellar Testnet mode (`--live`)**: Calls a running VeraOS REST API (`POST /v1/verify`) against real Stellar Testnet transactions (`108822f6...` underpaid 0.50 USDC -> remediated to `62256096...` verified 5.00 USDC).

## Usage

### 1. Offline Mock Mode (Zero Dependencies)

```bash
npx tsx examples/langgraph-audit-agent/index.ts --mock
```

### 2. Live Stellar Testnet Mode

Start the VeraOS API server:

```bash
npm run server
```

Run the LangGraph audit workflow in live mode:

```bash
VERAOS_API_URL=http://localhost:3001 npx tsx examples/langgraph-audit-agent/index.ts --live
```

Optional environment variables:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `VERAOS_API_URL` | `http://localhost:3001` | Base URL of the VeraOS REST API |
| `VERAOS_API_KEY` | *(optional)* | Operator API key passed via `x-vera-key` header |
| `STELLAR_RECIPIENT` | `GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L` | Target Stellar Testnet G-address |
