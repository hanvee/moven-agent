import { x402Client, x402HTTPClient } from "@x402/core/client";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import {
  DEFAULT_DEMO_TARGET_URL,
  HBAR_ASSET,
  LOW_BALANCE_PRICE_TINYBARS,
  NETWORK,
  tinybarsToHbarString,
} from "../lib/constants";
import { loadOperator, loadPayer, loadProbeUrl, loadTargetUrl } from "../lib/env";
import { createTestnetClient, getHbarBalance } from "../lib/hedera";
import { hashscanTransactionUrl } from "../lib/hashscan";

function targetUrlFromArgs(): string | undefined {
  const flagIndex = process.argv.indexOf("--url");
  if (flagIndex >= 0 && process.argv[flagIndex + 1]) {
    return process.argv[flagIndex + 1];
  }
  return undefined;
}

function askedAmount(paymentRequired: unknown): bigint | undefined {
  if (!paymentRequired || typeof paymentRequired !== "object") {
    return undefined;
  }
  const accepts = (paymentRequired as { accepts?: Array<{ amount?: string }> }).accepts;
  const amount = accepts?.[0]?.amount;
  if (!amount) {
    return undefined;
  }
  return BigInt(amount);
}

async function main() {
  const { operatorId, operatorKey } = loadOperator();
  const { payerId, payerKey } = loadPayer();
  const url = loadProbeUrl();
  const targetUrl = targetUrlFromArgs() ?? loadTargetUrl() ?? DEFAULT_DEMO_TARGET_URL;

  if (payerId.toString() === operatorId.toString()) {
    throw new Error(
      "The payer must be a different account than the operator. The x402 facilitator rejects self-payments because the amount paid to the operator would net to zero. Run `npm run create-payer` first.",
    );
  }

  const body = JSON.stringify({ url: targetUrl });
  const jsonHeaders = { "Content-Type": "application/json" };
  const hederaClient = createTestnetClient(operatorId, operatorKey);

  try {
    const payerBefore = await getHbarBalance(hederaClient, payerId);
    const operatorBefore = await getHbarBalance(hederaClient, operatorId);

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
            maxAmountPerPayment: LOW_BALANCE_PRICE_TINYBARS,
          },
        ],
      });

    const httpClient = new x402HTTPClient(client);

    console.log(`Paying from: ${payerId.toString()}`);
    console.log(`Pay to (Moven): ${operatorId.toString()}`);
    console.log(`Target: ${targetUrl}`);
    console.log(`Payer balance: ${payerBefore.toString()}`);
    console.log(`Operator balance: ${operatorBefore.toString()}`);
    console.log(`1. POST ${url} (no payment)`);

    let response = await fetch(url, { method: "POST", headers: jsonHeaders, body });
    console.log(`   Status: ${response.status}`);

    if (response.status === 503) {
      const paused = await response.text();
      throw new Error(`Moven is paused: ${paused}`);
    }

    if (response.status !== 402) {
      const text = await response.text();
      throw new Error(`Expected HTTP 402 on the first call, got ${response.status}. ${text}`);
    }

    const paymentRequired = httpClient.getPaymentRequiredResponse((name) =>
      response.headers.get(name),
    );
    const amount = askedAmount(paymentRequired);
    const askedHbar = amount !== undefined ? tinybarsToHbarString(amount) : "unknown";
    console.log(`2. Server asked for payment. Signing ${askedHbar} HBAR...`);

    const paymentPayload = await httpClient.createPaymentPayload(paymentRequired);
    const paymentHeaders = httpClient.encodePaymentSignatureHeader(paymentPayload);

    console.log("3. Retrying with payment...");
    response = await fetch(url, {
      method: "POST",
      headers: { ...jsonHeaders, ...paymentHeaders },
      body,
    });
    console.log(`   Status: ${response.status}`);

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Expected HTTP 200 after payment, got ${response.status}. ${text}`);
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
        console.log(`Income transaction: ${transactionId}`);
        console.log(`HashScan: ${hashscanTransactionUrl(transactionId)}`);
      }
    } catch {
      // Settlement header is optional if the JSON body already has the links.
    }

    // Mirror node can lag a few seconds after settlement.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const payerAfter = await getHbarBalance(hederaClient, payerId);
    const operatorAfter = await getHbarBalance(hederaClient, operatorId);
    console.log(`Payer balance after: ${payerAfter.toString()}`);
    console.log(`Operator balance after: ${operatorAfter.toString()}`);
  } finally {
    hederaClient.close();
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Probe payment failed.";
  console.error(message);
  process.exit(1);
});
