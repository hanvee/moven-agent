import { HTTPFacilitatorClient, type FacilitatorClient } from "@x402/core/server";
import type { SupportedResponse as X402SupportedResponse } from "@x402/core/types";
import { NETWORK } from "./constants";
import { getJsonWithRetry } from "./retry";

type SupportedKind = {
  network?: string;
  extra?: { feePayer?: string };
};

type SupportedResponse = {
  kinds?: SupportedKind[];
  signers?: Record<string, string[]>;
};

/**
 * Confirm the facilitator advertises Hedera testnet before serving paid routes.
 * Returns the fee-payer account the facilitator will sponsor, when present.
 */
export async function assertFacilitatorSupportsHedera(
  facilitatorUrl: string,
  fetchFn?: typeof fetch,
  options: { attempts?: number; timeoutMs?: number } = {},
): Promise<string | undefined> {
  const url = `${facilitatorUrl.replace(/\/$/, "")}/supported`;
  let data: SupportedResponse;
  try {
    data = await getJsonWithRetry<SupportedResponse>(url, {
      attempts: options.attempts ?? 3,
      delayMs: 800,
      timeoutMs: options.timeoutMs ?? 10_000,
      fetchFn,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "no response";
    throw new Error(`Facilitator ${facilitatorUrl} did not respond to /supported (${detail}).`);
  }

  const kind = data.kinds?.find((item) => item.network === NETWORK);
  if (!kind) {
    throw new Error(`Facilitator ${facilitatorUrl} does not advertise ${NETWORK}.`);
  }

  return kind.extra?.feePayer ?? data.signers?.["hedera:*"]?.[0];
}

/** What the Blocky402 testnet facilitator advertises for Hedera. Used only if /supported is slow or down. */
export const DEFAULT_HEDERA_FEE_PAYER = "0.0.7162784";
export const FALLBACK_SUPPORTED: X402SupportedResponse = {
  kinds: [
    {
      x402Version: 2,
      scheme: "exact",
      network: NETWORK,
      extra: { feePayer: DEFAULT_HEDERA_FEE_PAYER },
    },
  ],
  extensions: [],
  signers: { "hedera:*": [DEFAULT_HEDERA_FEE_PAYER] },
};

const SUPPORTED_TIMEOUT_MS = 6_000;
const ACTION_TIMEOUT_MS = 30_000;

/**
 * Wraps a facilitator so a slow /supported call never blocks a request for 90 seconds.
 * It waits a few seconds, then uses the last good answer or the known Hedera defaults.
 * verify and settle pass straight through.
 */
export class ResilientFacilitatorClient implements FacilitatorClient {
  private lastGood: X402SupportedResponse | undefined;
  private warned = false;

  constructor(
    private readonly inner: FacilitatorClient,
    private readonly options: { timeoutMs?: number; fallback?: X402SupportedResponse } = {},
  ) {}

  verify: FacilitatorClient["verify"] = (payload, requirements) => this.inner.verify(payload, requirements);
  settle: FacilitatorClient["settle"] = (payload, requirements) => this.inner.settle(payload, requirements);

  async getSupported(): Promise<X402SupportedResponse> {
    const timeoutMs = this.options.timeoutMs ?? SUPPORTED_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const fresh = await Promise.race([
        this.inner.getSupported(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("timed out")), timeoutMs);
        }),
      ]);
      this.lastGood = fresh;
      return fresh;
    } catch (error) {
      if (!this.warned) {
        this.warned = true;
        const detail = error instanceof Error ? error.message : "no response";
        console.warn(`Facilitator /supported was not available (${detail}). Using ${this.lastGood ? "the last good answer" : "the Hedera defaults"}.`);
      }
      return this.lastGood ?? this.options.fallback ?? FALLBACK_SUPPORTED;
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }
}

export function createFacilitatorClient(url: string): FacilitatorClient {
  return new ResilientFacilitatorClient(new HTTPFacilitatorClient({ url, timeoutMs: ACTION_TIMEOUT_MS }));
}

/**
 * The fee payer to show at startup. Locally a dead facilitator stops startup with a clear message.
 * On Vercel a cold start must not wait on it, so it uses one short attempt and the known default.
 */
export async function resolveFeePayer(facilitatorUrl: string): Promise<string | undefined> {
  if (!process.env.VERCEL) {
    return assertFacilitatorSupportsHedera(facilitatorUrl);
  }
  try {
    return await assertFacilitatorSupportsHedera(facilitatorUrl, undefined, { attempts: 1, timeoutMs: 4_000 });
  } catch (error) {
    console.warn(error instanceof Error ? error.message : "Facilitator check skipped.");
    return DEFAULT_HEDERA_FEE_PAYER;
  }
}
