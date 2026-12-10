# VeraOS API Performance Benchmarks

Reproducible load and concurrency benchmark for `POST /v1/verify`.

## Running the Benchmark

```bash
# Run 50 concurrent POST /v1/verify requests against an ephemeral local server
npx tsx scripts/benchmark.ts --concurrency 50 --total 50

# Target an already running VeraOS server
npx tsx scripts/benchmark.ts --concurrency 50 --total 200 --url http://localhost:3001
```

## Local Baseline (50 Concurrent Requests)

Measured against the in-process local VeraOS API server (`scripts/benchmark.ts --concurrency 50 --total 50`):

| Metric | Value |
| --- | --- |
| Concurrency | 50 |
| Total Requests | 50 |
| Succeeded / Failed | 50 / 0 |
| Error Rate | 0% |
| Total Duration | 359.27 ms |
| Throughput | 139.17 req/s |
| p50 Latency | 220.98 ms |
| p95 Latency | 297.14 ms |
| p99 Latency | 300.53 ms |
| Max Latency | 300.53 ms |
| Heap Delta | 8.01 MB |
| RSS Delta | 13.23 MB |
