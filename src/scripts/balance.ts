import { MirrorNodeAccountBalanceQuery, PublicKey, type PrivateKey } from "@hiero-ledger/sdk";
import { loadOperator } from "../lib/env";
import { createTestnetClient } from "../lib/hedera";

const MIRROR_ACCOUNT_URL = "https://testnet.mirrornode.hedera.com/api/v1/accounts";

type MirrorKey = {
  _type?: string;
  key?: string;
  keys?: MirrorKey[];
  keylist?: { keys?: MirrorKey[] };
  threshold_key?: { keylist?: { keys?: MirrorKey[] } };
};

type MirrorAccount = {
  account?: string;
  key?: MirrorKey;
};

function parsePublicKey(raw: string, type?: string): PublicKey {
  const value = raw.trim();
  if (type === "ED25519") {
    return PublicKey.fromStringED25519(value);
  }
  if (type === "ECDSA_SECP256K1") {
    return PublicKey.fromStringECDSA(value);
  }
  try {
    return PublicKey.fromString(value);
  } catch {
    try {
      return PublicKey.fromStringED25519(value);
    } catch {
      return PublicKey.fromStringECDSA(value);
    }
  }
}

function collectAccountKeys(node: MirrorKey | undefined, out: PublicKey[]): void {
  if (!node) {
    return;
  }

  if (node.key) {
    try {
      out.push(parsePublicKey(node.key, node._type));
    } catch {
      // Skip entries we cannot parse. Do not include key material in errors.
    }
  }

  const nested = [
    ...(node.keys ?? []),
    ...(node.keylist?.keys ?? []),
    ...(node.threshold_key?.keylist?.keys ?? []),
  ];
  for (const child of nested) {
    collectAccountKeys(child, out);
  }
}

function describeKeyMatch(operatorKey: PrivateKey, accountKey: MirrorKey | undefined): {
  matches: boolean;
  detail: string;
} {
  const local = operatorKey.publicKey;
  const remote: PublicKey[] = [];
  collectAccountKeys(accountKey, remote);

  if (remote.length === 0) {
    return {
      matches: false,
      detail: "Operator key check: the mirror node did not return a usable account key.",
    };
  }

  const matches = remote.some((key) => key.equals(local));
  if (matches) {
    return {
      matches: true,
      detail: `Operator key matches the account key (${local.type}).`,
    };
  }

  return {
    matches: false,
    detail: "Operator key does not match the account key on the mirror node.",
  };
}

async function fetchMirrorAccount(accountId: string): Promise<MirrorAccount> {
  const response = await fetch(`${MIRROR_ACCOUNT_URL}/${accountId}`);
  if (!response.ok) {
    throw new Error(`Mirror node could not load account ${accountId} (HTTP ${response.status}).`);
  }
  return (await response.json()) as MirrorAccount;
}

async function main() {
  const { operatorId, operatorKey } = loadOperator();
  const client = createTestnetClient(operatorId, operatorKey);

  try {
    const balance = await new MirrorNodeAccountBalanceQuery().setAccountId(operatorId).execute(client);
    const account = await fetchMirrorAccount(operatorId.toString());
    const check = describeKeyMatch(operatorKey, account.key);

    console.log("Network: Hedera testnet");
    console.log(`Account: ${operatorId.toString()}`);
    console.log(`Balance: ${balance.hbars.toString()}`);
    console.log(check.detail);
    console.log(`HashScan: https://hashscan.io/testnet/account/${operatorId.toString()}`);

    if (!check.matches) {
      process.exitCode = 1;
    }
  } finally {
    client.close();
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Failed to read the balance.";
  console.error(message);
  process.exit(1);
});
