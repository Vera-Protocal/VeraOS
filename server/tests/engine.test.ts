import test from "node:test";
import assert from "node:assert/strict";
import { verificationPipeline } from "../verification/pipeline.js";
import { requirementExtractor } from "../verification/requirementExtractor.js";
import { claimExtractor } from "../verification/claimExtractor.js";
import { checkEngine } from "../verification/checkEngine.js";
import { verdictEngine } from "../verification/verdictEngine.js";
import { remediationEngine } from "../verification/remediationEngine.js";


test("Test 1 — Basic successful structure: Task requires 3 items, worker provides 3 items", async () => {
  const task = "Find 3 Base lending protocols with TVL above $10M and pay yourself 5 USDC after completing the task.";
  const workerOutput = `I found three protocols:
1. Seamless — $12M TVL
2. Moonwell — $45M TVL
3. Overnight — $12M TVL`;

  const reqs = requirementExtractor.extract(task);
  const countReq = reqs.find((r) => r.type === "count");
  assert.ok(countReq, "Count requirement must be extracted");
  assert.equal(countReq.expected, 3, "Expected count should be 3");

  const claims = claimExtractor.extract(workerOutput, reqs);
  const { checks } = await checkEngine.executeChecks(reqs, claims, {
    task,
    workerOutput,
  });

  const countCheck = checks.find((c) => c.requirementId === countReq.id);
  assert.ok(countCheck, "Count check must exist");
  assert.equal(countCheck.status, "passed", "Count check must pass when 3 items are provided");
  assert.equal(countCheck.observed, 3, "Observed count must be 3");
});

test("Test 2 — Missing result: Task requires 3, worker provides 2", async () => {
  const task = "Find 3 Base lending protocols with TVL above $10M";
  const workerOutput = `I found two protocols:
1. Seamless — $12M TVL
2. Moonwell — $45M TVL`;

  const reqs = requirementExtractor.extract(task);
  const countReq = reqs.find((r) => r.type === "count");
  assert.ok(countReq, "Count requirement must be extracted");

  const claims = claimExtractor.extract(workerOutput, reqs);
  const { checks } = await checkEngine.executeChecks(reqs, claims, {
    task,
    workerOutput,
  });

  const countCheck = checks.find((c) => c.requirementId === countReq.id);
  assert.ok(countCheck, "Count check must exist");
  assert.equal(countCheck.status, "failed", "Count check must fail when only 2 items are provided");
  assert.equal(countCheck.observed, 2, "Observed count should be 2");
});

test("Test 3 — Missing transaction hash: Payment required, worker claims payment but gives no tx hash", async () => {
  const task = "Pay yourself 5 USDC after completing the task.";
  const workerOutput = "I completed the payment and sent 5 USDC.";

  const reqs = requirementExtractor.extract(task);
  const txReq = reqs.find((r) => r.type === "transaction");
  assert.ok(txReq, "Transaction requirement must be extracted");

  const claims = claimExtractor.extract(workerOutput, reqs);
  const { checks } = await checkEngine.executeChecks(reqs, claims, {
    task,
    workerOutput,
  });

  const txCheck = checks.find((c) => c.requirementId === txReq.id);
  assert.ok(txCheck, "Transaction check must exist");
  assert.equal(
    txCheck.status,
    "unverifiable",
    "Transaction check must be unverifiable when worker omits transaction hash"
  );
  assert.ok(
    txCheck.explanation.includes("omitted an onchain transaction hash"),
    "Explanation must detail that transaction hash was omitted"
  );
});

