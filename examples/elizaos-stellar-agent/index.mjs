#!/usr/bin/env node
/**
 * ElizaOS-style Stellar settlement agent example for VeraOS.
 * Supports offline --mock mode and --live mode against a VeraOS REST API.
 */

const mode = process.argv.includes("--live") ? "live" : "mock";
const baseUrl = (process.env.VERA_API_URL || "http://localhost:5173").replace(/\/+$/, "");
const apiKey = process.env.VERA_API_KEY || "";
const destination =
  process.env.VERA_DESTINATION || "GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L";
const initialTxHash =
  process.env.VERA_TX_HASH ||
  "108822f67b10e3ad38db576d60712939c1bdbe372c9d4729928d613605682759";
const correctedTxHash =
  process.env.VERA_CORRECTED_TX_HASH ||
  "62256096f306726197208231b00e422628b0bb83e104dabed9a74da5186afbaf";

function buildHeaders() {
  const headers = { "Content-Type": "application/json" };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

async function submitVerification(payload) {
  if (mode === "mock") {
    return {
      verificationId: "V-MOCK-101",
      id: "v_mock_elizaos_001",
      status: "FAILED",
      task: payload.task,
      verdict: {
        status: "FAILED",
        passedCount: 0,
        failedCount: 1,
        unverifiableCount: 0,
        summary: "VERIFICATION FAILED: 1 of 1 invariants breached.",
        failureReasons: ["Payment deficit: -4.50 USDC"],
      },
      remediation: {
        attempt: 1,
        maxAttempts: 3,
        directives: [
          {
            id: "rem_1",
            type: "CORRECT_TRANSACTION",
            directive: `Worker must execute a supplemental transfer of 4.50 USDC to ${destination}.`,
          },
        ],
      },
    };
  }

  const res = await fetch(`${baseUrl}/v1/verify`, {
    method: "POST",
    headers: buildHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`POST /v1/verify failed (${res.status}): ${body}`);
  }
  return res.json();
}

async function resubmitVerification(verificationId, correctedWorkerOutput) {
  if (mode === "mock") {
    return {
      verificationId,
      id: "v_mock_elizaos_001",
      status: "VERIFIED",
      verdict: {
        status: "VERIFIED",
        passedCount: 1,
        failedCount: 0,
        unverifiableCount: 0,
        summary: "VERIFICATION PASSED: Stellar Testnet settlement confirmed.",
        failureReasons: [],
      },
      correctedWorkerOutput,
    };
  }

  const res = await fetch(`${baseUrl}/v1/verify/${encodeURIComponent(verificationId)}/resubmit`, {
    method: "POST",
    headers: buildHeaders(),
    body: JSON.stringify({ correctedWorkerOutput }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`POST /v1/verify/${verificationId}/resubmit failed (${res.status}): ${body}`);
  }
  return res.json();
}

async function main() {
  const payload = {
    task: `Send 5 USDC to ${destination}.`,
    worker: {
      id: "elizaos-stellar-agent-01",
      name: "ElizaOS Settlement Agent",
      output: `Payment completed. Sent 5 USDC via Stellar Testnet tx ${initialTxHash}.`,
    },
  };

  console.log(`[elizaos-stellar-agent] mode=${mode} api=${baseUrl}`);
  const initial = await submitVerification(payload);
  const verdictStatus = initial?.verdict?.status || initial?.status || "UNKNOWN";
  const recordId = initial?.id || initial?.verificationId || "unknown";
  console.log(`[verify] id=${recordId} status=${verdictStatus}`);

  if (verdictStatus === "VERIFIED") {
    console.log("[done] Work verified on first submission.");
    return;
  }

  const directives = initial?.remediation?.directives || [];
  for (const d of directives) {
    console.log(`[remediation] ${d.type}: ${d.directive}`);
  }

  const correctedOutput = `Sent 5 USDC total via Stellar Testnet tx ${correctedTxHash}.`;
  const resubmitted = await resubmitVerification(recordId, correctedOutput);
  const finalStatus = resubmitted?.verdict?.status || resubmitted?.status || "UNKNOWN";
  console.log(`[resubmit] id=${recordId} status=${finalStatus}`);

  if (finalStatus !== "VERIFIED") {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[error] ${err.message}`);
  process.exit(1);
});
