import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { decodePaymentResponseHeader, decodePaymentSignatureHeader } from "@x402/core/http";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { paymentMiddlewareFromHTTPServer, x402HTTPResourceServer, x402ResourceServer } from "@x402/express";
import type { RoutesConfig } from "@x402/core/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { HBAR_ASSET, NETWORK, tinybarsToHbarString } from "./lib/constants";
import { loadAiConfig, loadAiCostHbar, loadServerConfig, loadTopicId } from "./lib/env";
import { assertFacilitatorSupportsHedera } from "./lib/facilitator";
import { hashscanTransactionUrl } from "./lib/hashscan";
import { findIncomingHbarTransfer } from "./lib/mirror";
import { submitCertificate } from "./lib/hcs";
import { createTestnetClient } from "./lib/hedera";
import { recordProbe } from "./lib/ledger";
import { reportProviderOrder, writeProbeReport } from "./lib/report";
import { assertHttpUrl, probeTarget } from "./lib/target";
import { getTreasuryState } from "./lib/treasury";
import { buildDashboardState } from "./lib/dashboard";
import { buildProbePnl } from "./lib/pnl";

type MovenRequest = express.Request & { movenIncomeTx?: string; movenIncomeAmount?: string };

function incomingPayment(req: MovenRequest): { amountTinybars?: bigint; transactionId?: string } {
  const signature = req.header("PAYMENT-SIGNATURE") ?? req.header("Payment-Signature");
  const responseHeader = req.header("PAYMENT-RESPONSE") ?? req.header("Payment-Response");
  let amountTinybars: bigint | undefined;
  let transactionId = req.movenIncomeTx;
  if (req.movenIncomeAmount) {
    amountTinybars = BigInt(req.movenIncomeAmount);
  }

  if (signature) {
    try {
      const payload = decodePaymentSignatureHeader(signature);
      const amount = payload.accepted?.amount;
      if (amount) {
        amountTinybars = BigInt(amount);
      }
    } catch {
      // The handler can still run with a later treasury read as a fallback.
    }
  }

  if (responseHeader) {
    try {
      const settled = decodePaymentResponseHeader(responseHeader);
      if (settled && typeof settled === "object" && "transaction" in settled) {
        transactionId = String((settled as { transaction?: string }).transaction ?? "") || undefined;
      }
    } catch {
      // Settlement links are optional if the body already includes them.
    }
  }

  return { amountTinybars, transactionId };
}

