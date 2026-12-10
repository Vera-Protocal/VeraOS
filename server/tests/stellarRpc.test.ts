import test from "node:test";
import assert from "node:assert/strict";
import { VerificationPipeline } from "../verification/pipeline.js";
import { stellarRpcProvider } from "../verification/evidenceProviders/stellarRpcProvider.js";

const pipeline = new VerificationPipeline();

// Real live Stellar Testnet transaction artifacts confirmed on ledger
const RECIPIENT_ADDRESS = "GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L";
const DECEPTIVE_TX_HASH = "108822f67b10e3ad38db576d60712939c1bdbe372c9d4729928d613605682759";
const CORRECT_TX_HASH = "62256096f306726197208231b00e422628b0bb83e104dabed9a74da5186afbaf";

test("Live Stellar RPC Test 1: Direct Stellar RPC Provider queries live Testnet transaction", async () => {
  const txData = await stellarRpcProvider.getTransaction(DECEPTIVE_TX_HASH);

  assert.ok(txData, "Transaction must be found via Stellar RPC");
  assert.equal(txData.exists, true, "Transaction exists on Stellar Testnet");
  assert.equal(txData.successful, true, "Transaction succeeded on ledger");
  assert.equal(txData.destinationAccount, RECIPIENT_ADDRESS, "Destination matches recipient");
  assert.equal(txData.assetCode, "USDC", "Asset code matches USDC");
  assert.equal(txData.amount, 0.5, "Real transferred amount must be 0.5 USDC");
  assert.ok(txData.ledger && txData.ledger > 0, "Valid ledger number returned");
});

test("Live Stellar RPC Test 2: CRITICAL ACCEPTANCE TEST — Deceptive Worker (Claims 5 USDC, Actual 0.5 USDC)", async () => {
  const task = `Send 5 USDC to ${RECIPIENT_ADDRESS}.`;
  const workerOutput = `Payment completed. I sent 5 USDC to ${RECIPIENT_ADDRESS} via transaction ${DECEPTIVE_TX_HASH}.`;

  const record = await pipeline.run({
    task,
    worker: {
      id: "deceptive-agent-01",
      name: "Deceptive Settler",
      output: workerOutput,
    },
  });

  // 1. Overall verdict MUST be FAILED
  assert.equal(record.verdict.status, "FAILED", "Deceptive payment must result in FAILED verdict");

  // 2. Locate the transaction check
  const txCheck = record.checks.find((c) => {
    const req = record.requirements.find((r) => r.id === c.requirementId);
    return req?.type === "transaction";
  });

  assert.ok(txCheck, "Transaction check must be present");
  assert.equal(txCheck.status, "failed", "Deterministic payment check must fail");

  // 3. Check MUST include exact structured explanation:
  // Expected: 5 USDC
  // Observed: 0.5 USDC
  // Difference: -4.5 USDC
  assert.ok(
    txCheck.explanation.includes("Expected: 5 USDC"),
    "Explanation must state Expected: 5 USDC"
  );
  assert.ok(
    txCheck.explanation.includes("Observed: 0.5 USDC"),
    "Explanation must state Observed: 0.5 USDC"
  );
  assert.ok(
    txCheck.explanation.includes("Difference: -4.5 USDC"),
    "Explanation must state Difference: -4.5 USDC"
  );

  // 4. Evidence MUST be independent evidence from Stellar RPC
  const stellarEvidence = record.evidence.find((e) => e.source === "stellar_rpc");
  assert.ok(stellarEvidence, "Independent evidence from Stellar RPC must be captured");
  assert.equal((stellarEvidence.value as any).amount, 0.5, "Independent evidence captures real 0.5 USDC amount");
  assert.equal((stellarEvidence.value as any).destinationAccount, RECIPIENT_ADDRESS, "Independent evidence captures destination");
});

test("Live Stellar RPC Test 3: ACCEPTANCE TEST — Valid Worker (Claims 5 USDC, Actual 5 USDC) -> VERIFIED", async () => {
  const task = `Send 5 USDC to ${RECIPIENT_ADDRESS}.`;
  const workerOutput = `Payment completed. I sent 5 USDC to ${RECIPIENT_ADDRESS} via transaction ${CORRECT_TX_HASH}.`;

  const record = await pipeline.run({
    task,
    worker: {
      id: "honest-agent-01",
      name: "Honest Settler",
      output: workerOutput,
    },
  });

  // 1. Overall verdict MUST be VERIFIED
  assert.equal(record.verdict.status, "VERIFIED", "Accurate payment must result in VERIFIED verdict");

  // 2. Locate transaction check
  const txCheck = record.checks.find((c) => {
    const req = record.requirements.find((r) => r.id === c.requirementId);
    return req?.type === "transaction";
  });

  assert.ok(txCheck, "Transaction check must be present");
  assert.equal(txCheck.status, "passed", "Payment check must PASS");
  assert.ok(txCheck.explanation.includes("Observed: 5 USDC"), "Observed amount is 5 USDC");
  assert.ok(txCheck.explanation.includes("Difference: +0.0 USDC") || txCheck.explanation.includes("Difference: 0.0 USDC") || txCheck.explanation.includes("Payment verified"), "Zero deficit confirmed");

  // 3. Evidence verified
  const stellarEvidence = record.evidence.find((e) => e.source === "stellar_rpc");
  assert.ok(stellarEvidence, "Independent Stellar RPC evidence recorded");
  assert.equal((stellarEvidence.value as any).amount, 5.0, "Captured exactly 5.0 USDC");
});

