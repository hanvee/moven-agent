import { NETWORK } from "./constants";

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
export async function assertFacilitatorSupportsHedera(facilitatorUrl: string): Promise<string | undefined> {
  const url = `${facilitatorUrl.replace(/\/$/, "")}/supported`;
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`Facilitator ${facilitatorUrl} did not respond to /supported (HTTP ${response.status}).`);
  }

  const data = (await response.json()) as SupportedResponse;
  const kind = data.kinds?.find((item) => item.network === NETWORK);
  if (!kind) {
    throw new Error(`Facilitator ${facilitatorUrl} does not advertise ${NETWORK}.`);
  }

  return kind.extra?.feePayer ?? data.signers?.["hedera:*"]?.[0];
}