async function main() {
  const config = loadServerConfig();
  const topicId = await loadTopicId();
  const ai = loadAiConfig();
  const aiCostHbar = loadAiCostHbar();
  const feePayer = await assertFacilitatorSupportsHedera(config.facilitatorUrl);
  const hederaClient = createTestnetClient(config.operatorId, config.operatorKey);

  const facilitator = new HTTPFacilitatorClient({ url: config.facilitatorUrl });
  const resourceServer = new x402ResourceServer(facilitator).register(
    "hedera:*",
    new ExactHederaScheme(),
  );

  const app = express();
  app.use(express.json({ limit: "32kb" }));

  app.get("/health", async (_req, res) => {
    const treasury = await getTreasuryState(hederaClient, config.operatorId);
    res.json({
      ok: true,
      paused: treasury.paused,
      priceHbar: treasury.priceHbar,
      balanceHbar: treasury.balanceHbar,
    });
  });

  const publicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public");

  app.get("/api/state", async (_req, res) => {
    try {
      const treasury = await getTreasuryState(hederaClient, config.operatorId);
      const data = await buildDashboardState({
        operatorId: config.operatorId.toString(),
        topicId,
        treasury,
      });
      res.set("Cache-Control", "no-store");
      res.json(data);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The dashboard could not be loaded.";
      res.status(502).json({ error: message });
    }
  });

  app.use(express.static(publicDir));

  app.use(async (req, res, next) => {
    if (req.method !== "POST" || req.path !== "/probe") {
      next();
      return;
    }
    const treasury = await getTreasuryState(hederaClient, config.operatorId);
    if (treasury.paused) {
      res.status(503).json({
        error: "paused",
        reason: treasury.reason,
        balanceHbar: treasury.balanceHbar,
        priceHbar: treasury.priceHbar,
      });
      return;
    }
    next();
  });

  const routes: RoutesConfig = {
    "POST /probe": {
      accepts: {
        scheme: "exact",
        network: NETWORK,
        payTo: config.operatorId.toString(),
        extra: { paymentFlow: "upfront" },
        price: async () => {
          const treasury = await getTreasuryState(hederaClient, config.operatorId);
          return { amount: treasury.priceTinybars, asset: HBAR_ASSET };
        },
      },
      description: "Moven probe of a team's x402 endpoint",
      mimeType: "application/json",
    },
  };
  const httpServer = new x402HTTPResourceServer(resourceServer, routes);
  const processHTTPRequest = httpServer.processHTTPRequest.bind(httpServer);
  httpServer.processHTTPRequest = (async (context, paywallConfig) => {
    const result = await processHTTPRequest(context, paywallConfig);
    if (result.type === "payment-verified") {
      const req = (context.adapter as { req?: MovenRequest }).req;
      if (req) {
        const transaction = result.beforeHandlerSettlement?.result?.transaction;
        const amount = result.paymentPayload?.accepted?.amount ?? result.paymentRequirements?.amount;
        if (transaction) {
          req.movenIncomeTx = transaction;
        }
        if (amount) {
          req.movenIncomeAmount = amount;
        }
      }
    }
    return result;
  }) as typeof httpServer.processHTTPRequest;

  app.use(paymentMiddlewareFromHTTPServer(httpServer));

  app.post("/probe", async (req, res) => {
    try {
      const targetUrl = assertHttpUrl(String(req.body?.url ?? ""));
      const payment = incomingPayment(req);
      const treasury = await getTreasuryState(hederaClient, config.operatorId);
      const ourPriceTinybars = payment.amountTinybars ?? BigInt(treasury.priceTinybars);
      if (!payment.transactionId) {
        payment.transactionId = await findIncomingHbarTransfer({
          creditAccount: config.operatorId.toString(),
          amountTinybars: ourPriceTinybars,
        });
      }

      const target = await probeTarget({
        url: targetUrl,
        operatorId: config.operatorId,
        operatorKey: config.operatorKey,
        ourPriceTinybars,
      });
      const report = await writeProbeReport(target, ai);
      const payoutTinybars = target.paidTinybars ? BigInt(target.paidTinybars) : null;
      const ledger = await recordProbe(ourPriceTinybars, payoutTinybars ?? 0n);
      const pnl = buildProbePnl({
        feeInTinybars: ourPriceTinybars,
        payoutTinybars,
        aiCostHbar,
      });

      const certificate = {
        type: "moven-probe-certificate",
        network: NETWORK,
        time: new Date().toISOString(),
        target: targetUrl,
        result: report.result,
        report: report.summary,
        summary: report.summary,
        provider: report.provider,
        model: report.model,
        trustScore: report.trustScore,
        checks: report.checks,
        fixes: report.fixes,
        payments: {
          income: {
            amountHbar: tinybarsToHbarString(ourPriceTinybars),
            transactionId: payment.transactionId,
            hashscan: payment.transactionId ? hashscanTransactionUrl(payment.transactionId) : undefined,
          },
          cost: target.paidTinybars
            ? {
                amountHbar: target.paidHbar,
                transactionId: target.paymentTxId,
                hashscan: target.paymentHashscan,
              }
            : null,
          payoutStatus: target.paymentStatus ?? (target.paidTinybars ? "paid" : "none"),
        },
        pnl,
        running: {
          incomeHbar: ledger.incomeHbar,
          costsHbar: ledger.costsHbar,
          profitHbar: ledger.profitHbar,
          probes: ledger.probes,
        },
      };

      const hcs = await submitCertificate(hederaClient, topicId, certificate);
      const after = await getTreasuryState(hederaClient, config.operatorId);

      res.json({
        ok: report.result === "pass",
        result: report.result,
        report: report.summary,
        summary: report.summary,
        provider: report.provider,
        model: report.model,
        trustScore: report.trustScore,
        checks: report.checks,
        fixes: report.fixes,
        target,
        payments: certificate.payments,
        pnl,
        running: certificate.running,
        hcs,
        treasury: {
          balanceHbar: after.balanceHbar,
          priceHbar: after.priceHbar,
          paused: after.paused,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The probe failed.";
      res.status(400).json({ error: message });
    }
  });

  app.listen(config.port, () => {
    console.log(`Moven listening on http://localhost:${config.port}`);
    console.log(`Dashboard: http://localhost:${config.port}/`);
    console.log(`Paid endpoint: POST /probe on ${NETWORK}`);
    console.log(`Facilitator: ${config.facilitatorUrl}`);
    if (feePayer) {
      console.log(`Facilitator fee payer: ${feePayer}`);
    }
    console.log(`Pay to: ${config.operatorId.toString()}`);
    console.log(`HCS topic: ${topicId}`);
    const order = reportProviderOrder(ai);
    console.log(`Reports: ${order.length > 0 ? `${order.join(", then ")}, then rules` : "rules"}`);
  });
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Failed to start the server.";
  console.error(message);
  process.exit(1);
});
