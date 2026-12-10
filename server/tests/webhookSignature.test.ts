import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleApiRequest } from "../api/routes.js";
import {
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TIMESTAMP_HEADER,
  computeWebhookSignature,
  verifyWebhookSignature,
} from "../api/webhookSignature.js";

const TEST_SECRET = "whsec_veraos_test_secret_9f8e7d6c";
const SAMPLE_PAYLOAD = JSON.stringify({
  verificationId: "V-1042",
  status: "VERIFIED",
  attempt: 1,
});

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
  let statusCode = 200;

  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(val: number) {
      statusCode = val;
    },
    writeHead(code: number) {
      statusCode = code;
      return this;
    },
    setHeader() {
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

test("Webhook HMAC: accepts valid signature within replay window", () => {
  const now = 1_760_000_000;
  const sig = computeWebhookSignature(SAMPLE_PAYLOAD, now - 15, TEST_SECRET);

  const result = verifyWebhookSignature({
    payload: SAMPLE_PAYLOAD,
    headers: {
      [WEBHOOK_SIGNATURE_HEADER]: sig,
      [WEBHOOK_TIMESTAMP_HEADER]: String(now - 15),
    },
    secret: TEST_SECRET,
    nowSeconds: now,
  });

  assert.equal(result.valid, true);
  assert.equal(result.reason, undefined);
});

test("Webhook HMAC: rejects tampered payload and wrong secret", () => {
  const now = 1_760_000_000;
  const sig = computeWebhookSignature(SAMPLE_PAYLOAD, now, TEST_SECRET);

  const tampered = verifyWebhookSignature({
    payload: SAMPLE_PAYLOAD.replace("VERIFIED", "FAILED"),
    headers: {
      [WEBHOOK_SIGNATURE_HEADER]: sig,
      [WEBHOOK_TIMESTAMP_HEADER]: String(now),
    },
    secret: TEST_SECRET,
    nowSeconds: now,
  });
  assert.equal(tampered.valid, false);
  assert.equal(tampered.reason, "signature_mismatch");

  const wrongSecret = verifyWebhookSignature({
    payload: SAMPLE_PAYLOAD,
    headers: {
      [WEBHOOK_SIGNATURE_HEADER]: sig,
      [WEBHOOK_TIMESTAMP_HEADER]: String(now),
    },
    secret: "whsec_wrong_secret",
    nowSeconds: now,
  });
  assert.equal(wrongSecret.valid, false);
  assert.equal(wrongSecret.reason, "signature_mismatch");
});

test("Webhook HMAC: rejects stale replay timestamps and future-skewed timestamps", () => {
  const now = 1_760_000_000;
  const staleTs = now - 600; // 10 minutes old (> 300s default)
  const staleSig = computeWebhookSignature(SAMPLE_PAYLOAD, staleTs, TEST_SECRET);

  const staleResult = verifyWebhookSignature({
    payload: SAMPLE_PAYLOAD,
    headers: {
      [WEBHOOK_SIGNATURE_HEADER]: staleSig,
      [WEBHOOK_TIMESTAMP_HEADER]: String(staleTs),
    },
    secret: TEST_SECRET,
    nowSeconds: now,
  });
  assert.equal(staleResult.valid, false);
  assert.equal(staleResult.reason, "stale_timestamp");

  const futureTs = now + 600;
  const futureSig = computeWebhookSignature(SAMPLE_PAYLOAD, futureTs, TEST_SECRET);
  const futureResult = verifyWebhookSignature({
    payload: SAMPLE_PAYLOAD,
    headers: {
      [WEBHOOK_SIGNATURE_HEADER]: futureSig,
      [WEBHOOK_TIMESTAMP_HEADER]: String(futureTs),
    },
    secret: TEST_SECRET,
    nowSeconds: now,
  });
  assert.equal(futureResult.valid, false);
  assert.equal(futureResult.reason, "future_timestamp");
});

test("Webhook HMAC: rejects missing headers, invalid timestamp, and malformed signatures", () => {
  const now = 1_760_000_000;

  const missingSig = verifyWebhookSignature({
    payload: SAMPLE_PAYLOAD,
    headers: { [WEBHOOK_TIMESTAMP_HEADER]: String(now) },
    secret: TEST_SECRET,
    nowSeconds: now,
  });
  assert.equal(missingSig.valid, false);
  assert.equal(missingSig.reason, "missing_signature");

  const missingTs = verifyWebhookSignature({
    payload: SAMPLE_PAYLOAD,
    headers: { [WEBHOOK_SIGNATURE_HEADER]: "v1=" + "a".repeat(64) },
    secret: TEST_SECRET,
    nowSeconds: now,
  });
  assert.equal(missingTs.valid, false);
  assert.equal(missingTs.reason, "missing_timestamp");

  const badTs = verifyWebhookSignature({
    payload: SAMPLE_PAYLOAD,
    headers: {
      [WEBHOOK_SIGNATURE_HEADER]: "v1=" + "a".repeat(64),
      [WEBHOOK_TIMESTAMP_HEADER]: "not-a-timestamp",
    },
    secret: TEST_SECRET,
    nowSeconds: now,
  });
  assert.equal(badTs.valid, false);
  assert.equal(badTs.reason, "invalid_timestamp");

  const malformedSig = verifyWebhookSignature({
    payload: SAMPLE_PAYLOAD,
    headers: {
      [WEBHOOK_SIGNATURE_HEADER]: "sha256=short",
      [WEBHOOK_TIMESTAMP_HEADER]: String(now),
    },
    secret: TEST_SECRET,
    nowSeconds: now,
  });
  assert.equal(malformedSig.valid, false);
  assert.equal(malformedSig.reason, "malformed_signature");
});

test("Telegram Webhook Route: rejects missing secret token header when secret is configured", async () => {
  const prev = process.env.TELEGRAM_WEBHOOK_SECRET;
  try {
    process.env.TELEGRAM_WEBHOOK_SECRET = "strict_webhook_token_v1";
    const missingHeader = createMockReqRes({
      method: "POST",
      url: "/v1/telegram/webhook",
      headers: {},
      body: { update_id: 991001 },
    });

    const handled = await handleApiRequest(missingHeader.req, missingHeader.res);
    assert.equal(handled, true);
    assert.equal(missingHeader.res.statusCode, 403);
    assert.equal(missingHeader.res.bodyJson.error, "Forbidden");
  } finally {
    process.env.TELEGRAM_WEBHOOK_SECRET = prev;
  }
});
