const MIRROR_TX_URL = "https://testnet.mirrornode.hedera.com/api/v1/transactions";

type MirrorTransfer = { account?: string; amount?: number | string };
type MirrorTransaction = { transaction_id?: string; transfers?: MirrorTransfer[] };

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
}): Promise<string | undefined> {
  const attempts = options.attempts ?? 6;
  const delayMs = options.delayMs ?? 800;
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
        if (credited && debited && tx.transaction_id) {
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
