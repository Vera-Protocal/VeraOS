import net from "node:net";
import dns from "node:dns/promises";

export interface WebhookValidationResult {
  valid: boolean;
  reason?: string;
}

export interface WebhookDispatchOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

export interface WebhookDispatchResult {
  ok: boolean;
  attempts: number;
  statusCode?: number;
  error?: string;
  blockedBySsrf?: boolean;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast & reserved
  return false;
}

export function isPrivateOrLinkLocalIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const ipVersion = net.isIP(ip);
  if (ipVersion === 4) {
    return isPrivateIpv4(ip);
  }
  if (ipVersion === 6) {
    if (ip === "::" || ip === "::1") return true;
    if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // fc00::/7 ULA
    if (ip.startsWith("fe8") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb")) {
      return true; // fe80::/10 link-local
    }
    if (ip.startsWith("::ffff:")) {
      const mapped = ip.slice("::ffff:".length);
      if (net.isIP(mapped) === 4) {
        return isPrivateIpv4(mapped);
      }
      // Hex form e.g. ::ffff:7f00:1 or ::ffff:a9fe:a9fe
      const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
      if (hexMatch) {
        const hi = parseInt(hexMatch[1], 16);
        const lo = parseInt(hexMatch[2], 16);
        const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        return isPrivateIpv4(ipv4);
      }
      return true;
    }
    return false;
  }
  return false;
}

export function validateWebhookUrlSync(rawUrl: string): WebhookValidationResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { valid: false, reason: "Invalid webhook URL syntax" };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      valid: false,
      reason: `Unsupported webhook protocol '${parsed.protocol}'. Only http: and https: are permitted.`,
    };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, reason: "Webhook URL must not contain embedded credentials" };
  }

  const hostname = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!hostname) {
    return { valid: false, reason: "Webhook URL hostname is missing" };
  }

  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname === "metadata.google.internal"
  ) {
    return {
      valid: false,
      reason: `SSRF blocked: hostname '${hostname}' targets a local or internal destination`,
    };
  }

  if (net.isIP(hostname) !== 0 && isPrivateOrLinkLocalIp(hostname)) {
    return {
      valid: false,
      reason: `SSRF blocked: IP address '${hostname}' is in a private, loopback, or link-local range`,
    };
  }

  return { valid: true };
}

export async function validateWebhookUrl(
  rawUrl: string,
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>
): Promise<WebhookValidationResult> {
  const syncCheck = validateWebhookUrlSync(rawUrl);
  if (!syncCheck.valid) {
    return syncCheck;
  }

  const parsed = new URL(rawUrl);
  const hostname = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");

  // If hostname is a domain name, resolve DNS and ensure no resolved address is private/link-local
  if (net.isIP(hostname) === 0) {
    const lookupFn =
      dnsLookup ||
      (async (host: string) => {
        const records = await dns.lookup(host, { all: true });
        return records;
      });
    try {
      const addresses = await lookupFn(hostname);
      for (const rec of addresses) {
        if (isPrivateOrLinkLocalIp(rec.address)) {
          return {
            valid: false,
            reason: `SSRF blocked: hostname '${hostname}' resolved to private/link-local IP '${rec.address}'`,
          };
        }
      }
    } catch {
      // DNS lookup failure will surface during fetch; do not mask transient DNS errors as SSRF
    }
  }

  return { valid: true };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function dispatchWebhookWithRetry(
  webhookUrl: string,
  payload: unknown,
  options: WebhookDispatchOptions = {}
): Promise<WebhookDispatchResult> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 250);
  const timeoutMs = Math.max(100, options.timeoutMs ?? 5000);
  const fetchImpl = options.fetchImpl || globalThis.fetch.bind(globalThis);
  const sleepImpl = options.sleepImpl || defaultSleep;

  const validation = await validateWebhookUrl(webhookUrl, options.dnsLookup);
  if (!validation.valid) {
    return {
      ok: false,
      attempts: 0,
      blockedBySsrf: true,
      error: validation.reason || "Webhook URL blocked by SSRF policy",
    };
  }

  const serializedBody = JSON.stringify(payload);
  let lastStatus: number | undefined;
  let lastError: string | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetchImpl(webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "VeraOS-Webhook-Dispatcher/0.2.0",
          "X-VeraOS-Delivery-Attempt": String(attempt),
        },
        body: serializedBody,
        signal: AbortSignal.timeout(timeoutMs),
      });

      lastStatus = response.status;
      if (response.ok) {
        return {
          ok: true,
          attempts: attempt,
          statusCode: response.status,
        };
      }

      // Do not retry non-transient 4xx client errors (except 429 Too Many Requests)
      const isTransient = response.status >= 500 || response.status === 429;
      lastError = `HTTP ${response.status}`;
      if (!isTransient || attempt === maxAttempts) {
        return {
          ok: false,
          attempts: attempt,
          statusCode: response.status,
          error: lastError,
        };
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : "Network error";
      if (attempt === maxAttempts) {
        return {
          ok: false,
          attempts: attempt,
          statusCode: lastStatus,
          error: lastError,
        };
      }
    }

    const backoffMs = baseDelayMs * Math.pow(2, attempt - 1);
    if (backoffMs > 0) {
      await sleepImpl(backoffMs);
    }
  }

  return {
    ok: false,
    attempts: maxAttempts,
    statusCode: lastStatus,
    error: lastError || "Webhook delivery failed",
  };
}
