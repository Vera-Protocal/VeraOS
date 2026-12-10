import { z } from "zod";
import {
  CorrectRequestSchema,
  ResubmitRequestSchema,
  TelegramUpdateSchema,
  VerificationRequestSchema,
} from "../types/schemas.js";

/**
 * OpenAPI 3.1 specification for the VeraOS REST API, served at GET /v1/openapi.json.
 *
 * Request component schemas are generated from the Zod definitions in
 * `server/types/schemas.ts`, so the published contract cannot drift from the
 * payloads the API actually validates.
 */

type JsonObject = Record<string, unknown>;

const STELLAR_ACCOUNT =
  "Stellar account address: 56-character StrKey ed25519 public key starting with G.";
const STELLAR_TX_HASH =
  "Stellar transaction hash: 64 hexadecimal characters.";

function zodComponent(schema: z.ZodType): JsonObject {
  const component = {
    ...(z.toJSONSchema(schema, { io: "input" }) as JsonObject),
  };
  delete component.$schema;
  return component;
}

function ref(name: string): JsonObject {
  return { $ref: `#/components/schemas/${name}` };
}

function jsonContent(schema: JsonObject): JsonObject {
  return { "application/json": { schema } };
}

const Worker = {
  type: "object",
  description: "The agent whose self-reported output is being verified.",
  required: ["output"],
  properties: {
    id: { type: "string", description: "Stable worker identifier." },
    name: { type: "string", description: "Human-readable worker name." },
    output: { type: "string", description: "The worker's claim about what it did." },
  },
  additionalProperties: false,
};

const Requirement = {
  type: "object",
  required: ["id", "description", "type", "status"],
  properties: {
    id: { type: "string" },
    description: { type: "string" },
    type: {
      type: "string",
      enum: [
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
      ],
    },
    operator: { type: "string", enum: ["eq", "gt", "gte", "lt", "lte", "contains"] },
    expected: {},
    status: { type: "string", enum: ["pending", "passed", "failed", "unverifiable"] },
  },
  additionalProperties: false,
};

const WorkerClaim = {
  type: "object",
  required: ["id", "statement", "source"],
  properties: {
    id: { type: "string" },
    requirementId: { type: "string" },
    statement: { type: "string" },
    value: {},
    source: { type: "string", enum: ["worker"] },
  },
  additionalProperties: false,
};

const Evidence = {
  type: "object",
  required: ["id", "type", "source", "strength", "status"],
  properties: {
    id: { type: "string" },
    type: {
      type: "string",
      enum: ["worker_output", "deterministic", "blockchain", "web", "log_artifact"],
    },
    source: {
      type: "string",
      description: "Evidence provider that produced the item, e.g. `stellar_rpc`.",
    },
    claim: { type: "string" },
    value: {
      description: "Provider-specific evidence payload. Stellar items include `txHash`, `amount`, `asset`, `destinationAccount` and `explorerUrl`.",
    },
    strength: { type: "string", enum: ["weak", "medium", "strong"] },
    status: { type: "string", enum: ["received", "verified", "failed"] },
    metadata: { type: "object", additionalProperties: true },
  },
  additionalProperties: false,
};

const VerificationCheck = {
  type: "object",
  required: ["id", "requirementId", "method", "status", "evidenceIds", "explanation"],
  properties: {
    id: { type: "string" },
    requirementId: { type: "string" },
    method: {
      type: "string",
      enum: ["worker_output", "deterministic", "blockchain", "web", "log_artifact"],
    },
    status: { type: "string", enum: ["passed", "failed", "unverifiable"] },
    expected: {},
    observed: {},
    evidenceIds: { type: "array", items: { type: "string" } },
    explanation: { type: "string" },
  },
  additionalProperties: false,
};

