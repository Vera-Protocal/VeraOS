/**
 * Runnable LangGraph-style Stateful Audit Workflow with VeraOS Verification
 *
 * Usage:
 *   npx tsx examples/langgraph-audit-agent/index.ts --mock
 *   VERAOS_API_URL=http://localhost:3001 npx tsx examples/langgraph-audit-agent/index.ts --live
 */

export interface AuditGraphState {
  task: string;
  workerId: string;
  attempt: number;
  maxAttempts: number;
  workerOutput: string;
  txHash: string;
  verdictStatus: "PENDING" | "VERIFIED" | "FAILED" | "PARTIAL" | "UNVERIFIABLE";
  verificationId?: string;
  remediationReason?: string;
  settled: boolean;
  trace: string[];
}

export interface VeraVerifyResponse {
  id: string;
  verdict: {
    status: "VERIFIED" | "FAILED" | "PARTIAL" | "UNVERIFIABLE";
    summary: string;
  };
  remediation?: {
    retryable: boolean;
    directives: Array<{
      type: string;
      reason?: string;
    }>;
  };
}

export type AuditVerifyFn = (
  task: string,
  workerId: string,
  workerOutput: string
) => Promise<VeraVerifyResponse>;

export const TESTNET_RECIPIENT =
  process.env.STELLAR_RECIPIENT ||
  "GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L";

export const TESTNET_UNDERPAID_TX =
  "108822f67b10e3ad38db576d60712939c1bdbe372c9d4729928d613605682759";
export const TESTNET_VERIFIED_TX =
  "62256096f306726197208231b00e422628b0bb83e104dabed9a74da5186afbaf";

export async function mockAuditVerify(
  _task: string,
  _workerId: string,
  workerOutput: string
): Promise<VeraVerifyResponse> {
  if (workerOutput.includes(TESTNET_VERIFIED_TX)) {
    return {
      id: "v_mock_lg_002",
      verdict: {
        status: "VERIFIED",
        summary: "Stellar Testnet ledger confirmed 5.00 USDC transfer to target account.",
      },
    };
  }

  return {
    id: "v_mock_lg_001",
    verdict: {
      status: "FAILED",
      summary: "Ledger observed 0.50 USDC instead of expected 5.00 USDC.",
    },
    remediation: {
      retryable: true,
      directives: [
        {
          type: "CORRECT_TRANSACTION",
          reason: "Deficit of 4.50 USDC; submit corrected 5.00 USDC transaction.",
        },
      ],
    },
  };
}

export async function liveAuditVerify(
  task: string,
  workerId: string,
  workerOutput: string,
  baseUrl = process.env.VERAOS_API_URL || "http://localhost:3001",
  apiKey = process.env.VERAOS_API_KEY
): Promise<VeraVerifyResponse> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey) {
    headers["x-vera-key"] = apiKey;
  }

  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/v1/verify`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      task,
      worker: {
        id: workerId,
        name: "LangGraph Audit Agent",
        output: workerOutput,
      },
    }),
  });

  if (!res.ok) {
    const bodyText = await res.text();
    throw new Error(`VeraOS API error (${res.status}): ${bodyText}`);
  }

  return (await res.json()) as VeraVerifyResponse;
}

/** Node 1: Worker executes initial Stellar settlement action */
function executeWorkerNode(state: AuditGraphState): AuditGraphState {
  const txHash = TESTNET_UNDERPAID_TX;
  return {
    ...state,
    attempt: 1,
    txHash,
    workerOutput: `Disbursed 5 USDC to ${TESTNET_RECIPIENT}. TxHash: ${txHash}`,
    trace: [...state.trace, `execute_worker(attempt=1, tx=${txHash.slice(0, 8)}...)`],
  };
}

/** Node 2: VeraOS audit gate */
async function verifyWithVeraNode(
  state: AuditGraphState,
  verifyFn: AuditVerifyFn
): Promise<AuditGraphState> {
  const verdict = await verifyFn(state.task, state.workerId, state.workerOutput);
  const remediationReason = verdict.remediation?.directives?.[0]?.reason;
  return {
    ...state,
    verificationId: verdict.id,
    verdictStatus: verdict.verdict.status,
    remediationReason,
    trace: [
      ...state.trace,
      `verify_with_veraos(id=${verdict.id}, status=${verdict.verdict.status})`,
    ],
  };
}

/** Node 3: Worker remediates failed invariant using VeraOS directive */
function remediateWorkerNode(state: AuditGraphState): AuditGraphState {
  const nextAttempt = state.attempt + 1;
  const correctedTx = TESTNET_VERIFIED_TX;
  return {
    ...state,
    attempt: nextAttempt,
    txHash: correctedTx,
    workerOutput: `Remediated transfer of 5 USDC to ${TESTNET_RECIPIENT}. TxHash: ${correctedTx}`,
    trace: [
      ...state.trace,
      `remediate_worker(attempt=${nextAttempt}, tx=${correctedTx.slice(0, 8)}...)`,
    ],
  };
}

/** Node 4: Final settlement approval */
function settleTaskNode(state: AuditGraphState): AuditGraphState {
  return {
    ...state,
    settled: state.verdictStatus === "VERIFIED",
    trace: [...state.trace, `settle_task(settled=${state.verdictStatus === "VERIFIED"})`],
  };
}

/** Conditional edge router (LangGraph-style) */
function routeAfterVerification(
  state: AuditGraphState
): "settle_task" | "remediate_worker" {
  if (state.verdictStatus === "VERIFIED") {
    return "settle_task";
  }
  if (state.attempt < state.maxAttempts) {
    return "remediate_worker";
  }
  return "settle_task";
}

export async function runLangGraphAudit(
  mode: "mock" | "live",
  customVerifyFn?: AuditVerifyFn
): Promise<AuditGraphState> {
  const verifyFn: AuditVerifyFn =
    customVerifyFn ||
    (mode === "live"
      ? (task, workerId, output) => liveAuditVerify(task, workerId, output)
      : mockAuditVerify);

  let state: AuditGraphState = {
    task: `Send 5 USDC to ${TESTNET_RECIPIENT}.`,
    workerId: "langgraph-audit-agent-01",
    attempt: 0,
    maxAttempts: 2,
    workerOutput: "",
    txHash: "",
    verdictStatus: "PENDING",
    settled: false,
    trace: [],
  };

  state = executeWorkerNode(state);

  while (true) {
    state = await verifyWithVeraNode(state, verifyFn);
    const nextEdge = routeAfterVerification(state);
    if (nextEdge === "remediate_worker") {
      state = remediateWorkerNode(state);
      continue;
    }
    state = settleTaskNode(state);
    break;
  }

  return state;
}

const isDirectExecution =
  typeof process !== "undefined" &&
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));

if (isDirectExecution) {
  const mode: "mock" | "live" = process.argv.includes("--live") ? "live" : "mock";
  console.log(`[LangGraph + VeraOS] Running stateful audit graph in ${mode.toUpperCase()} mode...`);
  runLangGraphAudit(mode)
    .then((finalState) => {
      console.log(JSON.stringify(finalState, null, 2));
      if (!finalState.settled) {
        process.exitCode = 1;
      }
    })
    .catch((err: unknown) => {
      console.error("[LangGraph + VeraOS] Failed:", err);
      process.exitCode = 1;
    });
}
