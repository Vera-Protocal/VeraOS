import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleApiRequest } from "../api/routes.js";
import { runReadinessChecks, setReadinessRunnerForTest } from "../api/health.js";

function createMockReqRes(method: string, url: string) {
  const req = new EventEmitter() as unknown as IncomingMessage;
  (req as unknown as { method: string }).method = method;
  (req as unknown as { url: string }).url = url;
  (req as unknown as { headers: Record<string, string> }).headers = {};

  const resChunks: Buffer[] = [];
  let statusCode = 200;

  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(val: number) {
      statusCode = val;
    },
    writeHead(code: number) {
      statusCode = code;
      return this;
    },
    end(chunk?: string | Buffer) {
      if (chunk) resChunks.push(Buffer.from(chunk));
    },
    get bodyJson() {
      return JSON.parse(Buffer.concat(resChunks).toString("utf-8"));
    },
  } as unknown as ServerResponse & { bodyJson: Record<string, unknown> };

  process.nextTick(() => req.emit("end"));
  return { req, res };
}

test("GET /health/live returns fast 200 OK liveness payload", async () => {
  const { req, res } = createMockReqRes("GET", "/health/live");
  const handled = await handleApiRequest(req, res);
  assert.equal(handled, true);
  assert.equal(res.statusCode, 200);
  assert.equal(res.bodyJson.status, "ok");
  assert.equal(res.bodyJson.alive, true);
  assert.equal(typeof res.bodyJson.uptimeSeconds, "number");
});

test("runReadinessChecks returns ready when Horizon, Soroban RPC, and DB succeed", async () => {
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("horizon")) {
      return new Response(JSON.stringify({ horizon_version: "2.30.0" }), { status: 200 });
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { status: "healthy" } }), {
      status: 200,
    });
  }) as typeof fetch;

  const report = await runReadinessChecks({
    horizonUrl: "https://horizon-testnet.stellar.org",
    rpcUrl: "https://soroban-testnet.stellar.org",
    timeoutMs: 2000,
    fetchFn: mockFetch,
    dbProbe: async () => {},
  });

  assert.equal(report.status, "ready");
  assert.equal(report.checks.horizon.status, "ok");
  assert.equal(report.checks.sorobanRpc.status, "ok");
  assert.equal(report.checks.database.status, "ok");
});

test("GET /health/ready returns 200 when all dependencies are healthy", async () => {
  setReadinessRunnerForTest(async () => ({
    status: "ready",
    timestamp: new Date().toISOString(),
    version: "0.2.0",
    checks: {
      horizon: { status: "ok", latencyMs: 12 },
      sorobanRpc: { status: "ok", latencyMs: 15 },
      database: { status: "ok", latencyMs: 2 },
    },
  }));

  try {
    const { req, res } = createMockReqRes("GET", "/health/ready");
    const handled = await handleApiRequest(req, res);
    assert.equal(handled, true);
    assert.equal(res.statusCode, 200);
    assert.equal(res.bodyJson.status, "ready");
  } finally {
    setReadinessRunnerForTest(null);
  }
});

test("GET /health/ready returns 503 Service Unavailable when a critical dependency fails", async () => {
  const failingFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("horizon")) {
      return new Response("Upstream Down", { status: 502 });
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { status: "healthy" } }), {
      status: 200,
    });
  }) as typeof fetch;

  setReadinessRunnerForTest(() =>
    runReadinessChecks({
      horizonUrl: "https://horizon-testnet.stellar.org",
      rpcUrl: "https://soroban-testnet.stellar.org",
      timeoutMs: 2000,
      fetchFn: failingFetch,
      dbProbe: async () => {},
    })
  );

  try {
    const { req, res } = createMockReqRes("GET", "/health/ready");
    const handled = await handleApiRequest(req, res);
    assert.equal(handled, true);
    assert.equal(res.statusCode, 503);
    assert.equal(res.bodyJson.status, "degraded");
    const checks = res.bodyJson.checks as Record<string, { status: string }>;
    assert.equal(checks.horizon.status, "error");
    assert.equal(checks.sorobanRpc.status, "ok");
    assert.equal(checks.database.status, "ok");
  } finally {
    setReadinessRunnerForTest(null);
  }
});
