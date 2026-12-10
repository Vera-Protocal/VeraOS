import test from "node:test";
import assert from "node:assert/strict";
import { requirementExtractor } from "../verification/requirementExtractor.js";
import { stellarRpcProvider } from "../verification/evidenceProviders/stellarRpcProvider.js";
import { verificationPipeline } from "../verification/pipeline.js";

const SAMPLE_MUXED = "MAAAAAAAAAAAAAB7BQ2L7E5NBWMXDUCMZSIPOBKRDSBYVLMXGSSKF6YNPIB7Y77ITLVL6";

test("Stellar Memo & Muxed: RequirementExtractor parses memo and M... muxed account destination", () => {
  const prompt = `Send 10 USDC to ${SAMPLE_MUXED} with memo "INV-2026-099"`;
  const reqs = requirementExtractor.extract(prompt);
  const txReq = reqs.find((r) => r.type === "transaction");
  assert.ok(txReq);
  const expected = txReq.expected as Record<string, unknown>;
  assert.equal(expected.recipient, SAMPLE_MUXED);
  assert.equal(expected.memo, "INV-2026-099");
});

test("Stellar Memo & Muxed: fails on missing memo and wrong memo", async () => {
  const missingMemoTx = "0x1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa";
  stellarRpcProvider.registerMockTransaction(missingMemoTx, {
    exists: true,
    successful: true,
    assetCode: "USDC",
    amount: 10,
    destinationAccount: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  });

  const missingRes = await stellarRpcProvider.verifyPayment(missingMemoTx, 10, "USDC", undefined, "CUSTODY-42");
  assert.equal(missingRes.successful, false);
  assert.ok(missingRes.failureReason?.includes("Missing required Stellar memo"));

  const wrongMemoTx = "0x2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb";
  stellarRpcProvider.registerMockTransaction(wrongMemoTx, {
    exists: true,
    successful: true,
    assetCode: "USDC",
    amount: 10,
    memo: "WRONG-99",
    memoType: "text",
  });

  const wrongRes = await stellarRpcProvider.verifyPayment(wrongMemoTx, 10, "USDC", undefined, "CUSTODY-42");
  assert.equal(wrongRes.successful, false);
  assert.ok(wrongRes.failureReason?.includes("Memo mismatch"));
});

test("Stellar Memo & Muxed: verifies matching MEMO_ID and M... muxed destination end-to-end", async () => {
  const okTx = "0x3333cccc3333cccc3333cccc3333cccc3333cccc3333cccc3333cccc3333cccc";
  stellarRpcProvider.registerMockTransaction(okTx, {
    exists: true,
    successful: true,
    assetCode: "USDC",
    amount: 10,
    destinationAccount: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    destinationMuxedAccount: SAMPLE_MUXED,
    memo: "987654321",
    memoType: "id",
  });

  const record = await verificationPipeline.run({
    task: `Transfer 10 USDC to ${SAMPLE_MUXED} with MEMO_ID 987654321`,
    worker: {
      id: "custody_payout_bot",
      output: `Transferred 10 USDC to ${SAMPLE_MUXED}. TxHash: ${okTx}`,
    },
  });

  assert.equal(record.verdict.status, "VERIFIED");

  // Mismatched muxed destination must fail
  const mismatchRes = await stellarRpcProvider.verifyPayment(
    okTx,
    10,
    "USDC",
    "MBBBBBBBBBBBB7BQ2L7E5NBWMXDUCMZSIPOBKRDSBYVLMXGSSKF6YNPIB7Y77ITLVL6",
    "987654321"
  );
  assert.equal(mismatchRes.successful, false);
  assert.ok(mismatchRes.failureReason?.includes("Recipient mismatch"));
});
