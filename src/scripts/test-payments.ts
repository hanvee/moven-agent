import {
  findExistingOutgoingPayment,
  isNetworkOrTimeoutError,
  readPaymentIntents,
  type PaymentIntent,
} from "../lib/payments";

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

async function main() {
  assert(isNetworkOrTimeoutError(new Error("The operation was aborted due to timeout")), "timeout message");
  assert(isNetworkOrTimeoutError(new Error("fetch failed")), "fetch failed");
  assert(isNetworkOrTimeoutError(new Error("socket hang up")), "socket hang up");
  const abort = new Error("aborted");
  abort.name = "AbortError";
  assert(isNetworkOrTimeoutError(abort), "AbortError name");
  assert(isNetworkOrTimeoutError(new TypeError("network error")), "TypeError network");
  assert(!isNetworkOrTimeoutError(new Error("The target asked for too much")), "non-network error");
  assert(!isNetworkOrTimeoutError(undefined), "undefined");
  console.log("isNetworkOrTimeoutError: ok");

  const intents: PaymentIntent[] = [
    {
      id: "1",
      createdAt: "2026-12-05T00:00:00.000Z",
      url: "http://127.0.0.1:3013/resource",
      debitAccount: "0.0.1",
      creditAccount: "0.0.2",
      amountTinybars: "100000000",
      status: "unknown",
    },
  ];

  let lookupCalls = 0;
  const found = await findExistingOutgoingPayment({
    debitAccount: "0.0.1",
    creditAccount: "0.0.2",
    amountTinybars: 100_000_000n,
    intents,
    findTransfer: async () => {
      lookupCalls += 1;
      return "0.0.1@123.456";
    },
  });
  assert(found === "0.0.1@123.456", `expected mirror hit, got ${found}`);
  assert(lookupCalls === 1, "mirror should be checked once for an unknown intent");
  console.log("existing transfer found, skip a second payment: ok");

  lookupCalls = 0;
  const paidLocal = await findExistingOutgoingPayment({
    debitAccount: "0.0.1",
    creditAccount: "0.0.2",
    amountTinybars: 100_000_000n,
    intents: [{ ...intents[0], status: "paid", transactionId: "0.0.1@111.222" }],
    findTransfer: async () => {
      lookupCalls += 1;
      throw new Error("mirror should not be called when a paid intent already has a transaction id");
    },
  });
  assert(paidLocal === "0.0.1@111.222", `expected stored tx, got ${paidLocal}`);
  assert(lookupCalls === 0, "must not look up or pay again when the intent is already paid");
  console.log("stored paid intent reused: ok");

  lookupCalls = 0;
  const missing = await findExistingOutgoingPayment({
    debitAccount: "0.0.1",
    creditAccount: "0.0.2",
    amountTinybars: 100_000_000n,
    intents,
    findTransfer: async () => {
      lookupCalls += 1;
      return undefined;
    },
  });
  assert(missing === undefined, "no transfer means a new payment may proceed");
  assert(lookupCalls === 1, "mirror should still be checked first");
  console.log("mirror miss allows a new payment after the check: ok");

  const merged = await readPaymentIntents(
    [
      JSON.stringify({
        id: "a",
        createdAt: "2026-12-05T00:00:00.000Z",
        url: "http://example",
        debitAccount: "0.0.1",
        creditAccount: "0.0.2",
        amountTinybars: "1",
        status: "pending",
      }),
      JSON.stringify({
        id: "a",
        createdAt: "2026-12-05T00:00:00.000Z",
        url: "",
        debitAccount: "",
        creditAccount: "",
        amountTinybars: "",
        status: "paid",
        transactionId: "0.0.9@1.2",
        updatedAt: "2026-12-05T00:00:01.000Z",
      }),
    ].join("\n"),
  );
  assert(merged.length === 1 && merged[0].status === "paid" && merged[0].transactionId === "0.0.9@1.2", "jsonl merge");
  console.log("intent log merge: ok");
  console.log("PAYMENTS_TEST_OK");
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Payment tests failed.";
  console.error(message);
  process.exit(1);
});
