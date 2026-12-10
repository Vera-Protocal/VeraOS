import test from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { EventEmitter } from "node:events";
import {
  SlidingWindowRateLimiter,
  DEFAULT_MAX_BODY_BYTES,
  PayloadTooLargeError,
  enforcePayloadSize,
  verifyRateLimiter,
} from "../middleware/securityGuards.js";
import { handleApiRequest } from "../api/routes.js";

function createMockRes() {
  let statusCode = 200;
  let body = "";
  const headers: Record<string, string | number | readonly string[]> = {};
  const res = {
    setHeader(k: string, v: string | number | readonly string[]) {
      headers[k.toLowerCase()] = v;
    },
    writeHead(code: number, h?: Record<string, string>) {
      statusCode = code;
      if (h) {
        for (const [k, v] of Object.entries(h)) {
          headers[k.toLowerCase()] = v;
        }
      }
    },
    end(chunk?: string) {
      if (chunk) body += chunk;
    },
  } as unknown as ServerResponse;

  return {
    res,
    getStatus: () => statusCode,
    getBody: () => (body ? JSON.parse(body) : null),
    getHeaders: () => headers,
  };
}

test("SecurityGuards: SlidingWindowRateLimiter enforces per-client window and resets after expiry", () => {
  const limiter = new SlidingWindowRateLimiter(3, 60_000);
  const t0 = 1_700_000_000_000;

  assert.equal(limiter.check("ip:1.2.3.4", t0).allowed, true);
  assert.equal(limiter.check("ip:1.2.3.4", t0 + 100).allowed, true);
  assert.equal(limiter.check("ip:1.2.3.4", t0 + 200).allowed, true);

  const blocked = limiter.check("ip:1.2.3.4", t0 + 300);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfterSeconds >= 1);

  // Different client is unaffected
  assert.equal(limiter.check("ip:5.6.7.8", t0 + 300).allowed, true);

  // After window expires, original client is allowed again
  assert.equal(limiter.check("ip:1.2.3.4", t0 + 61_000).allowed, true);
});

test("SecurityGuards: enforcePayloadSize throws PayloadTooLargeError above 256KB", () => {
  assert.doesNotThrow(() => enforcePayloadSize(DEFAULT_MAX_BODY_BYTES));
  assert.throws(
    () => enforcePayloadSize(DEFAULT_MAX_BODY_BYTES + 1),
    (err: unknown) => err instanceof PayloadTooLargeError && err.statusCode === 413
  );
});

test("SecurityGuards: POST /v1/verify rejects oversized payload with HTTP 413", async () => {
  verifyRateLimiter.reset();
  const oversizedOutput = "A".repeat(DEFAULT_MAX_BODY_BYTES + 1024);
  const req = Object.assign(new EventEmitter(), {
    method: "POST",
    url: "/v1/verify",
    headers: { host: "localhost", "x-forwarded-for": "10.0.0.42" },
    body: { task: "Pay 5 USDC", worker: { output: oversizedOutput } },
  }) as unknown as IncomingMessage;

  const mock = createMockRes();
  const handled = await handleApiRequest(req, mock.res);
  assert.equal(handled, true);
  assert.equal(mock.getStatus(), 413);
  assert.equal(mock.getBody().error, "Payload Too Large");
});

test("SecurityGuards: /v1/verify enforces 429 Too Many Requests after 60 requests from same IP", async () => {
  verifyRateLimiter.reset();
  for (let i = 0; i < 60; i++) {
    const req = {
      method: "GET",
      url: "/v1/verify",
      headers: { host: "localhost", "x-forwarded-for": "203.0.113.9" },
    } as unknown as IncomingMessage;
    const mock = createMockRes();
    await handleApiRequest(req, mock.res);
    assert.equal(mock.getStatus(), 200);
  }

  const req61 = {
    method: "GET",
    url: "/v1/verify",
    headers: { host: "localhost", "x-forwarded-for": "203.0.113.9" },
  } as unknown as IncomingMessage;
  const mock61 = createMockRes();
  await handleApiRequest(req61, mock61.res);
  assert.equal(mock61.getStatus(), 429);
  assert.equal(mock61.getBody().error, "Too Many Requests");
  assert.ok(mock61.getHeaders()["retry-after"]);
  verifyRateLimiter.reset();
});
