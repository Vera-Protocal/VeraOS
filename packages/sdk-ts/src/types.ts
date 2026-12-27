export type RequirementType =
  | "count"
  | "threshold"
  | "category"
  | "ecosystem"
  | "transaction"
  | "trade"
  | "slippage"
  | "log_audit"
  | "reconciliation"
  | "format"
  | "general";

export type RequirementOperator = "eq" | "gt" | "gte" | "lt" | "lte" | "contains";

export type RequirementStatus = "pending" | "passed" | "failed" | "unverifiable";

export interface Requirement {
  id: string;
  description: string;
  type: RequirementType;
  operator?: RequirementOperator;
  expected?: unknown;
  status: RequirementStatus;
}

export interface WorkerClaim {
  id: string;
  requirementId?: string;
  statement: string;
  value?: unknown;
  source: "worker";
}

export type EvidenceType =
  | "worker_output"
  | "deterministic"
  | "blockchain"
  | "web"
  | "log_artifact";

export type EvidenceStrength = "weak" | "medium" | "strong";

export type EvidenceStatus = "received" | "verified" | "failed";

export interface Evidence {
  id: string;
  type: EvidenceType;
  source: string;
  claim?: string;
  value?: unknown;
  strength: EvidenceStrength;
  status: EvidenceStatus;
  metadata?: Record<string, unknown>;
}

export type CheckMethod =
  | "worker_output"
  | "deterministic"
  | "blockchain"
  | "web"
  | "log_artifact";

export type CheckStatus = "passed" | "failed" | "unverifiable";

export interface VerificationCheck {
  id: string;
  requirementId: string;
  method: CheckMethod;
  status: CheckStatus;
  expected?: unknown;
  observed?: unknown;
  evidenceIds: string[];
  explanation: string;
}

export type VerdictStatus = "VERIFIED" | "FAILED" | "PARTIAL" | "UNVERIFIABLE";

export interface Verdict {
  status: VerdictStatus;
  passed?: number;
  failed?: number;
  unverifiable?: number;
  total?: number;
  passedCount?: number;
  failedCount?: number;
  unverifiableCount?: number;
  summary: string;
  failureReasons: string[];
}

export type RemediationDirectiveType =
  | "REPLACE_TARGET"
  | "CORRECT_TRANSACTION"
  | "PROVIDE_TRANSACTION_HASH"
  | "SUPPLY_MISSING_RESULTS"
  | "RETRY_WITH_PROOF"
  | "CORRECT_SLIPPAGE"
  | "RECONCILE_DISCREPANCY"
  | "INVESTIGATE_DUPLICATES";

export interface RemediationDirective {
  id?: string;
  type: RemediationDirectiveType;
  requirementId: string;
  target?: string;
  directive?: string;
  reason?: string;
  required?: unknown;
  suggestedAlternatives?: string[];
}

export interface RemediationPacket {
  status: "FAIL";
  retryable: boolean;
  attempt: number;
  maxAttempts: number;
  directives: RemediationDirective[];
}

export interface WorkerInput {
  id?: string;
  name?: string;
  output: string;
}

export interface VerifyOptions {
  evidenceSources?: string[];
  maxAttempts?: number;
  webhookUrl?: string;
  deterministicOverride?: {
    actualPaymentAmount?: number;
    actualPaymentToken?: string;
  };
}

export interface VerifyRequest {
  task: string;
  worker: WorkerInput;
  telegramUserId?: number | string;
  telegramChatId?: number | string;
  options?: VerifyOptions;
}

export interface VerificationRecord {
  id: string;
  verificationId?: string;
  displayId?: string;
  task: string;
  worker: WorkerInput;
  requirements: Requirement[];
  claims: WorkerClaim[];
  evidence: Evidence[];
  checks: VerificationCheck[];
  verdict: Verdict;
  remediation?: RemediationPacket;
  attempt: number;
  maxAttempts: number;
  createdAt: string;
  completedAt?: string;
  telegramUserId?: number | string;
  telegramChatId?: number | string;
  status?: "PENDING" | "RUNNING" | "PASSED" | "FAILED" | "UNVERIFIED" | "ERROR" | VerdictStatus;
}

export interface VerifyResponse extends VerificationRecord {
  verificationId: string;
  status: VerdictStatus;
  record?: VerificationRecord;
}

export interface ListVerificationsParams {
  status?: string;
  search?: string;
}

export interface ListVerificationsResponse {
  verifications: VerificationRecord[];
}

export interface EvidenceResponse {
  verificationId: string;
  id: string;
  evidence: Evidence[];
}

export interface ChecksResponse {
  verificationId: string;
  id: string;
  checks: VerificationCheck[];
}

export interface CorrectRequest {
  instruction?: string;
  note?: string;
  telegramUserId?: number | string;
}

export interface ResubmitRequest {
  correctedWorkerOutput?: string;
  workerOutput?: string;
  supplementalTxHash?: string;
  txHash?: string;
  telegramUserId?: number | string;
}

export interface HealthResponse {
  status: string;
  timestamp: string;
  version: string;
  telegram?: {
    configured: boolean;
    polling: boolean;
    botUsername: string | null;
    webhookEnabled: boolean;
  };
  stellar?: {
    network: string;
    rpcUrl: string;
    horizonUrl: string;
  };
}

export interface WaitForVerdictOptions {
  pollIntervalMs?: number;
  timeoutMs?: number;
}

export type FetchLike = (
  input: string | URL,
  init?: RequestInit
) => Promise<Response>;

export interface VeraClientConfig {
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  headers?: Record<string, string>;
  fetch?: FetchLike;
}

export interface WebhookVerificationOptions {
  /**
   * Maximum age (in seconds) allowed for timestamped (`t=<unix>,v1=<hex>`) webhook signatures.
   * Set to `0` to disable timestamp replay checks. Defaults to `300` (5 minutes).
   */
  toleranceSeconds?: number;
  /**
   * Override current Unix timestamp (in seconds) for deterministic unit tests.
   */
  nowSeconds?: number;
}
