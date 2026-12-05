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
import { warmHosts } from "../lib/warmup";

function hasFlag(name: string): boolean {
  return process.argv.includes(name);
}

function targetUrlFromArgs(): string | undefined {
  const flagIndex = process.argv.indexOf("--url");
  if (flagIndex >= 0 && process.argv[flagIndex + 1] && !process.argv[flagIndex + 1].startsWith("--")) {
    return process.argv[flagIndex + 1];
  }
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function printProbeSummary(data: unknown, settlementTx?: string): void {
  const rec = asRecord(data);
  if (!rec) {
    console.log("The probe response could not be read.");
    return;
  }
  const target = asRecord(rec.target);
  const payments = asRecord(rec.payments);
  const income = asRecord(payments?.income);
  const cost = asRecord(payments?.cost);
  const pnl = asRecord(rec.pnl);
  const hcs = asRecord(rec.hcs);
  const checks = Array.isArray(rec.checks) ? rec.checks : [];
  const fixes = Array.isArray(rec.fixes) ? rec.fixes : [];
  const provider =
    rec.provider === "rules"
      ? "rule-based"
      : rec.model
        ? `${rec.provider ?? "unknown"}, ${rec.model}`
        : String(rec.provider ?? "unknown");

  console.log("");
  console.log("Moven probe summary");
  console.log("-------------------");
  console.log(`Target: ${target?.url ?? "unknown"}`);
  console.log(`Result: ${rec.result ?? "unknown"}`);
  console.log(`Trust score: ${rec.trustScore ?? "n/a"} / 10  (${provider})`);
  console.log("");
  console.log("Checks");
  for (const item of checks) {
    const check = asRecord(item);
    if (!check) {
      continue;
    }
    const id = String(check.id ?? "");
    const label = id.length > 0 ? id[0].toUpperCase() + id.slice(1) : "Check";
    console.log(`  ${label.padEnd(14)} ${String(check.score ?? "").padStart(4)}  ${check.reason ?? ""}`);
  }
  console.log("");
  console.log("Fixes");
  if (fixes.length === 0) {
    console.log("  None listed.");
  }
  for (const fix of fixes) {
    console.log(`  - ${String(fix)}`);
  }
  console.log("");
  const incomeAmount = income?.amountHbar ?? pnl?.feeInHbar ?? "unknown";
  const incomeLink =
    typeof income?.hashscan === "string"
      ? income.hashscan
      : settlementTx
        ? hashscanTransactionUrl(settlementTx)
        : undefined;
  console.log(`Payment in: ${incomeAmount} HBAR`);
  if (incomeLink) {
    console.log(`  HashScan: ${incomeLink}`);
  }
  const payoutAmount = cost?.amountHbar ?? pnl?.payoutHbar;
  console.log(
    `Payout to agent: ${payoutAmount == null ? "not recorded" : `${payoutAmount} HBAR`}`,
  );
  if (typeof cost?.hashscan === "string") {
    console.log(`  HashScan: ${cost.hashscan}`);
  }
  const aiNote = typeof pnl?.aiCostNote === "string" && pnl.aiCostNote ? ` (${pnl.aiCostNote})` : "";
  console.log(
    `P&L: fee in ${pnl?.feeInHbar ?? incomeAmount} HBAR, payout ${pnl?.payoutHbar ?? payoutAmount ?? "n/a"} HBAR, AI cost ${pnl?.aiCostHbar ?? "0"} HBAR${aiNote}, kept ${pnl?.keptHbar ?? "n/a"} HBAR`,
  );
  console.log("");
  const certLink =
    (typeof hcs?.hashscanMessage === "string" && hcs.hashscanMessage) ||
    (typeof hcs?.hashscanTransaction === "string" && hcs.hashscanTransaction) ||
    undefined;
  console.log(`Certificate: ${certLink ?? "not available"}`);
  if (typeof hcs?.error === "string") {
    console.log(`  ${hcs.error}`);
  }
  if (hcs?.topicId && hcs?.sequence) {
    console.log(`  Topic ${hcs.topicId}, sequence ${hcs.sequence}`);
  }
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
    if (process.env.PROBE_WARMUP?.trim() !== "0") {
      console.log("Warming up Moven and the target (no payment)...");
      const warmed = await warmHosts([url, targetUrl]);
      for (const item of warmed) {
        console.log(`   ${item.ok ? `HTTP ${item.status}` : "no answer"} from ${new URL(item.url).host} in ${item.ms} ms`);
      }
    }
    console.log(`1. POST ${url} (no payment)`);

    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: jsonHeaders,
        body,
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error(
        `Could not reach Moven at ${url}. Start it with npm run dev, or check PROBE_URL and PORT.`,
      );
    }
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
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { ...jsonHeaders, ...paymentHeaders },
        body,
        signal: AbortSignal.timeout(180_000),
      });
    } catch {
      throw new Error(
        "The paid request did not finish. The payment may have gone through. Check the dashboard and HashScan before paying again.",
      );
    }
    console.log(`   Status: ${response.status}`);

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Expected HTTP 200 after payment, got ${response.status}. ${text}`);
    }

    const data: unknown = await response.json();
    console.log("4. Payment accepted.");

    let settlementTx = "";
    try {
      const settlement = httpClient.getPaymentSettleResponse((name) => response.headers.get(name));
      settlementTx =
        settlement && typeof settlement === "object" && "transaction" in settlement
          ? String((settlement as { transaction?: string }).transaction ?? "")
          : "";
    } catch {
      // Settlement header is optional if the JSON body already has the links.
    }

    if (hasFlag("--json")) {
      console.log(JSON.stringify(data, null, 2));
    } else {
      printProbeSummary(data, settlementTx);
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
