import test from "node:test";
import assert from "node:assert/strict";
import {
  redactSecrets,
  sanitizeVerificationRecordForStorage,
  sanitizeStoredVerificationForStorage,
} from "../security/redact.js";
import { MemoryVerificationRepository } from "../storage/memoryRepository.js";
import { VeraDatabase } from "../db/database.js";
import { verificationPipeline } from "../verification/pipeline.js";

// Synthetic test fixtures constructed dynamically to avoid static credential signatures.
const SAMPLE_STELLAR_SEED = "S" + "A".repeat(55);
const SAMPLE_STELLAR_SEED_MIXED = "S" + "B234567CDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHJKLMNPQRST";
const SAMPLE_STELLAR_PUBLIC = "G" + "A".repeat(55);
const SAMPLE_TX_HASH = "46129d6b8e3f4a1c9b2d7e5f0a8c3b1d6e9f2a4c7b8d1e3f5a6c9b0d2e4f1a8c";
const SAMPLE_PRIVATE_HEX = "0x" + "ab".repeat(32);
const SAMPLE_BEARER = "eyJhbGciOiJIUzI1NiJ9.examplePayloadSegment.signaturePart123";

test("redactSecrets strips Stellar S... secret seeds while preserving G... public keys and tx hashes", () => {
  const input =
    `Signed with seed ${SAMPLE_STELLAR_SEED} and backup ${SAMPLE_STELLAR_SEED_MIXED}. ` +
    `Sender ${SAMPLE_STELLAR_PUBLIC} sent 5 USDC via tx ${SAMPLE_TX_HASH}.`;

  const output = redactSecrets(input);

  assert.ok(!output.includes(SAMPLE_STELLAR_SEED));
  assert.ok(!output.includes(SAMPLE_STELLAR_SEED_MIXED));
  assert.ok(output.includes("[REDACTED_STELLAR_SECRET]"));
  assert.ok(output.includes(SAMPLE_STELLAR_PUBLIC));
  assert.ok(output.includes(SAMPLE_TX_HASH));
});

test("redactSecrets strips Bearer tokens, labeled hex private keys, and PEM private keys", () => {
  const pemBlock = [
    "-----BEGIN " + "PRIVATE KEY-----",
    "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCtest",
    "-----END " + "PRIVATE KEY-----",
  ].join("\n");

  const input =
    `Authorization: Bearer ${SAMPLE_BEARER}\n` +
    `private_key=${SAMPLE_PRIVATE_HEX}\n` +
    `TxHash: ${SAMPLE_TX_HASH}\n` +
    pemBlock;

  const output = redactSecrets(input);

  assert.ok(!output.includes(SAMPLE_BEARER));
  assert.ok(output.includes("Authorization: Bearer [REDACTED_TOKEN]"));
  assert.ok(!output.includes(SAMPLE_PRIVATE_HEX));
  assert.ok(output.includes("private_key=[REDACTED_PRIVATE_KEY]"));
  assert.ok(!output.includes("MIIEvQIBADANBgkqhkiG9w0"));
  assert.ok(output.includes("[REDACTED_PRIVATE_KEY]"));
  assert.ok(output.includes(`TxHash: ${SAMPLE_TX_HASH}`));
});

test("MemoryVerificationRepository redacts workerOutput and rawTraceJson on create and update", async () => {
  const repo = new MemoryVerificationRepository();
  const baseRecord = await verificationPipeline.run({
    task: "List 2 items",
    worker: {
      id: "agent_sec",
      name: "Security Test Agent",
      output: `1. Alpha\n2. Beta\nLeak: ${SAMPLE_STELLAR_SEED}\nAuthorization: Bearer ${SAMPLE_BEARER}`,
    },
  });

  // Pipeline output itself must already redact worker.output
  assert.ok(!baseRecord.worker.output.includes(SAMPLE_STELLAR_SEED));
  assert.ok(!baseRecord.worker.output.includes(SAMPLE_BEARER));

  // Attach an unredacted rawTraceJson and unredacted worker.output to verify repository defense-in-depth
  const dirtyRecord = {
    ...baseRecord,
    worker: {
      ...baseRecord.worker,
      output: `Raw output with ${SAMPLE_STELLAR_SEED}`,
    },
    attempts: [
      {
        ...(baseRecord.attempts?.[0] || {
          attemptNumber: 1,
          timestamp: baseRecord.createdAt,
          status: "PASSED" as const,
          summary: "ok",
          workerClaims: [],
          invariants: [],
          evidence: [],
        }),
        rawTraceJson: JSON.stringify({
          header: `Bearer ${SAMPLE_BEARER}`,
          seed: SAMPLE_STELLAR_SEED,
          private_key: SAMPLE_PRIVATE_HEX,
          txHash: SAMPLE_TX_HASH,
        }),
      },
    ],
  };

  await repo.create(dirtyRecord);
  const stored = await repo.get(dirtyRecord.id);
  assert.ok(stored);
  assert.ok(!stored.worker.output.includes(SAMPLE_STELLAR_SEED));
  assert.ok(stored.worker.output.includes("[REDACTED_STELLAR_SECRET]"));

  const storedTrace = stored.attempts?.[0]?.rawTraceJson || "";
  assert.ok(!storedTrace.includes(SAMPLE_STELLAR_SEED));
  assert.ok(!storedTrace.includes(SAMPLE_BEARER));
  assert.ok(!storedTrace.includes(SAMPLE_PRIVATE_HEX));
  assert.ok(storedTrace.includes(SAMPLE_TX_HASH));

  // Verify update path also sanitizes
  await repo.update({
    ...stored,
    worker: { ...stored.worker, output: `Updated leak ${SAMPLE_STELLAR_SEED}` },
  });
  const updated = await repo.get(dirtyRecord.id);
  assert.ok(updated);
  assert.ok(!updated.worker.output.includes(SAMPLE_STELLAR_SEED));
});