const Verdict = {
  type: "object",
  required: ["status", "passed", "failed", "unverifiable", "total", "summary", "failureReasons"],
  properties: {
    status: { type: "string", enum: ["VERIFIED", "FAILED", "PARTIAL", "UNVERIFIABLE"] },
    passed: { type: "integer" },
    failed: { type: "integer" },
    unverifiable: { type: "integer" },
    total: { type: "integer" },
    summary: { type: "string" },
    failureReasons: { type: "array", items: { type: "string" } },
  },
  additionalProperties: false,
};

const RemediationDirective = {
  type: "object",
  required: ["type", "requirementId"],
  properties: {
    id: { type: "string" },
    type: {
      type: "string",
      enum: [
        "REPLACE_TARGET",
        "CORRECT_TRANSACTION",
        "PROVIDE_TRANSACTION_HASH",
        "SUPPLY_MISSING_RESULTS",
        "RETRY_WITH_PROOF",
        "CORRECT_SLIPPAGE",
        "RECONCILE_DISCREPANCY",
        "INVESTIGATE_DUPLICATES",
      ],
    },
    requirementId: { type: "string" },
    target: { type: "string", description: STELLAR_ACCOUNT },
    reason: { type: "string" },
    required: {},
    suggestedAlternatives: { type: "array", items: { type: "string" } },
  },
  additionalProperties: false,
};

const RemediationPacket = {
  type: "object",
  required: ["status", "retryable", "attempt", "maxAttempts", "directives"],
  properties: {
    status: { type: "string", enum: ["FAIL"] },
    retryable: { type: "boolean" },
    attempt: { type: "integer", minimum: 1 },
    maxAttempts: { type: "integer", minimum: 1 },
    directives: { type: "array", items: ref("RemediationDirective") },
  },
  additionalProperties: false,
};

const VerificationRecord = {
  type: "object",
  description: "Complete verification run, including requirements, claims, evidence, checks and verdict.",
  required: [
    "id",
    "task",
    "worker",
    "requirements",
    "claims",
    "evidence",
    "checks",
    "verdict",
    "attempt",
    "maxAttempts",
    "createdAt",
  ],
  properties: {
    id: { type: "string" },
    displayId: { type: "string", description: "Short human-readable identifier, e.g. `V-4676`." },
    task: { type: "string" },
    worker: ref("Worker"),
    requirements: { type: "array", items: ref("Requirement") },
    claims: { type: "array", items: ref("WorkerClaim") },
    evidence: { type: "array", items: ref("Evidence") },
    checks: { type: "array", items: ref("VerificationCheck") },
    verdict: ref("Verdict"),
    remediation: ref("RemediationPacket"),
    attempt: { type: "integer", minimum: 1 },
    maxAttempts: { type: "integer", minimum: 1 },
    createdAt: { type: "string", format: "date-time" },
    completedAt: { type: "string", format: "date-time" },
    telegramUserId: { type: ["integer", "string"] },
    telegramChatId: { type: ["integer", "string"] },
    taskId: { type: "string" },
    taskPrompt: { type: "string" },
    workerId: { type: "string" },
    workerName: { type: "string" },
    network: { type: "string" },
    chainId: { type: "integer" },
    status: {
      type: "string",
      enum: ["PENDING", "RUNNING", "PASSED", "FAILED", "UNVERIFIED", "ERROR"],
    },
    quorum: { type: "string" },
    latencyMs: { type: "number" },
    attempts: {
      type: "array",
      description: "Per-attempt history retained by the repository for the dashboard.",
      items: { type: "object", additionalProperties: true },
    },
  },
};

