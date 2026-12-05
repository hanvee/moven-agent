import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { PAYMENTS_FILE } from "./constants";
import { findOutgoingHbarTransfer } from "./mirror";

export type PaymentIntentStatus = "pending" | "paid" | "unknown" | "failed";

export type PaymentIntent = {
  id: string;
  createdAt: string;
  updatedAt?: string;
  url: string;
  debitAccount: string;
  creditAccount: string;
  amountTinybars: string;
  status: PaymentIntentStatus;
  transactionId?: string;
};

export type FindOutgoingTransfer = (options: {
  debitAccount: string;
  creditAccount: string;
  amountTinybars: bigint;
  attempts?: number;
  delayMs?: number;
  maxAgeSeconds?: number;
  sinceSeconds?: number;
}) => Promise<string | undefined>;

export function isNetworkOrTimeoutError(error: unknown): boolean {
  if (!error) {
    return false;
  }
  if (typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "AbortError") {
    return true;
  }
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : String(error);
  if (name === "AbortError" || name === "TimeoutError") {
    return true;
  }
  return /timeout|timed out|network|ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|aborted|socket hang up|undici/i.test(
    message,
  );
}

export function newPaymentIntentId(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export async function appendPaymentRecord(record: PaymentIntent): Promise<void> {
  await mkdir(dirname(PAYMENTS_FILE), { recursive: true });
  await appendFile(PAYMENTS_FILE, `${JSON.stringify(record)}\n`);
}

export async function readPaymentIntents(fileText?: string): Promise<PaymentIntent[]> {
  let raw = fileText;
  if (raw === undefined) {
    try {
      raw = await readFile(PAYMENTS_FILE, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw error;
    }
  }

  const byId = new Map<string, PaymentIntent>();
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    try {
      const row = JSON.parse(trimmed) as PaymentIntent;
      if (!row.id) {
        continue;
      }
      const previous = byId.get(row.id);
      byId.set(row.id, previous ? { ...previous, ...row } : row);
    } catch {
      // Skip a broken line rather than failing the probe.
    }
  }
  return [...byId.values()];
}

export async function recordPaymentUpdate(
  id: string,
  patch: Partial<Omit<PaymentIntent, "id">>,
): Promise<void> {
  await appendPaymentRecord({
    id,
    createdAt: patch.createdAt ?? new Date().toISOString(),
    url: patch.url ?? "",
    debitAccount: patch.debitAccount ?? "",
    creditAccount: patch.creditAccount ?? "",
    amountTinybars: patch.amountTinybars ?? "",
    status: patch.status ?? "pending",
    transactionId: patch.transactionId,
    updatedAt: new Date().toISOString(),
  });
}

export function intentSinceSeconds(createdAt: string, skewSeconds = 5): number {
  const created = Date.parse(createdAt);
  const seconds = Number.isFinite(created) ? created / 1000 : Date.now() / 1000;
  return seconds - skewSeconds;
}

export async function confirmOutgoingPayment(options: {
  debitAccount: string;
  creditAccount: string;
  amountTinybars: bigint;
  findTransfer?: FindOutgoingTransfer;
  attempts?: number;
  delayMs?: number;
  maxAgeSeconds?: number;
  sinceSeconds?: number;
}): Promise<string | undefined> {
  const find = options.findTransfer ?? findOutgoingHbarTransfer;
  return find({
    debitAccount: options.debitAccount,
    creditAccount: options.creditAccount,
    amountTinybars: options.amountTinybars,
    attempts: options.attempts ?? 8,
    delayMs: options.delayMs ?? 500,
    maxAgeSeconds: options.maxAgeSeconds ?? 180,
    sinceSeconds: options.sinceSeconds,
  });
}

/**
 * Look up a transfer for one payment intent before retrying it.
 * A previous paid probe to the same agent does not count.
 */
export async function findExistingOutgoingPayment(options: {
  debitAccount: string;
  creditAccount: string;
  amountTinybars: bigint;
  intentId: string;
  findTransfer?: FindOutgoingTransfer;
  intents?: PaymentIntent[];
}): Promise<string | undefined> {
  const intents = options.intents ?? (await readPaymentIntents());
  const intent = intents.find((row) => row.id === options.intentId);
  if (!intent) {
    return undefined;
  }
  if (intent.status === "paid" && intent.transactionId) {
    return intent.transactionId;
  }
  if (
    intent.debitAccount !== options.debitAccount ||
    intent.creditAccount !== options.creditAccount ||
    intent.amountTinybars !== options.amountTinybars.toString()
  ) {
    return undefined;
  }

  const sinceSeconds = intentSinceSeconds(intent.createdAt);
  return confirmOutgoingPayment({
    debitAccount: options.debitAccount,
    creditAccount: options.creditAccount,
    amountTinybars: options.amountTinybars,
    findTransfer: options.findTransfer,
    attempts: 2,
    delayMs: 200,
    maxAgeSeconds: Math.max(30, Date.now() / 1000 - sinceSeconds + 5),
    sinceSeconds,
  });
}
