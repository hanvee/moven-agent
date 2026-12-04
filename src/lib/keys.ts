import { PrivateKey } from "@hiero-ledger/sdk";

/**
 * Parse a Hedera private key from common portal formats.
 * Supports ED25519 and ECDSA (hex, 0x-prefixed hex, and DER).
 * The raw key is never included in thrown errors.
 */
export function parsePrivateKey(raw: string): PrivateKey {
  const value = raw.trim();
  if (!value) {
    throw new Error("Private key is empty.");
  }

  const attempts: Array<() => PrivateKey> = [];
  if (value.startsWith("0x") || value.startsWith("0X")) {
    attempts.push(() => PrivateKey.fromStringECDSA(value));
  }
  attempts.push(
    () => PrivateKey.fromString(value),
    () => PrivateKey.fromStringECDSA(value),
    () => PrivateKey.fromStringED25519(value),
    () => PrivateKey.fromStringDer(value),
  );

  for (const attempt of attempts) {
    try {
      return attempt();
    } catch {
      // Try the next format. Do not surface the raw key or parser output.
    }
  }

  throw new Error(
    "Could not parse the private key. Use an ED25519 or ECDSA key from the Hedera portal.",
  );
}
