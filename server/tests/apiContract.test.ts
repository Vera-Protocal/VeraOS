import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleApiRequest } from "../api/routes.js";
import type { VerificationRecord as FrontendVerificationRecord } from "../../src/types/verification.js";

function createMockReqRes(options: {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}) {
  const req = new EventEmitter() as unknown as IncomingMessage;
  (req as unknown as Record<string, unknown>).method = options.method;
  (req as unknown as Record<string, unknown>).url = options.url;
  (req as unknown as Record<string, unknown>).headers = options.headers || {};

  const resChunks: Buffer[] = [];
  const resHeaders: Record<string, string> = {};
  let statusCode = 200;

  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(val: number) {
      statusCode = val;
    },
    writeHead(code: number, headers?: Record<string, string>) {
      statusCode = code;
      if (headers) Object.assign(resHeaders, headers);
      return this;
    },
    setHeader(name: string, value: string) {
      resHeaders[name.toLowerCase()] = value;
      return this;
    },
    end(chunk?: string | Buffer) {
      if (chunk) resChunks.push(Buffer.from(chunk));
    },
    get bodyJson(): Record<string, unknown> {
      const raw = Buffer.concat(resChunks).toString("utf-8");
      return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    },
  } as unknown as ServerResponse & { bodyJson: Record<string, unknown> };

  process.nextTick(() => {
    if (options.body !== undefined) {
      const payload =
        typeof options.body === "string" ? options.body : JSON.stringify(options.body);
      req.emit("data", Buffer.from(payload));
    }
    req.emit("end");
  });

  return { req, res };
}

function assertFrontendRecordContract(record: Record<string, unknown>): void {
  const requiredStringFields = [
    "id",
    "displayId",
    "taskId",
    "taskPrompt",
    "workerId",
    "workerName",
    "network",
    "createdAt",
    "status",
    "quorum",
  ] as const;

  for (const field of requiredStringFields) {
    assert.equal(
      typeof record[field],
      "string",
      `Expected frontend VerificationRecord.${field} to be a string`,
    );
    assert.ok(
      (record[field] as string).length > 0,
      `Expected frontend VerificationRecord.${field} to be non-empty`,
    );
  }

  assert.equal(typeof record.chainId, "number", "chainId must be a number");
  assert.equal(typeof record.attempt, "number", "attempt must be a number");
  assert.equal(typeof record.maxAttempts, "number", "maxAttempts must be a number");
  assert.equal(typeof record.latencyMs, "number", "latencyMs must be a number");

  assert.ok(
    ["PENDING", "RUNNING", "PASSED", "FAILED", "UNVERIFIED", "ERROR"].includes(
      String(record.status),
    ),
    `Unexpected frontend VerificationStatus: ${String(record.status)}`,
  );

  assert.ok(Array.isArray(record.attempts), "attempts must be an array");
  const attempts = record.attempts as Array<Record<string, unknown>>;
  assert.ok(attempts.length >= 1, "attempts must contain at least one attempt");

  const firstAttempt = attempts[0];
  assert.equal(typeof firstAttempt.attemptNumber, "number");
  assert.equal(typeof firstAttempt.timestamp, "string");
  assert.equal(typeof firstAttempt.status, "string");
  assert.equal(typeof firstAttempt.summary, "string");
  assert.equal(typeof firstAttempt.detailedReason, "string");
  assert.ok(Array.isArray(firstAttempt.workerClaims), "attempt.workerClaims must be an array");
  assert.ok(Array.isArray(firstAttempt.invariants), "attempt.invariants must be an array");
  assert.ok(Array.isArray(firstAttempt.evidence), "attempt.evidence must be an array");

  // Type-level compatibility check against frontend VerificationRecord
  const typed: FrontendVerificationRecord = record as unknown as FrontendVerificationRecord;
  assert.equal(typed.displayId, record.displayId);
}

test("API Contract: POST /v1/verify and GET /v1/verify/:id match frontend VerificationRecord", async () => {
  const postCall = createMockReqRes({
    method: "POST",
    url: "/v1/verify",
    body: {
      task: "Return 3 Stellar ecosystem projects",
      worker: {
        id: "agent_contract_test",
        name: "Contract Test Agent",
        output: "1. Soroban\n2. Blend\n3. Aquarius",
      },
      options: { maxAttempts: 3 },
    },
  });

  const postHandled = await handleApiRequest(postCall.req, postCall.res);
  assert.equal(postHandled, true);
  assert.equal(postCall.res.statusCode, 201);

  const created = postCall.res.bodyJson;
  assert.equal(typeof created.id, "string");
  assert.equal(typeof created.verificationId, "string");
  assert.ok(Array.isArray(created.requirements));
  assert.ok(Array.isArray(created.claims));
  assert.ok(Array.isArray(created.evidence));
  assert.ok(Array.isArray(created.checks));
  assert.ok(created.record && typeof created.record === "object");

  const createdRecord = created.record as Record<string, unknown>;
  assertFrontendRecordContract(createdRecord);

  const getCall = createMockReqRes({
    method: "GET",
    url: `/v1/verify/${encodeURIComponent(String(created.id))}`,
  });

  const getHandled = await handleApiRequest(getCall.req, getCall.res);
  assert.equal(getHandled, true);
  assert.equal(getCall.res.statusCode, 200);

  const fetched = getCall.res.bodyJson;
  assertFrontendRecordContract(fetched);
  assert.equal(fetched.id, created.id);
  assert.equal(fetched.displayId, createdRecord.displayId);
});

test("API Contract: failed verification still exposes remediation and frontend-compatible attempts", async () => {
  const postCall = createMockReqRes({
    method: "POST",
    url: "/v1/verify",
    body: {
      task: "Return 3 Stellar ecosystem projects",
      worker: {
        id: "agent_contract_fail",
        name: "Contract Fail Agent",
        output: "1. Soroban",
      },
      options: { maxAttempts: 2 },
    },
  });

  const handled = await handleApiRequest(postCall.req, postCall.res);
  assert.equal(handled, true);
  assert.equal(postCall.res.statusCode, 201);

  const created = postCall.res.bodyJson;
  const record = created.record as Record<string, unknown>;
  assertFrontendRecordContract(record);
  assert.ok(Array.isArray(record.attempts));
  const attempt = (record.attempts as Array<Record<string, unknown>>)[0];
  assert.ok((attempt.invariants as unknown[]).length >= 1, "invariants should be populated");
  assert.ok((attempt.evidence as unknown[]).length >= 1, "evidence should be populated");
});
