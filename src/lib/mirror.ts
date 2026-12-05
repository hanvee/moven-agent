const MIRROR_TX_URL = "https://testnet.mirrornode.hedera.com/api/v1/transactions";

type MirrorTransfer = { account?: string; amount?: number | string };
type MirrorTransaction = {
  transaction_id?: string;
  consensus_timestamp?: string;
  transfers?: MirrorTransfer[];
};

function isRecent(timestamp: string | undefined, maxAgeSeconds: number): boolean {
  if (!timestamp) {
    return false;
  }
  const consensusSeconds = Number(timestamp);
  if (!Number.isFinite(consensusSeconds)) {
    return false;
  }
  const age = Date.now() / 1000 - consensusSeconds;
  return age >= 0 && age <= maxAgeSeconds;
}


function toConsensusId(transactionId: string): string {
  const match = transactionId.match(/^(0\.0\.\d+)-(\d+)-(\d+)$/);
  return match ? `${match[1]}@${match[2]}.${match[3]}` : transactionId;
}

/**
 * Find a recent successful HBAR transfer crediting `creditAccount` with the exact amount.
 * Used when the x402 settlement header is not visible inside the route handler.
 */
export async function findIncomingHbarTransfer(options: {
  creditAccount: string;
  amountTinybars: bigint;
  debitAccount?: string;
  attempts?: number;
  delayMs?: number;
  maxAgeSeconds?: number;
}): Promise<string | undefined> {
  const attempts = options.attempts ?? 15;
  const delayMs = options.delayMs ?? 1000;
  const maxAgeSeconds = options.maxAgeSeconds ?? 45;
  const url = `${MIRROR_TX_URL}?account.id=${encodeURIComponent(options.creditAccount)}&transactiontype=cryptotransfer&result=success&order=desc&limit=10`;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const response = await fetch(url);
    if (response.ok) {
      const data = (await response.json()) as { transactions?: MirrorTransaction[] };
      for (const tx of data.transactions ?? []) {
        const transfers = tx.transfers ?? [];
        const credited = transfers.some(
          (item) =>
            item.account === options.creditAccount && BigInt(item.amount ?? 0) === options.amountTinybars,
        );
        const debited =
          !options.debitAccount ||
          transfers.some(
            (item) =>
              item.account === options.debitAccount && BigInt(item.amount ?? 0) === -options.amountTinybars,
          );
        if (credited && debited && tx.transaction_id && isRecent(tx.consensus_timestamp, maxAgeSeconds)) {
          return toConsensusId(tx.transaction_id);
        }
      }
    }
    if (attempt < attempts) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return undefined;
}
