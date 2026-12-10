import { Networks } from "@stellar/stellar-sdk";
import type { Evidence, Requirement, WorkerClaim } from "../types/domain.js";
import type { VerificationContext } from "./evidenceProviders/provider.js";

export type StellarNetworkName = "mainnet" | "testnet";

export interface StellarNetworkConfig {
  network: StellarNetworkName;
  passphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  explorerBaseUrl: string;
}

export interface NetworkGuardrailResult {
  mismatch: boolean;
  expectedNetwork: StellarNetworkName;
  expectedPassphrase: string;
  expectedRpcUrl: string;
  expectedHorizonUrl: string;
  observedNetwork?: StellarNetworkName;
  observedPassphrase?: string;
  reason?: string;
  remediationHint?: string;
  evidence?: Evidence;
}

export type NetworkProbeFn = (
  txHash: string,
  network: StellarNetworkName,
  config: StellarNetworkConfig
) => Promise<{ exists: boolean; networkPassphrase?: string }>;

export function getStellarNetworkConfig(network: StellarNetworkName): StellarNetworkConfig {
  if (network === "mainnet") {
    return {
      network: "mainnet",
      passphrase: process.env.STELLAR_MAINNET_PASSPHRASE || Networks.PUBLIC,
      rpcUrl: process.env.STELLAR_MAINNET_RPC_URL || "https://mainnet.sorobanrpc.com",
      horizonUrl: process.env.STELLAR_MAINNET_HORIZON_URL || "https://horizon.stellar.org",
      explorerBaseUrl: "https://stellar.expert/explorer/public/tx",
    };
  }
  return {
    network: "testnet",
    passphrase: process.env.STELLAR_TESTNET_PASSPHRASE || Networks.TESTNET,
    rpcUrl: process.env.STELLAR_TESTNET_RPC_URL || "https://soroban-testnet.stellar.org",
    horizonUrl: process.env.STELLAR_TESTNET_HORIZON_URL || "https://horizon-testnet.stellar.org",
    explorerBaseUrl: "https://stellar.expert/explorer/testnet/tx",
  };
}

export function normalizeNetworkName(input?: string): StellarNetworkName | undefined {
  if (!input) return undefined;
  const lower = input.trim().toLowerCase();
  if (
    lower === "mainnet" ||
    lower === "public" ||
    lower === "pubnet" ||
    lower.includes("public global stellar network") ||
    lower.includes("stellar mainnet") ||
    lower.includes("horizon.stellar.org") ||
    lower.includes("mainnet.sorobanrpc.com") ||
    lower.includes("explorer/public")
  ) {
    return "mainnet";
  }
  if (
    lower === "testnet" ||
    lower === "test" ||
    lower.includes("test sdf network") ||
    lower.includes("stellar testnet") ||
    lower.includes("horizon-testnet.stellar.org") ||
    lower.includes("soroban-testnet.stellar.org") ||
    lower.includes("explorer/testnet")
  ) {
    return "testnet";
  }
  return undefined;
}

export function detectDeclaredStellarNetwork(
  task: string,
  context?: VerificationContext
): StellarNetworkName | undefined {
  const fromOption = normalizeNetworkName(context?.options?.stellarNetwork);
  if (fromOption) return fromOption;

  const fromPassphrase = normalizeNetworkName(context?.options?.networkPassphrase);
  if (fromPassphrase) return fromPassphrase;

  const lower = task.toLowerCase();
  if (/\b(?:mainnet|pubnet|public\s+network|production\s+stellar)\b/i.test(lower)) {
    return "mainnet";
  }
  if (/\b(?:testnet|test\s+network|sdf\s+test)\b/i.test(lower)) {
    return "testnet";
  }
  return undefined;
}

