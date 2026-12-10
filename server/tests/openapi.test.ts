import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { z } from "zod";
import handler from "../../api/entry.js";
import { handleApiRequest } from "../api/routes.js";
import { openApiDocument } from "../api/openapi.js";
import {
  VerificationRequestSchema,
  CorrectRequestSchema,
  ResubmitRequestSchema,
  TelegramUpdateSchema,
} from "../types/schemas.js";

const document = openApiDocument as any;

// Minimal OpenAPI 3.1 skeleton used to validate the published document.
const OpenApiOperationSchema = z.object({
  operationId: z.string().min(1),
  summary: z.string().min(1),
  responses: z.record(
    z.string(),
    z.object({ description: z.string().min(1) })
  ),
});

const OpenApiDocumentSchema = z.object({
  openapi: z.literal("3.1.0"),
  info: z.object({
    title: z.string().min(1),
    version: z.string().min(1),
    description: z.string().min(1),
  }),
  paths: z.record(z.string(), z.record(z.string(), OpenApiOperationSchema)),
  components: z.object({
    schemas: z.record(z.string(), z.record(z.string(), z.unknown())),
  }),
});

const EXPECTED_OPERATIONS = [
  "get /health",
  "get /v1/openapi.json",
  "post /v1/verify",
  "get /v1/verify",
  "get /v1/verify/{verificationId}",
  "get /v1/verify/{verificationId}/evidence",
  "get /v1/verify/{verificationId}/checks",
  "post /v1/verify/{verificationId}/correct",
  "post /v1/verify/{verificationId}/resubmit",
  "get /v1/agents",
  "post /v1/agents/connect",
  "post /v1/agents/{agentId}/verify",
  "post /v1/agents/{agentId}/disconnect",
  "delete /v1/agents/{agentId}",
  "get /telegram/webhook",
  "post /telegram/webhook",
];

const ZOD_COMPONENTS = [
  ["VerificationRequest", VerificationRequestSchema],
  ["CorrectRequest", CorrectRequestSchema],
  ["ResubmitRequest", ResubmitRequestSchema],
  ["TelegramUpdate", TelegramUpdateSchema],
] as const;

function collectRefs(node: unknown, found: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, found);
    return found;
  }
  if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string") {
        found.push(value);
      } else {
        collectRefs(value, found);
      }
    }
  }
  return found;
}

function resolvePointer(pointer: string): unknown {
  assert.ok(pointer.startsWith("#/"), `Only local refs are allowed, got ${pointer}`);
  return pointer
    .slice(2)
    .split("/")
    .reduce<any>((current, token) => current?.[token], document);
}

function createMockReqRes(options: { method?: string; url: string }) {
  const req: any = new EventEmitter();
  req.method = options.method || "GET";
  req.url = options.url;
  req.headers = {};

  const res: any = new EventEmitter();
  let statusCode = 200;
  const headers: Record<string, string> = {};
  let responseBody = "";

  res.setHeader = (name: string, value: string) => {
    headers[name.toLowerCase()] = value;
  };
  res.writeHead = (code: number, hdrs?: Record<string, string>) => {
    statusCode = code;
    res.statusCode = code;
    if (hdrs) {
      Object.entries(hdrs).forEach(([name, value]) => {
        headers[name.toLowerCase()] = value;
      });
    }
  };
  res.end = (data?: string) => {
    if (data) responseBody += data;
  };

  return {
    req,
    res,
    result: () => ({
      status: statusCode,
      headers,
      body: responseBody ? JSON.parse(responseBody) : null,
    }),
  };
}

test("OpenAPI: document matches the OpenAPI 3.1 structure", () => {
  const parsed = OpenApiDocumentSchema.safeParse(openApiDocument);
  assert.equal(
    parsed.success,
    true,
    parsed.success ? "" : JSON.stringify(parsed.error.issues, null, 2)
  );
});

test("OpenAPI: every implemented route and method is documented", () => {
  for (const entry of EXPECTED_OPERATIONS) {
    const [method, path] = entry.split(" ");
    assert.ok(document.paths[path], `Missing path ${path}`);
    assert.ok(document.paths[path][method], `Missing operation ${method.toUpperCase()} ${path}`);
    assert.equal(
      document.paths[path][method].operationId.length > 0,
      true,
      `Operation ${method.toUpperCase()} ${path} has no operationId`
    );
  }
});

test("OpenAPI: all local $ref pointers resolve to component schemas", () => {
  const refs = collectRefs(document);
  assert.ok(refs.length > 0, "Expected the document to use component references");
  for (const pointer of refs) {
    assert.ok(
      pointer.startsWith("#/components/schemas/"),
      `Unexpected ref target ${pointer}`
    );
    const target = resolvePointer(pointer);
    assert.ok(target, `Unresolved ref ${pointer}`);
    assert.ok(
      target && typeof target === "object" && !Array.isArray(target),
      `Ref ${pointer} does not point at a schema object`
    );
  }
});

test("OpenAPI: request components are generated from the Zod schemas", () => {
  for (const [name, schema] of ZOD_COMPONENTS) {
    const generated = z.toJSONSchema(schema, { io: "input" }) as any;
    delete generated.$schema;
    const component = document.components.schemas[name];
    assert.ok(component, `Missing component schema ${name}`);
    assert.deepEqual(
      component.properties,
      generated.properties,
      `Component ${name} properties drifted from the Zod schema`
    );
    assert.deepEqual(
      component.required ?? [],
      generated.required ?? [],
      `Component ${name} required fields drifted from the Zod schema`
    );
  }
});

test("OpenAPI: GET /v1/openapi.json serves the specification", async () => {
  const { req, res, result } = createMockReqRes({ url: "/v1/openapi.json" });

  const handled = await handleApiRequest(req, res);
  assert.equal(handled, true);

  const response = result();
  assert.equal(response.status, 200);
  assert.equal(response.headers["content-type"], "application/json");
  assert.equal(response.body.openapi, "3.1.0");
  assert.ok(response.body.paths["/v1/verify"]);
  assert.ok(response.body.components.schemas.VerificationRequest);
});

test("OpenAPI: Vercel gateway serves the specification through /api/entry", async () => {
  const { req, res, result } = createMockReqRes({
    url: "/api/entry?url=/v1/openapi.json",
  });

  await handler(req, res);

  const response = result();
  assert.equal(response.status, 200);
  assert.equal(response.body.openapi, "3.1.0");
  assert.ok(response.body.paths["/telegram/webhook"]);
});

test("OpenAPI: non-GET requests to the specification endpoint return 405", async () => {
  const { req, res, result } = createMockReqRes({
    method: "POST",
    url: "/v1/openapi.json",
  });

  const handled = await handleApiRequest(req, res);
  assert.equal(handled, true);

  const response = result();
  assert.equal(response.status, 405);
  assert.equal(response.body.error, "Method Not Allowed");
});