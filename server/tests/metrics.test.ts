import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleApiRequest } from "../api/routes.js";
import { metricsRegistry } from "../utils/metrics.js";

function createMockReqRes(method: string, url: string) {
  const req = new EventEmitter() as unknown as IncomingMessage;
  (req as unknown as { method: string }).method = method;
  (req as unknown as { url: string }).url = url;
  (req as unknown as { headers: Record<string, string> }).headers = {};

  const resChunks: Buffer[] = [];
  const resHeaders: Record<string, string> = {};
  let statusCode = 200;

  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(val: number) {
      statusCode = val;
    },
    get headers() {
      return resHeaders;
    },
    writeHead(code: number, headers?: Record<string, string>) {
      statusCode = code;
      if (headers) {
        for (const [k, v] of Object.entries(headers)) {
          resHeaders[k.toLowerCase()] = v;
        }
      }
      return this;
    },
    end(chunk?: string | Buffer) {
      if (chunk) resChunks.push(Buffer.from(chunk));
    },
    get bodyText() {
      return Buffer.concat(resChunks).toString("utf-8");
    },
  } as unknown as ServerResponse & { headers: Record<string, string>; bodyText: string };

  process.nextTick(() => req.emit("end"));
  return { req, res };
}

test("MetricsRegistry renders valid Prometheus text exposition format", () => {
  metricsRegistry.reset();
  metricsRegistry.recordVerification("VERIFIED", 42);
  metricsRegistry.recordVerification("FAILED", 180);
  metricsRegistry.recordRpcDuration(85);

  const output = metricsRegistry.renderPrometheus();
  assert.match(output, /# HELP veraos_verifications_total/);
  assert.match(output, /# TYPE veraos_verifications_total counter/);
  assert.match(output, /veraos_verifications_total\{status="VERIFIED"\} 1/);
  assert.match(output, /veraos_verifications_total\{status="FAILED"\} 1/);
  assert.match(output, /# TYPE veraos_rpc_duration_ms histogram/);
  assert.match(output, /veraos_rpc_duration_ms_bucket\{le="100"\} 1/);
  assert.match(output, /veraos_rpc_duration_ms_count 1/);
  assert.match(output, /veraos_rpc_duration_ms_sum 85/);
});

test("GET /metrics serves Prometheus text/plain; version=0.0.4 payload", async () => {
  metricsRegistry.reset();
  metricsRegistry.recordVerification("VERIFIED", 15);

  const { req, res } = createMockReqRes("GET", "/metrics");
  const handled = await handleApiRequest(req, res);

  assert.equal(handled, true);
  assert.equal(res.statusCode, 200);
  assert.match(res.headers["content-type"] || "", /^text\/plain; version=0\.0\.4/);
  assert.match(res.bodyText, /veraos_verifications_total\{status="VERIFIED"\} 1/);
  assert.match(res.bodyText, /veraos_process_uptime_seconds \d+/);
});
