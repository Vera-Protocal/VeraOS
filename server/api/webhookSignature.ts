import { createHmac, timingSafeEqual } from "node:crypto";

export const WEBHOOK_SIGNATURE_HEADER = "x-vera-signature";
export const WEBHOOK_TIMESTAMP_HEADER = "x-vera-timestamp";
export const DEFAULT_REPLAY_WINDOW_SECONDS = 300; // 5 minutes

export interface WebhookVerificationResult {
  valid: boolean;
  reason?:
    | "missing_secret"
    | "missing_signature"
    | "missing_timestamp"
    | "invalid_timestamp"
    | "stale_timestamp"
    | "future_timestamp"
    | "malformed_signature"
    | "signature_mismatch";
}

export function computeWebhookSignature(
  payload: string | Buffer,
  timestampSeconds: number,
  secret: string,
): string {
  const rawPayload = typeof payload === "string" ? payload : payload.toString("utf-8");
  const signedMessage = `${timestampSeconds}.${rawPayload}`;
  const digest = createHmac("sha256", secret).update(signedMessage).digest("hex");
  return `v1=${digest}`;
}

export function verifyWebhookSignature(options: {
  payload: string | Buffer;
  headers: Record<string, string | string[] | undefined>;
  secret: string;
  nowSeconds?: number;
  toleranceSeconds?: number;
}): WebhookVerificationResult {
  const {
    payload,
    headers,
    secret,
    nowSeconds = Math.floor(Date.now() / 1000),
    toleranceSeconds = DEFAULT_REPLAY_WINDOW_SECONDS,
  } = options;

  if (!secret) {
    return { valid: false, reason: "missing_secret" };
  }

  const normalizedHeaders: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(headers)) {
    normalizedHeaders[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
  }

  const signatureHeader = normalizedHeaders[WEBHOOK_SIGNATURE_HEADER];
  if (!signatureHeader || !signatureHeader.trim()) {
    return { valid: false, reason: "missing_signature" };
  }

  const timestampHeader = normalizedHeaders[WEBHOOK_TIMESTAMP_HEADER];
  if (!timestampHeader || !timestampHeader.trim()) {
    return { valid: false, reason: "missing_timestamp" };
  }

  if (!/^\d+$/.test(timestampHeader.trim())) {
    return { valid: false, reason: "invalid_timestamp" };
  }

  const timestampSeconds = Number.parseInt(timestampHeader.trim(), 10);
  const ageSeconds = nowSeconds - timestampSeconds;
  if (ageSeconds > toleranceSeconds) {
    return { valid: false, reason: "stale_timestamp" };
  }
  if (ageSeconds < -toleranceSeconds) {
    return { valid: false, reason: "future_timestamp" };
  }

  const match = signatureHeader.trim().match(/^v1=([0-9a-f]{64})$/i);
  if (!match) {
    return { valid: false, reason: "malformed_signature" };
  }

  const expectedHeader = computeWebhookSignature(payload, timestampSeconds, secret);
  const expectedBuf = Buffer.from(expectedHeader.toLowerCase(), "utf-8");
  const providedBuf = Buffer.from(signatureHeader.trim().toLowerCase(), "utf-8");

  if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
    return { valid: false, reason: "signature_mismatch" };
  }

  return { valid: true };
}
