import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { decodePaymentResponseHeader, decodePaymentSignatureHeader } from "@x402/core/http";
import { paymentMiddlewareFromHTTPServer, x402HTTPResourceServer, x402ResourceServer } from "@x402/express";
import type { RoutesConfig } from "@x402/core/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { HBAR_ASSET, NETWORK, PROBE_PRICE_TINYBARS, tinybarsToHbarString } from "./lib/constants";
import { loadAiConfig, loadAiCostHbar, loadServerConfig, loadTopicId } from "./lib/env";
import { createFacilitatorClient, resolveFeePayer } from "./lib/facilitator";
import { hashscanTransactionUrl } from "./lib/hashscan";
import { findIncomingHbarTransfer } from "./lib/mirror";
import { certificateFailed, submitCertificateSafe } from "./lib/hcs";
import { createTestnetClient } from "./lib/hedera";
import { recordProbe } from "./lib/ledger";
import { reportProviderOrder, writeProbeReport } from "./lib/report";
import { assertHttpUrl, probeTarget, type TargetProbeResult } from "./lib/target";
import { getTreasuryState } from "./lib/treasury";
import { buildDashboardState } from "./lib/dashboard";
import { withLastGood } from "./lib/last-good";
import { assertStartupEnvironment } from "./lib/preflight";
import { isDirectRun, listenOrExplain } from "./lib/listen";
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

/** Build the Moven app without listening, so a host such as Vercel can serve it. */
export async function createMovenApp() {
  await assertStartupEnvironment();
  const config = loadServerConfig();
  const topicId = await loadTopicId();
  const ai = loadAiConfig();
  const aiCostHbar = loadAiCostHbar();
  const feePayer = await resolveFeePayer(config.facilitatorUrl);
  const hederaClient = createTestnetClient(config.operatorId, config.operatorKey);

  const facilitator = createFacilitatorClient(config.facilitatorUrl);
  const resourceServer = new x402ResourceServer(facilitator).register(
    "hedera:*",
    new ExactHederaScheme(),
  );

  const app = express();
  app.set("trust proxy", true);
  app.use(express.json({ limit: "32kb" }));

  app.get("/health", async (_req, res) => {
    try {
      const treasury = await getTreasuryState(hederaClient, config.operatorId);
      res.json({
        ok: true,
        paused: treasury.paused,
        priceHbar: treasury.priceHbar,
        balanceHbar: treasury.balanceHbar,
      });
    } catch {
      res.status(503).json({ ok: false, error: "The balance could not be read right now." });
    }
  });

  const publicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public");

  // Serve the last good dashboard data if the mirror node or balance read is slow or down.
  const loadDashboard = withLastGood(async () => {
    const treasury = await getTreasuryState(hederaClient, config.operatorId);
    return buildDashboardState({
      operatorId: config.operatorId.toString(),
      topicId,
      treasury,
    });
  });
  void loadDashboard().catch(() => undefined);

  app.get("/api/state", async (_req, res) => {
    try {
      const { value, stale, staleReason } = await loadDashboard();
      res.set("Cache-Control", "no-store");
      res.json(stale ? { ...value, stale: true, staleReason } : value);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The dashboard could not be loaded.";
      res.status(502).json({ error: message });
    }
  });

  // Pretty report URL. The page itself is static; this just serves it so /report/21 works locally.
  app.get("/report/:seq", (req, res, next) => {
    if (!/^\d+$/.test(req.params.seq)) {
      next();
      return;
    }
    res.sendFile(join(publicDir, "report.html"));
  });

  app.use(express.static(publicDir));

  app.use(async (req, res, next) => {
    if (req.method !== "POST" || req.path !== "/probe") {
      next();
      return;
    }
    try {
      assertHttpUrl(String(req.body?.url ?? ""));
    } catch (error) {
      // Reject a bad url before any payment is taken.
      res.status(400).json({ error: error instanceof Error ? error.message : "The target url is not valid." });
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
      let ourPriceTinybars = payment.amountTinybars;
      if (ourPriceTinybars === undefined) {
        try {
          ourPriceTinybars = BigInt((await getTreasuryState(hederaClient, config.operatorId)).priceTinybars);
        } catch {
          ourPriceTinybars = BigInt(PROBE_PRICE_TINYBARS);
        }
      }
      if (!payment.transactionId) {
        payment.transactionId = await findIncomingHbarTransfer({
          creditAccount: config.operatorId.toString(),
          amountTinybars: ourPriceTinybars,
        });
      }

      // The caller has already paid, so a probe error must still end in a report and certificate.
      let target: TargetProbeResult;
      try {
        target = await probeTarget({
          url: targetUrl,
          operatorId: config.operatorId,
          operatorKey: config.operatorKey,
          ourPriceTinybars,
        });
      } catch (error) {
        console.warn(`Probe failed: ${error instanceof Error ? error.message : "unknown error"}`);
        target = {
          url: targetUrl,
          reached: false,
          charged: false,
          refused: false,
          latencyMs: 0,
          error: "The probe could not finish.",
        };
      }
      const report = await writeProbeReport(target, ai);
      const payoutTinybars = target.paidTinybars ? BigInt(target.paidTinybars) : null;
      let ledger: Awaited<ReturnType<typeof recordProbe>> | undefined;
      try {
        ledger = await recordProbe(ourPriceTinybars, payoutTinybars ?? 0n);
      } catch (error) {
        console.warn(`Ledger file not updated: ${error instanceof Error ? error.message : "unknown error"}`);
      }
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
        running: ledger
          ? {
              incomeHbar: ledger.incomeHbar,
              costsHbar: ledger.costsHbar,
              profitHbar: ledger.profitHbar,
              probes: ledger.probes,
            }
          : undefined,
      };

      const hcs = await submitCertificateSafe(hederaClient, topicId, certificate);
      if (certificateFailed(hcs)) {
        console.warn(`Certificate not posted: ${hcs.error}`);
      }
      let after: Awaited<ReturnType<typeof getTreasuryState>> | undefined;
      try {
        after = await getTreasuryState(hederaClient, config.operatorId);
      } catch {
        // The balance is a nice-to-have in the response.
      }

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
        treasury: after
          ? {
              balanceHbar: after.balanceHbar,
              priceHbar: after.priceHbar,
              paused: after.paused,
            }
          : undefined,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The probe failed.";
      res.status(400).json({ error: message });
    }
  });

  return { app, config, topicId, ai, feePayer };
}

async function main() {
  const { app, config, topicId, ai, feePayer } = await createMovenApp();
  await listenOrExplain(app, config.port, "PORT");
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
}

if (isDirectRun(import.meta.url)) main().catch((error) => {
  const message = error instanceof Error ? error.message : "Failed to start the server.";
  console.error(message);
  process.exit(1);
});
