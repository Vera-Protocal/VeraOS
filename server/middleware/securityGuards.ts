import type { IncomingMessage, ServerResponse } from "node:http";

export const DEFAULT_MAX_BODY_BYTES = 256 * 1024; // 256 KB
export const DEFAULT_RATE_LIMIT_MAX = 60; // 60 requests per minute
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;

export class PayloadTooLargeError extends Error {
  readonly statusCode = 413;
  readonly maxBytes: number;
  readonly receivedBytes: number;

  constructor(receivedBytes: number, maxBytes = DEFAULT_MAX_BODY_BYTES) {
    super(`Payload exceeds maximum allowed size of ${maxBytes} bytes (received ${receivedBytes} bytes).`);
    this.name = "PayloadTooLargeError";
    this.maxBytes = maxBytes;
    this.receivedBytes = receivedBytes;
  }
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
}

export class SlidingWindowRateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly hits = new Map<string, number[]>();

  constructor(
    maxRequests = parseInt(process.env.VERA_RATE_LIMIT_MAX || String(DEFAULT_RATE_LIMIT_MAX), 10),
    windowMs = parseInt(process.env.VERA_RATE_LIMIT_WINDOW_MS || String(DEFAULT_RATE_LIMIT_WINDOW_MS), 10)
  ) {
    this.maxRequests = Number.isFinite(maxRequests) && maxRequests > 0 ? maxRequests : DEFAULT_RATE_LIMIT_MAX;
    this.windowMs = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : DEFAULT_RATE_LIMIT_WINDOW_MS;
  }

  check(clientKey: string, now = Date.now()): RateLimitResult {
    const windowStart = now - this.windowMs;
    const existing = this.hits.get(clientKey) || [];
    const recent = existing.filter((ts) => ts > windowStart);

    if (recent.length >= this.maxRequests) {
      this.hits.set(clientKey, recent);
      const oldestInWindow = recent[0] ?? now;
      const resetAt = oldestInWindow + this.windowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
      return {
        allowed: false,
        limit: this.maxRequests,
        remaining: 0,
        resetAt,
        retryAfterSeconds,
      };
    }

    recent.push(now);
    this.hits.set(clientKey, recent);
    const resetAt = (recent[0] ?? now) + this.windowMs;
    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - recent.length),
      resetAt,
      retryAfterSeconds: 0,
    };
  }

  reset(): void {
    this.hits.clear();
  }
}

export function extractClientKey(req: IncomingMessage): string {
  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth.trim().toLowerCase().startsWith("bearer ")) {
    const token = auth.trim().slice(7).trim();
    if (token) {
      return `bearer:${token}`;
    }
  }

  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return `ip:${forwarded.split(",")[0].trim()}`;
  }

  const realIp = req.headers["x-real-ip"];
  if (typeof realIp === "string" && realIp.trim()) {
    return `ip:${realIp.trim()}`;
  }

  const remoteAddr = req.socket?.remoteAddress;
  if (remoteAddr) {
    return `ip:${remoteAddr}`;
  }

  return "ip:unknown";
}

export function getRateLimitHeaders(result: RateLimitResult): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(result.limit),
    "X-RateLimit-Remaining": String(result.remaining),
    "X-RateLimit-Reset": String(Math.ceil(result.resetAt / 1000)),
  };
  if (!result.allowed) {
    headers["Retry-After"] = String(result.retryAfterSeconds);
  }
  return headers;
}

export function enforcePayloadSize(byteLength: number, maxBytes = DEFAULT_MAX_BODY_BYTES): void {
  if (byteLength > maxBytes) {
    throw new PayloadTooLargeError(byteLength, maxBytes);
  }
}

export function applyVerifyRateLimit(
  req: IncomingMessage,
  res: ServerResponse,
  limiter: SlidingWindowRateLimiter = verifyRateLimiter
): RateLimitResult {
  const clientKey = extractClientKey(req);
  const result = limiter.check(clientKey);
  const headers = getRateLimitHeaders(result);
  for (const [k, v] of Object.entries(headers)) {
    res.setHeader(k, v);
  }
  return result;
}

export const verifyRateLimiter = new SlidingWindowRateLimiter();
