import test from "node:test";
import assert from "node:assert/strict";
import {
  VeraApiError,
  VeraAuthenticationError,
  VeraClient,
  VeraMaxAttemptsError,
  VeraNetworkError,
  VeraNotFoundError,
  VeraTimeoutError,
  VeraValidationError,
  VeraWebhookSignatureError,
  assertWebhookSignature,
  signWebhookPayload,
  verifyWebhookSignature,
} from "../src/index.js";
import type { FetchLike, VerificationRecord, VerifyResponse } from "../src/index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function sampleRecord(overrides: Partial<VerificationRecord> = {}): VerificationRecord {
  return {
    id: "v_run_101",
    verificationId: "V-101",
    displayId: "V-101",
    task: "Send 5 USDC to GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L.",
    worker: {
      id: "agent-alpha-09",
      name: "Autonomous Settler",
      output: "Sent 5 USDC via tx 62256096f306726197208231b00e422628b0bb83e104dabed9a74da5186afbaf.",
    },
    requirements: [],
    claims: [],
    evidence: [],
    checks: [],
    verdict: {
      status: "VERIFIED",
      passed: 1,
      failed: 0,
      unverifiable: 0,
      total: 1,
      summary: "All invariants satisfied.",
      failureReasons: [],
    },
    attempt: 1,
    maxAttempts: 3,
    createdAt: "2026-12-27T00:00:00.000Z",
    ...overrides,
  };
}

test("VeraClient.verify sends POST /v1/verify with auth header and returns typed response", async () => {
  const calls: Array<{ url: string; method?: string; headers?: HeadersInit; body?: string }> = [];
  const mockFetch: FetchLike = async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method,
      headers: init?.headers,
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    const payload: VerifyResponse = {
      ...sampleRecord(),
      verificationId: "V-101",
      status: "VERIFIED",
    };
    return jsonResponse(payload, 201);
  };

  const client = new VeraClient({
    baseUrl: "https://api.veraos.example/",
    apiKey: "demo-key",
    headers: { "X-Agent-Framework": "elizaos" },
    fetch: mockFetch,
  });

  const result = await client.verify({
    task: "Send 5 USDC",
    worker: { id: "w1", output: "Sent 5 USDC" },
    options: { maxAttempts: 3 },
  });

  assert.equal(result.verificationId, "V-101");
  assert.equal(result.verdict.status, "VERIFIED");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.veraos.example/v1/verify");
  assert.equal(calls[0].method, "POST");
  const reqHeaders = calls[0].headers as Record<string, string>;
  assert.equal(reqHeaders.Authorization, "Bearer demo-key");
  assert.equal(reqHeaders["X-Agent-Framework"], "elizaos");
  assert.equal(reqHeaders["Content-Type"], "application/json");
});

test("VeraClient.verify rejects blank task or worker output before hitting network", async () => {
  let called = false;
  const client = new VeraClient({
    fetch: async () => {
      called = true;
      return jsonResponse({});
    },
  });

  await assert.rejects(
    () => client.verify({ task: "   ", worker: { output: "done" } }),
    VeraValidationError
  );
  await assert.rejects(
    () => client.verify({ task: "Send 5 USDC", worker: { output: "" } }),
    VeraValidationError
  );
  assert.equal(called, false);
});

test("VeraClient supports getStatus, listVerifications, getEvidence, getChecks, correct, resubmit, health", async () => {
  const routes: string[] = [];
  const mockFetch: FetchLike = async (input, init) => {
    const url = new URL(String(input));
    routes.push(`${init?.method} ${url.pathname}${url.search}`);
    if (url.pathname === "/health") {
      return jsonResponse({ status: "ok", timestamp: "2026-12-27T00:00:00Z", version: "0.2.0" });
    }
    if (url.pathname === "/v1/verify" && init?.method === "GET") {
      return jsonResponse({ verifications: [sampleRecord()] });
    }
    if (url.pathname === "/v1/verify/V-101" && init?.method === "GET") {
      return jsonResponse(sampleRecord());
    }
    if (url.pathname === "/v1/verify/V-101/evidence") {
      return jsonResponse({ verificationId: "V-101", id: "v_run_101", evidence: [] });
    }
    if (url.pathname === "/v1/verify/V-101/checks") {
      return jsonResponse({ verificationId: "V-101", id: "v_run_101", checks: [] });
    }
    if (url.pathname === "/v1/verify/V-101/correct") {
      return jsonResponse(sampleRecord({ attempt: 1 }));
    }
    if (url.pathname === "/v1/verify/V-101/resubmit") {
      return jsonResponse(sampleRecord({ attempt: 2 }));
    }
    return jsonResponse({ error: "Not Found" }, 404);
  };

  const client = new VeraClient({ baseUrl: "http://localhost:5173", fetch: mockFetch });

  const health = await client.health();
  assert.equal(health.status, "ok");

  const status = await client.getStatus("V-101");
  assert.equal(status.id, "v_run_101");

  const list = await client.listVerifications({ status: "VERIFIED", search: "USDC" });
  assert.equal(list.verifications.length, 1);

  const evidence = await client.getEvidence("V-101");
  assert.deepEqual(evidence.evidence, []);

  const checks = await client.getChecks("V-101");
  assert.deepEqual(checks.checks, []);

  const corrected = await client.correct("V-101", { instruction: "Attach tx hash" });
  assert.equal(corrected.attempt, 1);

  const resubmitted = await client.resubmit("V-101", {
    correctedWorkerOutput: "Sent 5 USDC via supplemental tx.",
  });
  assert.equal(resubmitted.attempt, 2);

  assert.deepEqual(routes, [
    "GET /health",
    "GET /v1/verify/V-101",
    "GET /v1/verify?status=VERIFIED&search=USDC",
    "GET /v1/verify/V-101/evidence",
    "GET /v1/verify/V-101/checks",
    "POST /v1/verify/V-101/correct",
    "POST /v1/verify/V-101/resubmit",
  ]);
});

