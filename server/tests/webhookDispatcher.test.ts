import test from "node:test";
import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import {
  validateWebhookUrlSync,
  validateWebhookUrl,
  dispatchWebhookWithRetry,
} from "../api/webhookDispatcher.js";
import { handleApiRequest } from "../api/routes.js";

test("Webhook SSRF Validator: blocks loopback, private, and cloud metadata IP ranges", async () => {
  const blockedUrls = [
    "http://127.0.0.1:8080/hook",
    "http://localhost/webhook",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.5/internal",
    "http://172.16.0.10/internal",
    "http://192.168.1.1/admin",
    "http://[::1]:3000/hook",
    "http://[::ffff:127.0.0.1]/hook",
    "http://metadata.google.internal/computeMetadata/v1/",
    "file:///etc/passwd",
  ];

  for (const url of blockedUrls) {
    const res = validateWebhookUrlSync(url);
    assert.equal(res.valid, false, `Expected ${url} to be blocked`);
  }

  // DNS rebinding / private DNS resolution check
  const dnsBlocked = await validateWebhookUrl("https://hooks.evil-internal.example/cb", async () => [
    { address: "169.254.169.254", family: 4 },
  ]);
  assert.equal(dnsBlocked.valid, false);
  assert.ok(dnsBlocked.reason?.includes("SSRF blocked"));

  // Valid public HTTPS webhook passes
  const allowed = await validateWebhookUrl("https://hooks.example.com/veraos", async () => [
    { address: "93.184.216.34", family: 4 },
  ]);
  assert.equal(allowed.valid, true);
});

test("Webhook Dispatcher: retries transient 5xx responses up to 3 attempts with exponential backoff", async () => {
  let callCount = 0;
  const delays: number[] = [];

  const mockFetch: typeof fetch = async () => {
    callCount++;
    if (callCount === 1) return new Response("Bad Gateway", { status: 502 });
    if (callCount === 2) return new Response("Service Unavailable", { status: 503 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const result = await dispatchWebhookWithRetry(
    "https://hooks.example.com/veraos",
    { verificationId: "V-1001" },
    {
      maxAttempts: 3,
      baseDelayMs: 100,
      fetchImpl: mockFetch,
      sleepImpl: async (ms) => {
        delays.push(ms);
      },
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    }
  );

  assert.equal(result.ok, true);
  assert.equal(result.attempts, 3);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(delays, [100, 200]);
});

test("Webhook Dispatcher: stops after 3 failed 5xx attempts and does not retry 400 client errors", async () => {
  let serverErrCalls = 0;
  const failRes = await dispatchWebhookWithRetry(
    "https://hooks.example.com/down",
    { test: true },
    {
      maxAttempts: 3,
      baseDelayMs: 50,
      fetchImpl: async () => {
        serverErrCalls++;
        return new Response("Internal Server Error", { status: 500 });
      },
      sleepImpl: async () => {},
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    }
  );
  assert.equal(failRes.ok, false);
  assert.equal(failRes.attempts, 3);
  assert.equal(serverErrCalls, 3);

  let clientErrCalls = 0;
  const clientRes = await dispatchWebhookWithRetry(
    "https://hooks.example.com/bad",
    { test: true },
    {
      maxAttempts: 3,
      baseDelayMs: 50,
      fetchImpl: async () => {
        clientErrCalls++;
        return new Response("Bad Request", { status: 400 });
      },
      sleepImpl: async () => {},
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    }
  );
  assert.equal(clientRes.ok, false);
  assert.equal(clientRes.attempts, 1);
  assert.equal(clientErrCalls, 1);
});

test("POST /v1/verify rejects SSRF private webhookUrl synchronously with 400 WEBHOOK_SSRF_BLOCKED", async () => {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = "POST";
  req.url = "/v1/verify";
  req.headers = { host: "localhost", "content-type": "application/json" };
  (req as IncomingMessage & { body?: unknown }).body = {
    task: "List 2 items",
    worker: { output: "1. Alpha\n2. Beta" },
    options: { webhookUrl: "http://169.254.169.254/latest/meta-data/" },
  };

  let statusCode = 200;
  let body = "";
  const res = new ServerResponse(req);
  res.writeHead = ((code: number) => {
    statusCode = code;
    return res;
  }) as typeof res.writeHead;
  res.end = ((chunk?: unknown) => {
    if (chunk) body += String(chunk);
    return res;
  }) as typeof res.end;

  await handleApiRequest(req, res);
  socket.destroy();

  assert.equal(statusCode, 400);
  const parsed = JSON.parse(body);
  assert.equal(parsed.error, "WEBHOOK_SSRF_BLOCKED");
});