export function detectObservedStellarNetwork(
  workerOutput: string,
  claims: WorkerClaim[],
  evidence: Evidence[]
): { network?: StellarNetworkName; passphrase?: string; source?: string } {
  // 1. Check explicit networkPassphrase in evidence metadata/values
  for (const ev of evidence) {
    const meta = ev.metadata as Record<string, unknown> | undefined;
    const val = ev.value as Record<string, unknown> | undefined;

    const passphrase =
      (typeof meta?.networkPassphrase === "string" && meta.networkPassphrase) ||
      (typeof val?.networkPassphrase === "string" && val.networkPassphrase) ||
      undefined;
    if (passphrase) {
      const normalized = normalizeNetworkName(passphrase);
      if (normalized) {
        return { network: normalized, passphrase, source: `evidence:${ev.id}` };
      }
    }
  }

  // 2. Check structured worker claims
  for (const claim of claims) {
    const val = claim.value as Record<string, unknown> | undefined;
    if (val) {
      const candidate =
        (typeof val.networkPassphrase === "string" && val.networkPassphrase) ||
        (typeof val.network === "string" && val.network) ||
        (typeof val.explorerUrl === "string" && val.explorerUrl) ||
        undefined;
      if (candidate) {
        const normalized = normalizeNetworkName(candidate);
        if (normalized) {
          return {
            network: normalized,
            passphrase: getStellarNetworkConfig(normalized).passphrase,
            source: `claim:${claim.id}`,
          };
        }
      }
    }
  }

  // 3. Check raw worker output for explicit network markers or explorer/horizon URLs
  const lower = workerOutput.toLowerCase();
  if (
    lower.includes("horizon-testnet.stellar.org") ||
    lower.includes("soroban-testnet.stellar.org") ||
    lower.includes("explorer/testnet") ||
    lower.includes("test sdf network") ||
    /\bstellar\s+testnet\b/i.test(lower) ||
    /\bon\s+testnet\b/i.test(lower) ||
    /\bnetwork\s*:\s*testnet\b/i.test(lower)
  ) {
    return {
      network: "testnet",
      passphrase: Networks.TESTNET,
      source: "worker_output",
    };
  }

  if (
    lower.includes("horizon.stellar.org") ||
    lower.includes("mainnet.sorobanrpc.com") ||
    lower.includes("explorer/public") ||
    lower.includes("public global stellar network") ||
    /\bstellar\s+mainnet\b/i.test(lower) ||
    /\bon\s+mainnet\b/i.test(lower) ||
    /\bnetwork\s*:\s*mainnet\b/i.test(lower)
  ) {
    return {
      network: "mainnet",
      passphrase: Networks.PUBLIC,
      source: "worker_output",
    };
  }

  return {};
}

