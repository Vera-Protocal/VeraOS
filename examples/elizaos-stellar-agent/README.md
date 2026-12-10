# ElizaOS Stellar Settlement Agent + VeraOS Example

This runnable example shows how an [ElizaOS](https://elizaos.github.io/eliza/) agent action (`SETTLE_STELLAR_PAYMENT`) calls **VeraOS** (`POST /v1/verify`) before marking a payment task as settled, and automatically runs a remediation cycle when VeraOS detects an underpayment or ledger mismatch.

## Features

- **ElizaOS-compatible Action shape** (`name`, `similes`, `validate`, `handler`) that drops directly into an ElizaOS plugin.
- **Mock mode (`--mock`)**: Runs completely offline with a deterministic local mock VeraOS verifier (no server or API key required) to demonstrate:
  1. Deceptive/underpaid first attempt (`0.50 USDC` vs required `5.00 USDC`) -> `FAILED` with remediation directive.
  2. Corrected second attempt (`5.00 USDC`) -> `VERIFIED`.
- **Live Stellar Testnet mode (`--live`)**: Sends real `POST /v1/verify` requests to a running VeraOS API (`VERAOS_API_URL`, defaulting to `http://localhost:3001`) using verified Stellar Testnet transactions from the [VeraOS README](../../README.md#live-testnet-verification-artifacts).

## Prerequisites

- Node.js 20+ (with `tsx` from the repository root)

## Usage

### 1. Offline Mock Mode (Zero Dependencies)

```bash
npx tsx examples/elizaos-stellar-agent/index.ts --mock
```

### 2. Live Stellar Testnet Mode

Start the VeraOS API server in one terminal:

```bash
npm run server
```

Then run the ElizaOS example in live mode:

```bash
VERAOS_API_URL=http://localhost:3001 npx tsx examples/elizaos-stellar-agent/index.ts --live
```

Optional environment variables:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `VERAOS_API_URL` | `http://localhost:3001` | Base URL of the VeraOS REST API |
| `VERAOS_API_KEY` | *(optional)* | Operator API key passed via `x-vera-key` header |
| `STELLAR_RECIPIENT` | `GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L` | Target Stellar Testnet G-address |
