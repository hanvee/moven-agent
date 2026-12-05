export const NETWORK = "hedera:testnet";
export const HBAR_ASSET = "0.0.0";

/** 1 HBAR = 100,000,000 tinybars */
export const TINYBARS_PER_HBAR = 100_000_000n;

/** Normal probe price, in HBAR. */
export const PROBE_PRICE_HBAR = 10;

/** Price when the operator balance is below the reserve. */
export const LOW_BALANCE_PRICE_HBAR = 15;

/** Raise the probe price when the operator balance is below this, in HBAR. */
export const RESERVE_HBAR = 50;

/** Pause if the next probe would leave the operator below this, in HBAR. */
export const MIN_BALANCE_HBAR = 10;

/** Maximum Moven will pay a target endpoint, in HBAR. */
export const MAX_TARGET_PAY_HBAR = 2;

/** Conservative fee allowance used in margin and pause checks, in HBAR. */
export const EST_FEES_HBAR = 0.1;

/** Amount sent to a new payer account, in HBAR. */
export const PAYER_FUND_HBAR = 50;

/** Demo target charge, in HBAR. */
export const DEMO_TARGET_PRICE_HBAR = 1;

export const DEFAULT_FACILITATOR_URL = "https://api.testnet.blocky402.com";

export const DEFAULT_PORT = 3000;
export const DEFAULT_DEMO_TARGET_PORT = 3011;
export const DEFAULT_PROBE_URL = "http://localhost:3000/probe";
export const DEFAULT_DEMO_TARGET_URL = "http://localhost:3011/resource";
/** Local runtime data. On Vercel only /tmp is writable, and it does not persist. */
export const DATA_DIR = process.env.VERCEL ? "/tmp/moven-data" : "data";
export const TOPIC_FILE = `${DATA_DIR}/topic.json`;
export const LEDGER_FILE = `${DATA_DIR}/ledger.json`;
export const PAYMENTS_FILE = `${DATA_DIR}/payments.jsonl`;
export const PENDING_CERTS_FILE = `${DATA_DIR}/pending-certificates.jsonl`;

export function hbarToTinybars(hbar: number): bigint {
  return BigInt(Math.round(hbar * Number(TINYBARS_PER_HBAR)));
}

export function tinybarsToHbarString(tinybars: bigint): string {
  const negative = tinybars < 0n;
  const value = negative ? -tinybars : tinybars;
  const whole = value / TINYBARS_PER_HBAR;
  const fraction = value % TINYBARS_PER_HBAR;
  const fractionText = fraction.toString().padStart(8, "0").replace(/0+$/, "");
  const rendered = fractionText.length > 0 ? `${whole}.${fractionText}` : `${whole}`;
  return negative ? `-${rendered}` : rendered;
}

export const PROBE_PRICE_TINYBARS = hbarToTinybars(PROBE_PRICE_HBAR).toString();
export const LOW_BALANCE_PRICE_TINYBARS = hbarToTinybars(LOW_BALANCE_PRICE_HBAR).toString();
export const MAX_TARGET_PAY_TINYBARS = hbarToTinybars(MAX_TARGET_PAY_HBAR).toString();
export const DEMO_TARGET_PRICE_TINYBARS = hbarToTinybars(DEMO_TARGET_PRICE_HBAR).toString();

/** Parse an HBAR amount like "10" or "1.5". Returns undefined if the value is not a number. */
export function parseHbarString(value: unknown): bigint | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return BigInt(Math.round(value * Number(TINYBARS_PER_HBAR)));
  }
  if (typeof value !== "string") {
    return undefined;
  }
  const raw = value.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(raw)) {
    return undefined;
  }
  const negative = raw.startsWith("-");
  const [wholeText, fractionText = ""] = (negative ? raw.slice(1) : raw).split(".");
  const tinybars = BigInt(wholeText) * TINYBARS_PER_HBAR + BigInt((fractionText + "00000000").slice(0, 8));
  return negative ? -tinybars : tinybars;
}
