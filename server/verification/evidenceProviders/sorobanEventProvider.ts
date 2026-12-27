import { scValToNative, xdr } from "@stellar/stellar-sdk";
import type { Requirement, WorkerClaim, Evidence } from "../../types/domain.js";
import type { EvidenceProvider, EvidenceResult, VerificationContext } from "./provider.js";

export type SorobanEventType = "contract" | "system" | "diagnostic";

export interface SorobanRawEvent {
  type: SorobanEventType | string;
  ledger: number;
  ledgerClosedAt: string;
  contractId: string;
  id: string;
  pagingToken?: string;
  topic: string[];
  /** Base64 XDR string (RPC v21+) or `{ xdr: string }` (legacy RPC format) */
  value: string | { xdr: string };
  inSuccessfulContractCall?: boolean;
  txHash?: string;
}

export interface SorobanGetEventsFilter {
  type?: SorobanEventType;
  contractIds?: string[];
  topics?: string[][];
}

export interface SorobanGetEventsParams {
  startLedger?: number;
  endLedger?: number;
  filters?: SorobanGetEventsFilter[];
  pagination?: {
    cursor?: string;
    limit?: number;
  };
}

export interface SorobanGetEventsRpcResult {
  events: SorobanRawEvent[];
  latestLedger?: number;
  oldestLedger?: number;
  cursor?: string;
}

export interface DecodedSorobanEvent {
  id: string;
  type: string;
  contractId: string;
  ledger: number;
  ledgerClosedAt: string;
  txHash?: string;
  inSuccessfulContractCall: boolean;
  rawTopics: string[];
  decodedTopics: unknown[];
  rawValue: string;
  decodedValue: unknown;
}

export interface SorobanEventExpectation {
  contractId?: string;
  /** Expected decoded topic values; `"*"` matches any single topic segment and `"**"` matches any trailing segments */
  topics?: unknown[];
  /** Raw XDR base64 topic filter segments forwarded to Soroban RPC `filters[].topics` */
  topicFilterXdr?: string[][];
  /** Expected decoded payload value (objects are matched as a deep subset) */
  expectedData?: unknown;
  startLedger?: number;
  endLedger?: number;
  txHash?: string;
  eventType?: SorobanEventType;
  /** Require `inSuccessfulContractCall !== false` (default: true) */
  requireSuccessfulCall?: boolean;
  limit?: number;
}

export interface SorobanEventVerification {
  matched: boolean;
  eventsChecked: number;
  matchedEvents: DecodedSorobanEvent[];
  latestLedger?: number;
  rpcUrl: string;
  failureReason?: string;
  explanation: string;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SorobanEventProviderOptions {
  rpcUrl?: string;
  timeoutMs?: number;
  fetchFn?: FetchLike;
}

export interface ISorobanEventEvidenceProvider extends EvidenceProvider {
  decodeScVal(xdrBase64: string): unknown;
  parseEvent(raw: SorobanRawEvent): DecodedSorobanEvent;
  getEvents(params: SorobanGetEventsParams): Promise<SorobanGetEventsRpcResult>;
  verifyContractEvent(expectation: SorobanEventExpectation): Promise<SorobanEventVerification>;
  registerMockEvents(contractId: string, events: SorobanRawEvent[]): void;
  clearMockEvents(): void;
}

/**
 * Decodes a single base64-encoded Soroban ScVal XDR string into a JS native value.
 */
export function decodeScValBase64(xdrBase64: string): unknown {
  if (!xdrBase64 || typeof xdrBase64 !== "string") {
    throw new Error("Invalid ScVal XDR: expected a non-empty base64 string.");
  }
  const scVal = xdr.ScVal.fromXDR(xdrBase64, "base64");
  return scValToNative(scVal);
}

/**
 * Normalizes decoded ScVal values (BigInt, Uint8Array, Map, nested objects) into JSON-safe structures.
 */
export function normalizeScValForJson(value: unknown): unknown {
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (value instanceof Uint8Array) {
    return Buffer.from(value).toString("hex");
  }
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of value.entries()) {
      out[String(k)] = normalizeScValForJson(v);
    }
    return out;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeScValForJson(item));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = normalizeScValForJson(v);
    }
    return out;
  }
  return value;
}

function isNumericLike(val: unknown): val is number | bigint | string {
  if (typeof val === "bigint") return true;
  if (typeof val === "number" && Number.isFinite(val)) return true;
  if (typeof val === "string" && /^-?\d+$/.test(val.trim())) return true;
  return false;
}

