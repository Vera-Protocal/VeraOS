import test from "node:test";
import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { handleApiRequest } from "../api/routes.js";
import { defaultRateLimiter, SlidingWindowRateLimiter } from "../api/rateLimit.js";

async function invokeApi(
  method: string,
  url: string,
  headers: Record<string, string> = {},
  body?: unknown
): Promise<{ status: number; headers: Record<string, string>; json: any }> {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = method;
  req.url = url;
  req.headers = { host: "localhost", "content-type": "application/json", ...headers };
  if (body !== undefined) {
    (req as IncomingMessage & { body?: unknown }).body = body;
  }

  let statusCode = 200;
  const capturedHeaders: Record<string, string> = {};
  let responseBody = "";

  const res = new ServerResponse(req);
  res.setHeader = ((name: string, value: string | number | readonly string[]) => {
    capturedHeaders[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
    return res;
  }) as typeof res.setHeader;
  res.writeHead = ((code: number, hdrs?: Record<string, unknown>) => {
    statusCode = code;
    if (hdrs) {
      for (const [k, v] of Object.entries(hdrs)) {
        if (v !== undefined) {
          capturedHeaders[k.toLowerCase()] = String(v);
        }
      }
    }
    return res;
  }) as typeof res.writeHead;
  res.end = ((chunk?: unknown) => {
    if (chunk) responseBody += String(chunk);
    return res;
  }) as typeof res.end;

  await handleApiRequest(req, res);
  socket.destroy();
  return {
    status: statusCode,
    headers: capturedHeaders,
    json: responseBody ? JSON.parse(responseBody) : {},
  };
}

test("RateLimit Integration: POST /v1/verify returns 429 with Retry-After and X-RateLimit-* headers when exceeded", async () => {
  defaultRateLimiter.reset();
  defaultRateLimiter.configure({
    verifyWrite: { name: "verify_write", limit: 2, windowMs: 60_000 },
    auth: { name: "auth", limit: 2, windowMs: 60_000 },
    general: { name: "general", limit: 100, windowMs: 60_000 },
  });

  try {
    const payload = {
      task: "List 2 items",
      worker: { output: "1. Alpha\n2. Beta" },
    };

    const r1 = await invokeApi("POST", "/v1/verify", { "x-forwarded-for": "203.0.113.10" }, payload);
    assert.equal(r1.status, 201);
    assert.equal(r1.headers["x-ratelimit-limit"], "2");
    assert.equal(r1.headers["x-ratelimit-remaining"], "1");

    const r2 = await invokeApi("POST", "/v1/verify", { "x-forwarded-for": "203.0.113.10" }, payload);
    assert.equal(r2.status, 201);
    assert.equal(r2.headers["x-ratelimit-remaining"], "0");

    // 3rd request from same IP -> 429 Too Many Requests
    const r3 = await invokeApi("POST", "/v1/verify", { "x-forwarded-for": "203.0.113.10" }, payload);
    assert.equal(r3.status, 429);
    assert.equal(r3.json.error, "TOO_MANY_REQUESTS");
    assert.equal(r3.headers["x-ratelimit-limit"], "2");
    assert.equal(r3.headers["x-ratelimit-remaining"], "0");
    assert.ok(Number(r3.headers["retry-after"]) >= 1);
    assert.ok(Number(r3.headers["x-ratelimit-reset"]) > 0);

    // Different API key is isolated into its own bucket and succeeds
    const rOtherKey = await invokeApi(
      "POST",
      "/v1/verify",
      { "x-forwarded-for": "203.0.113.10", "x-api-key": "vera_live_isolated_key" },
      payload
    );
    assert.equal(rOtherKey.status, 201);
  } finally {
    defaultRateLimiter.reset();
    defaultRateLimiter.configure({
      auth: { name: "auth", limit: 20, windowMs: 60_000 },
      verifyWrite: { name: "verify_write", limit: 30, windowMs: 60_000 },
      general: { name: "general", limit: 120, windowMs: 60_000 },
    });
  }
});

test("RateLimit Integration: stricter auth bucket throttles /api/auth/login independently", async () => {
  defaultRateLimiter.reset();
  defaultRateLimiter.configure({
    auth: { name: "auth", limit: 1, windowMs: 60_000 },
  });

  try {
    const first = await invokeApi(
      "POST",
      "/api/auth/login",
      { "x-forwarded-for": "198.51.100.7" },
      { email: "nobody@example.com", password: "wrong" }
    );
    assert.equal(first.status, 401);
    assert.equal(first.headers["x-ratelimit-limit"], "1");
    assert.equal(first.headers["x-ratelimit-remaining"], "0");

    const second = await invokeApi(
      "POST",
      "/api/auth/login",
      { "x-forwarded-for": "198.51.100.7" },
      { email: "nobody@example.com", password: "wrong" }
    );
    assert.equal(second.status, 429);
    assert.equal(second.json.error, "TOO_MANY_REQUESTS");
    assert.ok(Number(second.headers["retry-after"]) >= 1);
  } finally {
    defaultRateLimiter.reset();
    defaultRateLimiter.configure({
      auth: { name: "auth", limit: 20, windowMs: 60_000 },
      verifyWrite: { name: "verify_write", limit: 30, windowMs: 60_000 },
      general: { name: "general", limit: 120, windowMs: 60_000 },
    });
  }
});

test("SlidingWindowRateLimiter: window expiration restores quota after windowMs", () => {
  let fakeNow = 1_000_000;
  const limiter = new SlidingWindowRateLimiter({
    verifyWrite: { name: "verify_write", limit: 1, windowMs: 10_000 },
    now: () => fakeNow,
  });

  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = "POST";
  req.headers = { "x-api-key": "key_window_test" };

  const d1 = limiter.check(req, "/v1/verify");
  assert.equal(d1.allowed, true);

  const d2 = limiter.check(req, "/v1/verify");
  assert.equal(d2.allowed, false);
  assert.equal(d2.retryAfterSeconds, 10);

  fakeNow += 10_001;
  const d3 = limiter.check(req, "/v1/verify");
  assert.equal(d3.allowed, true);
  socket.destroy();
});
