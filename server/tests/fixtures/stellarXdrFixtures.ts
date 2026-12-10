import {
  Account,
  Asset,
  BASE_FEE,
  Contract,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
} from "@stellar/stellar-sdk";

/**
 * Deterministic Stellar & Soroban Testnet XDR fixtures for offline unit tests.
 * Uses fixed valid StrKey accounts, fixed sequence numbers, and fixed timebounds
 * so every generated base64 TransactionEnvelope XDR is 100% reproducible with
 * zero live Testnet RPC dependency.
 */
export const FIXTURE_SOURCE = "GA2SOFSTFQWU2XIETN6DIGSYCYERV5LFS46IUMIAQQQETTRLDAUBGEQD";
export const FIXTURE_DESTINATION = "GCEYAUYCI3WTE5GOD7CDLRJQPATQCLHMXY4Q3CEQ64RP5SVDWPFF5L2L";
export const FIXTURE_FEE_SOURCE = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
export const FIXTURE_USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
export const FIXTURE_CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

const FIXED_TIMEBOUNDS = { minTime: 1700000000, maxTime: 1700003600 };

function buildUsdcPaymentXdr(): string {
  const source = new Account(FIXTURE_SOURCE, "100");
  const usdc = new Asset("USDC", FIXTURE_USDC_ISSUER);
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
    timebounds: FIXED_TIMEBOUNDS,
  })
    .addOperation(
      Operation.payment({
        destination: FIXTURE_DESTINATION,
        asset: usdc,
        amount: "25.5000000",
      })
    )
    .build();
  return tx.toXDR();
}

function buildFailedXlmPaymentXdr(): string {
  const source = new Account(FIXTURE_SOURCE, "101");
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
    timebounds: FIXED_TIMEBOUNDS,
  })
    .addOperation(
      Operation.payment({
        destination: FIXTURE_DESTINATION,
        asset: Asset.native(),
        amount: "999999.0000000",
      })
    )
    .build();
  return tx.toXDR();
}

function buildMultiOpEnvelopeXdr(): string {
  const source = new Account(FIXTURE_SOURCE, "102");
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
    timebounds: FIXED_TIMEBOUNDS,
  })
    .addOperation(
      Operation.createAccount({
        destination: FIXTURE_DESTINATION,
        startingBalance: "10.0000000",
      })
    )
    .addOperation(
      Operation.payment({
        destination: FIXTURE_DESTINATION,
        asset: Asset.native(),
        amount: "5.0000000",
      })
    )
    .build();
  return tx.toXDR();
}

function buildSorobanContractCallXdr(): string {
  const source = new Account(FIXTURE_SOURCE, "103");
  const contract = new Contract(FIXTURE_CONTRACT_ID);
  const tx = new TransactionBuilder(source, {
    fee: "1000",
    networkPassphrase: Networks.TESTNET,
    timebounds: FIXED_TIMEBOUNDS,
  })
    .addOperation(
      contract.call(
        "swap",
        nativeToScVal(50, { type: "i128" }),
        nativeToScVal(420, { type: "i128" })
      )
    )
    .build();
  return tx.toXDR();
}

function buildFeeBumpPaymentXdr(): string {
  const source = new Account(FIXTURE_SOURCE, "104");
  const innerTx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
    timebounds: FIXED_TIMEBOUNDS,
  })
    .addOperation(
      Operation.payment({
        destination: FIXTURE_DESTINATION,
        asset: Asset.native(),
        amount: "7.2500000",
      })
    )
    .build();

  const feeBump = TransactionBuilder.buildFeeBumpTransaction(
    FIXTURE_FEE_SOURCE,
    "500",
    innerTx,
    Networks.TESTNET
  );
  return feeBump.toXDR();
}

export const STELLAR_XDR_FIXTURES = {
  usdcPayment: {
    hash: "1111111111111111111111111111111111111111111111111111111111111111",
    ledger: 5200100,
    createdAt: "2026-12-10T01:00:00Z",
    status: "SUCCESS",
    envelopeXdr: buildUsdcPaymentXdr(),
  },
  failedXlmPayment: {
    hash: "2222222222222222222222222222222222222222222222222222222222222222",
    ledger: 5200101,
    createdAt: "2026-12-10T01:01:00Z",
    status: "FAILED",
    envelopeXdr: buildFailedXlmPaymentXdr(),
  },
  multiOpEnvelope: {
    hash: "3333333333333333333333333333333333333333333333333333333333333333",
    ledger: 5200102,
    createdAt: "2026-12-10T01:02:00Z",
    status: "SUCCESS",
    envelopeXdr: buildMultiOpEnvelopeXdr(),
  },
  sorobanContractCall: {
    hash: "4444444444444444444444444444444444444444444444444444444444444444",
    ledger: 5200103,
    createdAt: "2026-12-10T01:03:00Z",
    status: "SUCCESS",
    envelopeXdr: buildSorobanContractCallXdr(),
  },
  feeBumpPayment: {
    hash: "5555555555555555555555555555555555555555555555555555555555555555",
    ledger: 5200104,
    createdAt: "2026-12-10T01:04:00Z",
    status: "SUCCESS",
    envelopeXdr: buildFeeBumpPaymentXdr(),
  },
} as const;
