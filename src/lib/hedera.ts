import { Client, MirrorNodeAccountBalanceQuery, type AccountId, type Hbar, type PrivateKey } from "@hiero-ledger/sdk";

export function createTestnetClient(operatorId: AccountId, operatorKey: PrivateKey): Client {
  const client = Client.forTestnet();
  client.setOperator(operatorId, operatorKey);
  return client;
}

export async function getHbarBalance(client: Client, accountId: AccountId): Promise<Hbar> {
  const balance = await new MirrorNodeAccountBalanceQuery().setAccountId(accountId).execute(client);
  return balance.hbars;
}

/** The mirror node can lag a few seconds behind consensus after an account is created. */
export async function waitForHbarBalance(
  client: Client,
  accountId: AccountId,
  attempts = 8,
  delayMs = 1000,
): Promise<Hbar> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await getHbarBalance(client, accountId);
    } catch (error) {
      lastError = error;
      if (attempt === attempts) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  const message = lastError instanceof Error ? lastError.message : "The mirror node did not return a balance.";
  throw new Error(message);
}
