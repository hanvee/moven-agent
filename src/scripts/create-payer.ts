import { AccountCreateTransaction, AccountId, Hbar, PrivateKey } from "@hiero-ledger/sdk";
import { PAYER_FUND_HBAR } from "../lib/constants";
import { upsertEnvVars } from "../lib/env-file";
import { loadOperator, loadPayer } from "../lib/env";
import { createTestnetClient, getHbarBalance, waitForHbarBalance } from "../lib/hedera";
import { hashscanAccountUrl } from "../lib/hashscan";

function existingPayerId(): string | undefined {
  try {
    return loadPayer().payerId.toString();
  } catch {
    return undefined;
  }
}

async function main() {
  const force = process.argv.includes("--force");
  const { operatorId, operatorKey } = loadOperator();
  const already = process.env.PAYER_ID?.trim() && process.env.PAYER_KEY?.trim();

  if (already && !force) {
    const payerId = existingPayerId();
    console.log(`Payer already saved in .env: ${payerId ?? process.env.PAYER_ID?.trim()}`);
    if (payerId) {
      console.log(`HashScan: ${hashscanAccountUrl(payerId)}`);
    }
    console.log("Run again with --force to create a new payer.");
    return;
  }

  const payerKey = PrivateKey.generateECDSA();
  const client = createTestnetClient(operatorId, operatorKey);

  try {
    const operatorBefore = await getHbarBalance(client, operatorId);
    const tx = await new AccountCreateTransaction()
      .setKeyWithoutAlias(payerKey.publicKey)
      .setInitialBalance(new Hbar(PAYER_FUND_HBAR))
      .execute(client);
    const receipt = await tx.getReceipt(client);
    const createdId = receipt.accountId;

    if (!createdId) {
      throw new Error("The account was created but no account ID was returned.");
    }

    await upsertEnvVars({
      PAYER_ID: createdId.toString(),
      PAYER_KEY: payerKey.toStringDer(),
    });

    const payerBalance = await waitForHbarBalance(client, AccountId.fromString(createdId.toString()));
    const operatorAfter = await getHbarBalance(client, operatorId);

    console.log(`Created payer account: ${createdId.toString()}`);
    console.log(`Funded with: ${PAYER_FUND_HBAR} HBAR`);
    console.log(`Payer balance: ${payerBalance.toString()}`);
    console.log(`Operator: ${operatorId.toString()}`);
    console.log(`Operator balance before: ${operatorBefore.toString()}`);
    console.log(`Operator balance after: ${operatorAfter.toString()}`);
    console.log(`HashScan: ${hashscanAccountUrl(createdId.toString())}`);
    console.log("PAYER_ID and PAYER_KEY were written to .env (the key is not printed).");
  } finally {
    client.close();
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Failed to create the payer account.";
  console.error(message);
  process.exit(1);
});
