import test from "node:test";
import assert from "node:assert/strict";
import { redactSecrets, redactVerificationRecord } from "../security/redact.js";
import { MemoryVerificationRepository } from "../storage/memoryRepository.js";
import type { VerificationRecord } from "../types/domain.js";

const SAMPLE_STELLAR_SEED = "SBGWSG6BTNCKCOB3DIFBGCVMUPQFYPA2G4O34RMTB343OYPXU5DJDVMN";
const SAMPLE_STELLAR_PUBLIC = "GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L";
const SAMPLE_TX_HASH = "108822f67b10e3ad38db576d60712939c1bdbe372c9d4729928d613605682759";
const SAMPLE_HEX_PRIV = "0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318";

test("redactSecrets strips Stellar S... secret seeds while preserving G... public keys and tx hashes", () => {
  const raw = `Sent 5 USDC to ${SAMPLE_STELLAR_PUBLIC} using seed ${SAMPLE_STELLAR_SEED} tx=${SAMPLE_TX_HASH}`;
  const sanitized = redactSecrets(raw);

  assert.equal(sanitized.includes(SAMPLE_STELLAR_SEED), false);
  assert.equal(sanitized.includes("[REDACTED_STELLAR_SECRET]"), true);
  assert.equal(sanitized.includes(SAMPLE_STELLAR_PUBLIC), true);
  assert.equal(sanitized.includes(SAMPLE_TX_HASH), true);
});

test("redactSecrets strips Bearer tokens, labeled hex private keys, and API keys", () => {
  const raw = [
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
    `private_key=${SAMPLE_HEX_PRIV}`,
    "openai=sk-proj-abcdefghijklmnopqrstuvwxyz123456",
  ].join("\n");

  const sanitized = redactSecrets(raw);
  assert.equal(sanitized.includes("eyJhbGciOiJIUzI1NiJ9"), false);
  assert.equal(sanitized.includes("Bearer [REDACTED]"), true);
  assert.equal(sanitized.includes(SAMPLE_HEX_PRIV), false);
  assert.equal(sanitized.includes("private_key=[REDACTED_PRIVATE_KEY]"), true);
  assert.equal(sanitized.includes("sk-proj-"), false);
  assert.equal(sanitized.includes("[REDACTED_API_KEY]"), true);
});

test("MemoryVerificationRepository redacts workerOutput and rawTraceJson before persistence", async () => {
  const repo = new MemoryVerificationRepository();
  const record: VerificationRecord = {
    id: "v_run_redact_1",
    displayId: "V-9001",
    task: "Send 5 USDC on Stellar Testnet",
    worker: {
      id: "agent_1",
      name: "TestAgent",
      output: `Signed with ${SAMPLE_STELLAR_SEED} Authorization: Bearer secret_jwt_token_123`,
    },
    requirements: [],
    claims: [
      {
        id: "claim_1",
        requirementId: "req_1",
        statement: `Used ${SAMPLE_STELLAR_SEED}`,
      },
    ],
    evidence: [],
    checks: [],
    verdict: {
      status: "VERIFIED",
      confidence: 1,
      summary: "Passed",
      failureReasons: [],
    },
    attempt: 1,
    maxAttempts: 3,
    createdAt: new Date().toISOString(),
    attempts: [
      {
        attemptNumber: 1,
        timestamp: new Date().toISOString(),
        status: "PASSED",
        summary: "Passed",
        workerClaims: [],
        invariants: [],
        evidence: [],
        rawTraceJson: JSON.stringify({ seed: SAMPLE_STELLAR_SEED, auth: "Bearer top_secret_999" }),
      },
    ],
  };

  await repo.create(record);
  const stored = await repo.get("v_run_redact_1");
  assert.ok(stored);
  assert.equal(stored.worker.output.includes(SAMPLE_STELLAR_SEED), false);
  assert.equal(stored.worker.output.includes("[REDACTED_STELLAR_SECRET]"), true);
  assert.equal(stored.worker.output.includes("secret_jwt_token_123"), false);
  assert.equal(stored.claims[0].statement.includes(SAMPLE_STELLAR_SEED), false);
  assert.equal(stored.attempts?.[0]?.rawTraceJson?.includes(SAMPLE_STELLAR_SEED), false);
  assert.equal(stored.attempts?.[0]?.rawTraceJson?.includes("top_secret_999"), false);

  // Direct helper check
  const direct = redactVerificationRecord(record);
  assert.equal(direct.worker.output.includes("[REDACTED_STELLAR_SECRET]"), true);
});