function valuesEqual(observed: unknown, expected: unknown): boolean {
  if (expected === "*") return true;
  if (observed === expected) return true;

  // Allow integer equality across bigint / number / numeric string (common for i128/u128/i64/u64 ScVals)
  if (typeof observed === "bigint" || typeof expected === "bigint") {
    if (isNumericLike(observed) && isNumericLike(expected)) {
      try {
        return BigInt(observed) === BigInt(expected);
      } catch {
        return false;
      }
    }
  }

  // Compare binary buffers / Uint8Arrays with hex strings or byte arrays
  if (observed instanceof Uint8Array) {
    const hex = Buffer.from(observed).toString("hex").toLowerCase();
    if (typeof expected === "string") {
      return hex === expected.toLowerCase().replace(/^0x/, "");
    }
    if (expected instanceof Uint8Array) {
      return Buffer.from(observed).equals(Buffer.from(expected));
    }
    return false;
  }

  if (Array.isArray(expected)) {
    if (!Array.isArray(observed) || observed.length !== expected.length) {
      return false;
    }
    return expected.every((expItem, i) => valuesEqual(observed[i], expItem));
  }

  if (expected !== null && typeof expected === "object") {
    if (observed === null || typeof observed !== "object") {
      return false;
    }
    const observedMap: Record<string, unknown> =
      observed instanceof Map
        ? Object.fromEntries(Array.from(observed.entries()).map(([k, v]) => [String(k), v]))
        : (observed as Record<string, unknown>);

    for (const [key, expVal] of Object.entries(expected as Record<string, unknown>)) {
      if (!(key in observedMap)) return false;
      if (!valuesEqual(observedMap[key], expVal)) return false;
    }
    return true;
  }

  return false;
}

/**
 * Matches decoded event topics against expected topic patterns (`*` wildcard per slot, `**` trailing wildcard).
 */
export function matchesTopics(decodedTopics: unknown[], expectedTopics: unknown[]): boolean {
  if (expectedTopics.length === 0) return true;

  for (let i = 0; i < expectedTopics.length; i++) {
    const exp = expectedTopics[i];
    if (exp === "**") {
      return true;
    }
    if (i >= decodedTopics.length) {
      return false;
    }
    if (!valuesEqual(decodedTopics[i], exp)) {
      return false;
    }
  }

  return decodedTopics.length === expectedTopics.length;
}

function extractRawValueXdr(value: SorobanRawEvent["value"]): string {
  if (typeof value === "string") {
    return value;
  }
  if (value && typeof value === "object" && typeof value.xdr === "string") {
    return value.xdr;
  }
  throw new Error("Soroban event missing base64 XDR value field.");
}

function normalizeTxHash(hash: string): string {
  return hash.toLowerCase().trim().replace(/^0x/, "");
}

function isSorobanExpectationObject(val: unknown): val is SorobanEventExpectation {
  if (!val || typeof val !== "object") return false;
  const obj = val as Record<string, unknown>;
  return (
    typeof obj.contractId === "string" ||
    Array.isArray(obj.topics) ||
    obj.expectedData !== undefined
  );
}

export class SorobanEventProvider implements ISorobanEventEvidenceProvider {
  name = "SorobanEventProvider";
  rpcUrl: string;
  timeoutMs: number;
  private fetchFn: FetchLike;
  private mockEventsByContract = new Map<string, SorobanRawEvent[]>();

  constructor(options: SorobanEventProviderOptions = {}) {
    this.rpcUrl =
      options.rpcUrl || process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
    this.timeoutMs =
      options.timeoutMs ?? parseInt(process.env.STELLAR_TIMEOUT_MS || "15000", 10);
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  }

  registerMockEvents(contractId: string, events: SorobanRawEvent[]): void {
    this.mockEventsByContract.set(contractId.trim(), events);
  }

  clearMockEvents(): void {
    this.mockEventsByContract.clear();
  }

  canHandle(requirement: Requirement): boolean {
    if (requirement.type === "soroban_event") {
      return true;
    }
    return isSorobanExpectationObject(requirement.expected) &&
      typeof requirement.expected.contractId === "string" &&
      requirement.expected.contractId.startsWith("C");
  }

  decodeScVal(xdrBase64: string): unknown {
    return decodeScValBase64(xdrBase64);
  }

