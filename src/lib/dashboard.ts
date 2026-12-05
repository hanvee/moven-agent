import {
  LOW_BALANCE_PRICE_HBAR,
  PROBE_PRICE_HBAR,
  RESERVE_HBAR,
  TINYBARS_PER_HBAR,
  parseHbarString,
} from "./constants";
import { hashscanAccountUrl, hashscanTopicUrl, hashscanTransactionByTimestampUrl, hashscanTransactionUrl } from "./hashscan";
import { listTopicMessages, type MirrorTopicMessage } from "./mirror";
import { QUALITY_CHECK_IDS } from "./report";
import type { TreasuryState } from "./treasury";

export type DashboardCheck = {
  id: string;
  score: number;
  reason: string;
  latencyMs: number | null;
};

export type DashboardCertificate = {
  seq: number;
  time: string;
  consensusTimestamp: string;
  targetUrl: string;
  verdict: "pass" | "fail";
  incomplete: boolean;
  income: number | null;
  cost: number | null;
  feeIn: number | null;
  payout: number | null;
  aiCost: number | null;
  kept: number | null;
  trustScore: number | null;
  summary: string | null;
  checks: DashboardCheck[] | null;
  fixes: string[] | null;
  paymentInUrl: string | null;
  payoutUrl: string | null;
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
    feeIn: number;
    payouts: number;
    aiCost: number;
    kept: number;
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


function optionalHbar(value: unknown): number | null {
  const amount = parseHbarString(value);
  return amount === undefined ? null : hbarNumber(amount);
}

function optionalScore(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isFinite(n)) {
    return null;
  }
  return Math.round(Math.min(10, Math.max(0, n)) * 10) / 10;
}

function optionalText(value: unknown, max = 800): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const text = value.trim();
  if (!text) {
    return null;
  }
  return text.length > max ? text.slice(0, max) : text;
}

function hashscanLink(value: unknown): string | null {
  return typeof value === "string" && value.startsWith("https://hashscan.io/") ? value : null;
}

function paymentLink(side: unknown): string | null {
  const record = asRecord(side);
  if (!record) {
    return null;
  }
  const direct = hashscanLink(record.hashscan);
  if (direct) {
    return direct;
  }
  if (typeof record.transactionId === "string" && record.transactionId.trim()) {
    return hashscanTransactionUrl(record.transactionId.trim());
  }
  return null;
}

function latencyFromReason(reason: string): number | null {
  const match = reason.match(/(\d+)\s*ms\b/i);
  if (!match) {
    return null;
  }
  const ms = Number(match[1]);
  return Number.isFinite(ms) ? ms : null;
}

function toChecks(value: unknown): DashboardCheck[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const byId = new Map<string, DashboardCheck>();
  for (const item of value) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const id = typeof record.id === "string" ? record.id.trim() : "";
    const score = optionalScore(record.score);
    const reason = optionalText(record.reason, 400) ?? "";
    if (!id || score === null) {
      continue;
    }
    byId.set(id, {
      id,
      score,
      reason,
      latencyMs: id === "speed" ? latencyFromReason(reason) : null,
    });
  }
  const ordered = QUALITY_CHECK_IDS.map((id) => byId.get(id)).filter((check): check is DashboardCheck => Boolean(check));
  const extras = [...byId.values()].filter((check) => !QUALITY_CHECK_IDS.includes(check.id as (typeof QUALITY_CHECK_IDS)[number]));
  const checks = [...ordered, ...extras];
  return checks.length > 0 ? checks : null;
}

function toFixes(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const fixes = value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 12);
  return fixes.length > 0 ? fixes : null;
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
  const pnl = asRecord(record.pnl);
  const income = paymentHbar(payments?.income);
  const cost = paymentHbar(payments?.cost);
  const feeIn = optionalHbar(pnl?.feeInHbar) ?? income;
  const payout = optionalHbar(pnl?.payoutHbar) ?? cost;
  const aiCost = optionalHbar(pnl?.aiCostHbar);
  const keptFromPnl = optionalHbar(pnl?.keptHbar);
  const kept =
    keptFromPnl ??
    (feeIn !== null && payout !== null ? Math.round((feeIn - payout - (aiCost ?? 0)) * 1e8) / 1e8 : null);
  const incomplete = feeIn === null || payout === null;
  const trustScore = incomplete ? null : optionalScore(record.trustScore);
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
    cost: payout === null ? null : payout + (aiCost ?? 0),
    feeIn,
    payout,
    aiCost,
    kept,
    trustScore,
    summary: optionalText(record.summary) ?? optionalText(record.report),
    checks: toChecks(record.checks),
    fixes: toFixes(record.fixes),
    paymentInUrl: paymentLink(payments?.income),
    payoutUrl: paymentLink(payments?.cost),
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

  let feeInTinybars = 0n;
  let payoutTinybars = 0n;
  let aiCostTinybars = 0n;
  let keptTinybars = 0n;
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
    feeInTinybars += parseHbarString(row.feeIn) ?? 0n;
    payoutTinybars += parseHbarString(row.payout) ?? 0n;
    aiCostTinybars += parseHbarString(row.aiCost ?? 0) ?? 0n;
    keptTinybars += parseHbarString(row.kept) ?? 0n;
  }

  const feeIn = hbarNumber(feeInTinybars);
  const payouts = hbarNumber(payoutTinybars);
  const aiCost = hbarNumber(aiCostTinybars);
  const kept = hbarNumber(keptTinybars);
  const income = feeIn;
  const costs = hbarNumber(payoutTinybars + aiCostTinybars);
  const net = hbarNumber(feeInTinybars - payoutTinybars - aiCostTinybars);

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
      net,
      feeIn,
      payouts,
      aiCost,
      kept,
      probes: pass + fail,
      pass,
      fail,
      incomplete,
    },
    certificates,
  };
}
