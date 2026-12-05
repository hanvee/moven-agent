import { Client, MirrorNodeAccountBalanceQuery, type AccountId, type Hbar, type PrivateKey } from "@hiero-ledger/sdk";
import { withRetry } from "./retry";

export function createTestnetClient(operatorId: AccountId, operatorKey: PrivateKey): Client {
  const client = Client.forTestnet();
  client.setOperator(operatorId, operatorKey);
  return client;
}

export async function getHbarBalance(client: Client, accountId: AccountId): Promise<Hbar> {
  const balance = await withRetry(
    () => new MirrorNodeAccountBalanceQuery().setAccountId(accountId).execute(client),
    { attempts: 3, delayMs: 500 },
  );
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

/** Wait until the mirror node shows a different HBAR balance than `previous`. */
export async function waitForHbarBalanceChange(
  client: Client,
  accountId: AccountId,
  previous: Hbar,
  attempts = 15,
  delayMs = 1000,
): Promise<Hbar> {
  const previousTinybars = previous.toTinybars().toString();
  let last = previous;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    last = await getHbarBalance(client, accountId);
    if (last.toTinybars().toString() !== previousTinybars) {
      return last;
    }
  }

  return last;
}
