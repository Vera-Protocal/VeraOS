import { createHash } from "node:crypto";
import type { Evidence, Requirement, VerificationCheck, Verdict, VerdictStatus } from "../types/domain.js";

export interface AttestationPayloadInput {
  taskPrompt: string;
  invariants: Requirement[];
  evidence: Evidence[];
  verdict: Omit<Verdict, "attestationHash"> | Verdict;
  timestamp: string;
}

/**
 * Produces deterministic canonical JSON with recursively sorted object keys
 * so equivalent structures always serialize to identical byte sequences.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalizeJson(item))).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  const entries = keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(obj[k])}`);
  return `{${entries.join(",")}}`;
}

/**
 * Computes a deterministic SHA-256 attestation certificate hash binding
 * (taskPrompt, invariants, evidence, verdict, timestamp).
 */
export function computeAttestationHash(input: AttestationPayloadInput): string {
  const { attestationHash: _ignored, ...verdictWithoutHash } = input.verdict as Verdict;
  void _ignored;
  const canonicalPayload = canonicalizeJson({
    version: "1.0.0",
    taskPrompt: input.taskPrompt,
    invariants: input.invariants,
    evidence: input.evidence,
    verdict: verdictWithoutHash,
    timestamp: input.timestamp,
  });
  return createHash("sha256").update(canonicalPayload, "utf-8").digest("hex");
}



export class VerdictEngine {
  synthesizeVerdict(checks: VerificationCheck[]): Verdict {
    const passed = checks.filter((c) => c.status === "passed").length;
    const failed = checks.filter((c) => c.status === "failed").length;
    const unverifiable = checks.filter((c) => c.status === "unverifiable").length;
    const total = checks.length;

    let status: VerdictStatus = "UNVERIFIABLE";
    const failureReasons: string[] = [];

    for (const check of checks) {
      if (check.status === "failed") {
        failureReasons.push(`[FAILED] Requirement ${check.requirementId}: ${check.explanation}`);
      } else if (check.status === "unverifiable") {
        failureReasons.push(`[UNVERIFIED] Requirement ${check.requirementId}: ${check.explanation}`);
      }
    }

    if (failed > 0) {
      status = "FAILED";
    } else if (unverifiable > 0 && passed > 0) {
      status = "PARTIAL";
    } else if (unverifiable > 0 && passed === 0) {
      status = "UNVERIFIABLE";
    } else if (passed === total && total > 0) {
      status = "VERIFIED";
    }

    // Generate deterministic summary
    let summary = "";
    if (status === "VERIFIED") {
      summary = `ALL INVARIANTS SATISFIED — ${passed}/${total} requirements verified deterministically.`;
    } else if (status === "FAILED") {
      summary = `VERIFICATION REJECTED — ${failed} of ${total} requirements breached declared invariants.`;
    } else if (status === "PARTIAL") {
      summary = `PARTIAL / UNVERIFIABLE — ${passed} structural requirements satisfied; ${unverifiable} requirements require independent evidence (external providers not connected in P0).`;
    } else {
      summary = `UNVERIFIABLE — Independent verification sources are not yet connected in P0.`;
    }

    return {
      status,
      passed,
      failed,
      unverifiable,
      total,
      summary,
      failureReasons,
    };
  }

  computeAttestationHash(input: AttestationPayloadInput): string {
    return computeAttestationHash(input);
  }
}

export const verdictEngine = new VerdictEngine();
