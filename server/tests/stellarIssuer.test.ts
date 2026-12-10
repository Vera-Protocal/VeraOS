import test from "node:test";
import assert from "node:assert/strict";
import {
  stellarRpcProvider,
  KNOWN_STELLAR_ASSET_ISSUERS,
  isAuthorizedStellarAssetIssuer,
} from "../verification/evidenceProviders/stellarRpcProvider.js";
import { requirementExtractor } from "../verification/requirementExtractor.js";
import { verificationPipeline } from "../verification/pipeline.js";

const CIRCLE_TESTNET_ISSUER = KNOWN_STELLAR_ASSET_ISSUERS.USDC[0];
const SPOOFED_ISSUER = "GFAKEISSUER999999999999999999999999999999999999999999999";

test("Stellar Asset Issuer: rejects spoofed USDC asset from unauthorized issuer", async () => {
  const txHash = "0xaaa1111111111111111111111111111111111111111111111111111111111111";
  stellarRpcProvider.registerMockTransaction(txHash, {
    exists: true,
    successful: true,
    assetCode: "USDC",
    assetIssuer: SPOOFED_ISSUER,
    amount: 5.0,
    destinationAccount: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  });

  const res = await stellarRpcProvider.verifyPayment(txHash, 5.0, "USDC");
  assert.equal(res.successful, false);
  assert.ok(res.failureReason?.includes("Unauthorized USDC asset issuer"));
});

test("Stellar Asset Issuer: accepts canonical Circle USDC issuer and rejects unauthorized trustline", async () => {
  const validHash = "0xbbb2222222222222222222222222222222222222222222222222222222222222";
  stellarRpcProvider.registerMockTransaction(validHash, {
    exists: true,
    successful: true,
    assetCode: "USDC",
    assetIssuer: CIRCLE_TESTNET_ISSUER,
    trustlineAuthorized: true,
    amount: 5.0,
  });

  const okRes = await stellarRpcProvider.verifyPayment(validHash, 5.0, "USDC", undefined, CIRCLE_TESTNET_ISSUER);
  assert.equal(okRes.successful, true);
  assert.equal(okRes.assetIssuer, CIRCLE_TESTNET_ISSUER);

  const unauthHash = "0xccc3333333333333333333333333333333333333333333333333333333333333";
  stellarRpcProvider.registerMockTransaction(unauthHash, {
    exists: true,
    successful: true,
    assetCode: "USDC",
    assetIssuer: CIRCLE_TESTNET_ISSUER,
    trustlineAuthorized: false,
    amount: 5.0,
  });
  const unauthRes = await stellarRpcProvider.verifyPayment(unauthHash, 5.0, "USDC");
  assert.equal(unauthRes.successful, false);
  assert.ok(unauthRes.failureReason?.includes("Trustline authorization failed"));
});

test("Stellar Asset Issuer: RequirementExtractor parses expectedIssuer and pipeline fails on spoofed issuer", async () => {
  const prompt = `Send 5 USDC from issuer ${CIRCLE_TESTNET_ISSUER}`;
  const reqs = requirementExtractor.extract(prompt);
  const txReq = reqs.find((r) => r.type === "transaction");
  assert.ok(txReq);
  assert.equal((txReq?.expected as Record<string, unknown>).issuer, CIRCLE_TESTNET_ISSUER);

  const spoofTx = "0xddd4444444444444444444444444444444444444444444444444444444444444";
  stellarRpcProvider.registerMockTransaction(spoofTx, {
    exists: true,
    successful: true,
    assetCode: "USDC",
    assetIssuer: SPOOFED_ISSUER,
    amount: 5.0,
  });

  const record = await verificationPipeline.run({
    task: prompt,
    worker: {
      id: "deceptive_issuer_bot",
      output: `I sent 5 USDC. TxHash: ${spoofTx}`,
    },
  });

  assert.equal(record.verdict.status, "FAILED");
  assert.equal(isAuthorizedStellarAssetIssuer("XLM").valid, true);
});
