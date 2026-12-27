import { createHmac, timingSafeEqual } from "node:crypto";
import { VeraWebhookSignatureError } from "./errors.js";
import type { WebhookVerificationOptions } from "./types.js";

const HEX_64_RE = /^[0-9a-f]{64}$/i;

function toUtf8Buffer(payload: string | Buffer | Uint8Array): Buffer {
  if (Buffer.isBuffer(payload)) {
    return payload;
  }
  if (payload instanceof Uint8Array) {
    return Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
  }
  return Buffer.from(payload, "utf8");
}

function constantTimeHexEqual(expectedHex: string, candidateHex: string): boolean {
  if (!HEX_64_RE.test(expectedHex) || !HEX_64_RE.test(candidateHex)) {
    return false;
  }
  const a = Buffer.from(expectedHex.toLowerCase(), "hex");
  const b = Buffer.from(candidateHex.toLowerCase(), "hex");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * Generates an HMAC-SHA256 webhook signature header value.
 *
 * When `timestampSeconds` is provided, formats as `t=<unix>,v1=<hex>` using
 * `${timestampSeconds}.${payload}` as the signed message. Otherwise returns
 * `sha256=<hex>` over the raw payload bytes.
 */
export function signWebhookPayload(
  payload: string | Buffer | Uint8Array,
  secret: string,
  timestampSeconds?: number
): string {
  if (!secret) {
    throw new VeraWebhookSignatureError("Webhook secret must not be empty.");
  }
  const raw = toUtf8Buffer(payload);
  if (timestampSeconds !== undefined) {
    const signed = Buffer.concat([Buffer.from(`${timestampSeconds}.`, "utf8"), raw]);
    const digest = createHmac("sha256", secret).update(signed).digest("hex");
    return `t=${timestampSeconds},v1=${digest}`;
  }
  const digest = createHmac("sha256", secret).update(raw).digest("hex");
  return `sha256=${digest}`;
}

/**
 * Verifies a VeraOS webhook HMAC-SHA256 signature using constant-time comparison.
 *
 * Supports:
 * - Timestamped signatures: `t=<unix_seconds>,v1=<hex>` (with replay tolerance check)
 * - Prefixed signatures: `sha256=<hex>`
 * - Raw hex signatures: `<64-char hex>`
 */
export function verifyWebhookSignature(
  payload: string | Buffer | Uint8Array,
  signatureHeader: string,
  secret: string,
  options: WebhookVerificationOptions = {}
): boolean {
  if (!secret || !signatureHeader || typeof signatureHeader !== "string") {
    return false;
  }

  const trimmed = signatureHeader.trim();
  if (!trimmed) {
    return false;
  }

  const raw = toUtf8Buffer(payload);

  // Structured timestamped format: t=<unix>,v1=<hex>[,v1=<hex>...]
  if (trimmed.includes("t=") && trimmed.includes("v1=")) {
    const parts = trimmed.split(",").map((part) => part.trim());
    let timestampValue: number | null = null;
    const v1Signatures: string[] = [];

    for (const part of parts) {
      const eqIdx = part.indexOf("=");
      if (eqIdx === -1) continue;
      const key = part.slice(0, eqIdx).trim();
      const val = part.slice(eqIdx + 1).trim();
      if (key === "t") {
        const parsed = Number(val);
        if (!Number.isInteger(parsed) || parsed < 0) {
          return false;
        }
        timestampValue = parsed;
      } else if (key === "v1") {
        v1Signatures.push(val);
      }
    }

    if (timestampValue === null || v1Signatures.length === 0) {
      return false;
    }

    const tolerance = options.toleranceSeconds ?? 300;
    if (tolerance > 0) {
      const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
      if (Math.abs(now - timestampValue) > tolerance) {
        return false;
      }
    }

    const signed = Buffer.concat([Buffer.from(`${timestampValue}.`, "utf8"), raw]);
    const expected = createHmac("sha256", secret).update(signed).digest("hex");
    return v1Signatures.some((sig) => constantTimeHexEqual(expected, sig));
  }

  // Prefixed sha256=<hex> or raw <hex>
  const candidate = trimmed.toLowerCase().startsWith("sha256=")
    ? trimmed.slice(7).trim()
    : trimmed;

  const expected = createHmac("sha256", secret).update(raw).digest("hex");
  return constantTimeHexEqual(expected, candidate);
}

/**
 * Verifies a webhook signature and throws `VeraWebhookSignatureError` if invalid.
 */
export function assertWebhookSignature(
  payload: string | Buffer | Uint8Array,
  signatureHeader: string,
  secret: string,
  options: WebhookVerificationOptions = {}
): void {
  if (!verifyWebhookSignature(payload, signatureHeader, secret, options)) {
    throw new VeraWebhookSignatureError("Webhook signature verification failed.");
  }
}
