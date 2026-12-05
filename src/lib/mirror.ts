import { fetchWithTimeout, getJsonWithRetry } from "./retry";

export const MIRROR_BASE = "https://testnet.mirrornode.hedera.com";
const MIRROR_TX_URL = `${MIRROR_BASE}/api/v1/transactions`;

type MirrorTransfer = { account?: string; amount?: number | string };
type MirrorTransaction = {
  transaction_id?: string;
  consensus_timestamp?: string;
  transfers?: MirrorTransfer[];
};

function isRecent(
  timestamp: string | undefined,
  maxAgeSeconds: number,
  sinceSeconds?: number,
): boolean {
  if (!timestamp) {
    return false;
  }
  const consensusSeconds = Number(timestamp);
  if (!Number.isFinite(consensusSeconds)) {
    return false;
  }
  const age = Date.now() / 1000 - consensusSeconds;
  if (age < 0 || age > maxAgeSeconds) {
    return false;
  }
  if (sinceSeconds !== undefined && consensusSeconds < sinceSeconds) {
    return false;
  }
  return true;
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
  sinceSeconds?: number;
}): Promise<string | undefined> {
  const attempts = options.attempts ?? 15;
  const delayMs = options.delayMs ?? 1000;
  const maxAgeSeconds = options.maxAgeSeconds ?? 45;
  const url = `${MIRROR_TX_URL}?account.id=${encodeURIComponent(options.creditAccount)}&transactiontype=cryptotransfer&result=success&order=desc&limit=10`;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let response: Response | undefined;
    try {
      response = await fetchWithTimeout(url, {}, 8_000);
    } catch {
      // A slow or failed mirror read counts as "not found yet" and is retried.
    }
    if (response?.ok) {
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
        if (credited && debited && tx.transaction_id && isRecent(tx.consensus_timestamp, maxAgeSeconds, options.sinceSeconds)) {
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

export type MirrorTopicMessage = {
  sequence_number: number;
  consensus_timestamp: string;
  message: string;
  topic_id?: string;
  chunk_info?: {
    number?: number;
    total?: number;
    initial_transaction_id?: {
      account_id?: string;
      transaction_valid_start?: string;
      nonce?: number;
    };
  };
};

function chunkKey(message: MirrorTopicMessage): string | undefined {
  const info = message.chunk_info;
  const total = info?.total ?? 1;
  if (!info || total <= 1) {
    return undefined;
  }
  const id = info.initial_transaction_id ?? {};
  return `${id.account_id ?? ""}@${id.transaction_valid_start ?? ""}/${id.nonce ?? 0}`;
}

/** Join chunked HCS messages so a certificate posted in parts can be read as one record. */
export function assembleTopicMessages(messages: MirrorTopicMessage[]): MirrorTopicMessage[] {
  const assembled: MirrorTopicMessage[] = [];
  const pending = new Map<string, MirrorTopicMessage[]>();

  for (const message of messages) {
    const key = chunkKey(message);
    if (!key) {
      assembled.push(message);
      continue;
    }
    const group = pending.get(key) ?? [];
    group.push(message);
    pending.set(key, group);
    const total = message.chunk_info?.total ?? group.length;
    if (group.length < total) {
      continue;
    }
    const ordered = [...group].sort(
      (a, b) => (a.chunk_info?.number ?? 0) - (b.chunk_info?.number ?? 0),
    );
    const complete = ordered.length === total && ordered.every((part, index) => (part.chunk_info?.number ?? 0) === index + 1);
    if (!complete) {
      continue;
    }
    const first = ordered[0];
    assembled.push({
      sequence_number: first.sequence_number,
      consensus_timestamp: first.consensus_timestamp,
      message: Buffer.concat(ordered.map((part) => Buffer.from(part.message, "base64"))).toString("base64"),
      topic_id: first.topic_id,
    });
    pending.delete(key);
  }

  return assembled;
}

type TopicPage = {
  messages?: MirrorTopicMessage[];
  links?: { next?: string | null };
};

/** Fetch all messages on an HCS topic from the testnet mirror node, oldest first. */
export async function listTopicMessages(topicId: string): Promise<MirrorTopicMessage[]> {
  const messages: MirrorTopicMessage[] = [];
  let url: string | undefined =
    `${MIRROR_BASE}/api/v1/topics/${encodeURIComponent(topicId)}/messages?order=asc&limit=100`;

  while (url) {
    const data: TopicPage = await getJsonWithRetry<TopicPage>(url, { attempts: 3, delayMs: 700 }).catch((error) => {
      const detail = error instanceof Error ? error.message : "request failed";
      throw new Error(`The mirror node could not be read for topic ${topicId} (${detail}).`);
    });
    messages.push(...(data.messages ?? []));
    const next: string | null | undefined = data.links?.next;
    url = next ? (next.startsWith("/") ? `${MIRROR_BASE}${next}` : next) : undefined;
    if (messages.length > 1000) {
      break;
    }
  }

  return assembleTopicMessages(messages);
}

/** Find a recent successful HBAR transfer from debitAccount to creditAccount for the exact amount. */
export async function findOutgoingHbarTransfer(options: {
  debitAccount: string;
  creditAccount: string;
  amountTinybars: bigint;
  attempts?: number;
  delayMs?: number;
  maxAgeSeconds?: number;
  sinceSeconds?: number;
}): Promise<string | undefined> {
  return findIncomingHbarTransfer({
    creditAccount: options.creditAccount,
    debitAccount: options.debitAccount,
    amountTinybars: options.amountTinybars,
    attempts: options.attempts,
    delayMs: options.delayMs,
    maxAgeSeconds: options.maxAgeSeconds,
    sinceSeconds: options.sinceSeconds,
  });
}
