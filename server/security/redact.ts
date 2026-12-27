import type { VerificationRecord } from "../types/domain.js";
import type { StoredVerification } from "../db/database.js";

/**
 * Deterministic secret / PII redaction sanitizer for autonomous agent outputs
 * and trace payloads before persistence.
 *
 * Designed to strip Stellar secret seeds, Bearer tokens, PEM private key blocks,
 * labeled private hex keys, and common API tokens without corrupting public
 * Stellar addresses (`G...`), contract IDs (`C...`), or 64-char transaction hashes.
 */

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

// Stellar Ed25519 secret seeds: 56-character StrKey starting with 'S' (base32 A-Z, 2-7).
const STELLAR_SECRET_SEED_RE = /\bS[A-Z2-7]{55}\b/g;

// Authorization Bearer tokens (JWTs, OAuth tokens, opaque API tokens).
const BEARER_TOKEN_RE = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi;

// Context-labeled 64-char hex private keys (handles plain key=val and JSON "key":"val", without stripping public tx hashes).
const LABELED_PRIVATE_HEX_KEY_RE =
  /(\b(?:private[_-]?key|priv[_-]?key|secret[_-]?key|signing[_-]?key|wallet[_-]?secret|evm[_-]?private[_-]?key)["']?\s*[:=]\s*["']?)(?:0x)?[0-9a-fA-F]{64}\b(["']?)/gi;

// Common high-confidence API key / token prefixes.
const API_KEY_PREFIX_RE =
  /\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g;

// Generic labeled credential assignments (preserves key name, masks secret value).
const LABELED_SECRET_VALUE_RE =
  /(\b(?:api[_-]?key|secret[_-]?token|access[_-]?token|auth[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["']?)[^\s"',;}{]{8,}(["']?)/gi;

/**
 * Redacts private keys, Stellar secret seeds (`S...`), Bearer tokens, and
 * labeled secrets from a string before storage.
 */
export function redactSecrets(input: string): string {
  if (!input) {
    return input;
  }

  return input
    .replace(PEM_PRIVATE_KEY_RE, "[REDACTED_PRIVATE_KEY]")
    .replace(STELLAR_SECRET_SEED_RE, "[REDACTED_STELLAR_SECRET]")
    .replace(BEARER_TOKEN_RE, "$1 [REDACTED_TOKEN]")
    .replace(LABELED_PRIVATE_HEX_KEY_RE, "$1[REDACTED_PRIVATE_KEY]$2")
    .replace(API_KEY_PREFIX_RE, "[REDACTED_API_KEY]")
    .replace(LABELED_SECRET_VALUE_RE, "$1[REDACTED_SECRET]$2");
}

/**
 * Returns a copy of a VerificationRecord with `worker.output` and every
 * attempt's `rawTraceJson` sanitized via `redactSecrets()`.
 */
export function sanitizeVerificationRecordForStorage(
  record: VerificationRecord
): VerificationRecord {
  const sanitizedWorker = {
    ...record.worker,
    output: redactSecrets(record.worker.output),
  };

  const sanitizedAttempts = record.attempts?.map((attempt) =>
    attempt.rawTraceJson !== undefined
      ? {
          ...attempt,
          rawTraceJson: redactSecrets(attempt.rawTraceJson),
        }
      : attempt
  );

  return {
    ...record,
    worker: sanitizedWorker,
    ...(sanitizedAttempts !== undefined ? { attempts: sanitizedAttempts } : {}),
  };
}

/**
 * Returns a copy of a StoredVerification row with `worker_output` and
 * serialized JSON fields sanitized via `redactSecrets()`.
 */
export function sanitizeStoredVerificationForStorage(
  record: StoredVerification
): StoredVerification {
  return {
    ...record,
    worker_output: redactSecrets(record.worker_output),
    verdict_json: redactSecrets(record.verdict_json),
    evidence_json: redactSecrets(record.evidence_json),
  };
}
