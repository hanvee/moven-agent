import { Client, type AccountId, type PrivateKey } from "@hiero-ledger/sdk";

export function createTestnetClient(operatorId: AccountId, operatorKey: PrivateKey): Client {
  const client = Client.forTestnet();
  client.setOperator(operatorId, operatorKey);
  return client;
}
