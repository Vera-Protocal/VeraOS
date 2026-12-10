import type { VerificationRecord } from "../types/domain.js";

const STELLAR_SECRET_SEED_RE = /\bS[A-Z2-7]{55}\b/g;
const BEARER_TOKEN_RE = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi;
const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const LABELED_PRIVATE_HEX_KEY_RE =
  /(\b(?:private[_-]?key|priv[_-]?key|secret[_-]?key|signing[_-]?key)\s*[:=]\s*["']?)(?:0x)?[0-9a-fA-F]{64}\b/gi;
const COMMON_API_KEY_RE =
  /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|ghp_[A-Za-z0-9]{36}|whsec_[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g;

export function redactSecrets(input: string): string {
  if (!input) return input;
  return input
    .replace(PEM_PRIVATE_KEY_RE, "[REDACTED_PRIVATE_KEY]")
    .replace(STELLAR_SECRET_SEED_RE, "[REDACTED_STELLAR_SECRET]")
    .replace(BEARER_TOKEN_RE, "Bearer [REDACTED]")
    .replace(LABELED_PRIVATE_HEX_KEY_RE, "$1[REDACTED_PRIVATE_KEY]")
    .replace(COMMON_API_KEY_RE, "[REDACTED_API_KEY]");
}

export function redactVerificationRecord(record: VerificationRecord): VerificationRecord {
  const cloned: VerificationRecord = JSON.parse(JSON.stringify(record));

  if (cloned.worker && typeof cloned.worker.output === "string") {
    cloned.worker.output = redactSecrets(cloned.worker.output);
  }

  if (Array.isArray(cloned.claims)) {
    for (const claim of cloned.claims) {
      if (typeof claim.statement === "string") {
        claim.statement = redactSecrets(claim.statement);
      }
    }
  }

  if (Array.isArray(cloned.attempts)) {
    for (const attempt of cloned.attempts) {
      if (typeof attempt.rawTraceJson === "string") {
        attempt.rawTraceJson = redactSecrets(attempt.rawTraceJson);
      }
      if (Array.isArray(attempt.workerClaims)) {
        for (const claim of attempt.workerClaims) {
          if (typeof claim.statement === "string") {
            claim.statement = redactSecrets(claim.statement);
          }
        }
      }
    }
  }

  return cloned;
}
