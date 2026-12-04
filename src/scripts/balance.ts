import { AccountBalanceQuery } from "@hiero-ledger/sdk";
import { loadOperator } from "../lib/env";
import { createTestnetClient } from "../lib/hedera";

async function main() {
  const { operatorId, operatorKey } = loadOperator();
  const client = createTestnetClient(operatorId, operatorKey);

  try {
    const balance = await new AccountBalanceQuery().setAccountId(operatorId).execute(client);
    console.log("Network: Hedera testnet");
    console.log(`Account: ${operatorId.toString()}`);
    console.log(`Balance: ${balance.hbars.toString()}`);
    console.log(`HashScan: https://hashscan.io/testnet/account/${operatorId.toString()}`);
  } finally {
    client.close();
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Failed to read the balance.";
  console.error(message);
  process.exit(1);
});
