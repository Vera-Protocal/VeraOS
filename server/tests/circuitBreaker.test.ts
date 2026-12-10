import test from "node:test";
import assert from "node:assert/strict";
import {
  CircuitBreaker,
  CircuitBreakerOpenError,
  CircuitBreakerTimeoutError,
} from "../utils/circuitBreaker.js";
import { GeminiClient } from "../ai/geminiClient.js";

test("CircuitBreaker: opens after 5 consecutive failures and short-circuits with fallback", async () => {
  let now = 1_000;
  const breaker = new CircuitBreaker({
    name: "test-service",
    failureThreshold: 5,
    resetTimeoutMs: 30_000,
    now: () => now,
  });

  assert.equal(breaker.getState(), "CLOSED");

  for (let i = 0; i < 4; i++) {
    await assert.rejects(
      () => breaker.execute(async () => { throw new Error("upstream down"); }),
      /upstream down/
    );
    assert.equal(breaker.getState(), "CLOSED");
  }

  // 5th consecutive failure opens the circuit
  await assert.rejects(
    () => breaker.execute(async () => { throw new Error("upstream down"); }),
    /upstream down/
  );
  assert.equal(breaker.getState(), "OPEN");
  assert.equal(breaker.isOpen(), true);

  // While OPEN, primary function is NOT invoked; fallback is returned immediately
  let primaryInvoked = false;
  const fallbackVal = await breaker.execute(
    async () => {
      primaryInvoked = true;
      return "live";
    },
    () => "deterministic-fallback"
  );
  assert.equal(primaryInvoked, false);
  assert.equal(fallbackVal, "deterministic-fallback");

  // Without fallback, throws CircuitBreakerOpenError
  await assert.rejects(
    () => breaker.execute(async () => "live"),
    (err: unknown) => err instanceof CircuitBreakerOpenError && err.circuitName === "test-service"
  );
});

test("CircuitBreaker: transitions OPEN -> HALF_OPEN after 30s and CLOSED on probe success", async () => {
  let now = 10_000;
  const breaker = new CircuitBreaker({
    name: "recovery-service",
    failureThreshold: 2,
    resetTimeoutMs: 30_000,
    now: () => now,
  });

  breaker.recordFailure();
  breaker.recordFailure();
  assert.equal(breaker.getState(), "OPEN");

  now += 29_999;
  assert.equal(breaker.getState(), "OPEN");

  now += 1;
  assert.equal(breaker.getState(), "HALF_OPEN");

  const result = await breaker.execute(async () => "recovered");
  assert.equal(result, "recovered");
  assert.equal(breaker.getState(), "CLOSED");
  assert.equal(breaker.getFailureCount(), 0);
});

test("CircuitBreaker: re-opens immediately if HALF_OPEN probe fails", async () => {
  let now = 5_000;
  const breaker = new CircuitBreaker({
    name: "flaky-service",
    failureThreshold: 2,
    resetTimeoutMs: 30_000,
    now: () => now,
  });

  breaker.recordFailure();
  breaker.recordFailure();
  assert.equal(breaker.getState(), "OPEN");

  now += 30_000;
  assert.equal(breaker.getState(), "HALF_OPEN");

  const fallback = await breaker.execute(
    async () => {
      throw new Error("still down");
    },
    () => "fallback"
  );
  assert.equal(fallback, "fallback");
  assert.equal(breaker.getState(), "OPEN");
});

test("CircuitBreaker: triggers timeout error and records failure when call exceeds callTimeoutMs", async () => {
  const breaker = new CircuitBreaker({
    name: "slow-service",
    failureThreshold: 1,
    resetTimeoutMs: 30_000,
    callTimeoutMs: 25,
  });

  await assert.rejects(
    () =>
      breaker.execute(
        () => new Promise<string>((resolve) => setTimeout(() => resolve("too-late"), 200))
      ),
    (err: unknown) => err instanceof CircuitBreakerTimeoutError
  );
  assert.equal(breaker.getState(), "OPEN");
});

test("GeminiClient: falls back to deterministic parser immediately when circuit is OPEN", async () => {
  const breaker = new CircuitBreaker({
    name: "gemini-test",
    failureThreshold: 1,
    resetTimeoutMs: 30_000,
  });
  breaker.recordFailure();
  assert.equal(breaker.getState(), "OPEN");

  const prevFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error("should not be called");
  }) as typeof fetch;

  try {
    const client = new GeminiClient("fake-api-key", breaker);
    const intent = await client.interpretMessage("What is the status of V-1048?");
    assert.equal(fetchCalled, false);
    assert.equal(intent.intent, "STATUS");
  } finally {
    globalThis.fetch = prevFetch;
  }
});