export async function evaluateStellarNetworkGuardrail(
  requirement: Requirement,
  claims: WorkerClaim[],
  context: VerificationContext,
  existingEvidence: Evidence[],
  networkProbe?: NetworkProbeFn
): Promise<NetworkGuardrailResult | null> {
  if (
    requirement.type !== "transaction" &&
    requirement.type !== "trade" &&
    requirement.type !== "slippage" &&
    requirement.type !== "ecosystem"
  ) {
    return null;
  }

  const expectedNetwork = detectDeclaredStellarNetwork(context.task, context);
  if (!expectedNetwork) {
    return null;
  }

  const expectedConfig = getStellarNetworkConfig(expectedNetwork);
  const oppositeNetwork: StellarNetworkName = expectedNetwork === "mainnet" ? "testnet" : "mainnet";
  const oppositeConfig = getStellarNetworkConfig(oppositeNetwork);

  let observed = detectObservedStellarNetwork(context.workerOutput, claims, existingEvidence);

  // Extract txHash if available so we can probe opposite network when a probe is supplied
  const txClaim = claims.find(
    (c) => c.value && typeof (c.value as { txHash?: string }).txHash === "string"
  );
  const txHash = (txClaim?.value as { txHash?: string } | undefined)?.txHash;

  if (!observed.network && txHash && networkProbe) {
    const [expectedCheck, oppositeCheck] = await Promise.all([
      networkProbe(txHash, expectedNetwork, expectedConfig).catch(() => ({ exists: false })),
      networkProbe(txHash, oppositeNetwork, oppositeConfig).catch(() => ({ exists: false })),
    ]);

    if (!expectedCheck.exists && oppositeCheck.exists) {
      observed = {
        network: oppositeNetwork,
        passphrase:
          ("networkPassphrase" in oppositeCheck && oppositeCheck.networkPassphrase) ||
          oppositeConfig.passphrase,
        source: `horizon_probe:${oppositeConfig.horizonUrl}`,
      };
    } else if (expectedCheck.exists) {
      const returnedPassphrase =
        "networkPassphrase" in expectedCheck ? expectedCheck.networkPassphrase : undefined;
      if (returnedPassphrase && returnedPassphrase !== expectedConfig.passphrase) {
        observed = {
          network: normalizeNetworkName(returnedPassphrase) || oppositeNetwork,
          passphrase: returnedPassphrase,
          source: `horizon_probe:${expectedConfig.horizonUrl}`,
        };
      } else {
        observed = {
          network: expectedNetwork,
          passphrase: expectedConfig.passphrase,
          source: `horizon_probe:${expectedConfig.horizonUrl}`,
        };
      }
    }
  }

  if (observed.network && observed.network !== expectedNetwork) {
    const observedConfig = getStellarNetworkConfig(observed.network);
    const expectedLabel = expectedNetwork === "mainnet" ? "Stellar Mainnet" : "Stellar Testnet";
    const observedLabel = observed.network === "mainnet" ? "Stellar Mainnet" : "Stellar Testnet";
    const reason =
      `STELLAR_NETWORK_MISMATCH: Task requires ${expectedLabel} (${expectedConfig.passphrase}), ` +
      `but submitted transaction/evidence belongs to ${observedLabel} (${observed.passphrase || observedConfig.passphrase}).`;
    const remediationHint =
      `Submit a valid transaction executed on ${expectedLabel} (Horizon: ${expectedConfig.horizonUrl}, ` +
      `RPC: ${expectedConfig.rpcUrl}) and resubmit with the ${expectedLabel} transaction hash.`;

    const evidence: Evidence = {
      id: `ev_network_guardrail_${requirement.id}`,
      type: "blockchain",
      source: "stellar_network_guardrail",
      claim: `Network guardrail check (${expectedLabel} vs ${observedLabel})`,
      value: {
        expectedNetwork,
        expectedPassphrase: expectedConfig.passphrase,
        expectedHorizonUrl: expectedConfig.horizonUrl,
        expectedRpcUrl: expectedConfig.rpcUrl,
        observedNetwork: observed.network,
        observedPassphrase: observed.passphrase || observedConfig.passphrase,
        txHash,
      },
      strength: "strong",
      status: "failed",
      metadata: {
        alert: "STELLAR_NETWORK_MISMATCH",
        expectedNetwork,
        observedNetwork: observed.network,
        detectedVia: observed.source,
      },
    };

    return {
      mismatch: true,
      expectedNetwork,
      expectedPassphrase: expectedConfig.passphrase,
      expectedRpcUrl: expectedConfig.rpcUrl,
      expectedHorizonUrl: expectedConfig.horizonUrl,
      observedNetwork: observed.network,
      observedPassphrase: observed.passphrase || observedConfig.passphrase,
      reason,
      remediationHint,
      evidence,
    };
  }

  return {
    mismatch: false,
    expectedNetwork,
    expectedPassphrase: expectedConfig.passphrase,
    expectedRpcUrl: expectedConfig.rpcUrl,
    expectedHorizonUrl: expectedConfig.horizonUrl,
    observedNetwork: observed.network,
    observedPassphrase: observed.passphrase,
  };
}
