import express from "express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { HBAR_ASSET, NETWORK, PROBE_PRICE_HBAR, PROBE_PRICE_TINYBARS } from "./lib/constants";
import { loadServerConfig } from "./lib/env";
import { assertFacilitatorSupportsHedera } from "./lib/facilitator";

async function main() {
  const config = loadServerConfig();
  const feePayer = await assertFacilitatorSupportsHedera(config.facilitatorUrl);

  const facilitator = new HTTPFacilitatorClient({ url: config.facilitatorUrl });
  const resourceServer = new x402ResourceServer(facilitator).register(
    "hedera:*",
    new ExactHederaScheme(),
  );

  const app = express();

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.use(
    paymentMiddleware(
      {
        "POST /probe": {
          accepts: {
            scheme: "exact",
            network: NETWORK,
            payTo: config.operatorId.toString(),
            price: { amount: PROBE_PRICE_TINYBARS, asset: HBAR_ASSET },
          },
          description: "Moven probe (starter stub)",
          mimeType: "application/json",
        },
      },
      resourceServer,
    ),
  );

  app.post("/probe", (_req, res) => {
    res.json({
      ok: true,
      message: "Payment received. Probe handler is a stub for now.",
      paid: `${PROBE_PRICE_HBAR} HBAR`,
      network: NETWORK,
    });
  });

  app.listen(config.port, () => {
    console.log(`Moven listening on http://localhost:${config.port}`);
    console.log(`Paid endpoint: POST /probe (${PROBE_PRICE_HBAR} HBAR on ${NETWORK})`);
    console.log(`Facilitator: ${config.facilitatorUrl}`);
    if (feePayer) {
      console.log(`Facilitator fee payer: ${feePayer}`);
    }
    console.log(`Pay to: ${config.operatorId.toString()}`);
  });
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Failed to start the server.";
  console.error(message);
  process.exit(1);
});
