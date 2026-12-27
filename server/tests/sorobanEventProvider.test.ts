import test from "node:test";
import assert from "node:assert/strict";
import { Address, nativeToScVal } from "@stellar/stellar-sdk";
import {
  SorobanEventProvider,
  decodeScValBase64,
  matchesTopics,
  normalizeScValForJson,
  type SorobanRawEvent,
} from "../verification/evidenceProviders/sorobanEventProvider.js";
import { deterministicProvider } from "../verification/evidenceProviders/deterministicProvider.js";
import type { Requirement, WorkerClaim } from "../types/domain.js";

const CONTRACT_ID = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const OTHER_CONTRACT_ID = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const ACCOUNT_FROM = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const ACCOUNT_TO = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

function scValB64(value: unknown, typeHint?: string): string {
  const sv = typeHint
    ? nativeToScVal(value, { type: typeHint })
    : nativeToScVal(value);
  return sv.toXDR("base64");
}

function makeTransferEvent(overrides: Partial<SorobanRawEvent> = {}): SorobanRawEvent {
  return {
    type: "contract",
    ledger: 5120400,
    ledgerClosedAt: "2026-12-20T10:15:00Z",
    contractId: CONTRACT_ID,
    id: "0005120400-0000000001",
    txHash: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
    inSuccessfulContractCall: true,
    topic: [
      scValB64("transfer", "symbol"),
      Address.fromString(ACCOUNT_FROM).toScVal().toXDR("base64"),
      Address.fromString(ACCOUNT_TO).toScVal().toXDR("base64"),
    ],
    value: scValB64(50_000_000n, "i128"),
    ...overrides,
  };
}

function makeStructuredMapEvent(overrides: Partial<SorobanRawEvent> = {}): SorobanRawEvent {
  return {
    type: "contract",
    ledger: 5120555,
    ledgerClosedAt: "2026-12-20T10:30:00Z",
    contractId: CONTRACT_ID,
    id: "0005120555-0000000002",
    txHash: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
    inSuccessfulContractCall: true,
    topic: [scValB64("attestation_recorded", "symbol"), scValB64("task_42", "string")],
    value: {
      xdr: nativeToScVal(
        {
          verdict: "VERIFIED",
          score: 98n,
          passed: true,
        },
        {
          type: {
            verdict: ["symbol", "symbol"],
            score: ["symbol", "i128"],
            passed: ["symbol", "bool"],
          },
        }
      ).toXDR("base64"),
    },
    ...overrides,
  };
}

