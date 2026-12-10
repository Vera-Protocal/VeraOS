import { defaultVeraDb } from "../db/database.js";

export interface DependencyCheckResult {
  status: "ok" | "error";
  latencyMs: number;
  url?: string;
  error?: string;
}

export interface ReadinessReport {
  status: "ready" | "degraded";
  timestamp: string;
  version: string;
  checks: {
    horizon: DependencyCheckResult;
    sorobanRpc: DependencyCheckResult;
    database: DependencyCheckResult;
  };
}

export interface ReadinessProbeOptions {
  horizonUrl?: string;
  rpcUrl?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  dbProbe?: () => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 2000;

async function probeHorizon(
  horizonUrl: string,
  timeoutMs: number,
  fetchFn: typeof fetch
): Promise<DependencyCheckResult> {
  const start = Date.now();
  const target = `${horizonUrl.replace(/\/+$/, "")}/`;
  try {
    const res = await fetchFn(target, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return {
        status: "error",
        latencyMs: Date.now() - start,
        url: target,
        error: `HTTP ${res.status}`,
      };
    }
    return { status: "ok", latencyMs: Date.now() - start, url: target };
  } catch (err) {
    return {
      status: "error",
      latencyMs: Date.now() - start,
      url: target,
      error: err instanceof Error ? err.message : "Horizon probe failed",
    };
  }
}

async function probeSorobanRpc(
  rpcUrl: string,
  timeoutMs: number,
  fetchFn: typeof fetch
): Promise<DependencyCheckResult> {
  const start = Date.now();
  try {
    const res = await fetchFn(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return {
        status: "error",
        latencyMs: Date.now() - start,
        url: rpcUrl,
        error: `HTTP ${res.status}`,
      };
    }
    const payload = (await res.json()) as {
      result?: { status?: string };
      error?: { message?: string };
    };
    if (payload.error) {
      return {
        status: "error",
        latencyMs: Date.now() - start,
        url: rpcUrl,
        error: payload.error.message || "RPC returned error",
      };
    }
    if (payload.result?.status && payload.result.status !== "healthy") {
      return {
        status: "error",
        latencyMs: Date.now() - start,
        url: rpcUrl,
        error: `Unhealthy RPC status: ${payload.result.status}`,
      };
    }
    return { status: "ok", latencyMs: Date.now() - start, url: rpcUrl };
  } catch (err) {
    return {
      status: "error",
      latencyMs: Date.now() - start,
      url: rpcUrl,
      error: err instanceof Error ? err.message : "Soroban RPC probe failed",
    };
  }
}

async function probeDatabase(
  timeoutMs: number,
  dbProbe?: () => Promise<void>
): Promise<DependencyCheckResult> {
  const start = Date.now();
  const runProbe =
    dbProbe ??
    (async () => {
      await defaultVeraDb.listVerifications(1, 0);
    });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      runProbe(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Database health check timed out")), timeoutMs);
      }),
    ]);
    return { status: "ok", latencyMs: Date.now() - start };
  } catch (err) {
    return {
      status: "error",
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : "Database probe failed",
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function runReadinessChecks(
  options: ReadinessProbeOptions = {}
): Promise<ReadinessReport> {
  const horizonUrl =
    options.horizonUrl || process.env.STELLAR_HORIZON_URL || "https://horizon-testnet.stellar.org";
  const rpcUrl =
    options.rpcUrl || process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchFn = options.fetchFn ?? fetch;

  const [horizon, sorobanRpc, database] = await Promise.all([
    probeHorizon(horizonUrl, timeoutMs, fetchFn),
    probeSorobanRpc(rpcUrl, timeoutMs, fetchFn),
    probeDatabase(timeoutMs, options.dbProbe),
  ]);

  const allHealthy =
    horizon.status === "ok" && sorobanRpc.status === "ok" && database.status === "ok";

  return {
    status: allHealthy ? "ready" : "degraded",
    timestamp: new Date().toISOString(),
    version: "0.2.0",
    checks: {
      horizon,
      sorobanRpc,
      database,
    },
  };
}

let customReadinessRunner: ((options?: ReadinessProbeOptions) => Promise<ReadinessReport>) | null =
  null;

export function setReadinessRunnerForTest(
  runner: ((options?: ReadinessProbeOptions) => Promise<ReadinessReport>) | null
): void {
  customReadinessRunner = runner;
}

export function getReadinessReport(options?: ReadinessProbeOptions): Promise<ReadinessReport> {
  return customReadinessRunner ? customReadinessRunner(options) : runReadinessChecks(options);
}
