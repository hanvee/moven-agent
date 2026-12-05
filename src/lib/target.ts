import { x402Client, x402HTTPClient } from "@x402/core/client";
import type { PaymentRequired } from "@x402/core/types";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import type { AccountId, PrivateKey } from "@hiero-ledger/sdk";
import { HBAR_ASSET, MAX_TARGET_PAY_TINYBARS, NETWORK, tinybarsToHbarString } from "./constants";
import { hashscanTransactionUrl } from "./hashscan";
import {
  appendPaymentRecord,
  confirmOutgoingPayment,
  intentSinceSeconds,
  isNetworkOrTimeoutError,
  newPaymentIntentId,
  recordPaymentUpdate,
} from "./payments";
import { sleep } from "./retry";
import { hasMargin } from "./treasury";
import { warmUrl } from "./warmup";

const TARGET_REQUEST_TIMEOUT_MS = 12_000;
const TARGET_FIRST_ATTEMPTS = 2;
const TARGET_PAID_REQUEST_TIMEOUT_MS = 30_000;

export type PaymentStatus = "none" | "paid" | "unknown";

export type TargetProbeResult = {
  url: string;
  reached: boolean;
  charged: boolean;
  refused: boolean;
  refuseReason?: string;
  paymentStatus?: PaymentStatus;
  status?: number;
  latencyMs: number;
  askedTinybars?: string;
  askedHbar?: string;
  paidTinybars?: string;
  paidHbar?: string;
  paymentTxId?: string;
  paymentHashscan?: string;
  body?: unknown;
  error?: string;
};


function parsePayTo(paymentRequired: unknown): string | undefined {
  if (!paymentRequired || typeof paymentRequired !== "object") {
    return undefined;
  }
  const accepts = (paymentRequired as { accepts?: Array<Record<string, unknown>> }).accepts;
  const first = accepts?.[0];
  if (!first) {
    return undefined;
  }
  if (typeof first.payTo === "string" && first.payTo.trim()) {
    return first.payTo.trim();
  }
  const extra = first.extra;
  if (extra && typeof extra === "object" && typeof (extra as { payTo?: string }).payTo === "string") {
    const payTo = (extra as { payTo: string }).payTo.trim();
    return payTo || undefined;
  }
  return undefined;
}

function parseAskedAmount(paymentRequired: unknown): bigint | undefined {
  if (!paymentRequired || typeof paymentRequired !== "object") {
    return undefined;
  }
  const accepts = (paymentRequired as { accepts?: Array<{ amount?: string }> }).accepts;
  const amount = accepts?.[0]?.amount;
  if (!amount || !/^\d+$/.test(String(amount))) {
    return undefined;
  }
  return BigInt(amount);
}

export function assertHttpUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("The target url is not valid.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("The target url must start with http:// or https://.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("The target url must not include a username or password.");
  }
  return parsed.toString();
}

/**
 * The first, unpaid request to a target. A cold host can time out or answer 5xx once, so it is tried twice.
 * Nothing is paid here. Moven pays only after a valid 402 comes back.
 */
export async function firstTargetRequest(
  url: string,
  options: { attempts?: number; timeoutMs?: number; delayMs?: number; fetchFn?: typeof fetch } = {},
): Promise<Response> {
  const attempts = Math.max(1, options.attempts ?? TARGET_FIRST_ATTEMPTS);
  const fetchFn = options.fetchFn ?? fetch;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: "moven" }),
        signal: AbortSignal.timeout(options.timeoutMs ?? TARGET_REQUEST_TIMEOUT_MS),
      });
      if (response.status < 500 || attempt === attempts) {
        return response;
      }
      await response.body?.cancel().catch(() => undefined);
    } catch (error) {
      lastError = error;
      if (attempt === attempts) {
        throw error;
      }
    }
    await sleep((options.delayMs ?? 1_000) * attempt);
  }
  throw lastError instanceof Error ? lastError : new Error("The target endpoint could not be reached.");
}