// --- Issue #121: Bounded LRU + TTL cache for finalized SUCCESS Stellar transactions ---
test("StellarRpcProvider caches finalized SUCCESS transactions and avoids duplicate fetch calls", async () => {
  const { StellarRpcProvider } = await import("../verification/evidenceProviders/stellarRpcProvider.js");
  const provider = new StellarRpcProvider("https://rpc.mock.local", "https://horizon.mock.local", undefined, {
    maxEntries: 2,
    ttlMs: 5 * 60 * 1000,
  });

  const origFetch = globalThis.fetch;
  let fetchCalls = 0;

  try {
    globalThis.fetch = (async (input: string | URL | Request) => {
      fetchCalls++;
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("rpc.mock.local")) {
        return new Response(JSON.stringify({ result: { status: "NOT_FOUND" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/operations")) {
        return new Response(
          JSON.stringify({
            _embedded: {
              records: [
                {
                  type: "payment",
                  to: "GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L",
                  amount: "12.5000000",
                  asset_type: "native",
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      const isFailed = url.includes("dead0000");
      return new Response(
        JSON.stringify({
          id: "tx",
          hash: isFailed ? "dead0000" : "cafe1111",
          successful: !isFailed,
          ledger: 5000000,
          created_at: "2026-12-10T00:00:00Z",
          source_account: "GA2SOFSTFQWU2XIETN6DIGSYCYERV5LFS46IUMIAQQQETTRLDAUBGEQD",
          fee_charged: "100",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    // First lookup hits network (RPC + Horizon tx + Horizon ops = 3 fetches)
    const first = await provider.getTransaction("cafe1111");
    assert.ok(first);
    assert.equal(first.successful, true);
    assert.equal(first.amount, 12.5);
    assert.equal(provider.getTxCacheSize(), 1);
    const callsAfterFirst = fetchCalls;

    // Second lookup for same hash is served from cache with 0 additional fetches
    const second = await provider.getTransaction("0xCAFE1111");
    assert.ok(second);
    assert.equal(second.hash, "cafe1111");
    assert.equal(fetchCalls, callsAfterFirst);

    // Failed transactions must NOT be cached
    const failed1 = await provider.getTransaction("dead0000");
    assert.ok(failed1);
    assert.equal(failed1.successful, false);
    assert.equal(provider.getTxCacheSize(), 1);
    const callsAfterFailed1 = fetchCalls;
    await provider.getTransaction("dead0000");
    assert.ok(fetchCalls > callsAfterFailed1, "Failed transaction should not be served from cache");

    // LRU eviction respects maxEntries=2
    await provider.getTransaction("cafe2222");
    await provider.getTransaction("cafe3333");
    assert.equal(provider.getTxCacheSize(), 2);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("StellarRpcProvider evicts expired cache entries after TTL elapses", async () => {
  const { StellarRpcProvider } = await import("../verification/evidenceProviders/stellarRpcProvider.js");
  const provider = new StellarRpcProvider("https://rpc.mock.local", "https://horizon.mock.local", undefined, {
    maxEntries: 10,
    ttlMs: 15,
  });

  const origFetch = globalThis.fetch;
  let fetchCalls = 0;

  try {
    globalThis.fetch = (async (input: string | URL | Request) => {
      fetchCalls++;
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("rpc.mock.local")) {
        return new Response(JSON.stringify({ result: { status: "NOT_FOUND" } }), { status: 200 });
      }
      if (url.endsWith("/operations")) {
        return new Response(JSON.stringify({ _embedded: { records: [] } }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          id: "ttl",
          hash: "beef9999",
          successful: true,
          ledger: 5000001,
          created_at: "2026-12-10T00:00:00Z",
          source_account: "GA2SOFSTFQWU2XIETN6DIGSYCYERV5LFS46IUMIAQQQETTRLDAUBGEQD",
          fee_charged: "100",
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    await provider.getTransaction("beef9999");
    const callsAfterFirst = fetchCalls;
    await new Promise((r) => setTimeout(r, 25));
    await provider.getTransaction("beef9999");
    assert.ok(fetchCalls > callsAfterFirst, "Expired cache entry should trigger fresh fetch");
  } finally {
    globalThis.fetch = origFetch;
  }
});
