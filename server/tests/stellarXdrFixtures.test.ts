import test from "node:test";
import assert from "node:assert/strict";
import { StellarRpcProvider } from "../verification/evidenceProviders/stellarRpcProvider.js";
import {
  FIXTURE_DESTINATION,
  FIXTURE_SOURCE,
  FIXTURE_USDC_ISSUER,
  STELLAR_XDR_FIXTURES,
} from "./fixtures/stellarXdrFixtures.js";

function withMockedRpcFixture(
  fixture: {
    hash: string;
    ledger: number;
    createdAt: string;
    status: string;
    envelopeXdr: string;
  },
  run: (provider: StellarRpcProvider) => Promise<void>
): Promise<void> {
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          status: fixture.status,
          txHash: fixture.hash,
          ledger: fixture.ledger,
          createdAt: fixture.createdAt,
          envelopeXdr: fixture.envelopeXdr,
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    )) as typeof fetch;

  const provider = new StellarRpcProvider("https://rpc.offline.test", "https://horizon.offline.test");
  return run(provider).finally(() => {
    globalThis.fetch = origFetch;
  });
}

test("Offline XDR Fixture: decodes non-native USDC payment envelope deterministically", async () => {
  const f = STELLAR_XDR_FIXTURES.usdcPayment;
  await withMockedRpcFixture(f, async (provider) => {
    const tx = await provider.getTransaction(f.hash);
    assert.ok(tx);
    assert.equal(tx.exists, true);
    assert.equal(tx.successful, true);
    assert.equal(tx.sourceAccount, FIXTURE_SOURCE);
    assert.equal(tx.destinationAccount, FIXTURE_DESTINATION);
    assert.equal(tx.assetCode, "USDC");
    assert.equal(tx.assetIssuer, FIXTURE_USDC_ISSUER);
    assert.equal(tx.amount, 25.5);
    assert.equal(tx.operationType, "payment");
    assert.equal(tx.ledger, f.ledger);
  });
});

test("Offline XDR Fixture: decodes FAILED transaction status from RPC envelope", async () => {
  const f = STELLAR_XDR_FIXTURES.failedXlmPayment;
  await withMockedRpcFixture(f, async (provider) => {
    const tx = await provider.getTransaction(f.hash);
    assert.ok(tx);
    assert.equal(tx.exists, true);
    assert.equal(tx.successful, false);
    assert.equal(tx.assetCode, "XLM");
    assert.equal(tx.amount, 999999);
    assert.equal(tx.operationType, "payment");
  });
});

test("Offline XDR Fixture: decodes multi-operation envelope (createAccount + payment)", async () => {
  const f = STELLAR_XDR_FIXTURES.multiOpEnvelope;
  await withMockedRpcFixture(f, async (provider) => {
    const tx = await provider.getTransaction(f.hash);
    assert.ok(tx);
    assert.equal(tx.exists, true);
    assert.equal(tx.successful, true);
    assert.equal(tx.sourceAccount, FIXTURE_SOURCE);
    assert.equal(tx.destinationAccount, FIXTURE_DESTINATION);
    assert.equal(tx.assetCode, "XLM");
    assert.equal(tx.amount, 10);
    assert.equal(tx.operationType, "createAccount");
  });
});

test("Offline XDR Fixture: decodes Soroban invokeHostFunction contract call envelope", async () => {
  const f = STELLAR_XDR_FIXTURES.sorobanContractCall;
  await withMockedRpcFixture(f, async (provider) => {
    const tx = await provider.getTransaction(f.hash);
    assert.ok(tx);
    assert.equal(tx.exists, true);
    assert.equal(tx.successful, true);
    assert.equal(tx.sourceAccount, FIXTURE_SOURCE);
    assert.equal(tx.operationType, "invokeHostFunction");
    assert.ok(tx.rawOperation);
  });
});

test("Offline XDR Fixture: unwraps FeeBumpTransaction inner payment envelope", async () => {
  const f = STELLAR_XDR_FIXTURES.feeBumpPayment;
  await withMockedRpcFixture(f, async (provider) => {
    const tx = await provider.getTransaction(f.hash);
    assert.ok(tx);
    assert.equal(tx.exists, true);
    assert.equal(tx.successful, true);
    assert.equal(tx.sourceAccount, FIXTURE_SOURCE);
    assert.equal(tx.destinationAccount, FIXTURE_DESTINATION);
    assert.equal(tx.assetCode, "XLM");
    assert.equal(tx.amount, 7.25);
    assert.equal(tx.operationType, "payment");
  });
});
