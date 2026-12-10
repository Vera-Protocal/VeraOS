import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import {
  StructuredLogger,
  createRequestId,
  runWithRequestContext,
  type StructuredLogEntry,
} from "../utils/logger.js";
import { handleApiRequest } from "../api/routes.js";

test("StructuredLogger: emits valid JSON with timestamp, level, requestId, and verificationId", () => {
  const lines: string[] = [];
  const entries: StructuredLogEntry[] = [];
  const testLogger = new StructuredLogger({}, (line, entry) => {
    lines.push(line);
    entries.push(entry);
  });

  runWithRequestContext({ requestId: "req_test_123" }, () => {
    testLogger.info("Verification started", { verificationId: "ver_abc_1", attempt: 1 });
  });

  assert.equal(lines.length, 1);
  const parsed = JSON.parse(lines[0]) as StructuredLogEntry;
  assert.equal(parsed.level, "info");
  assert.equal(parsed.message, "Verification started");
  assert.equal(parsed.requestId, "req_test_123");
  assert.equal(parsed.verificationId, "ver_abc_1");
  assert.equal(parsed.attempt, 1);
  assert.ok(!Number.isNaN(Date.parse(parsed.timestamp)));
  assert.equal(entries[0].requestId, "req_test_123");
});

test("StructuredLogger: child logger merges base context and AsyncLocalStorage context", () => {
  const captured: StructuredLogEntry[] = [];
  const root = new StructuredLogger({ service: "veraos" }, (_line, entry) => {
    captured.push(entry);
  });

  const child = root.child({ verificationId: "ver_child_99" });
  runWithRequestContext({ requestId: "req_corr_42" }, () => {
    child.warn("RPC slow response", { latencyMs: 1200 });
  });

  assert.equal(captured.length, 1);
  assert.equal(captured[0].service, "veraos");
  assert.equal(captured[0].requestId, "req_corr_42");
  assert.equal(captured[0].verificationId, "ver_child_99");
  assert.equal(captured[0].latencyMs, 1200);
});

test("API routes: attaches X-Request-Id header on every response and preserves caller X-Request-Id", async () => {
  const server: Server = createServer(async (req, res) => {
    const handled = await handleApiRequest(req, res);
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });

  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  try {
    // 1. Auto-generated X-Request-Id
    const res1 = await fetch(`http://localhost:${port}/v1/health`);
    assert.equal(res1.status, 200);
    const autoId = res1.headers.get("x-request-id");
    assert.ok(autoId && autoId.startsWith("req_"), `Expected generated req_ ID, got: ${autoId}`);

    // 2. Preserved incoming X-Request-Id
    const customId = createRequestId();
    const res2 = await fetch(`http://localhost:${port}/v1/health`, {
      headers: { "X-Request-Id": customId },
    });
    assert.equal(res2.status, 200);
    assert.equal(res2.headers.get("x-request-id"), customId);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