function mockRpcFetch(
  rpcPayload: unknown,
  options: { status?: number; capture?: { url?: string; body?: Record<string, unknown> } } = {}
) {
  const status = options.status ?? 200;
  return async (input: string, init?: RequestInit): Promise<Response> => {
    if (options.capture) {
      options.capture.url = input;
      options.capture.body = init?.body ? JSON.parse(String(init.body)) : undefined;
    }
    return new Response(JSON.stringify(rpcPayload), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  };
}

test("SorobanEventProvider: decodeScValBase64 decodes symbols, addresses, i128, and rejects invalid XDR", () => {
  assert.equal(decodeScValBase64(scValB64("mint", "symbol")), "mint");
  assert.equal(
    decodeScValBase64(Address.fromString(ACCOUNT_FROM).toScVal().toXDR("base64")),
    ACCOUNT_FROM
  );
  assert.equal(decodeScValBase64(scValB64(123456789n, "i128")), 123456789n);
  assert.throws(() => decodeScValBase64(""), /Invalid ScVal XDR/);
  assert.throws(() => decodeScValBase64("not-valid-xdr!!!"));
});

test("SorobanEventProvider: matchesTopics supports exact matches, single-slot *, and trailing ** wildcards", () => {
  assert.equal(matchesTopics(["transfer", ACCOUNT_FROM, ACCOUNT_TO], ["transfer", "*", ACCOUNT_TO]), true);
  assert.equal(matchesTopics(["transfer", ACCOUNT_FROM, ACCOUNT_TO], ["transfer", "**"]), true);
  assert.equal(matchesTopics(["transfer", ACCOUNT_FROM], ["transfer", ACCOUNT_FROM, ACCOUNT_TO]), false);
  assert.equal(matchesTopics(["burn", ACCOUNT_FROM, ACCOUNT_TO], ["transfer", "**"]), false);
});

test("SorobanEventProvider: getEvents sends JSON-RPC 2.0 request and verifies matching contract event", async () => {
  const capture: { url?: string; body?: Record<string, unknown> } = {};
  const transferEv = makeTransferEvent();
  const provider = new SorobanEventProvider({
    rpcUrl: "https://rpc.example.invalid",
    fetchFn: mockRpcFetch(
      {
        jsonrpc: "2.0",
        id: 1,
        result: {
          events: [transferEv],
          latestLedger: 5120410,
        },
      },
      { capture }
    ),
  });

  const verification = await provider.verifyContractEvent({
    contractId: CONTRACT_ID,
    startLedger: 5120000,
    topics: ["transfer", ACCOUNT_FROM, ACCOUNT_TO],
    expectedData: 50_000_000,
    eventType: "contract",
  });

  assert.equal(capture.url, "https://rpc.example.invalid");
  assert.equal(capture.body?.method, "getEvents");
  assert.deepEqual((capture.body?.params as Record<string, unknown>)?.startLedger, 5120000);

  assert.equal(verification.matched, true);
  assert.equal(verification.eventsChecked, 1);
  assert.equal(verification.matchedEvents.length, 1);
  assert.equal(verification.matchedEvents[0].decodedTopics[0], "transfer");
  assert.equal(verification.matchedEvents[0].decodedValue, 50_000_000n);
  assert.equal(verification.latestLedger, 5120410);
});

test("SorobanEventProvider: parses legacy { xdr } value format and matches nested map subset payloads", async () => {
  const mapEvent = makeStructuredMapEvent();
  const provider = new SorobanEventProvider({
    rpcUrl: "https://rpc.example.invalid",
    fetchFn: mockRpcFetch({
      jsonrpc: "2.0",
      id: 1,
      result: {
        events: [mapEvent],
        latestLedger: 5120600,
      },
    }),
  });

  const result = await provider.verifyContractEvent({
    contractId: CONTRACT_ID,
    topics: ["attestation_recorded", "task_42"],
    expectedData: { verdict: "VERIFIED", score: 98 },
  });

  assert.equal(result.matched, true);
  assert.equal(result.matchedEvents.length, 1);
  const jsonSafe = normalizeScValForJson(result.matchedEvents[0].decodedValue) as Record<string, unknown>;
  assert.equal(jsonSafe.verdict, "VERIFIED");
  assert.equal(jsonSafe.score, "98");
  assert.equal(jsonSafe.passed, true);
});

test("SorobanEventProvider: rejects failed contract calls, wrong contractId, wrong txHash, and mismatched payloads", async () => {
  const failedCallEvent = makeTransferEvent({ inSuccessfulContractCall: false });
  const wrongContractEvent = makeTransferEvent({ contractId: OTHER_CONTRACT_ID });
  const wrongAmountEvent = makeTransferEvent({ value: scValB64(10n, "i128") });

  const provider = new SorobanEventProvider({
    rpcUrl: "https://rpc.example.invalid",
    fetchFn: mockRpcFetch({
      jsonrpc: "2.0",
      id: 1,
      result: {
        events: [failedCallEvent, wrongContractEvent, wrongAmountEvent],
        latestLedger: 5120700,
      },
    }),
  });

  const res = await provider.verifyContractEvent({
    contractId: CONTRACT_ID,
    topics: ["transfer", "*", ACCOUNT_TO],
    expectedData: 50_000_000n,
  });

  assert.equal(res.matched, false);
  assert.equal(res.eventsChecked, 3);
  assert.equal(res.matchedEvents.length, 0);
  assert.ok(res.failureReason?.includes("Checked 3 Soroban event(s)"));

  // Wrong txHash filter rejects even a matching payload
  const txMismatchProvider = new SorobanEventProvider({
    rpcUrl: "https://rpc.example.invalid",
    fetchFn: mockRpcFetch({
      jsonrpc: "2.0",
      id: 1,
      result: { events: [makeTransferEvent()], latestLedger: 5120700 },
    }),
  });
  const txMismatch = await txMismatchProvider.verifyContractEvent({
    contractId: CONTRACT_ID,
    txHash: "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    topics: ["transfer", "**"],
  });
  assert.equal(txMismatch.matched, false);
});

test("SorobanEventProvider: verify() produces structured EvidenceResult for passed, failed, unverifiable, and RPC error cases", async () => {
  const provider = new SorobanEventProvider({
    rpcUrl: "https://rpc.example.invalid",
    fetchFn: mockRpcFetch({
      jsonrpc: "2.0",
      id: 1,
      result: { events: [makeTransferEvent()], latestLedger: 5120900 },
    }),
  });

  const req: Requirement = {
    id: "req_soroban_1",
    description: "Verify Soroban transfer event emitted for 50000000 stroops",
    type: "soroban_event",
    expected: {
      contractId: CONTRACT_ID,
      topics: ["transfer", ACCOUNT_FROM, ACCOUNT_TO],
      expectedData: "50000000",
      startLedger: 5120000,
    },
    status: "pending",
  };
  const claims: WorkerClaim[] = [
    {
      id: "claim_1",
      requirementId: "req_soroban_1",
      statement: "Invoked Soroban transfer",
      value: {
        contractId: CONTRACT_ID,
        txHash: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
      },
      source: "worker",
    },
  ];

  assert.equal(provider.canHandle(req), true);
  assert.equal(deterministicProvider.canHandle(req), true);

  const passed = await provider.verify(req, claims, {
    task: "Invoke Soroban token transfer",
    workerOutput: "Transfer completed",
  });
  assert.equal(passed.status, "passed");
  assert.equal(passed.evidence.length, 1);
  assert.equal(passed.evidence[0].source, "soroban_rpc_get_events");
  assert.equal(passed.evidence[0].status, "verified");
  // Ensure evidence value is safely JSON-serializable (no raw BigInt)
  assert.doesNotThrow(() => JSON.stringify(passed.evidence[0].value));

  // Missing criteria -> unverifiable
  const unverifiable = await provider.verify(
    { id: "req_empty", description: "Empty", type: "soroban_event", status: "pending" },
    [],
    { task: "Check event", workerOutput: "Done" }
  );
  assert.equal(unverifiable.status, "unverifiable");

  // RPC HTTP 500 -> unverifiable with error details
  const errorProvider = new SorobanEventProvider({
    rpcUrl: "https://rpc.example.invalid",
    fetchFn: mockRpcFetch({ error: "boom" }, { status: 500 }),
  });
  const rpcErr = await errorProvider.verify(req, claims, {
    task: "Invoke Soroban token transfer",
    workerOutput: "Transfer completed",
  });
  assert.equal(rpcErr.status, "unverifiable");
  assert.ok(rpcErr.explanation.includes("HTTP 500"));

  // JSON-RPC error object -> unverifiable
  const jsonRpcErrProvider = new SorobanEventProvider({
    rpcUrl: "https://rpc.example.invalid",
    fetchFn: mockRpcFetch({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32602, message: "startLedger is older than retention window" },
    }),
  });
  const jsonRpcErr = await jsonRpcErrProvider.verify(req, claims, {
    task: "Invoke Soroban token transfer",
    workerOutput: "Transfer completed",
  });
  assert.equal(jsonRpcErr.status, "unverifiable");
  assert.ok(jsonRpcErr.explanation.includes("startLedger is older than retention window"));
});

test("SorobanEventProvider: registerMockEvents supports offline deterministic verification", async () => {
  const provider = new SorobanEventProvider({ rpcUrl: "https://rpc.example.invalid" });
  provider.registerMockEvents(CONTRACT_ID, [makeTransferEvent()]);

  const res = await provider.verifyContractEvent({
    contractId: CONTRACT_ID,
    startLedger: 5120000,
    topics: ["transfer", "*", "*"],
    expectedData: 50_000_000n,
  });

  assert.equal(res.matched, true);
  assert.equal(res.matchedEvents.length, 1);

  provider.clearMockEvents();
});
