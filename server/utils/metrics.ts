export interface HistogramState {
  buckets: number[];
  counts: number[];
  sum: number;
  count: number;
}

const DEFAULT_LATENCY_BUCKETS_MS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000];

function createHistogram(buckets: number[] = DEFAULT_LATENCY_BUCKETS_MS): HistogramState {
  return {
    buckets: [...buckets],
    counts: new Array(buckets.length).fill(0),
    sum: 0,
    count: 0,
  };
}

function observeHistogram(hist: HistogramState, value: number): void {
  const safeVal = Number.isFinite(value) && value >= 0 ? value : 0;
  hist.count += 1;
  hist.sum += safeVal;
  for (let i = 0; i < hist.buckets.length; i += 1) {
    if (safeVal <= hist.buckets[i]) {
      hist.counts[i] += 1;
    }
  }
}

function escapeLabelValue(val: string): string {
  return val.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function formatHistogram(name: string, help: string, hist: HistogramState): string[] {
  const lines = [`# HELP ${name} ${help}`, `# TYPE ${name} histogram`];
  for (let i = 0; i < hist.buckets.length; i += 1) {
    lines.push(`${name}_bucket{le="${hist.buckets[i]}"} ${hist.counts[i]}`);
  }
  lines.push(`${name}_bucket{le="+Inf"} ${hist.count}`);
  lines.push(`${name}_sum ${Number(hist.sum.toFixed(3))}`);
  lines.push(`${name}_count ${hist.count}`);
  return lines;
}

export class MetricsRegistry {
  private verificationCounts = new Map<string, number>();
  private httpRequestCounts = new Map<string, number>();
  private verificationDurationMs: HistogramState = createHistogram();
  private rpcDurationMs: HistogramState = createHistogram();

  recordVerification(status: string, durationMs: number): void {
    const normalized = (status || "UNKNOWN").toUpperCase();
    this.verificationCounts.set(normalized, (this.verificationCounts.get(normalized) ?? 0) + 1);
    observeHistogram(this.verificationDurationMs, durationMs);
  }

  recordRpcDuration(durationMs: number): void {
    observeHistogram(this.rpcDurationMs, durationMs);
  }

  recordHttpRequest(method: string, route: string, statusCode: number): void {
    const key = `${method.toUpperCase()}|${route}|${statusCode}`;
    this.httpRequestCounts.set(key, (this.httpRequestCounts.get(key) ?? 0) + 1);
  }

  reset(): void {
    this.verificationCounts.clear();
    this.httpRequestCounts.clear();
    this.verificationDurationMs = createHistogram();
    this.rpcDurationMs = createHistogram();
  }

  renderPrometheus(): string {
    const lines: string[] = [];

    lines.push("# HELP veraos_verifications_total Total number of verification runs by verdict status");
    lines.push("# TYPE veraos_verifications_total counter");
    const knownStatuses = ["VERIFIED", "FAILED", "PARTIAL", "UNVERIFIED"];
    const allStatuses = new Set([...knownStatuses, ...this.verificationCounts.keys()]);
    for (const status of allStatuses) {
      const count = this.verificationCounts.get(status) ?? 0;
      lines.push(`veraos_verifications_total{status="${escapeLabelValue(status)}"} ${count}`);
    }

    lines.push(
      ...formatHistogram(
        "veraos_verification_duration_ms",
        "Duration of VeraOS verification pipeline runs in milliseconds",
        this.verificationDurationMs
      )
    );

    lines.push(
      ...formatHistogram(
        "veraos_rpc_duration_ms",
        "Duration of Stellar Horizon and Soroban RPC requests in milliseconds",
        this.rpcDurationMs
      )
    );

    lines.push("# HELP veraos_http_requests_total Total HTTP requests handled by VeraOS API");
    lines.push("# TYPE veraos_http_requests_total counter");
    if (this.httpRequestCounts.size === 0) {
      lines.push('veraos_http_requests_total{method="GET",route="/metrics",status="200"} 0');
    } else {
      for (const [key, count] of this.httpRequestCounts.entries()) {
        const [method, route, status] = key.split("|");
        lines.push(
          `veraos_http_requests_total{method="${escapeLabelValue(method)}",route="${escapeLabelValue(route)}",status="${escapeLabelValue(status)}"} ${count}`
        );
      }
    }

    lines.push("# HELP veraos_process_uptime_seconds Process uptime in seconds");
    lines.push("# TYPE veraos_process_uptime_seconds gauge");
    lines.push(`veraos_process_uptime_seconds ${Math.floor(process.uptime())}`);

    return `${lines.join("\n")}\n`;
  }
}

export const metricsRegistry = new MetricsRegistry();