export async function probeTarget(options: {
  url: string;
  operatorId: AccountId;
  operatorKey: PrivateKey;
  ourPriceTinybars: bigint;
}): Promise<TargetProbeResult> {
  const url = assertHttpUrl(options.url);
  const started = Date.now();
  const base: TargetProbeResult = { url, reached: false, charged: false, refused: false, latencyMs: 0 };

  const finish = (result: Partial<TargetProbeResult>): TargetProbeResult => ({
    ...base,
    ...result,
    latencyMs: Date.now() - started,
  });

  const signer = createClientHederaSigner(options.operatorId.toString(), options.operatorKey, {
    network: NETWORK,
  });
  const client = new x402Client()
    .register("hedera:*", new ExactHederaScheme(signer))
    .setSpendControls({
      allowedAssets: [
        {
          network: NETWORK,
          asset: HBAR_ASSET,
          maxAmountPerPayment: MAX_TARGET_PAY_TINYBARS,
        },
      ],
    });
  const httpClient = new x402HTTPClient(client);

  let response: Response;
  try {
    await warmUrl(url, { timeoutMs: 10_000 });
    response = await firstTargetRequest(url);
  } catch (error) {
    const message = error instanceof Error ? error.message : "The target endpoint could not be reached.";
    return finish({ reached: false, error: message });
  }

  if (response.status !== 402) {
    const body = await readBody(response);
    return finish({
      reached: true,
      charged: false,
      refused: true,
      refuseReason:
        response.status >= 500
          ? `The target returned HTTP ${response.status} before any payment, so Moven did not pay it.`
          : "The target did not require an x402 payment.",
      status: response.status,
      body,
    });
  }

  let paymentRequired: PaymentRequired;
  try {
    paymentRequired = httpClient.getPaymentRequiredResponse((name) => response.headers.get(name));
  } catch (error) {
    return finish({
      reached: true,
      charged: false,
      refused: true,
      refuseReason: "The target returned 402 without valid payment requirements.",
      status: 402,
      error: error instanceof Error ? error.message : undefined,
    });
  }

  const asked = parseAskedAmount(paymentRequired);
  if (asked === undefined) {
    return finish({
      reached: true,
      charged: false,
      refused: true,
      refuseReason: "The target did not advertise a payment amount.",
      status: 402,
    });
  }

  const askedFields = {
    askedTinybars: asked.toString(),
    askedHbar: tinybarsToHbarString(asked),
  };

  if (asked > BigInt(MAX_TARGET_PAY_TINYBARS)) {
    return finish({
      ...askedFields,
      reached: true,
      charged: true,
      refused: true,
      refuseReason: `The target asked for ${tinybarsToHbarString(asked)} HBAR, which is more than the 2 HBAR cap.`,
      status: 402,
    });
  }

  if (!hasMargin(options.ourPriceTinybars, asked)) {
    return finish({
      ...askedFields,
      reached: true,
      charged: true,
      refused: true,
      refuseReason: "Refused: the target price plus estimated fees leaves no margin.",
      status: 402,
    });
  }

  const payTo = parsePayTo(paymentRequired);
  const debitAccount = options.operatorId.toString();

  const intentId = newPaymentIntentId();
  const intentCreatedAt = new Date().toISOString();
  if (payTo) {
    await appendPaymentRecord({
      id: intentId,
      createdAt: intentCreatedAt,
      url,
      debitAccount,
      creditAccount: payTo,
      amountTinybars: asked.toString(),
      status: "pending",
    });
  }

  try {
    const paymentPayload = await httpClient.createPaymentPayload(paymentRequired);
    const paymentHeaders = httpClient.encodePaymentSignatureHeader(paymentPayload);
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...paymentHeaders },
      body: JSON.stringify({ source: "moven" }),
      signal: AbortSignal.timeout(TARGET_PAID_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (isNetworkOrTimeoutError(error)) {
      const found = payTo
        ? await confirmOutgoingPayment({
            debitAccount,
            creditAccount: payTo,
            amountTinybars: asked,
            sinceSeconds: intentSinceSeconds(intentCreatedAt),
          })
        : undefined;
      if (found) {
        if (payTo) {
          await recordPaymentUpdate(intentId, { status: "paid", transactionId: found });
        }
        return finish({
          ...askedFields,
          reached: true,
          charged: true,
          refused: false,
          paymentStatus: "paid",
          paidTinybars: asked.toString(),
          paidHbar: tinybarsToHbarString(asked),
          paymentTxId: found,
          paymentHashscan: hashscanTransactionUrl(found),
          error: "The paid HTTP request failed, but the transfer was confirmed on the mirror node.",
        });
      }
      if (payTo) {
        await recordPaymentUpdate(intentId, { status: "unknown" });
      }
      return finish({
        ...askedFields,
        reached: true,
        charged: true,
        refused: false,
        paymentStatus: "unknown",
        error:
          "Payment status is unknown because the request timed out or the network failed. Moven did not treat this as a failed payment, and will not send a second payment until the mirror node is checked.",
      });
    }
    const message = error instanceof Error ? error.message : "Failed to pay the target endpoint.";
    if (payTo) {
      await recordPaymentUpdate(intentId, { status: "failed" });
    }
    return finish({
      ...askedFields,
      reached: true,
      charged: true,
      refused: true,
      paymentStatus: "none",
      refuseReason: message,
      error: message,
    });
  }

  const body = await readBody(response);
  let paymentTxId: string | undefined;
  try {
    const settlement = httpClient.getPaymentSettleResponse((name) => response.headers.get(name));
    if (settlement && typeof settlement === "object" && "transaction" in settlement) {
      paymentTxId = String((settlement as { transaction?: string }).transaction ?? "") || undefined;
    }
  } catch {
    // Some endpoints may not return a settlement header.
  }

  if (payTo) {
    await recordPaymentUpdate(intentId, {
      status: paymentTxId || response.ok ? "paid" : "unknown",
      transactionId: paymentTxId,
    });
  }

  if (!response.ok) {
    return finish({
      ...askedFields,
      reached: true,
      charged: true,
      refused: true,
      paymentStatus: paymentTxId ? "paid" : "unknown",
      refuseReason: `The target returned HTTP ${response.status} after payment.`,
      status: response.status,
      paidTinybars: paymentTxId ? asked.toString() : undefined,
      paidHbar: paymentTxId ? tinybarsToHbarString(asked) : undefined,
      paymentTxId,
      paymentHashscan: paymentTxId ? hashscanTransactionUrl(paymentTxId) : undefined,
      body,
    });
  }

  return finish({
    ...askedFields,
    reached: true,
    charged: true,
    refused: false,
    paymentStatus: "paid",
    status: response.status,
    paidTinybars: asked.toString(),
    paidHbar: tinybarsToHbarString(asked),
    paymentTxId,
    paymentHashscan: paymentTxId ? hashscanTransactionUrl(paymentTxId) : undefined,
    body,
  });
}

async function readBody(response: Response): Promise<unknown> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    return undefined;
  }
  if (!text) {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}