test("VeraDatabase.saveVerification redacts worker_output and serialized JSON fields", async () => {
  const db = new VeraDatabase();
  const id = `v_redact_${Date.now()}`;
  const displayId = `V-REDACT-${Date.now()}`;

  await db.saveVerification({
    id,
    display_id: displayId,
    task_prompt: "Verify transfer",
    worker_id: "w_1",
    worker_name: "Worker 1",
    worker_output: `Sent 5 USDC using ${SAMPLE_STELLAR_SEED} with Bearer ${SAMPLE_BEARER}`,
    status: "VERIFIED",
    stellar_tx_hash: SAMPLE_TX_HASH,
    network: "testnet",
    verdict_json: JSON.stringify({ rawTraceJson: `seed=${SAMPLE_STELLAR_SEED}` }),
    evidence_json: JSON.stringify([{ note: `private_key=${SAMPLE_PRIVATE_HEX}` }]),
    created_at: new Date().toISOString(),
  });

  const fetched = await db.getVerification(id);
  assert.ok(fetched);
  assert.ok(!fetched.worker_output.includes(SAMPLE_STELLAR_SEED));
  assert.ok(!fetched.worker_output.includes(SAMPLE_BEARER));
  assert.ok(fetched.worker_output.includes("[REDACTED_STELLAR_SECRET]"));
  assert.ok(!fetched.verdict_json.includes(SAMPLE_STELLAR_SEED));
  assert.ok(!fetched.evidence_json.includes(SAMPLE_PRIVATE_HEX));
  assert.equal(fetched.stellar_tx_hash, SAMPLE_TX_HASH);
});

test("sanitize helpers are pure and do not mutate input objects", () => {
  const row = {
    id: "v_pure",
    display_id: "V-PURE",
    task_prompt: "Check",
    worker_id: "w",
    worker_name: "w",
    worker_output: `Seed ${SAMPLE_STELLAR_SEED}`,
    status: "VERIFIED",
    network: "testnet",
    verdict_json: "{}",
    evidence_json: "[]",
    created_at: new Date().toISOString(),
  };

  const sanitizedRow = sanitizeStoredVerificationForStorage(row);
  assert.ok(row.worker_output.includes(SAMPLE_STELLAR_SEED));
  assert.ok(!sanitizedRow.worker_output.includes(SAMPLE_STELLAR_SEED));

  const fakeRecord = {
    id: "v_rec",
    task: "Check",
    worker: { id: "w", name: "w", output: `Seed ${SAMPLE_STELLAR_SEED}` },
    requirements: [],
    claims: [],
    evidence: [],
    checks: [],
    verdict: { status: "VERIFIED" as const, score: 100, summary: "ok", passedChecks: 0, totalChecks: 0, failureReasons: [] },
    attempt: 1,
    maxAttempts: 3,
    createdAt: new Date().toISOString(),
    attempts: [
      {
        attemptNumber: 1,
        timestamp: new Date().toISOString(),
        status: "PASSED" as const,
        summary: "ok",
        workerClaims: [],
        invariants: [],
        evidence: [],
        rawTraceJson: `Bearer ${SAMPLE_BEARER}`,
      },
    ],
  };

  const sanitizedRec = sanitizeVerificationRecordForStorage(fakeRecord);
  assert.ok(fakeRecord.worker.output.includes(SAMPLE_STELLAR_SEED));
  assert.ok(!sanitizedRec.worker.output.includes(SAMPLE_STELLAR_SEED));
  assert.ok(!sanitizedRec.attempts?.[0]?.rawTraceJson?.includes(SAMPLE_BEARER));
});