const VerificationSubmission = {
  type: "object",
  description: "Response of a completed verification run.",
  required: [
    "verificationId",
    "id",
    "status",
    "task",
    "worker",
    "requirements",
    "claims",
    "evidence",
    "checks",
    "verdict",
    "attempt",
    "maxAttempts",
    "createdAt",
    "record",
  ],
  properties: {
    verificationId: { type: "string" },
    id: { type: "string" },
    status: { type: "string", enum: ["VERIFIED", "FAILED", "PARTIAL", "UNVERIFIABLE"] },
    task: { type: "string" },
    worker: ref("Worker"),
    requirements: { type: "array", items: ref("Requirement") },
    claims: { type: "array", items: ref("WorkerClaim") },
    evidence: { type: "array", items: ref("Evidence") },
    checks: { type: "array", items: ref("VerificationCheck") },
    verdict: ref("Verdict"),
    remediation: ref("RemediationPacket"),
    attempt: { type: "integer", minimum: 1 },
    maxAttempts: { type: "integer", minimum: 1 },
    createdAt: { type: "string", format: "date-time" },
    record: ref("VerificationRecord"),
  },
};

const VerificationList = {
  type: "object",
  required: ["verifications"],
  properties: {
    verifications: { type: "array", items: ref("VerificationRecord") },
  },
  additionalProperties: false,
};

const EvidenceResponse = {
  type: "object",
  required: ["verificationId", "id", "evidence"],
  properties: {
    verificationId: { type: "string" },
    id: { type: "string" },
    evidence: { type: "array", items: ref("Evidence") },
  },
  additionalProperties: false,
};

const ChecksResponse = {
  type: "object",
  required: ["verificationId", "id", "checks"],
  properties: {
    verificationId: { type: "string" },
    id: { type: "string" },
    checks: { type: "array", items: ref("VerificationCheck") },
  },
  additionalProperties: false,
};

