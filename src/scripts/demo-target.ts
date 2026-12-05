import express from "express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import {
  DEMO_TARGET_PRICE_HBAR,
  DEMO_TARGET_PRICE_TINYBARS,
  HBAR_ASSET,
  NETWORK,
} from "../lib/constants";
import { loadDemoPayTo, loadDemoTargetPort, loadFacilitatorUrl } from "../lib/env";
import { assertFacilitatorSupportsHedera } from "../lib/facilitator";
import { isDirectRun, listenOrExplain } from "../lib/listen";
import { assertStartupEnvironment } from "../lib/preflight";

/** Build the demo target app without listening, so a host such as Vercel can serve it. */
export async function createDemoTargetApp() {
  await assertStartupEnvironment(process.env, { requireOperator: false });
  const facilitatorUrl = loadFacilitatorUrl();
  const payTo = loadDemoPayTo();
  if (!payTo) {
    throw new Error("Set PAYER_ID or DEMO_PAY_TO so the demo target has an account to receive payment.");
  }

  const port = loadDemoTargetPort();
  const feePayer = await assertFacilitatorSupportsHedera(facilitatorUrl);
  const facilitator = new HTTPFacilitatorClient({ url: facilitatorUrl });
  const resourceServer = new x402ResourceServer(facilitator).register(
    "hedera:*",
    new ExactHederaScheme(),
  );

  const app = express();
  app.set("trust proxy", true);
  app.use(express.json({ limit: "16kb" }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true, service: "moven-demo-target" });
  });

  app.use(
    paymentMiddleware(
      {
        "POST /resource": {
          accepts: {
            scheme: "exact",
            network: NETWORK,
            payTo,
            price: { amount: DEMO_TARGET_PRICE_TINYBARS, asset: HBAR_ASSET },
          },
          description: "Moven demo target",
          mimeType: "application/json",
        },
      },
      resourceServer,
    ),
  );

  app.post("/resource", (req, res) => {
    console.log(`Paid request received: ${DEMO_TARGET_PRICE_HBAR} HBAR from ${req.body?.source ?? "unknown"}`);
    res.json({
      ok: true,
      service: "moven-demo-target",
      paid: `${DEMO_TARGET_PRICE_HBAR} HBAR`,
      source: req.body?.source ?? null,
      time: new Date().toISOString(),
    });
  });

  return { app, port, payTo, facilitatorUrl, feePayer };
}

async function main() {
  const { app, port, payTo, facilitatorUrl, feePayer } = await createDemoTargetApp();
  await listenOrExplain(app, port, "DEMO_TARGET_PORT");
  console.log(`Demo target listening on http://localhost:${port}/resource`);
  console.log(`Charge: ${DEMO_TARGET_PRICE_HBAR} HBAR on ${NETWORK}`);
  console.log(`Pay to: ${payTo}`);
  console.log(`Facilitator: ${facilitatorUrl}`);
  if (feePayer) {
    console.log(`Facilitator fee payer: ${feePayer}`);
  }
}

if (isDirectRun(import.meta.url)) main().catch((error) => {
  const message = error instanceof Error ? error.message : "Failed to start the demo target.";
  console.error(message);
  process.exit(1);
});
