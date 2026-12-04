import { x402Client, x402HTTPClient } from "@x402/core/client";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { HBAR_ASSET, NETWORK, PROBE_PRICE_HBAR, PROBE_PRICE_TINYBARS } from "../lib/constants";
import { loadPayer, loadProbeUrl } from "../lib/env";

function hashscanTransactionUrl(transactionId: string): string {
  const path = transactionId.replace("@", "-").replace(/\.(\d+)$/, "-$1");
  return `https://hashscan.io/testnet/transaction/${path}`;
}

async function main() {
  const { payerId, payerKey } = loadPayer();
  const url = loadProbeUrl();

  const signer = createClientHederaSigner(payerId.toString(), payerKey, {
    network: NETWORK,
  });

  const client = new x402Client()
    .register("hedera:*", new ExactHederaScheme(signer))
    .setSpendControls({
      allowedAssets: [
        {
          network: NETWORK,
          asset: HBAR_ASSET,
          maxAmountPerPayment: PROBE_PRICE_TINYBARS,
        },
      ],
    });

  const httpClient = new x402HTTPClient(client);

  console.log(`Paying from: ${payerId.toString()}`);
  console.log(`1. POST ${url} (no payment)`);

  let response = await fetch(url, { method: "POST" });
  console.log(`   Status: ${response.status}`);

  if (response.status !== 402) {
    const body = await response.text();
    throw new Error(`Expected HTTP 402 on the first call, got ${response.status}. ${body}`);
  }

  const paymentRequired = httpClient.getPaymentRequiredResponse((name) =>
    response.headers.get(name),
  );
  console.log(`2. Server asked for payment. Signing ${PROBE_PRICE_HBAR} HBAR...`);

  const paymentPayload = await httpClient.createPaymentPayload(paymentRequired);
  const paymentHeaders = httpClient.encodePaymentSignatureHeader(paymentPayload);

  console.log("3. Retrying with payment...");
  response = await fetch(url, {
    method: "POST",
    headers: paymentHeaders,
  });
  console.log(`   Status: ${response.status}`);

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Expected HTTP 200 after payment, got ${response.status}. ${body}`);
  }

  const data: unknown = await response.json();
  console.log("4. Payment accepted.");
  console.log("Response:", JSON.stringify(data, null, 2));

  try {
    const settlement = httpClient.getPaymentSettleResponse((name) => response.headers.get(name));
    const transactionId =
      settlement && typeof settlement === "object" && "transaction" in settlement
        ? String((settlement as { transaction?: string }).transaction ?? "")
        : "";
    if (transactionId) {
      console.log(`Transaction: ${transactionId}`);
      console.log(`HashScan: ${hashscanTransactionUrl(transactionId)}`);
    }
  } catch {
    // Settlement header is optional for the starter client.
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Probe payment failed.";
  console.error(message);
  process.exit(1);
});