  parseEvent(raw: SorobanRawEvent): DecodedSorobanEvent {
    const rawTopics = Array.isArray(raw.topic) ? raw.topic : [];
    const decodedTopics = rawTopics.map((topicXdr) => this.decodeScVal(topicXdr));
    const rawValue = extractRawValueXdr(raw.value);
    const decodedValue = this.decodeScVal(rawValue);

    return {
      id: raw.id,
      type: raw.type,
      contractId: raw.contractId,
      ledger: raw.ledger,
      ledgerClosedAt: raw.ledgerClosedAt,
      txHash: raw.txHash,
      inSuccessfulContractCall: raw.inSuccessfulContractCall ?? true,
      rawTopics,
      decodedTopics,
      rawValue,
      decodedValue,
    };
  }

  async getEvents(params: SorobanGetEventsParams): Promise<SorobanGetEventsRpcResult> {
    // Check registered mock events when contractIds match
    const requestedContracts = params.filters?.flatMap((f) => f.contractIds || []) ?? [];
    if (
      requestedContracts.length > 0 &&
      requestedContracts.every((id) => this.mockEventsByContract.has(id.trim()))
    ) {
      const collected: SorobanRawEvent[] = [];
      for (const id of requestedContracts) {
        const mockList = this.mockEventsByContract.get(id.trim()) || [];
        for (const ev of mockList) {
          if (params.startLedger !== undefined && ev.ledger < params.startLedger) continue;
          if (params.endLedger !== undefined && ev.ledger > params.endLedger) continue;
          collected.push(ev);
        }
      }
      const limit = params.pagination?.limit;
      const sliced = limit !== undefined ? collected.slice(0, limit) : collected;
      const latestLedger = sliced.reduce((max, ev) => Math.max(max, ev.ledger), 0) || undefined;
      return { events: sliced, latestLedger };
    }

    const rpcParams: Record<string, unknown> = {};
    if (params.startLedger !== undefined) rpcParams.startLedger = params.startLedger;
    if (params.endLedger !== undefined) rpcParams.endLedger = params.endLedger;
    if (params.filters && params.filters.length > 0) rpcParams.filters = params.filters;
    if (params.pagination) rpcParams.pagination = params.pagination;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchFn(this.rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getEvents",
          params: rpcParams,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`Soroban RPC getEvents HTTP ${response.status}: ${response.statusText}`);
      }

      const payload = (await response.json()) as {
        result?: SorobanGetEventsRpcResult;
        error?: { code?: number; message?: string };
      };

      if (payload.error) {
        throw new Error(
          `Soroban RPC getEvents error (${payload.error.code ?? "unknown"}): ${payload.error.message ?? "RPC failure"}`
        );
      }

