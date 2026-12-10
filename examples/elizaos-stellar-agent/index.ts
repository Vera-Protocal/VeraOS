/**
 * Runnable ElizaOS Stellar Settlement Agent Example with VeraOS Verification
 *
 * Usage:
 *   npx tsx examples/elizaos-stellar-agent/index.ts --mock
 *   VERAOS_API_URL=http://localhost:3001 npx tsx examples/elizaos-stellar-agent/index.ts --live
 */

export interface ElizaMemory {
  userId: string;
  agentId: string;
  content: {
    text: string;
    txHash?: string;
  };
}

export interface ElizaActionResult {
  settled: boolean;
  verdictStatus: string;
  verificationId: string;
  attempts: number;
  summary: string;
}

export interface VeraVerificationPayload {
  task: string;
  worker: {
    id: string;
    name: string;
    output: string;
  };
}

export interface VeraVerificationResponse {
  id: string;
  verdict: {
    status: "VERIFIED" | "FAILED" | "PARTIAL" | "UNVERIFIABLE";
    summary: string;
    failureReasons?: string[];
  };
  remediation?: {
    retryable: boolean;
    directives: Array<{
      type: string;
      reason?: string;
      required?: unknown;
    }>;
  };
}

export const TESTNET_RECIPIENT =
  process.env.STELLAR_RECIPIENT ||
  "GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L";

/** Public Stellar Testnet transactions documented in VeraOS README */
export const TESTNET_UNDERPAID_TX =
  "108822f67b10e3ad38db576d60712939c1bdbe372c9d4729928d613605682759";
export const TESTNET_VERIFIED_TX =
  "62256096f306726197208231b00e422628b0bb83e104dabed9a74da5186afbaf";

export type VerifyFn = (
  payload: VeraVerificationPayload
) => Promise<VeraVerificationResponse>;

/**
 * Deterministic offline verifier simulating VeraOS Stellar Testnet checks.
 */
export async function mockVerifyWithVeraOS(
  payload: VeraVerificationPayload
): Promise<VeraVerificationResponse> {
  if (payload.worker.output.includes(TESTNET_VERIFIED_TX)) {
    return {
      id: "v_mock_eliza_002",
      verdict: {
        status: "VERIFIED",
        summary: "All invariant checks passed against Stellar Testnet ledger (5.00 USDC confirmed).",
      },
    };
  }

  return {
    id: "v_mock_eliza_001",
    verdict: {
      status: "FAILED",
      summary: "Payment mismatch: Expected 5 USDC, observed 0.5 USDC on Stellar Testnet.",
      failureReasons: ["Deficit of 4.50 USDC detected on tx " + TESTNET_UNDERPAID_TX],
    },
    remediation: {
      retryable: true,
      directives: [
        {
          type: "CORRECT_TRANSACTION",
          reason: "Observed 0.50 USDC instead of required 5.00 USDC.",
          required: { amount: 5, asset: "USDC", recipient: TESTNET_RECIPIENT },
        },
      ],
    },
  };
}

/**
 * Live HTTP verifier calling a running VeraOS REST API (`POST /v1/verify`).
 */
export async function liveVerifyWithVeraOS(
  payload: VeraVerificationPayload,
  baseUrl = process.env.VERAOS_API_URL || "http://localhost:3001",
  apiKey = process.env.VERAOS_API_KEY
): Promise<VeraVerificationResponse> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey) {
    headers["x-vera-key"] = apiKey;
  }

  const response = await fetch(`${baseUrl.replace(/\/$/, "")}/v1/verify`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const bodyText = await response.text();
    throw new Error(`VeraOS API error (${response.status}): ${bodyText}`);
  }

  return (await response.json()) as VeraVerificationResponse;
}

/**
 * ElizaOS Action definition that gates Stellar settlement behind VeraOS verification.
 */
export function createSettleStellarAction(verifyFn: VerifyFn) {
  return {
    name: "SETTLE_STELLAR_PAYMENT",
    similes: ["VERIFY_STELLAR_PAYOUT", "AUDIT_AND_SETTLE_USDC"],
    description:
      "Verify a Stellar Testnet payment with VeraOS before settling work, remediating once if underpaid.",

    async validate(message: ElizaMemory): Promise<boolean> {
      return Boolean(message.content.text && message.content.text.trim().length > 0);
    },

    async handler(
      message: ElizaMemory,
      remediationTxHash?: string
    ): Promise<ElizaActionResult> {
      const initialTx = message.content.txHash || TESTNET_UNDERPAID_TX;
      const firstResult = await verifyFn({
        task: message.content.text,
        worker: {
          id: message.agentId,
          name: "ElizaOS Stellar Settlement Agent",
          output: `Payment completed. Sent 5 USDC to ${TESTNET_RECIPIENT} via tx ${initialTx}.`,
        },
      });

      if (firstResult.verdict.status === "VERIFIED") {
        return {
          settled: true,
          verdictStatus: firstResult.verdict.status,
          verificationId: firstResult.id,
          attempts: 1,
          summary: firstResult.verdict.summary,
        };
      }

      if (!firstResult.remediation?.retryable || !remediationTxHash) {
        return {
          settled: false,
          verdictStatus: firstResult.verdict.status,
          verificationId: firstResult.id,
          attempts: 1,
          summary: firstResult.verdict.summary,
        };
      }

      const secondResult = await verifyFn({
        task: message.content.text,
        worker: {
          id: message.agentId,
          name: "ElizaOS Stellar Settlement Agent",
          output: `Remediation completed. Sent 5 USDC to ${TESTNET_RECIPIENT} via tx ${remediationTxHash}.`,
        },
      });

      return {
        settled: secondResult.verdict.status === "VERIFIED",
        verdictStatus: secondResult.verdict.status,
        verificationId: secondResult.id,
        attempts: 2,
        summary: secondResult.verdict.summary,
      };
    },
  };
}

export async function runElizaExample(mode: "mock" | "live"): Promise<ElizaActionResult> {
  const verifyFn: VerifyFn =
    mode === "live"
      ? (payload) => liveVerifyWithVeraOS(payload)
      : mockVerifyWithVeraOS;

  const action = createSettleStellarAction(verifyFn);
  const incomingMessage: ElizaMemory = {
    userId: "operator-01",
    agentId: "elizaos-stellar-agent-01",
    content: {
      text: `Send 5 USDC to ${TESTNET_RECIPIENT}.`,
      txHash: TESTNET_UNDERPAID_TX,
    },
  };

  const valid = await action.validate(incomingMessage);
  if (!valid) {
    throw new Error("Incoming ElizaOS message failed action validation");
  }

  return action.handler(incomingMessage, TESTNET_VERIFIED_TX);
}

const isDirectExecution =
  typeof process !== "undefined" &&
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));

if (isDirectExecution) {
  const mode: "mock" | "live" = process.argv.includes("--live") ? "live" : "mock";
  console.log(`[ElizaOS + VeraOS] Running in ${mode.toUpperCase()} mode...`);
  runElizaExample(mode)
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      if (!result.settled) {
        process.exitCode = 1;
      }
    })
    .catch((err: unknown) => {
      console.error("[ElizaOS + VeraOS] Failed:", err);
      process.exitCode = 1;
    });
}
