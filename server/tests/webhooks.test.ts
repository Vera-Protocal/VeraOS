import test from "node:test";
import assert from "node:assert/strict";
import {
  buildWebhookHeaders,
  dispatchWebhook,
  signWebhookPayload,
  verifyWebhookSignature,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TIMESTAMP_HEADER,
} from "../api/webhooks.js";

test("signWebhookPayload produces deterministic sha256 HMAC signature that verifies cleanly", () => {
  const payload = JSON.stringify({ verificationId: "V-1001", status: "VERIFIED" });
  const secret = "whsec_veraos_test_secret_123";
  const ts = 1796890000;

  const { signature, timestamp } = signWebhookPayload(payload, secret, ts);
  assert.equal(timestamp, String(ts));
  assert.match(signature, /^sha256=[0-9a-f]{64}$/);

  const verified = verifyWebhookSignature(payload, signature, timestamp, secret, 300, ts + 10);
  assert.equal(verified.valid, true);
});

test("verifyWebhookSignature rejects tampered payload, wrong secret, and expired replay timestamps", () => {
  const payload = JSON.stringify({ verificationId: "V-1002", status: "VERIFIED" });
  const secret = "whsec_veraos_test_secret_123";
  const ts = 1796890000;
  const { signature, timestamp } = signWebhookPayload(payload, secret, ts);

  const tampered = verifyWebhookSignature(
    JSON.stringify({ verificationId: "V-1002", status: "FAILED" }),
    signature,
    timestamp,
    secret,
    300,
    ts + 5
  );
  assert.equal(tampered.valid, false);

  const wrongSecret = verifyWebhookSignature(payload, signature, timestamp, "wrong_secret", 300, ts + 5);
  assert.equal(wrongSecret.valid, false);

  const replayed = verifyWebhookSignature(payload, signature, timestamp, secret, 300, ts + 301);
  assert.equal(replayed.valid, false);
  assert.match(replayed.reason || "", /replay/i);
});

test("dispatchWebhook attaches X-VeraOS-Signature and X-VeraOS-Timestamp headers when secret is set", async () => {
  let capturedHeaders: Record<string, string> = {};
  let capturedBody = "";

  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    capturedHeaders = (init?.headers as Record<string, string>) || {};
    capturedBody = String(init?.body || "");
    return new Response("ok", { status: 200 });
  }) as typeof fetch;

  const secret = "whsec_dispatch_test_456";
  const ts = 1796890100;
  await dispatchWebhook(
    "https://example.com/webhook",
    { id: "v_run_1", status: "VERIFIED" },
    { secret, fetchFn: mockFetch, timestampSec: ts }
  );

  assert.equal(capturedHeaders[WEBHOOK_TIMESTAMP_HEADER], String(ts));
  assert.match(capturedHeaders[WEBHOOK_SIGNATURE_HEADER] || "", /^sha256=[0-9a-f]{64}$/);
  const check = verifyWebhookSignature(
    capturedBody,
    capturedHeaders[WEBHOOK_SIGNATURE_HEADER],
    capturedHeaders[WEBHOOK_TIMESTAMP_HEADER],
    secret,
    300,
    ts + 1
  );
  assert.equal(check.valid, true);
});

test("buildWebhookHeaders omits signature headers when no signing secret is configured", () => {
  const prev = process.env.VERAOS_WEBHOOK_SIGNING_SECRET;
  try {
    delete process.env.VERAOS_WEBHOOK_SIGNING_SECRET;
    const headers = buildWebhookHeaders('{"ok":true}');
    assert.equal(headers["Content-Type"], "application/json");
    assert.equal(headers[WEBHOOK_SIGNATURE_HEADER], undefined);
    assert.equal(headers[WEBHOOK_TIMESTAMP_HEADER], undefined);
  } finally {
    if (prev !== undefined) process.env.VERAOS_WEBHOOK_SIGNING_SECRET = prev;
  }
});