      return {
        events: Array.isArray(payload.result?.events) ? payload.result.events : [],
        latestLedger: payload.result?.latestLedger,
        oldestLedger: payload.result?.oldestLedger,
        cursor: payload.result?.cursor,
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async verifyContractEvent(
    expectation: SorobanEventExpectation
  ): Promise<SorobanEventVerification> {
    const filter: SorobanGetEventsFilter = {};
    if (expectation.eventType) filter.type = expectation.eventType;
    if (expectation.contractId) filter.contractIds = [expectation.contractId];
    if (expectation.topicFilterXdr && expectation.topicFilterXdr.length > 0) {
      filter.topics = expectation.topicFilterXdr;
    }

    const hasFilter = Object.keys(filter).length > 0;
    const rpcResult = await this.getEvents({
      startLedger: expectation.startLedger,
      endLedger: expectation.endLedger,
      filters: hasFilter ? [filter] : undefined,
      pagination: expectation.limit !== undefined ? { limit: expectation.limit } : undefined,
    });

    const requireSuccess = expectation.requireSuccessfulCall ?? true;
    const expectedTxHash = expectation.txHash ? normalizeTxHash(expectation.txHash) : undefined;
    const matchedEvents: DecodedSorobanEvent[] = [];

    for (const rawEvent of rpcResult.events) {
      if (expectation.contractId && rawEvent.contractId !== expectation.contractId) {
        continue;
      }
      if (expectation.eventType && rawEvent.type !== expectation.eventType) {
        continue;
      }
      if (expectedTxHash) {
        if (!rawEvent.txHash || normalizeTxHash(rawEvent.txHash) !== expectedTxHash) {
          continue;
        }
      }

      let decoded: DecodedSorobanEvent;
      try {
        decoded = this.parseEvent(rawEvent);
      } catch {
        continue;
      }

      if (requireSuccess && !decoded.inSuccessfulContractCall) {
        continue;
      }
      if (expectation.topics && !matchesTopics(decoded.decodedTopics, expectation.topics)) {
        continue;
      }
      if (
        expectation.expectedData !== undefined &&
        !valuesEqual(decoded.decodedValue, expectation.expectedData)
      ) {
        continue;
      }

      matchedEvents.push(decoded);
    }

    const matched = matchedEvents.length > 0;
    const targetDesc = expectation.contractId
      ? `contract ${expectation.contractId}`
      : "Soroban contract";

    if (matched) {
      const first = matchedEvents[0];
      return {
        matched: true,
        eventsChecked: rpcResult.events.length,
        matchedEvents,
        latestLedger: rpcResult.latestLedger,
        rpcUrl: this.rpcUrl,
        explanation: `Verified ${matchedEvents.length} matching Soroban event(s) for ${targetDesc} (first event ${first.id} at ledger ${first.ledger}).`,
      };
    }

    const reason =
      rpcResult.events.length === 0
        ? `No Soroban events returned by getEvents for ${targetDesc}.`
        : `Checked ${rpcResult.events.length} Soroban event(s) for ${targetDesc}, but none matched the expected topics/payload criteria.`;

    return {
      matched: false,
      eventsChecked: rpcResult.events.length,
      matchedEvents: [],
      latestLedger: rpcResult.latestLedger,
      rpcUrl: this.rpcUrl,
      failureReason: reason,
      explanation: reason,
    };
  }

  async verify(
    requirement: Requirement,
    claims: WorkerClaim[],
    _context: VerificationContext
  ): Promise<EvidenceResult> {
    const reqExp = isSorobanExpectationObject(requirement.expected)
      ? requirement.expected
      : ({} as SorobanEventExpectation);

    const claimRecord = claims
      .map((c) => c.value)
      .find((v): v is Record<string, unknown> => Boolean(v && typeof v === "object"));

    const contractId =
      reqExp.contractId ||
      (typeof claimRecord?.contractId === "string" ? claimRecord.contractId : undefined);
    const txHash =
      reqExp.txHash ||
      (typeof claimRecord?.txHash === "string" ? claimRecord.txHash : undefined);
    const startLedger =
      reqExp.startLedger ??
      (typeof claimRecord?.startLedger === "number" ? claimRecord.startLedger : undefined);
    const endLedger =
      reqExp.endLedger ??
      (typeof claimRecord?.endLedger === "number" ? claimRecord.endLedger : undefined);

    if (!contractId && !reqExp.topics?.length) {
      return {
        status: "unverifiable",
        expected: requirement.expected,
        observed: "No Soroban contractId or event topics specified",
        evidence: [],
        explanation:
          "Cannot query Soroban RPC getEvents without a contractId or expected event topics.",
      };
    }

    const expectation: SorobanEventExpectation = {
      ...reqExp,
      contractId,
      txHash,
      startLedger,
      endLedger,
    };

    try {
      const verification = await this.verifyContractEvent(expectation);
      const serializedMatches = verification.matchedEvents.map((ev) => ({
        id: ev.id,
        type: ev.type,
        contractId: ev.contractId,
        ledger: ev.ledger,
        ledgerClosedAt: ev.ledgerClosedAt,
        txHash: ev.txHash,
        inSuccessfulContractCall: ev.inSuccessfulContractCall,
        topics: normalizeScValForJson(ev.decodedTopics),
        value: normalizeScValForJson(ev.decodedValue),
      }));

      const evidence: Evidence = {
        id: `ev_soroban_events_${requirement.id}`,
        type: "blockchain",
        source: "soroban_rpc_get_events",
        claim: `Soroban contract events for ${contractId || "filter"}`,
        value: {
          contractId,
          eventsChecked: verification.eventsChecked,
          matchedCount: verification.matchedEvents.length,
          matchedEvents: serializedMatches,
          latestLedger: verification.latestLedger,
        },
        strength: "strong",
        status: verification.matched ? "verified" : "failed",
        metadata: {
          rpcEndpoint: verification.rpcUrl,
          startLedger,
          endLedger,
        },
      };

      return {
        status: verification.matched ? "passed" : "failed",
        expected: normalizeScValForJson({
          contractId,
          topics: expectation.topics,
          expectedData: expectation.expectedData,
        }),
        observed: verification.matched
          ? serializedMatches[0]
          : `${verification.eventsChecked} event(s) checked, 0 matched`,
        evidence: [evidence],
        explanation: verification.explanation,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        status: "unverifiable",
        expected: normalizeScValForJson({
          contractId,
          topics: expectation.topics,
          expectedData: expectation.expectedData,
        }),
        observed: `RPC error: ${message}`,
        evidence: [],
        explanation: `Failed to query Soroban RPC getEvents: ${message}`,
      };
    }
  }
}

export const sorobanEventProvider = new SorobanEventProvider();
