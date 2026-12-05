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
): Promise<string | undefined> {
  const url = `${facilitatorUrl.replace(/\/$/, "")}/supported`;
  let data: SupportedResponse;
  try {
    data = await getJsonWithRetry<SupportedResponse>(url, {
      attempts: 3,
      delayMs: 800,
      timeoutMs: 10_000,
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
