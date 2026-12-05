import { MIN_BALANCE_HBAR, RESERVE_HBAR, parseHbarString, tinybarsToHbarString } from "./constants";
import { hashscanAccountUrl, hashscanTopicUrl } from "./hashscan";
import { listTopicMessages, type MirrorTopicMessage } from "./mirror";
import type { TreasuryState } from "./treasury";

const WIB = "Asia/Jakarta";

export type DashboardProbe = {
  sequence: number;
  time: string;
  timeWib: string;
  target?: string;
  result?: "pass" | "fail";
  incomeHbar?: string;
  costHbar?: string;
  hashscan: string;
  complete: boolean;
  note?: string;
};

export type DashboardData = {
  operatorId: string;
  operatorHashscan: string;
  topicId: string;
  topicHashscan: string;
  treasury: {
    balanceHbar: string;
    priceHbar: number;
    reserveHbar: number;
    minBalanceHbar: number;
    paused: boolean;
    reason?: string;
  };
  totals: {
    incomeHbar: string;
    costsHbar: string;
    profitHbar: string;
    probes: number;
    passed: number;
    failed: number;
    messages: number;
    incomplete: number;
  };
  probes: DashboardProbe[];
  updatedAt: string;
  timezone: "WIB (UTC+7)";
};

function consensusToDate(timestamp: string): Date {
  const seconds = Number(timestamp.split(".")[0]);
  if (!Number.isFinite(seconds)) {
    return new Date();
  }
  return new Date(seconds * 1000);
}

function formatWib(date: Date): string {
  const formatted = new Intl.DateTimeFormat("en-GB", {
    timeZone: WIB,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
  return `${formatted} WIB`;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function paymentAmount(side: unknown): string | undefined {
  const record = asRecord(side);
  if (!record) {
    return undefined;
  }
  const amount = parseHbarString(record.amountHbar);
  return amount === undefined ? undefined : tinybarsToHbarString(amount);
}

function paymentHasTransaction(side: unknown): boolean {
  const record = asRecord(side);
  return Boolean(record?.transactionId && String(record.transactionId).trim());
}

function decodeMessage(raw: string): unknown {
  const text = Buffer.from(raw, "base64").toString("utf8").trim();
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function toProbe(message: MirrorTopicMessage, topicId: string): DashboardProbe {
  const hashscan = hashscanTopicUrl(topicId, message.sequence_number);
  const time = consensusToDate(message.consensus_timestamp);
  const base = {
    sequence: message.sequence_number,
    time: time.toISOString(),
    timeWib: formatWib(time),
    hashscan,
  };

  const decoded = decodeMessage(message.message);
  const record = asRecord(decoded);
  if (!record) {
    return { ...base, complete: false, note: "This message is not valid JSON." };
  }

  if (record.type !== "moven-probe-certificate") {
    return { ...base, complete: false, note: "This message is not a Moven probe certificate." };
  }

  const result = record.result === "pass" || record.result === "fail" ? record.result : undefined;
  const target = typeof record.target === "string" && record.target.trim() ? record.target.trim() : undefined;
  const payments = asRecord(record.payments);
  const incomeHbar = paymentAmount(payments?.income);
  const costHbar = paymentAmount(payments?.cost);
  const complete = Boolean(result && target && incomeHbar && paymentHasTransaction(payments?.income));

  let note: string | undefined;
  if (!result || !target) {
    note = "This early test message is missing fields from the current certificate schema.";
  } else if (!paymentHasTransaction(payments?.income)) {
    note = "Income transaction was not attached to this certificate.";
  }

  return { ...base, target, result, incomeHbar, costHbar, complete, note };
}

export async function buildDashboardData(options: {
  operatorId: string;
  topicId: string;
  treasury: TreasuryState;
}): Promise<DashboardData> {
  const messages = await listTopicMessages(options.topicId);
  const probes = messages.map((message) => toProbe(message, options.topicId)).sort((a, b) => b.sequence - a.sequence);

  let income = 0n;
  let costs = 0n;
  let passed = 0;
  let failed = 0;
  let counted = 0;
  let incomplete = 0;

  for (const probe of probes) {
    if (!probe.result) {
      incomplete += 1;
      continue;
    }
    counted += 1;
    if (!probe.complete) {
      incomplete += 1;
    }
    if (probe.result === "pass") {
      passed += 1;
    } else {
      failed += 1;
    }
    income += parseHbarString(probe.incomeHbar) ?? 0n;
    costs += parseHbarString(probe.costHbar) ?? 0n;
  }

  return {
    operatorId: options.operatorId,
    operatorHashscan: hashscanAccountUrl(options.operatorId),
    topicId: options.topicId,
    topicHashscan: hashscanTopicUrl(options.topicId),
    treasury: {
      balanceHbar: options.treasury.balanceHbar,
      priceHbar: options.treasury.priceHbar,
      reserveHbar: RESERVE_HBAR,
      minBalanceHbar: MIN_BALANCE_HBAR,
      paused: options.treasury.paused,
      reason: options.treasury.reason,
    },
    totals: {
      incomeHbar: tinybarsToHbarString(income),
      costsHbar: tinybarsToHbarString(costs),
      profitHbar: tinybarsToHbarString(income - costs),
      probes: counted,
      passed,
      failed,
      messages: messages.length,
      incomplete,
    },
    probes,
    updatedAt: new Date().toISOString(),
    timezone: "WIB (UTC+7)",
  };
}
