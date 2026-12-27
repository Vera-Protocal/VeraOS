from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class _VeraModel(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="allow")


RequirementType = Literal[
    "count",
    "threshold",
    "category",
    "ecosystem",
    "transaction",
    "trade",
    "slippage",
    "log_audit",
    "reconciliation",
    "format",
    "general",
]

RequirementOperator = Literal["eq", "gt", "gte", "lt", "lte", "contains"]
RequirementStatus = Literal["pending", "passed", "failed", "unverifiable"]
EvidenceType = Literal["worker_output", "deterministic", "blockchain", "web", "log_artifact"]
EvidenceStrength = Literal["weak", "medium", "strong"]
EvidenceStatus = Literal["received", "verified", "failed"]
CheckMethod = Literal["worker_output", "deterministic", "blockchain", "web", "log_artifact"]
CheckStatus = Literal["passed", "failed", "unverifiable"]
VerdictStatus = Literal["VERIFIED", "FAILED", "PARTIAL", "UNVERIFIABLE"]
RemediationDirectiveType = Literal[
    "REPLACE_TARGET",
    "CORRECT_TRANSACTION",
    "PROVIDE_TRANSACTION_HASH",
    "SUPPLY_MISSING_RESULTS",
    "RETRY_WITH_PROOF",
    "CORRECT_SLIPPAGE",
    "RECONCILE_DISCREPANCY",
    "INVESTIGATE_DUPLICATES",
]


class Requirement(_VeraModel):
    id: str
    description: str
    type: str
    operator: str | None = None
    expected: Any = None
    status: str = "pending"


class WorkerClaim(_VeraModel):
    id: str
    requirement_id: str | None = Field(default=None, alias="requirementId")
    statement: str
    value: Any = None
    source: str = "worker"


class Evidence(_VeraModel):
    id: str
    type: str
    source: str
    claim: str | None = None
    value: Any = None
    strength: str = "medium"
    status: str = "received"
    metadata: dict[str, Any] | None = None


class VerificationCheck(_VeraModel):
    id: str
    requirement_id: str = Field(alias="requirementId")
    method: str
    status: str
    expected: Any = None
    observed: Any = None
    evidence_ids: list[str] = Field(default_factory=list, alias="evidenceIds")
    explanation: str = ""


class Verdict(_VeraModel):
    status: VerdictStatus
    passed: int | None = None
    failed: int | None = None
    unverifiable: int | None = None
    total: int | None = None
    passed_count: int | None = Field(default=None, alias="passedCount")
    failed_count: int | None = Field(default=None, alias="failedCount")
    unverifiable_count: int | None = Field(default=None, alias="unverifiableCount")
    summary: str = ""
    failure_reasons: list[str] = Field(default_factory=list, alias="failureReasons")


class RemediationDirective(_VeraModel):
    id: str | None = None
    type: str
    requirement_id: str = Field(alias="requirementId")
    target: str | None = None
    directive: str | None = None
    reason: str | None = None
    required: Any = None
    suggested_alternatives: list[str] | None = Field(default=None, alias="suggestedAlternatives")


class RemediationPacket(_VeraModel):
    status: str = "FAIL"
    retryable: bool = True
    attempt: int = 1
    max_attempts: int = Field(default=3, alias="maxAttempts")
    directives: list[RemediationDirective] = Field(default_factory=list)


class WorkerInput(_VeraModel):
    id: str | None = None
    name: str | None = None
    output: str


class DeterministicOverride(_VeraModel):
    actual_payment_amount: float | None = Field(default=None, alias="actualPaymentAmount")
    actual_payment_token: str | None = Field(default=None, alias="actualPaymentToken")


class VerifyOptions(_VeraModel):
    evidence_sources: list[str] | None = Field(default=None, alias="evidenceSources")
    max_attempts: int | None = Field(default=None, alias="maxAttempts")
    webhook_url: str | None = Field(default=None, alias="webhookUrl")
    deterministic_override: DeterministicOverride | None = Field(
        default=None, alias="deterministicOverride"
    )


class VerifyRequest(_VeraModel):
    task: str
    worker: WorkerInput
    telegram_user_id: int | str | None = Field(default=None, alias="telegramUserId")
    telegram_chat_id: int | str | None = Field(default=None, alias="telegramChatId")
    options: VerifyOptions | None = None


class VerificationRecord(_VeraModel):
    id: str
    verification_id: str | None = Field(default=None, alias="verificationId")
    display_id: str | None = Field(default=None, alias="displayId")
    task: str
    worker: WorkerInput
    requirements: list[Requirement] = Field(default_factory=list)
    claims: list[WorkerClaim] = Field(default_factory=list)
    evidence: list[Evidence] = Field(default_factory=list)
    checks: list[VerificationCheck] = Field(default_factory=list)
    verdict: Verdict | None = None
    remediation: RemediationPacket | None = None
    attempt: int = 1
    max_attempts: int = Field(default=3, alias="maxAttempts")
    created_at: str = Field(default="", alias="createdAt")
    completed_at: str | None = Field(default=None, alias="completedAt")
    telegram_user_id: int | str | None = Field(default=None, alias="telegramUserId")
    telegram_chat_id: int | str | None = Field(default=None, alias="telegramChatId")
    status: str | None = None


class VerifyResponse(VerificationRecord):
    verification_id: str = Field(alias="verificationId")
    record: VerificationRecord | None = None


class ListVerificationsResponse(_VeraModel):
    verifications: list[VerificationRecord] = Field(default_factory=list)


class EvidenceResponse(_VeraModel):
    verification_id: str = Field(alias="verificationId")
    id: str
    evidence: list[Evidence] = Field(default_factory=list)


class ChecksResponse(_VeraModel):
    verification_id: str = Field(alias="verificationId")
    id: str
    checks: list[VerificationCheck] = Field(default_factory=list)


class CorrectRequest(_VeraModel):
    instruction: str | None = None
    note: str | None = None
    telegram_user_id: int | str | None = Field(default=None, alias="telegramUserId")


class ResubmitRequest(_VeraModel):
    corrected_worker_output: str | None = Field(default=None, alias="correctedWorkerOutput")
    worker_output: str | None = Field(default=None, alias="workerOutput")
    supplemental_tx_hash: str | None = Field(default=None, alias="supplementalTxHash")
    tx_hash: str | None = Field(default=None, alias="txHash")
    telegram_user_id: int | str | None = Field(default=None, alias="telegramUserId")


class HealthResponse(_VeraModel):
    status: str
    timestamp: str
    version: str
    telegram: dict[str, Any] | None = None
    stellar: dict[str, Any] | None = None
