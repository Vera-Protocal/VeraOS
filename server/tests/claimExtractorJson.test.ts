import test from "node:test";
import assert from "node:assert/strict";
import { claimExtractor } from "../verification/claimExtractor.js";
import { requirementExtractor } from "../verification/requirementExtractor.js";

test("ClaimExtractor JSON: parses pure nested JSON agent payment receipt", () => {
  const reqs = requirementExtractor.extract("Pay 5 USDC to GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
  const jsonOutput = JSON.stringify({
    action: "stellar_payment",
    status: "ok",
    details: {
      txHash: "62256096f306726197208231b00e422628b0bb83e104dabed9a74da5186afbaf",
      amount: "5.0",
      asset: "USDC",
      recipient: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    },
  });

  const claims = claimExtractor.extract(jsonOutput, reqs);
  assert.equal(claims.length, 1);
  const val = claims[0].value as Record<string, unknown>;
  assert.equal(val.amount, 5);
  assert.equal(val.token, "USDC");
  assert.equal(val.txHash, "62256096f306726197208231b00e422628b0bb83e104dabed9a74da5186afbaf");
  assert.equal(val.recipient, "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
  assert.equal(val.parsedFromJson, true);
});

test("ClaimExtractor JSON: parses Markdown fenced JSON code blocks with multi-step protocol TVLs", () => {
  const reqs = requirementExtractor.extract("Find 3 lending protocols on Base with TVL above $10M");
  const output = [
    "Here are the structured research findings:",
    "```json",
    JSON.stringify([
      { protocol: "Moonwell", tvl: "$45M" },
      { protocol: "Seamless Protocol", tvl: 12_000_000 },
      { protocol: "Aave V3", tvl: "$120M" },
    ]),
    "```",
  ].join("\n");

  const claims = claimExtractor.extract(output, reqs);
  assert.equal(claims.length, 3);
  assert.equal((claims[0].value as Record<string, unknown>).protocol, "Moonwell");
  assert.equal((claims[0].value as Record<string, unknown>).tvl, 45_000_000);
  assert.equal((claims[1].value as Record<string, unknown>).protocol, "Seamless");
});

test("ClaimExtractor JSON: parses embedded JSON inside conversational agent chatter", () => {
  const reqs = requirementExtractor.extract("Swap 50 USDC for XLM on Soroswap with slippage <= 1%");
  const output =
    'Step 1 complete. Tool receipt: {"dex":"Soroswap","inputAmount":50,"inputToken":"USDC","outputAmount":425,"outputToken":"XLM","slippage":0.42,"txHash":"0x9c4f1a28a4de99f2b1892f3900a41cd"} — ready for verification.';

  const claims = claimExtractor.extract(output, reqs);
  assert.equal(claims.length, 2);
  const tradeVal = claims[0].value as Record<string, unknown>;
  assert.equal(tradeVal.inputAmount, 50);
  assert.equal(tradeVal.outputAmount, 425);
  assert.equal(tradeVal.dex, "Soroswap");
  assert.equal(tradeVal.txHash, "0x9c4f1a28a4de99f2b1892f3900a41cd");
});

test("ClaimExtractor JSON: gracefully falls back to text regex when JSON is malformed", () => {
  const reqs = requirementExtractor.extract("Send 5 USDC");
  const malformed = '{"broken": [1, 2, } I completed the payment and sent 5 USDC. TxHash: 0x5f9e2b1892f3900a41cd8a7b3c21a4de99f2b1892f3900a41cd8a7b3c21a4de';
  const claims = claimExtractor.extract(malformed, reqs);
  assert.equal(claims.length, 1);
  const val = claims[0].value as Record<string, unknown>;
  assert.equal(val.amount, 5);
  assert.equal(val.token, "USDC");
  assert.equal(val.txHash, "0x5f9e2b1892f3900a41cd8a7b3c21a4de99f2b1892f3900a41cd8a7b3c21a4de");
});
