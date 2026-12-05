import {
  LOW_BALANCE_PRICE_HBAR,
  PROBE_PRICE_HBAR,
  RESERVE_HBAR,
  TINYBARS_PER_HBAR,
  parseHbarString,
} from "./constants";
import { hashscanAccountUrl, hashscanTopicUrl, hashscanTransactionByTimestampUrl } from "./hashscan";
import { listTopicMessages, type MirrorTopicMessage } from "./mirror";
import type { TreasuryState } from "./treasury";

export type DashboardCertificate = {
  seq: number;
  time: string;
  consensusTimestamp: string;
  targetUrl: string;
  verdict: "pass" | "fail";
  incomplete: boolean;
  income: number | null;
  cost: number | null;
  hashscanUrl: string;
};

export type DashboardState = {
  generatedAt: string;
  network: "testnet";
  operator: { account: string; hashscanUrl: string };
  topic: { id: string; hashscanUrl: string };
  status: "active" | "paused";
  pausedReason: string | null;
  balance: number;
  reserve: number;
  price: { current: number; base: number; underReserve: number };
  totals: {
    income: number;
    costs: number;
    net: number;
    probes: number;
    pass: number;
    fail: number;
    incomplete: number;
  };
  certificates: DashboardCertificate[];
};

function hbarNumber(tinybars: bigint): number {
  return Number(tinybars) / Number(TINYBARS_PER_HBAR);
}

function consensusToDate(timestamp: string): Date {
  const [secondsText, fractionText = ""] = timestamp.split(".");
  const seconds = Number(secondsText);
  if (!Number.isFinite(seconds)) {
    return new Date();
  }
  const millis = Number((fractionText + "000").slice(0, 3));
  return new Date(seconds * 1000 + (Number.isFinite(millis) ? millis : 0));
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function paymentHbar(side: unknown): number | null {
  const record = asRecord(side);
  if (!record) {
    return null;
  }
  const amount = parseHbarString(record.amountHbar);
  return amount === undefined ? null : hbarNumber(amount);
}

function decodeMessage(raw: string): unknown {
  const text = Buffer.from(raw, "base64").toString("utf8").trim();
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function toCertificate(message: MirrorTopicMessage): DashboardCertificate | undefined {
  const decoded = decodeMessage(message.message);
  const record = asRecord(decoded);
  if (!record || record.type !== "moven-probe-certificate") {
    return undefined;
  }

  const verdict = record.result === "pass" || record.result === "fail" ? record.result : undefined;
  if (!verdict) {
    return undefined;
  }

  const targetUrl = typeof record.target === "string" ? record.target.trim() : "";
  const payments = asRecord(record.payments);
  const income = paymentHbar(payments?.income);
  const cost = paymentHbar(payments?.cost);
  const incomplete = income === null || cost === null;
  const consensusTimestamp = message.consensus_timestamp ?? "";
  const hashscanUrl = consensusTimestamp
    ? hashscanTransactionByTimestampUrl(consensusTimestamp)
    : "";

  return {
    seq: message.sequence_number,
    time: consensusToDate(consensusTimestamp).toISOString(),
    consensusTimestamp,
    targetUrl,
    verdict,
    incomplete,
    income,
    cost,
    hashscanUrl,
  };
}

export async function buildDashboardState(options: {
  operatorId: string;
  topicId: string;
  treasury: TreasuryState;
}): Promise<DashboardState> {
  const messages = await listTopicMessages(options.topicId);
  const certificates = messages
    .map((message) => toCertificate(message))
    .filter((row): row is DashboardCertificate => row !== undefined)
    .sort((a, b) => b.seq - a.seq);

  let incomeTinybars = 0n;
  let costsTinybars = 0n;
  let pass = 0;
  let fail = 0;
  let incomplete = 0;

  for (const row of certificates) {
    if (row.incomplete) {
      incomplete += 1;
      continue;
    }
    if (row.verdict === "pass") {
      pass += 1;
    } else {
      fail += 1;
    }
    incomeTinybars += parseHbarString(String(row.income)) ?? 0n;
    costsTinybars += parseHbarString(String(row.cost)) ?? 0n;
  }

  const income = hbarNumber(incomeTinybars);
  const costs = hbarNumber(costsTinybars);

  return {
    generatedAt: new Date().toISOString(),
    network: "testnet",
    operator: {
      account: options.operatorId,
      hashscanUrl: hashscanAccountUrl(options.operatorId),
    },
    topic: {
      id: options.topicId,
      hashscanUrl: hashscanTopicUrl(options.topicId),
    },
    status: options.treasury.paused ? "paused" : "active",
    pausedReason: options.treasury.reason ?? null,
    balance: hbarNumber(options.treasury.balanceTinybars),
    reserve: RESERVE_HBAR,
    price: {
      current: options.treasury.priceHbar,
      base: PROBE_PRICE_HBAR,
      underReserve: LOW_BALANCE_PRICE_HBAR,
    },
    totals: {
      income,
      costs,
      net: hbarNumber(incomeTinybars - costsTinybars),
      probes: pass + fail,
      pass,
      fail,
      incomplete,
    },
    certificates,
  };
}
