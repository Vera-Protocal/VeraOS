import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import handler from "../../api/entry.js";

function createMockReqRes(options: {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  body?: any;
}) {
  const req: any = new EventEmitter();
  req.method = options.method || "GET";
  req.url = options.url;
  req.headers = options.headers || {};

  const res: any = new EventEmitter();
  let statusCode = 200;
  let headers: Record<string, string> = {};
  let responseData = "";

  res.statusCode = statusCode;
  res.headersSent = false;
  res.setHeader = (k: string, v: string) => {
    headers[k.toLowerCase()] = v;
  };
  res.writeHead = (code: number, hdrs?: Record<string, string>) => {
    statusCode = code;
    res.statusCode = code;
    if (hdrs) {
      Object.entries(hdrs).forEach(([k, v]) => {
        headers[k.toLowerCase()] = v;
      });
    }
  };
  res.end = (data?: string) => {
    if (data) responseData += data;
    res.emit("finish");
  };

  return {
    req,
    res,
    send: () => {
      if (options.body) {
        req.emit("data", Buffer.from(JSON.stringify(options.body)));
      }
      req.emit("end");
    },
    getResult: () => ({
      status: res.statusCode || statusCode,
      headers,
      body: responseData ? JSON.parse(responseData) : null,
    }),
  };
}

test("Vercel Gateway: GET /health via URL parameter rewrite", async () => {
  const { req, res, send, getResult } = createMockReqRes({
    method: "GET",
    url: "/api/entry?url=/health",
  });

  const promise = handler(req, res);
  send();
  await promise;

  const result = getResult();
  assert.equal(result.status, 200);
  assert.equal(result.body.status, "ok");
  assert.equal(result.body.version, "0.2.0");
});

test("Vercel Gateway: GET /v1/agents via x-matched-path header", async () => {
  const { req, res, send, getResult } = createMockReqRes({
    method: "GET",
    url: "/api/entry",
    headers: { "x-matched-path": "/v1/agents" },
  });

  const promise = handler(req, res);
  send();
  await promise;

  const result = getResult();
  assert.equal(result.status, 200);
  assert.ok(Array.isArray(result.body));
  assert.ok(result.body.length > 0);
});

test("Vercel Gateway: Direct /api/v1/agents path strip", async () => {
  const { req, res, send, getResult } = createMockReqRes({
    method: "GET",
    url: "/api/v1/agents",
  });

  const promise = handler(req, res);
  send();
  await promise;

  const result = getResult();
  assert.equal(result.status, 200);
  assert.ok(Array.isArray(result.body));
});

test("Vercel Gateway: Unknown endpoint returns 404", async () => {
  const { req, res, send, getResult } = createMockReqRes({
    method: "GET",
    url: "/api/entry?url=/unknown-path",
  });

  const promise = handler(req, res);
  send();
  await promise;

  const result = getResult();
  assert.equal(result.status, 404);
  assert.equal(result.body.error, "Endpoint not found");
});

test("Vercel Gateway: POST /v1/verify handles pre-parsed req.body without stream events", async () => {
  const { req, res, getResult } = createMockReqRes({
    method: "POST",
    url: "/api/entry?url=/v1/verify",
  });
  req.body = {
    task: "Audit 3 items in report",
    worker: { id: "w_vercel", name: "Vercel Worker" },
    workerOutput: "1. Item A\n2. Item B\n3. Item C",
  };

  await handler(req, res);

  const result = getResult();
  assert.equal(result.status, 201);
  assert.ok(result.body.id);
  assert.equal(result.body.verdict.status, "VERIFIED");
});

test("Vercel Config: includes strict Content-Security-Policy and Permissions-Policy headers", () => {
  const vercelPath = path.resolve(process.cwd(), "vercel.json");
  const config = JSON.parse(fs.readFileSync(vercelPath, "utf-8")) as {
    headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
  };

  const globalRule = config.headers.find((rule) => rule.source === "/(.*)");
  assert.ok(globalRule, "Expected global /(.*) header rule in vercel.json");

  const headerMap = new Map(globalRule.headers.map((h) => [h.key, h.value]));
  const csp = headerMap.get("Content-Security-Policy");
  const permissions = headerMap.get("Permissions-Policy");

  assert.ok(csp, "Expected Content-Security-Policy header");
  assert.ok(csp.includes("default-src 'self'"));
  assert.ok(csp.includes("https://fonts.googleapis.com"));
  assert.ok(csp.includes("https://fonts.gstatic.com"));
  assert.ok(csp.includes("https://*.supabase.co"));
  assert.ok(csp.includes("https://accounts.google.com"));
  assert.ok(csp.includes("https://horizon-testnet.stellar.org"));
  assert.ok(csp.includes("https://soroban-testnet.stellar.org"));
  assert.ok(csp.includes("object-src 'none'"));
  assert.ok(csp.includes("frame-ancestors 'none'"));

  assert.ok(permissions, "Expected Permissions-Policy header");
  assert.ok(permissions.includes("camera=()"));
  assert.ok(permissions.includes("microphone=()"));
  assert.ok(permissions.includes("geolocation=()"));
});
