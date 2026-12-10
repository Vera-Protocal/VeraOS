import type {
  Requirement,
  WorkerClaim,
  VerificationCheck,
  Evidence,
} from "../types/domain.js";
import type { VerificationContext } from "./evidenceProviders/provider.js";
import { deterministicProvider } from "./evidenceProviders/deterministicProvider.js";
import { workerOutputProvider } from "./evidenceProviders/workerOutputProvider.js";
import { logEvidenceProvider, type LogReconciliationResult } from "./evidenceProviders/logEvidenceProvider.js";
import {
  ConsensusProvider,
  consensusProvider as defaultConsensusProvider,
  type ConsensusEvidenceResult,
} from "./evidenceProviders/consensusProvider.js";

export interface CheckEngineResult {
  requirements: Requirement[];
  checks: VerificationCheck[];
  evidence: Evidence[];
  consensusResults?: Record<string, ConsensusEvidenceResult>;
  logReconciliation?: LogReconciliationResult;
}

export class CheckEngine {
  private customConsensusProvider?: ConsensusProvider;

  constructor(customConsensusProvider?: ConsensusProvider) {
    this.customConsensusProvider = customConsensusProvider;
  }

  async executeChecks(
    requirements: Requirement[],
    claims: WorkerClaim[],
    context: VerificationContext
  ): Promise<CheckEngineResult> {
    const checks: VerificationCheck[] = [];
    const allEvidence: Evidence[] = [];
    const updatedRequirements: Requirement[] = [];
    const consensusResults: Record<string, ConsensusEvidenceResult> = {};

    const shouldRunConsensus =
      Boolean(this.customConsensusProvider) ||
      Boolean(process.env.STELLAR_RPC_NODES && process.env.STELLAR_RPC_NODES.trim().length > 0);
    const activeConsensusProvider = this.customConsensusProvider || defaultConsensusProvider;

    // First collect baseline worker output evidence
    for (const req of requirements) {
      const workerEvResult = await workerOutputProvider.verify(req, claims, context);
      allEvidence.push(...workerEvResult.evidence);
    }

    // Next perform deterministic structural verification on each requirement
    for (const req of requirements) {
      const detResult = await deterministicProvider.verify(req, claims, context);
      allEvidence.push(...detResult.evidence);

      let finalStatus = detResult.status;
      let finalObserved = detResult.observed;
      let finalExplanation = detResult.explanation;
      const evidenceIds = detResult.evidence.map((e) => e.id);

      if (shouldRunConsensus && activeConsensusProvider.canHandle(req)) {
        const consensusRes = await activeConsensusProvider.verify(req, claims, context);
        consensusResults[req.id] = consensusRes;
        allEvidence.push(...consensusRes.evidence);
        evidenceIds.push(...consensusRes.evidence.map((e) => e.id));

        if (consensusRes.consensusDivergence || consensusRes.status === "failed") {
          finalStatus = "failed";
          finalObserved = consensusRes.observed;
          finalExplanation = `${detResult.explanation}\n${consensusRes.explanation}`;
        } else if (consensusRes.quorumReached && finalStatus === "passed") {
          finalExplanation = `${detResult.explanation}\n${consensusRes.explanation}`;
        }
      }

      const check: VerificationCheck = {
        id: `check_${req.id}`,
        requirementId: req.id,
        method: "deterministic",
        status: finalStatus,
        expected: detResult.expected,
        observed: finalObserved,
        evidenceIds,
        explanation: finalExplanation,
      };

      checks.push(check);

      updatedRequirements.push({
        ...req,
        status: finalStatus,
      });
    }

    let logReconciliation: LogReconciliationResult | undefined;
    if (context.workerArtifacts !== undefined) {
      const parsedLogs = logEvidenceProvider.parseWorkerArtifacts(context.workerArtifacts);
      if (parsedLogs && parsedLogs.length > 0) {
        logReconciliation = logEvidenceProvider.evaluateLogs(parsedLogs);
      }
    }

    return {
      requirements: updatedRequirements,
      checks,
      evidence: allEvidence,
      ...(Object.keys(consensusResults).length > 0 ? { consensusResults } : {}),
      ...(logReconciliation ? { logReconciliation } : {}),
    };
  }
}

export const checkEngine = new CheckEngine();
