import test from "node:test";
import assert from "node:assert/strict";
import { Networks } from "@stellar/stellar-sdk";
import { CheckEngine } from "../verification/checkEngine.js";
import { remediationEngine } from "../verification/remediationEngine.js";
import {
  getStellarNetworkConfig,
  detectDeclaredStellarNetwork,
  type NetworkProbeFn,
} from "../verification/stellarNetworkGuardrail.js";
import type { Requirement, WorkerClaim } from "../types/domain.js";

const TX_HASH = "0x5f9e2b1892f3900a41cd8a7b3c21a4de99f2b1892f3900a41cd8a7b3c21a4de";

test("Stellar Network Guardrail: resolves exact Mainnet and Testnet passphrases and endpoints", () => {
  const mainnet = getStellarNetworkConfig("mainnet");
  assert.equal(mainnet.passphrase, Networks.PUBLIC);
  assert.ok(mainnet.horizonUrl.includes("horizon.stellar.org"));
  assert.ok(mainnet.rpcUrl.includes("mainnet"));

  const testnet = getStellarNetworkConfig("testnet");
  assert.equal(testnet.passphrase, Networks.TESTNET);
  assert.ok(testnet.horizonUrl.includes("horizon-testnet.stellar.org"));
  assert.ok(testnet.rpcUrl.includes("testnet"));

  assert.equal(detectDeclaredStellarNetwork("Send 5 USDC on Stellar Mainnet"), "mainnet");
  assert.equal(detectDeclaredStellarNetwork("Send 5 USDC on Stellar Testnet"), "testnet");
});

test("Stellar Network Guardrail: rejects Testnet tx hash submitted for a Mainnet task with remediation", async () => {
  const engine = new CheckEngine();
  const req: Requirement = {
    id: "req_tx_mainnet",
    description: "Pay 5 USDC on Stellar Mainnet",
    type: "transaction",
    expected: { amount: 5, token: "USDC" },
    status: "pending",
  };
  const claims: WorkerClaim[] = [
    {
      id: "claim_tx_1",
      requirementId: "req_tx_mainnet",
      statement: `Sent 5 USDC on Stellar Testnet. TxHash: ${TX_HASH}`,
      value: { amount: 5, token: "USDC", txHash: TX_HASH },
      source: "worker",
    },
  ];

  const result = await engine.executeChecks([req], claims, {
    task: "Send 5 USDC to treasury on Stellar Mainnet",
    workerOutput: `Transferred 5 USDC on Stellar Testnet (https://stellar.expert/explorer/testnet/tx/${TX_HASH}). TxHash: ${TX_HASH}`,
  });

  assert.equal(result.checks[0]?.status, "failed");
  assert.ok(result.checks[0]?.explanation.includes("STELLAR_NETWORK_MISMATCH"));
  assert.ok(result.checks[0]?.explanation.includes("Stellar Mainnet"));
  assert.ok(result.checks[0]?.explanation.includes("Stellar Testnet"));

  const guardrailEvidence = result.evidence.find((e) => e.source === "stellar_network_guardrail");
  assert.ok(guardrailEvidence);
  assert.equal(guardrailEvidence.status, "failed");
  assert.equal(guardrailEvidence.metadata?.alert, "STELLAR_NETWORK_MISMATCH");

  const remediation = remediationEngine.generateRemediation(result.requirements, result.checks, 1, 3);
  assert.ok(remediation);
  assert.equal(remediation.directives[0]?.type, "CORRECT_TRANSACTION");
  assert.ok(remediation.directives[0]?.reason?.includes("STELLAR_NETWORK_MISMATCH"));
});

test("Stellar Network Guardrail: rejects Mainnet tx hash submitted for a Testnet task", async () => {
  const engine = new CheckEngine();
  const req: Requirement = {
    id: "req_tx_testnet",
    description: "Pay 5 USDC on Stellar Testnet",
    type: "transaction",
    expected: { amount: 5, token: "USDC" },
    status: "pending",
  };
  const claims: WorkerClaim[] = [
    {
      id: "claim_tx_2",
      requirementId: "req_tx_testnet",
      statement: `Sent 5 USDC on Stellar Mainnet. TxHash: ${TX_HASH}`,
      value: { amount: 5, token: "USDC", txHash: TX_HASH, network: "mainnet" },
      source: "worker",
    },
  ];

  const result = await engine.executeChecks([req], claims, {
    task: "Send 5 USDC on Stellar Testnet",
    workerOutput: `Sent 5 USDC on Stellar Mainnet. TxHash: ${TX_HASH}`,
  });

  assert.equal(result.checks[0]?.status, "failed");
  assert.ok(result.checks[0]?.explanation.includes("STELLAR_NETWORK_MISMATCH"));
});

test("Stellar Network Guardrail: detects cross-network tx via Horizon/RPC probe when output omits network name", async () => {
  const probe: NetworkProbeFn = async (_hash, network) => {
    if (network === "testnet") {
      return { exists: true, networkPassphrase: Networks.TESTNET };
    }
    return { exists: false };
  };

  const engine = new CheckEngine(undefined, probe);
  const req: Requirement = {
    id: "req_tx_probe",
    description: "Pay 5 USDC on Stellar Mainnet",
    type: "transaction",
    expected: { amount: 5, token: "USDC" },
    status: "pending",
  };
  const claims: WorkerClaim[] = [
    {
      id: "claim_tx_3",
      requirementId: "req_tx_probe",
      statement: `Sent 5 USDC. TxHash: ${TX_HASH}`,
      value: { amount: 5, token: "USDC", txHash: TX_HASH },
      source: "worker",
    },
  ];

  const result = await engine.executeChecks([req], claims, {
    task: "Send 5 USDC on Stellar Mainnet",
    workerOutput: `Sent 5 USDC. TxHash: ${TX_HASH}`,
  });

  assert.equal(result.checks[0]?.status, "failed");
  assert.ok(result.checks[0]?.explanation.includes("STELLAR_NETWORK_MISMATCH"));
});

test("Stellar Network Guardrail: allows matching network without false positive", async () => {
  const engine = new CheckEngine();
  const req: Requirement = {
    id: "req_tx_ok",
    description: "Pay 5 USDC on Stellar Testnet",
    type: "transaction",
    expected: { amount: 5, token: "USDC" },
    status: "pending",
  };
  const claims: WorkerClaim[] = [
    {
      id: "claim_tx_4",
      requirementId: "req_tx_ok",
      statement: `Sent 5 USDC on Stellar Testnet. TxHash: ${TX_HASH}`,
      value: { amount: 5, token: "USDC", txHash: TX_HASH, network: "testnet" },
      source: "worker",
    },
  ];

  const result = await engine.executeChecks([req], claims, {
    task: "Send 5 USDC on Stellar Testnet",
    workerOutput: `Sent 5 USDC on Stellar Testnet. TxHash: ${TX_HASH}`,
  });

  assert.equal(result.checks[0]?.status, "passed");
  assert.ok(!result.checks[0]?.explanation.includes("STELLAR_NETWORK_MISMATCH"));
});
