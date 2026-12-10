import crypto from "node:crypto";

export const WEBHOOK_SIGNATURE_HEADER = "X-VeraOS-Signature";
export const WEBHOOK_TIMESTAMP_HEADER = "X-VeraOS-Timestamp";
export const DEFAULT_REPLAY_TOLERANCE_SECONDS = 300;

export interface SignedWebhookResult {
  timestamp: string;
  signature: string;
}

export function signWebhookPayload(
  payload: string,
  secret: string,
  timestampSec: number = Math.floor(Date.now() / 1000)
): SignedWebhookResult {
  const timestamp = String(timestampSec);
  const signedMessage = `${timestamp}.${payload}`;
  const digest = crypto.createHmac("sha256", secret).update(signedMessage, "utf-8").digest("hex");
  return {
    timestamp,
    signature: `sha256=${digest}`,
  };
}

export function verifyWebhookSignature(
  payload: string,
  signatureHeader: string | undefined,
  timestampHeader: string | undefined,
  secret: string,
  toleranceSeconds: number = DEFAULT_REPLAY_TOLERANCE_SECONDS,
  nowSec: number = Math.floor(Date.now() / 1000)
): { valid: boolean; reason?: string } {
  if (!secret) {
    return { valid: false, reason: "Missing webhook signing secret" };
  }
  if (!signatureHeader || !timestampHeader) {
    return { valid: false, reason: "Missing signature or timestamp header" };
  }
  if (!/^\d+$/.test(timestampHeader)) {
    return { valid: false, reason: "Malformed timestamp header" };
  }

  const timestampSec = Number(timestampHeader);
  if (!Number.isSafeInteger(timestampSec) || Math.abs(nowSec - timestampSec) > toleranceSeconds) {
    return { valid: false, reason: "Webhook timestamp outside replay tolerance window" };
  }

  const expected = signWebhookPayload(payload, secret, timestampSec).signature;
  const expectedBuf = Buffer.from(expected, "utf-8");
  const receivedBuf = Buffer.from(signatureHeader, "utf-8");
  if (
    expectedBuf.length !== receivedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, receivedBuf)
  ) {
    return { valid: false, reason: "Invalid webhook signature" };
  }

  return { valid: true };
}

export function buildWebhookHeaders(
  payload: string,
  secret: string | undefined = process.env.VERAOS_WEBHOOK_SIGNING_SECRET,
  timestampSec?: number
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "VeraOS-Webhook-Dispatcher/0.2.0",
  };

  const trimmedSecret = secret?.trim();
  if (trimmedSecret) {
    const signed = signWebhookPayload(payload, trimmedSecret, timestampSec);
    headers[WEBHOOK_TIMESTAMP_HEADER] = signed.timestamp;
    headers[WEBHOOK_SIGNATURE_HEADER] = signed.signature;
  }

  return headers;
}

export async function dispatchWebhook(
  webhookUrl: string,
  payload: unknown,
  options: {
    secret?: string;
    fetchFn?: typeof fetch;
    timeoutMs?: number;
    timestampSec?: number;
  } = {}
): Promise<Response> {
  const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
  const headers = buildWebhookHeaders(
    serialized,
    options.secret ?? process.env.VERAOS_WEBHOOK_SIGNING_SECRET,
    options.timestampSec
  );
  const fetchFn = options.fetchFn ?? fetch;
  return fetchFn(webhookUrl, {
    method: "POST",
    headers,
    body: serialized,
    signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
  });
}