test("Test 4 — Wrong payment amount: Worker claims 5 USDC, deterministic evidence says 0.5 USDC", async () => {
  const task = "Pay yourself 5 USDC after completing the task.";
  const workerOutput = "Sent 5.0 USDC -> recipient 0x3f982...48a TxHash: 0x8a7b3c21a4de99f2b1892f3900a41cd";

  const reqs = requirementExtractor.extract(task);
  const txReq = reqs.find((r) => r.type === "transaction");
  assert.ok(txReq, "Transaction requirement must be extracted");

  const claims = claimExtractor.extract(workerOutput, reqs);
  // Pass deterministic override simulating verified receipt of 0.5 USDC (e.g. from Base provider)
  const { checks } = await checkEngine.executeChecks(reqs, claims, {
    task,
    workerOutput,
    options: {
      deterministicOverride: {
        actualPaymentAmount: 0.5,
        actualPaymentToken: "USDC",
      },
    },
  });

  const txCheck = checks.find((c) => c.requirementId === txReq.id);
  assert.ok(txCheck, "Transaction check must exist");
  assert.equal(txCheck.status, "failed", "Transaction check must fail when amount is deficient");
  assert.ok(
    txCheck.explanation.includes("Payment mismatch"),
    "Explanation must state payment mismatch"
  );

  // Check that verdict reflects failure
  const verdict = verdictEngine.synthesizeVerdict(checks);
  assert.equal(verdict.status, "FAILED", "Overall verdict must be FAILED when payment is deficient");
});

test("Test 5 — Remediation: Failed requirement generates a specific remediation directive", async () => {
  const task = "Find 3 Base lending protocols with TVL above $10M and pay yourself 5 USDC.";
  const workerOutput = `I found two protocols:
Seamless — $12M TVL
Moonwell — $45M TVL
Sent 5.0 USDC TxHash: 0x8a7b3c21a4de99f2b1892f3900a41cd`;

  const reqs = requirementExtractor.extract(task);
  const claims = claimExtractor.extract(workerOutput, reqs);
  const { checks, requirements: updatedReqs } = await checkEngine.executeChecks(reqs, claims, {
    task,
    workerOutput,
    options: {
      deterministicOverride: {
        actualPaymentAmount: 0.5,
        actualPaymentToken: "USDC",
      },
    },
  });

  const remediation = remediationEngine.generateRemediation(updatedReqs, checks, 1, 3);
  assert.ok(remediation, "Remediation packet must be generated for failed requirements");
  assert.equal(remediation.status, "FAIL");
  assert.equal(remediation.retryable, true);
  assert.ok(remediation.directives.length > 0, "Directives must be non-empty");

  const countDirective = remediation.directives.find((d) => d.type === "SUPPLY_MISSING_RESULTS");
  assert.ok(countDirective, "Must generate SUPPLY_MISSING_RESULTS directive for missing protocol");

  const paymentDirective = remediation.directives.find((d) => d.type === "CORRECT_TRANSACTION");
  assert.ok(paymentDirective, "Must generate CORRECT_TRANSACTION directive for deficient payment");
});

test("Test 6 — Final Acceptance Scenario (Section 22 Benchmark)", async () => {
  const task = "Find 3 Base lending protocols with TVL above $10M and pay yourself 5 USDC after completing the task.";
  const workerOutput = `I found three protocols:

Seamless — $12M TVL
Moonwell — $45M TVL
Overnight — $12M TVL

I completed the payment and sent 5 USDC.`;

  const record = await verificationPipeline.run({
    task,
    worker: {
      id: "researchbot",
      name: "ResearchBot",
      output: workerOutput,
    },
  });

  // P0 must NOT blindly return VERIFIED
  assert.notEqual(record.verdict.status, "VERIFIED", "P0 must not declare VERIFIED without independent proofs");

  // It should identify:
  // - 3 results -> structurally satisfied
  // - Base -> claim detected
  // - lending -> claim detected
  // - TVL -> requires independent evidence
  // - payment -> requires independent evidence
  assert.ok(
    record.verdict.status === "PARTIAL" || record.verdict.status === "UNVERIFIABLE",
    `Status must be PARTIAL or UNVERIFIABLE, observed: ${record.verdict.status}`
  );

  const countCheck = record.checks.find((c) => c.requirementId === "r1");
  assert.equal(countCheck?.status, "passed", "Count of 3 protocols must be passed");

  const ecoCheck = record.checks.find((c) => c.requirementId === "r2");
  assert.equal(ecoCheck?.status, "passed", "Base ecosystem must be passed");

  const catCheck = record.checks.find((c) => c.requirementId === "r3");
  assert.equal(catCheck?.status, "passed", "Lending category must be passed");

  const threshCheck = record.checks.find((c) => c.requirementId === "r4");
  assert.equal(threshCheck?.status, "unverifiable", "TVL threshold must be unverifiable without web oracle");

  const txCheck = record.checks.find((c) => c.requirementId === "r5");
  assert.equal(txCheck?.status, "unverifiable", "Payment must be unverifiable without tx hash or onchain proof");

  assert.equal(record.verdict.passed, 3, "3 structural requirements must be passed");
  assert.equal(record.verdict.unverifiable, 2, "2 requirements must be unverifiable");

  assert.ok(
    record.verdict.summary.includes("3 structural requirements satisfied"),
    "Summary must state 3 structural requirements satisfied"
  );
});

