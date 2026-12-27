# `@veraos/sdk`

Official TypeScript SDK for **VeraOS** — the independent verification layer for autonomous AI agents.

## Features

- Zero runtime dependencies (uses standard `fetch` and Node `node:crypto`).
- Full TypeScript definitions aligned with VeraOS `/v1/verify` domain models.
- Typed error hierarchy (`VeraValidationError`, `VeraNotFoundError`, `VeraAuthenticationError`, `VeraMaxAttemptsError`, `VeraTimeoutError`, `VeraNetworkError`, `VeraWebhookSignatureError`).
- Automatic exponential-backoff retry for transient `5xx` and network errors.
- Constant-time HMAC-SHA256 webhook signature verification (`t=<unix>,v1=<hex>`, `sha256=<hex>`, and raw hex) with replay-window protection.

## Installation

```bash
npm install @veraos/sdk
```

## Quick Start

```ts
import { VeraClient, VeraValidationError } from "@veraos/sdk";

const client = new VeraClient({
  baseUrl: process.env.VERAOS_BASE_URL ?? "http://localhost:5173",
  apiKey: process.env.VERAOS_API_KEY,
});

// 1. Submit worker output for verification
const result = await client.verify({
  task: "Send 5 USDC to GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L.",
  worker: {
    id: "agent-alpha-09",
    name: "Autonomous Settler",
    output: "Sent 5 USDC via tx 108822f67b10e3ad38db576d60712939c1bdbe372c9d4729928d613605682759.",
  },
});

// 2. Self-correct and resubmit if remediation directives are returned
if (result.verdict.status === "FAILED" && result.remediation?.retryable) {
  const updated = await client.resubmit(result.id, {
    correctedWorkerOutput:
      "Sent 5 USDC via tx 62256096f306726197208231b00e422628b0bb83e104dabed9a74da5186afbaf.",
  });
  console.log("Updated verdict:", updated.verdict.status);
}

// 3. Query status, checks, and raw evidence
const status = await client.getStatus(result.id);
const evidence = await client.getEvidence(result.id);
const checks = await client.getChecks(result.id);
```

## Webhook Signature Verification

```ts
import { assertWebhookSignature, verifyWebhookSignature } from "@veraos/sdk";

const isValid = verifyWebhookSignature(
  rawBody,
  request.headers["x-veraos-signature"],
  process.env.VERAOS_WEBHOOK_SECRET!,
  { toleranceSeconds: 300 }
);

// Or throw VeraWebhookSignatureError when invalid:
assertWebhookSignature(rawBody, signatureHeader, secret);
```

## API Surface

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `client.verify(req)` | `POST /v1/verify` | Submit a task & worker output for verification |
| `client.getStatus(id)` | `GET /v1/verify/:id` | Fetch complete verification record & attempt history |
| `client.listVerifications(params)` | `GET /v1/verify` | List verification records with status/search filters |
| `client.getEvidence(id)` | `GET /v1/verify/:id/evidence` | Fetch raw evidence items |
| `client.getChecks(id)` | `GET /v1/verify/:id/checks` | Fetch deterministic check results |
| `client.correct(id, req)` | `POST /v1/verify/:id/correct` | Attach custom remediation instructions |
| `client.resubmit(id, req)` | `POST /v1/verify/:id/resubmit` | Resubmit corrected output or supplemental tx hash |
| `client.waitForVerdict(id, opts)` | `GET /v1/verify/:id` | Poll until terminal verdict or timeout |
| `client.health()` | `GET /health` | Check VeraOS server, Stellar, and Telegram health |
| `client.verifyWebhookSignature(...)` | local | Verify HMAC-SHA256 webhook signatures |

## Development & Tests

```bash
npm run typecheck
npm run build
npm test
```
