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
