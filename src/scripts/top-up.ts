import { AccountId, Hbar, TransferTransaction } from "@hiero-ledger/sdk";
import { EST_FEES_HBAR, PAYER_FUND_HBAR, RESERVE_HBAR, hbarToTinybars } from "../lib/constants";
import { loadOperator } from "../lib/env";
import { hashscanTransactionUrl } from "../lib/hashscan";
import { createTestnetClient, getHbarBalance, waitForHbarBalanceChange } from "../lib/hedera";

function parseAmount(argv: string[]): number {
  const args = argv.slice(2).filter((arg) => arg !== "--");
  if (args.length === 0) {
    return PAYER_FUND_HBAR;
  }
  if (args.length > 1) {
    throw new Error("Usage: npm run top-up -- [amount]");
  }

  const value = Number(args[0]);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error("The amount must be a positive number of HBAR.");
  }
  return value;
}

function loadPayerId(): AccountId {
  const raw = process.env.PAYER_ID?.trim();
  if (!raw) {
    throw new Error("Missing PAYER_ID. Run `npm run create-payer` first.");
  }
  return AccountId.fromString(raw);
}

async function main() {
  const amount = parseAmount(process.argv);
  const { operatorId, operatorKey } = loadOperator();
  const payerId = loadPayerId();

  if (payerId.toString() === operatorId.toString()) {
    throw new Error("The payer must be a different account than the operator.");
  }

  const client = createTestnetClient(operatorId, operatorKey);

  try {
    const operatorBefore = await getHbarBalance(client, operatorId);
    const payerBefore = await getHbarBalance(client, payerId);
    const remainingTinybars =
      BigInt(operatorBefore.toTinybars().toString()) -
      hbarToTinybars(amount) -
      hbarToTinybars(EST_FEES_HBAR);

    if (remainingTinybars < hbarToTinybars(RESERVE_HBAR)) {
      throw new Error(
        `Refused: sending ${amount} HBAR would leave the operator below the ${RESERVE_HBAR} HBAR reserve (operator balance: ${operatorBefore.toString()}).`,
      );
    }

    const response = await new TransferTransaction()
      .addHbarTransfer(operatorId, new Hbar(amount).negated())
      .addHbarTransfer(payerId, new Hbar(amount))
      .execute(client);
    const receipt = await response.getReceipt(client);
    if (receipt.status.toString() !== "SUCCESS") {
      throw new Error(`The top-up transfer failed: ${receipt.status.toString()}.`);
    }

    const transactionId = response.transactionId.toString();
    const payerAfter = await waitForHbarBalanceChange(client, payerId, payerBefore);
    const operatorAfter = await waitForHbarBalanceChange(client, operatorId, operatorBefore);

    console.log(`Sent ${amount} HBAR from ${operatorId.toString()} to ${payerId.toString()}`);
    console.log(`Operator balance before: ${operatorBefore.toString()}`);
    console.log(`Operator balance after: ${operatorAfter.toString()}`);
    console.log(`Payer balance before: ${payerBefore.toString()}`);
    console.log(`Payer balance after: ${payerAfter.toString()}`);
    console.log(`Transaction: ${transactionId}`);
    console.log(`HashScan: ${hashscanTransactionUrl(transactionId)}`);
  } finally {
    client.close();
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Failed to top up the payer.";
  console.error(message);
  process.exit(1);
});
