import express, { type RequestHandler } from "express";

// Vercel entry. One codebase serves two projects: MOVEN_ROLE=demo-target serves the demo agent,
// anything else serves Moven. Local runs use npm run dev and npm run demo-target instead.
const role = process.env.MOVEN_ROLE === "demo-target" ? "demo-target" : "moven";

const ready: Promise<RequestHandler> =
  role === "demo-target"
    ? import("./scripts/demo-target").then(async (m) => (await m.createDemoTargetApp()).app)
    : import("./server").then(async (m) => (await m.createMovenApp()).app);

let startError: string | undefined;
ready.catch((error: unknown) => {
  startError = error instanceof Error ? error.message : "Startup failed.";
  console.error(startError);
});

const app = express();
app.set("trust proxy", true);
app.use(async (req, res, next) => {
  try {
    const inner = await ready;
    inner(req, res, next);
  } catch {
    res.status(503).json({ ok: false, error: `${role} failed to start. ${startError ?? ""}`.trim() });
  }
});

export default app;
