import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  DEFAULT_MAX_BODY_BYTES,
  PayloadTooLargeError,
  RequestTimeoutError,
  handleApiRequest,
  parseJsonBody,
} from "../api/routes.js";

function createMockRequest(options: {
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  body?: unknown;
}): IncomingMessage & EventEmitter {
  const req = new EventEmitter() as IncomingMessage & EventEmitter & { body?: unknown };
  req.method = options.method || "POST";
  req.url = options.url || "/v1/verify";
  req.headers = { host: "localhost:5173", ...(options.headers || {}) };
  if (options.body !== undefined) {
    req.body = options.body;
  }
  return req;
}

function createMockResponse() {
  let statusCode = 200;
  let headers: Record<string, string> = {};
  let rawBody = "";

  const res = {
    writeHead(code: number, hdrs?: Record<string, string>) {
      statusCode = code;
      if (hdrs) headers = hdrs;
      return this;
    },
    end(chunk?: string) {
      if (chunk) rawBody += chunk;
      return this;
    },
  } as unknown as ServerResponse;

  return {
    res,
    getStatus: () => statusCode,
    getHeaders: () => headers,
    getJson: () => (rawBody ? JSON.parse(rawBody) : null),
  };
}

test("parseJsonBody accepts valid JSON payload within 1MB limit", async () => {
  const req = createMockRequest({});
  const promise = parseJsonBody<{ task: string }>(req);
  req.emit("data", Buffer.from(JSON.stringify({ task: "send 5 USDC" }), "utf-8"));
  req.emit("end");

  const parsed = await promise;
  assert.equal(parsed.task, "send 5 USDC");
});

test("parseJsonBody aborts with PayloadTooLargeError when streamed body exceeds limit", async () => {
  const req = createMockRequest({});
  const promise = parseJsonBody(req, { maxBytes: 64 });

  req.emit("data", Buffer.alloc(40, "a"));
  req.emit("data", Buffer.alloc(40, "b"));

  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof PayloadTooLargeError);
    assert.equal(err.statusCode, 413);
    assert.equal(err.maxBytes, 64);
    assert.equal(err.receivedBytes, 80);
    return true;
  });
});

test("parseJsonBody rejects immediately when Content-Length exceeds 1MB", async () => {
  const req = createMockRequest({
    headers: { "content-length": String(DEFAULT_MAX_BODY_BYTES + 1) },
  });

  await assert.rejects(parseJsonBody(req), (err: unknown) => {
    assert.ok(err instanceof PayloadTooLargeError);
    assert.equal(err.statusCode, 413);
    return true;
  });
});

test("parseJsonBody rejects with RequestTimeoutError when request stream stalls", async () => {
  const req = createMockRequest({});
  const promise = parseJsonBody(req, { timeoutMs: 25 });
  req.emit("data", Buffer.from('{"partial":', "utf-8"));

  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof RequestTimeoutError);
    assert.equal(err.statusCode, 408);
    assert.equal(err.timeoutMs, 25);
    return true;
  });
});

test("handleApiRequest returns 413 Payload Too Large for >1MB POST /v1/verify body", async () => {
  const oversized = JSON.stringify({
    task: "Verify payment",
    worker: { output: "x".repeat(DEFAULT_MAX_BODY_BYTES + 1024) },
  });
  const req = createMockRequest({
    method: "POST",
    url: "/v1/verify",
    body: oversized,
  });
  const mockRes = createMockResponse();

  const handled = await handleApiRequest(req, mockRes.res);
  assert.equal(handled, true);
  assert.equal(mockRes.getStatus(), 413);
  const json = mockRes.getJson();
  assert.equal(json.error, "Payload Too Large");
  assert.equal(json.maxBytes, DEFAULT_MAX_BODY_BYTES);
});
