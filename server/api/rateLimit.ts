import type { IncomingMessage, ServerResponse } from "node:http";

export interface RateLimitPolicy {
  name: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  policy: string;
  key: string;
  limit: number;
  remaining: number;
  resetAtSeconds: number;
  retryAfterSeconds: number;
}

export interface RateLimiterConfig {
  auth?: RateLimitPolicy;
  verifyWrite?: RateLimitPolicy;
  general?: RateLimitPolicy;
  now?: () => number;
}

const DEFAULT_AUTH_POLICY: RateLimitPolicy = {
  name: "auth",
  limit: Number(process.env.RATE_LIMIT_AUTH_MAX) || 20,
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 60_000,
};

const DEFAULT_VERIFY_WRITE_POLICY: RateLimitPolicy = {
  name: "verify_write",
  limit: Number(process.env.RATE_LIMIT_VERIFY_MAX) || 30,
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 60_000,
};

const DEFAULT_GENERAL_POLICY: RateLimitPolicy = {
  name: "general",
  limit: Number(process.env.RATE_LIMIT_GENERAL_MAX) || 120,
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 60_000,
};

export function extractClientIdentifier(req: IncomingMessage): {
  type: "api_key" | "ip";
  value: string;
} {
  const apiKeyHeader = req.headers["x-api-key"];
  if (typeof apiKeyHeader === "string" && apiKeyHeader.trim()) {
    return { type: "api_key", value: apiKeyHeader.trim() };
  }

  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) {
      return { type: "api_key", value: token };
    }
  }

  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    const firstIp = xff.split(",")[0]?.trim();
    if (firstIp) {
      return { type: "ip", value: firstIp };
    }
  }

  const realIp = req.headers["x-real-ip"];
  if (typeof realIp === "string" && realIp.trim()) {
    return { type: "ip", value: realIp.trim() };
  }

  const remoteAddr = req.socket?.remoteAddress || "127.0.0.1";
  return { type: "ip", value: remoteAddr };
}

/**
 * Sliding-window log rate limiter keyed by (policy, API key or client IP).
 */
export class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();
  private authPolicy: RateLimitPolicy;
  private verifyWritePolicy: RateLimitPolicy;
  private generalPolicy: RateLimitPolicy;
  private nowFn: () => number;

  constructor(config: RateLimiterConfig = {}) {
    this.authPolicy = config.auth || { ...DEFAULT_AUTH_POLICY };
    this.verifyWritePolicy = config.verifyWrite || { ...DEFAULT_VERIFY_WRITE_POLICY };
    this.generalPolicy = config.general || { ...DEFAULT_GENERAL_POLICY };
    this.nowFn = config.now || (() => Date.now());
  }

  selectPolicy(pathname: string, method: string): RateLimitPolicy {
    const upperMethod = method.toUpperCase();
    if (
      pathname.startsWith("/v1/auth") ||
      pathname.startsWith("/api/auth") ||
      pathname.startsWith("/v1/invite") ||
      pathname.startsWith("/api/invite")
    ) {
      return this.authPolicy;
    }
    if (
      upperMethod === "POST" &&
      (pathname === "/v1/verify" ||
        pathname === "/api/verifications" ||
        /^\/v1\/verify\/[^/]+\/resubmit$/.test(pathname))
    ) {
      return this.verifyWritePolicy;
    }
    return this.generalPolicy;
  }

  check(req: IncomingMessage, pathname: string): RateLimitDecision {
    const method = req.method || "GET";
    const policy = this.selectPolicy(pathname, method);
    const ident = extractClientIdentifier(req);
    const key = `${policy.name}:${ident.type}:${ident.value}`;

    const now = this.nowFn();
    const windowStart = now - policy.windowMs;
    const existing = this.buckets.get(key) || [];
    const active = existing.filter((ts) => ts > windowStart);

    if (active.length >= policy.limit) {
      this.buckets.set(key, active);
      const oldestTs = active[0] ?? now;
      const resetAtMs = oldestTs + policy.windowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - now) / 1000));
      return {
        allowed: false,
        policy: policy.name,
        key,
        limit: policy.limit,
        remaining: 0,
        resetAtSeconds: Math.ceil(resetAtMs / 1000),
        retryAfterSeconds,
      };
    }

    active.push(now);
    this.buckets.set(key, active);

    const oldestTs = active[0] ?? now;
    const resetAtMs = oldestTs + policy.windowMs;
    return {
      allowed: true,
      policy: policy.name,
      key,
      limit: policy.limit,
      remaining: Math.max(0, policy.limit - active.length),
      resetAtSeconds: Math.ceil(resetAtMs / 1000),
      retryAfterSeconds: 0,
    };
  }

  reset(): void {
    this.buckets.clear();
  }

  configure(config: RateLimiterConfig): void {
    if (config.auth) this.authPolicy = config.auth;
    if (config.verifyWrite) this.verifyWritePolicy = config.verifyWrite;
    if (config.general) this.generalPolicy = config.general;
    if (config.now) this.nowFn = config.now;
  }
}

export const defaultRateLimiter = new SlidingWindowRateLimiter();

export function applyRateLimit(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  limiter: SlidingWindowRateLimiter = defaultRateLimiter
): RateLimitDecision {
  const decision = limiter.check(req, pathname);
  if (typeof res.setHeader === "function") {
    res.setHeader("X-RateLimit-Limit", String(decision.limit));
    res.setHeader("X-RateLimit-Remaining", String(decision.remaining));
    res.setHeader("X-RateLimit-Reset", String(decision.resetAtSeconds));
  }

  if (!decision.allowed) {
    res.writeHead(429, {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key",
      "Retry-After": String(decision.retryAfterSeconds),
      "X-RateLimit-Limit": String(decision.limit),
      "X-RateLimit-Remaining": "0",
      "X-RateLimit-Reset": String(decision.resetAtSeconds),
    });
    res.end(
      JSON.stringify({
        error: "TOO_MANY_REQUESTS",
        message: `Rate limit exceeded for '${decision.policy}' bucket. Retry after ${decision.retryAfterSeconds}s.`,
        retryAfterSeconds: decision.retryAfterSeconds,
        limit: decision.limit,
      })
    );
  }

  return decision;
}