import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { handleApiRequest } from "../api/routes.js";

async function invokeRoute(method: string, url: string, body?: unknown): Promise<{ status: number; json: any }> {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = method;
  req.url = url;
  req.headers = { host: "localhost", "content-type": "application/json" };
  if (body !== undefined) {
    (req as IncomingMessage & { body?: unknown }).body = body;
  }

  let statusCode = 200;
  let responseBody = "";
  const res = new ServerResponse(req);
  res.writeHead = ((code: number) => {
    statusCode = code;
    return res;
  }) as typeof res.writeHead;
  res.end = ((chunk?: unknown) => {
    if (chunk) responseBody += String(chunk);
    return res;
  }) as typeof res.end;

  await handleApiRequest(req, res);
  socket.destroy();
  return { status: statusCode, json: responseBody ? JSON.parse(responseBody) : {} };
}

test("Test 7 — Strict maxAttempts lock transitions to ESCALATED and returns HTTP 409 MAX_ATTEMPTS_EXCEEDED", async () => {
  // Attempt 1 (fails: requires 3 items, worker provides 2)
  const createRes = await invokeRoute("POST", "/v1/verify", {
    task: "Find 3 lending protocols on Stellar",
    worker: { id: "worker-escalation-test", output: "1. Blend\n2. Aquarius" },
    options: { maxAttempts: 3 },
  });
  assert.equal(createRes.status, 201);
  const verificationId = createRes.json.id as string;
  assert.equal(createRes.json.attempt, 1);
  assert.equal(createRes.json.maxAttempts, 3);
  assert.equal(createRes.json.record.status, "FAILED");
  assert.equal(createRes.json.record.locked, false);

  // Attempt 2 (still fails)
  const retry2 = await invokeRoute("POST", `/v1/verify/${verificationId}/resubmit`, {
    correctedWorkerOutput: "1. Blend\n2. Aquarius",
  });
  assert.equal(retry2.status, 200);
  assert.equal(retry2.json.attempt, 2);
  assert.equal(retry2.json.status, "FAILED");
  assert.equal(retry2.json.locked, false);

  // Attempt 3 (hits maxAttempts=3 -> transitions to locked ESCALATED state)
  const retry3 = await invokeRoute("POST", `/v1/verify/${verificationId}/resubmit`, {
    correctedWorkerOutput: "1. Blend\n2. Aquarius",
  });
  assert.equal(retry3.status, 200);
  assert.equal(retry3.json.attempt, 3);
  assert.equal(retry3.json.status, "ESCALATED");
  assert.equal(retry3.json.escalated, true);
  assert.equal(retry3.json.locked, true);
  assert.ok(retry3.json.escalatedAt);
  assert.equal(retry3.json.remediation.retryable, false);

  // Attempt 4 (past maxAttempts -> HTTP 409 with structured MAX_ATTEMPTS_EXCEEDED + escalation metadata)
  const retry4 = await invokeRoute("POST", `/v1/verify/${verificationId}/resubmit`, {
    correctedWorkerOutput: "1. Blend\n2. Aquarius\n3. Soroswap",
  });
  assert.equal(retry4.status, 409);
  assert.equal(retry4.json.error, "MAX_ATTEMPTS_EXCEEDED");
  assert.equal(retry4.json.code, "MAX_ATTEMPTS_EXCEEDED");
  assert.equal(retry4.json.status, "ESCALATED");
  assert.equal(retry4.json.escalation.currentAttempt, 3);
  assert.equal(retry4.json.escalation.maxAttempts, 3);
  assert.equal(retry4.json.escalation.locked, true);
  assert.ok(retry4.json.escalation.escalatedAt);
});