const HealthResponse = {
  type: "object",
  required: ["status", "timestamp", "version", "telegram", "stellar"],
  properties: {
    status: { type: "string", examples: ["ok"] },
    timestamp: { type: "string", format: "date-time" },
    version: { type: "string", examples: ["0.2.0"] },
    telegram: {
      type: "object",
      required: ["configured", "polling", "botUsername", "webhookEnabled"],
      properties: {
        configured: { type: "boolean" },
        polling: { type: "boolean" },
        botUsername: { type: ["string", "null"], examples: ["@VeraOS_Layer_bot"] },
        webhookEnabled: { type: "boolean" },
      },
      additionalProperties: false,
    },
    stellar: {
      type: "object",
      required: ["network", "rpcUrl", "horizonUrl"],
      properties: {
        network: { type: "string", examples: ["testnet"] },
        rpcUrl: { type: "string", format: "uri" },
        horizonUrl: { type: "string", format: "uri" },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
};

const Agent = {
  type: "object",
  required: [
    "id",
    "name",
    "version",
    "runtime",
    "model",
    "endpoint",
    "status",
    "capabilities",
    "last_active",
    "created_at",
  ],
  properties: {
    id: { type: "string" },
    user_id: { type: "string" },
    name: { type: "string" },
    version: { type: "string" },
    runtime: { type: "string" },
    model: { type: "string" },
    endpoint: { type: "string" },
    status: { type: "string", enum: ["CONNECTED", "NOT_CONNECTED", "VERIFIED", "ERROR"] },
    api_key: { type: "string" },
    stellar_account: { type: "string", description: STELLAR_ACCOUNT },
    capabilities: { type: "array", items: { type: "string" } },
    permissions: { type: "array", items: { type: "string" } },
    guardrail_mode: { type: "string", enum: ["standard", "strict"] },
    handshake_latency_ms: { type: "number" },
    handshake_tx_hash: { type: "string", description: STELLAR_TX_HASH },
    last_active: { type: "string" },
    created_at: { type: "string", format: "date-time" },
  },
};

const AgentConnectRequest = {
  type: "object",
  required: ["name"],
  properties: {
    name: { type: "string", minLength: 1, description: "Display name of the agent." },
    id: { type: "string", description: "Optional explicit agent id; derived from the name when omitted." },
    userId: { type: "string" },
    runtime: { type: "string" },
    model: { type: "string" },
    endpoint: { type: "string" },
    stellarAccount: { type: "string", description: STELLAR_ACCOUNT },
    capabilities: { type: "array", items: { type: "string" } },
    permissions: { type: "array", items: { type: "string" } },
    guardrailMode: { type: "string", enum: ["standard", "strict"] },
  },
};

const AgentVerificationResult = {
  type: "object",
  required: [
    "success",
    "verified",
    "agentId",
    "status",
    "latencyMs",
    "network",
    "ledgerSequence",
    "txHash",
    "message",
    "timestamp",
  ],
  properties: {
    success: { type: "boolean" },
    verified: { type: "boolean" },
    agentId: { type: "string" },
    status: { type: "string", enum: ["VERIFIED"] },
    latencyMs: { type: "number" },
    network: { type: "string" },
    ledgerSequence: { type: "integer" },
    txHash: { type: "string", description: STELLAR_TX_HASH },
    message: { type: "string" },
    timestamp: { type: "string", format: "date-time" },
  },
};

const GenericSuccess = {
  type: "object",
  required: ["success"],
  properties: {
    success: { type: "boolean" },
    status: { type: "string" },
    message: { type: "string" },
  },
  additionalProperties: true,
};

const TelegramWebhookAck = {
  type: "object",
  required: ["ok", "handled"],
  properties: {
    ok: { type: "boolean" },
    handled: { type: "boolean" },
    reply: { type: "string" },
  },
  additionalProperties: false,
};

const TelegramWebhookStatus = {
  type: "object",
  required: ["ok", "service", "bot", "status", "configured"],
  properties: {
    ok: { type: "boolean" },
    service: { type: "string" },
    bot: { type: "string" },
    status: { type: "string" },
    configured: { type: "boolean" },
  },
  additionalProperties: false,
};

const ErrorIssue = {
  type: "object",
  properties: {
    code: { type: "string" },
    path: { type: "array", items: { type: ["string", "integer"] } },
    message: { type: "string" },
  },
  additionalProperties: true,
};

const ErrorResponse = {
  type: "object",
  required: ["error"],
  properties: {
    error: { type: "string" },
    message: { type: "string" },
    issues: { type: "array", items: ref("ErrorIssue") },
  },
  additionalProperties: false,
};

const verificationIdParameter = {
  name: "verificationId",
  in: "path",
  required: true,
  description: "Verification id (`id` or `displayId`).",
  schema: { type: "string" },
};

const agentIdParameter = {
  name: "agentId",
  in: "path",
  required: true,
  description: "Connected agent id.",
  schema: { type: "string" },
};

type ErrorCode = "400" | "403" | "404" | "500";

const ERROR_DESCRIPTIONS: Record<ErrorCode, string> = {
  "400": "The request payload failed schema validation.",
  "403": "The webhook secret token is invalid.",
  "404": "The requested resource does not exist.",
  "500": "The server could not complete the operation.",
};

function errorResponse(code: ErrorCode): JsonObject {
  return {
    description: ERROR_DESCRIPTIONS[code],
    content: jsonContent(ref("ErrorResponse")),
  };
}

export const openApiDocument: JsonObject = {
  openapi: "3.1.0",
  info: {
    title: "VeraOS Verification API",
    version: "0.2.0",
    description:
      "Deterministic verification for autonomous agent claims. VeraOS accepts a task and a worker's self-reported output, triangulates it against independent Stellar and deterministic evidence, and returns a structured verdict with remediation directives.",
    license: { name: "MIT", url: "https://github.com/Vera-Protocal/VeraOS/blob/main/LICENSE" },
  },
  jsonSchemaDialect: "https://json-schema.org/draft/2020-12/schema",
  servers: [{ url: "/", description: "Current VeraOS deployment" }],
  tags: [
    { name: "Verification", description: "Execute verifications and inspect their evidence." },
    { name: "Agents", description: "Register and verify connected agent runtimes." },
    { name: "Telegram", description: "Telegram bot webhook ingress." },
    { name: "System", description: "Operational status and API metadata." },
  ],
  paths: {
    "/health": {
      get: {
        tags: ["System"],
        operationId: "getHealth",
        summary: "System health check",
        description: "Reports API, Telegram gateway and Stellar network status.",
        responses: {
          200: { description: "Service is healthy.", content: jsonContent(ref("HealthResponse")) },
        },
      },
    },
    "/v1/openapi.json": {
      get: {
        tags: ["System"],
        operationId: "getOpenApiDocument",
        summary: "This OpenAPI 3.1 specification",
        responses: {
          200: {
            description: "OpenAPI 3.1 document.",
            content: jsonContent({ type: "object", description: "The OpenAPI 3.1 document served by VeraOS." }),
          },
        },
      },
    },
    "/v1/verify": {
      post: {
        tags: ["Verification"],
        operationId: "createVerification",
        summary: "Submit a task and worker output for verification",
        description:
          "Accepts either the canonical `{ task, worker: { output } }` shape or the legacy `{ taskSpec, workerOutput }` aliases. At least one non-blank task and worker output are required.",
        requestBody: { required: true, content: jsonContent(ref("VerificationRequest")) },
        responses: {
          201: { description: "Verification completed.", content: jsonContent(ref("VerificationSubmission")) },
          400: {
            description: "The request payload failed schema validation.",
            content: jsonContent(ref("ErrorResponse")),
          },
        },
      },
      get: {
        tags: ["Verification"],
        operationId: "listVerifications",
        summary: "List verification records",
        parameters: [
          { name: "status", in: "query", required: false, schema: { type: "string" } },
          { name: "search", in: "query", required: false, schema: { type: "string" } },
        ],
        responses: {
          200: { description: "Verification records.", content: jsonContent(ref("VerificationList")) },
        },
      },
    },
    "/v1/verify/{verificationId}": {
      get: {
        tags: ["Verification"],
        operationId: "getVerification",
        summary: "Retrieve a verification record",
        parameters: [verificationIdParameter],
        responses: {
          200: { description: "The verification record.", content: jsonContent(ref("VerificationRecord")) },
          404: errorResponse("404"),
        },
      },
    },
    "/v1/verify/{verificationId}/evidence": {
      get: {
        tags: ["Verification"],
        operationId: "getVerificationEvidence",
        summary: "Retrieve evidence items",
        parameters: [verificationIdParameter],
        responses: {
          200: { description: "Triangulated evidence items.", content: jsonContent(ref("EvidenceResponse")) },
          404: errorResponse("404"),
        },
      },
    },
    "/v1/verify/{verificationId}/checks": {
      get: {
        tags: ["Verification"],
        operationId: "getVerificationChecks",
        summary: "Retrieve deterministic checks",
        parameters: [verificationIdParameter],
        responses: {
          200: { description: "Evaluated checks.", content: jsonContent(ref("ChecksResponse")) },
          404: errorResponse("404"),
        },
      },
    },
    "/v1/verify/{verificationId}/correct": {
      post: {
        tags: ["Verification"],
        operationId: "correctVerification",
        summary: "Record remediation instructions",
        parameters: [verificationIdParameter],
        requestBody: { required: true, content: jsonContent(ref("CorrectRequest")) },
        responses: {
          200: { description: "The updated verification record.", content: jsonContent(ref("VerificationRecord")) },
          400: errorResponse("400"),
          404: errorResponse("404"),
        },
      },
    },
    "/v1/verify/{verificationId}/resubmit": {
      post: {
        tags: ["Verification"],
        operationId: "resubmitVerification",
        summary: "Re-run verification with corrected worker output",
        parameters: [verificationIdParameter],
        requestBody: { required: true, content: jsonContent(ref("ResubmitRequest")) },
        responses: {
          200: { description: "The updated verification record.", content: jsonContent(ref("VerificationRecord")) },
          400: errorResponse("400"),
          404: errorResponse("404"),
        },
      },
    },
    "/v1/agents": {
      get: {
        tags: ["Agents"],
        operationId: "listAgents",
        summary: "List connected agents",
        parameters: [{ name: "userId", in: "query", required: false, schema: { type: "string" } }],
        responses: {
          200: { description: "Connected agents.", content: jsonContent({ type: "array", items: ref("Agent") }) },
        },
      },
    },
    "/v1/agents/connect": {
      post: {
        tags: ["Agents"],
        operationId: "connectAgent",
        summary: "Register an agent runtime",
        requestBody: { required: true, content: jsonContent(ref("AgentConnectRequest")) },
        responses: {
          201: { description: "The registered agent.", content: jsonContent(ref("Agent")) },
          400: errorResponse("400"),
        },
      },
    },
    "/v1/agents/{agentId}/verify": {
      post: {
        tags: ["Agents"],
        operationId: "verifyAgent",
        summary: "Probe an agent against Stellar Testnet",
        parameters: [agentIdParameter],
        responses: {
          200: { description: "Live attestation result.", content: jsonContent(ref("AgentVerificationResult")) },
          404: errorResponse("404"),
          500: errorResponse("500"),
        },
      },
    },
    "/v1/agents/{agentId}/disconnect": {
      post: {
        tags: ["Agents"],
        operationId: "disconnectAgent",
        summary: "Mark an agent as disconnected",
        parameters: [agentIdParameter],
        responses: {
          200: { description: "Updated agent status.", content: jsonContent(ref("GenericSuccess")) },
          500: errorResponse("500"),
        },
      },
    },
    "/v1/agents/{agentId}": {
      delete: {
        tags: ["Agents"],
        operationId: "deleteAgent",
        summary: "Remove an agent",
        parameters: [agentIdParameter],
        responses: {
          200: { description: "Agent removed.", content: jsonContent(ref("GenericSuccess")) },
          500: errorResponse("500"),
        },
      },
    },
    "/telegram/webhook": {
      get: {
        tags: ["Telegram"],
        operationId: "getTelegramWebhookStatus",
        summary: "Telegram webhook gateway status",
        responses: {
          200: { description: "Webhook gateway status.", content: jsonContent(ref("TelegramWebhookStatus")) },
        },
      },
      post: {
        tags: ["Telegram"],
        operationId: "receiveTelegramUpdate",
        summary: "Receive a Telegram update",
        description:
          "When `TELEGRAM_WEBHOOK_SECRET` is configured, the request must carry the matching `X-Telegram-Bot-Api-Secret-Token` header.",
        requestBody: { required: true, content: jsonContent(ref("TelegramUpdate")) },
        responses: {
          200: { description: "Update processed.", content: jsonContent(ref("TelegramWebhookAck")) },
          400: { description: "Malformed Telegram update.", content: jsonContent(ref("ErrorResponse")) },
          403: { description: "Invalid webhook secret token.", content: jsonContent(ref("ErrorResponse")) },
        },
      },
    },
  },
  components: {
    schemas: {
      Worker,
      Requirement,
      WorkerClaim,
      Evidence,
      VerificationCheck,
      Verdict,
      RemediationDirective,
      RemediationPacket,
      VerificationRecord,
      VerificationSubmission,
      VerificationList,
      EvidenceResponse,
      ChecksResponse,
      HealthResponse,
      Agent,
      AgentConnectRequest,
      AgentVerificationResult,
      GenericSuccess,
      TelegramWebhookAck,
      TelegramWebhookStatus,
      ErrorIssue,
      ErrorResponse,
      VerificationRequest: {
        description:
          "Verification request. Either `task` or `taskSpec` and either `worker.output` or `workerOutput` must be provided.",
        ...zodComponent(VerificationRequestSchema),
      },
      CorrectRequest: zodComponent(CorrectRequestSchema),
      ResubmitRequest: zodComponent(ResubmitRequestSchema),
      TelegramUpdate: zodComponent(TelegramUpdateSchema),
    },
  },
};