import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { performance } from "node:perf_hooks";
import { handleApiRequest } from "../server/api/routes.js";

export interface BenchmarkSummary {
  concurrency: number;
  totalRequests: number;
  succeeded: number;
  failed: number;
  errorRatePct: number;
  totalDurationMs: number;
  throughputReqPerSec: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  heapDeltaMb: number;
  rssDeltaMb: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function parseArg(flag: string, fallback: number): number {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) {
    const parsed = Number.parseInt(process.argv[idx + 1], 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallback;
}

async function startLocalServer(): Promise<{ server: Server; baseUrl: string }> {
  const server = createServer(async (req, res) => {
    const handled = await handleApiRequest(req, res);
    if (!handled) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Endpoint not found" }));
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

export async function runBenchmark(options?: {
  concurrency?: number;
  totalRequests?: number;
  targetUrl?: string;
}): Promise<BenchmarkSummary> {
  const concurrency = options?.concurrency ?? 50;
  const totalRequests = options?.totalRequests ?? concurrency;

  let localServer: Server | undefined;
  let baseUrl = options?.targetUrl;
  if (!baseUrl) {
    const started = await startLocalServer();
    localServer = started.server;
    baseUrl = started.baseUrl;
  }

  const endpoint = `${baseUrl.replace(/\/$/, "")}/v1/verify`;
  const payload = JSON.stringify({
    task: "Return 3 Stellar ecosystem projects",
    worker: {
      id: "bench_agent",
      name: "Benchmark Agent",
      output: "1. Soroban\n2. Blend\n3. Aquarius",
    },
    options: { maxAttempts: 1 },
  });

  const memBefore = process.memoryUsage();
  const latencies: number[] = [];
  let succeeded = 0;
  let failed = 0;
  let nextIndex = 0;

  const startAll = performance.now();

  async function workerLoop(): Promise<void> {
    while (true) {
      const idx = nextIndex++;
      if (idx >= totalRequests) return;
      const t0 = performance.now();
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
        });
        await res.arrayBuffer();
        const elapsed = performance.now() - t0;
        latencies.push(elapsed);
        if (res.status >= 200 && res.status < 300) {
          succeeded++;
        } else {
          failed++;
        }
      } catch {
        latencies.push(performance.now() - t0);
        failed++;
      }
    }
  }

  try {
    const workers = Array.from({ length: Math.min(concurrency, totalRequests) }, () => workerLoop());
    await Promise.all(workers);
  } finally {
    if (localServer) {
      await new Promise<void>((resolve) => localServer.close(() => resolve()));
    }
  }

  const totalDurationMs = performance.now() - startAll;
  const memAfter = process.memoryUsage();
  const sorted = [...latencies].sort((a, b) => a - b);

  return {
    concurrency,
    totalRequests,
    succeeded,
    failed,
    errorRatePct: Number(((failed / Math.max(1, totalRequests)) * 100).toFixed(2)),
    totalDurationMs: Number(totalDurationMs.toFixed(2)),
    throughputReqPerSec: Number(((totalRequests / Math.max(1, totalDurationMs)) * 1000).toFixed(2)),
    p50Ms: Number(percentile(sorted, 50).toFixed(2)),
    p95Ms: Number(percentile(sorted, 95).toFixed(2)),
    p99Ms: Number(percentile(sorted, 99).toFixed(2)),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
    heapDeltaMb: Number(((memAfter.heapUsed - memBefore.heapUsed) / (1024 * 1024)).toFixed(2)),
    rssDeltaMb: Number(((memAfter.rss - memBefore.rss) / (1024 * 1024)).toFixed(2)),
  };
}

if (process.argv[1] && process.argv[1].endsWith("benchmark.ts")) {
  const concurrency = parseArg("--concurrency", 50);
  const totalRequests = parseArg("--total", concurrency);
  const urlIdx = process.argv.indexOf("--url");
  const targetUrl = urlIdx !== -1 ? process.argv[urlIdx + 1] : undefined;

  runBenchmark({ concurrency, totalRequests, targetUrl })
    .then((summary) => {
      console.log(JSON.stringify(summary, null, 2));
      if (summary.failed > 0) {
        process.exitCode = 1;
      }
    })
    .catch((err: unknown) => {
      console.error("Benchmark failed:", err);
      process.exitCode = 1;
    });
}