test("VeraClient.waitForVerdict polls until terminal status and times out cleanly", async () => {
  let polls = 0;
  const client = new VeraClient({
    fetch: async () => {
      polls += 1;
      if (polls < 3) {
        return jsonResponse({
          ...sampleRecord(),
          status: "RUNNING",
          verdict: undefined,
        });
      }
      return jsonResponse(sampleRecord());
    },
  });

  const finalRecord = await client.waitForVerdict("V-101", {
    pollIntervalMs: 10,
    timeoutMs: 2000,
  });
  assert.equal(polls, 3);
  assert.equal(finalRecord.verdict.status, "VERIFIED");

  const pendingClient = new VeraClient({
    fetch: async () =>
      jsonResponse({
        ...sampleRecord(),
        status: "PENDING",
        verdict: undefined,
      }),
  });
  await assert.rejects(
    () => pendingClient.waitForVerdict("V-101", { pollIntervalMs: 10, timeoutMs: 35 }),
    VeraTimeoutError
  );
});

test("VeraClient maps HTTP error statuses to typed error classes and retries 5xx", async () => {
  const client400 = new VeraClient({
    fetch: async () =>
      jsonResponse(
        {
          error: "Invalid request",
          message: "Field 'task' is required",
          issues: [{ path: ["task"], message: "Required" }],
        },
        400
      ),
  });
  await assert.rejects(
    () => client400.verify({ task: "x", worker: { output: "y" } }),
    (err: unknown) =>
      err instanceof VeraValidationError &&
      err.statusCode === 400 &&
      err.issues?.length === 1
  );

  const clientMax = new VeraClient({
    fetch: async () =>
      jsonResponse(
        {
          error: "Max Attempts Exceeded",
          message: "Verification 'V-101' has reached maximum attempt limit (3).",
        },
        400
      ),
  });
  await assert.rejects(
    () => clientMax.resubmit("V-101", { correctedWorkerOutput: "retry" }),
    VeraMaxAttemptsError
  );

  const client401 = new VeraClient({
    fetch: async () => jsonResponse({ error: "Unauthorized" }, 401),
  });
  await assert.rejects(() => client401.getStatus("V-101"), VeraAuthenticationError);

  const client404 = new VeraClient({
    fetch: async () => jsonResponse({ error: "Not Found", message: "Missing" }, 404),
  });
  await assert.rejects(() => client404.getStatus("V-404"), VeraNotFoundError);

  // Retries 5xx then succeeds on 3rd attempt
  let attempts = 0;
  const retryClient = new VeraClient({
    maxRetries: 2,
    retryDelayMs: 5,
    fetch: async () => {
      attempts += 1;
      if (attempts < 3) {
        return jsonResponse({ error: "Internal Error", message: "Transient" }, 503);
      }
      return jsonResponse(sampleRecord());
    },
  });
  const recovered = await retryClient.getStatus("V-101");
  assert.equal(attempts, 3);
  assert.equal(recovered.id, "v_run_101");

  // Exhausted 5xx raises VeraApiError
  const failing500 = new VeraClient({
    maxRetries: 1,
    retryDelayMs: 1,
    fetch: async () => jsonResponse({ error: "Internal Error" }, 500),
  });
  await assert.rejects(() => failing500.getStatus("V-101"), VeraApiError);

  // Network rejection raises VeraNetworkError
  const netClient = new VeraClient({
    maxRetries: 0,
    fetch: async () => {
      throw new TypeError("fetch failed");
    },
  });
  await assert.rejects(() => netClient.getStatus("V-101"), VeraNetworkError);
});

test("Webhook signature signing and constant-time verification", () => {
  const payload = JSON.stringify({ verificationId: "V-101", status: "VERIFIED" });
  const secret = "whsec_unit_test";
  const now = 1_760_000_000;

  // 1. Timestamped t=<unix>,v1=<hex>
  const tsHeader = signWebhookPayload(payload, secret, now);
  assert.ok(tsHeader.startsWith(`t=${now},v1=`));
  assert.equal(verifyWebhookSignature(payload, tsHeader, secret, { nowSeconds: now + 30 }), true);

  // Replay window expired
  assert.equal(
    verifyWebhookSignature(payload, tsHeader, secret, {
      nowSeconds: now + 600,
      toleranceSeconds: 300,
    }),
    false
  );

  // Tampered payload fails
  assert.equal(
    verifyWebhookSignature(payload + " ", tsHeader, secret, { nowSeconds: now }),
    false
  );

  // Wrong secret fails
  assert.equal(
    verifyWebhookSignature(payload, tsHeader, "wrong_secret", { nowSeconds: now }),
    false
  );

  // 2. sha256=<hex> and raw <hex> formats (and Buffer payload)
  const shaHeader = signWebhookPayload(Buffer.from(payload, "utf8"), secret);
  assert.ok(shaHeader.startsWith("sha256="));
  assert.equal(verifyWebhookSignature(payload, shaHeader, secret), true);
  assert.equal(verifyWebhookSignature(payload, shaHeader.slice(7), secret), true);

  // 3. Client instance helper + assertWebhookSignature
  const client = new VeraClient();
  assert.equal(client.verifyWebhookSignature(payload, shaHeader, secret), true);
  assert.doesNotThrow(() => assertWebhookSignature(payload, shaHeader, secret));
  assert.throws(
    () => assertWebhookSignature(payload, "sha256=deadbeef", secret),
    VeraWebhookSignatureError
  );
});
