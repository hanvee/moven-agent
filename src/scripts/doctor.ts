import { config } from "dotenv";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import {
  DEFAULT_DEMO_TARGET_PORT,
  DEFAULT_FACILITATOR_URL,
  DEFAULT_PORT,
  MIN_BALANCE_HBAR,
  PROBE_PRICE_HBAR,
  TOPIC_FILE,
  tinybarsToHbarString,
} from "../lib/constants";
import { loadAiConfig } from "../lib/env";
import { assertFacilitatorSupportsHedera } from "../lib/facilitator";
import { MIRROR_BASE } from "../lib/mirror";
import { environmentIssues, envFileIssues } from "../lib/preflight";
import { getJsonWithRetry } from "../lib/retry";
import { DEFAULT_GROQ_MODEL, groqModelCandidates, writeProbeReport, type AiConfig } from "../lib/report";
import type { TargetProbeResult } from "../lib/target";

config({ quiet: true });

type Level = "PASS" | "WARN" | "FAIL";
const counts: Record<Level, number> = { PASS: 0, WARN: 0, FAIL: 0 };

function line(level: Level, text: string): void {
  counts[level] += 1;
  console.log(`${level}  ${text}`);
}

function value(name: string): string {
  return process.env[name]?.trim() ?? "";
}

function hbarFromTinybars(tinybars: number): number {
  return Number(tinybars) / 100_000_000;
}

async function checkEnvironment(): Promise<void> {
  let fileText = "";
  try {
    fileText = await readFile(".env", "utf8");
  } catch {
    line("FAIL", "Environment: no .env file. Copy .env.example to .env and fill it in.");
  }
  const issues = [...envFileIssues(fileText), ...environmentIssues()];
  if (issues.length === 0) {
    line("PASS", "Environment: required variables are set and look valid.");
    return;
  }
  for (const issue of issues) {
    line(issue.level === "fail" ? "FAIL" : "WARN", `Environment: ${issue.message}`);
  }
}

async function checkMirror(): Promise<void> {
  try {
    await getJsonWithRetry(`${MIRROR_BASE}/api/v1/blocks?limit=1`, { attempts: 2, delayMs: 500, timeoutMs: 8000 });
    line("PASS", "Mirror node: reachable.");
  } catch (error) {
    line("FAIL", `Mirror node: ${error instanceof Error ? error.message : "not reachable"}.`);
  }
}

async function accountBalance(accountId: string): Promise<number | undefined> {
  try {
    const data = await getJsonWithRetry<{ balances?: Array<{ balance?: number }> }>(
      `${MIRROR_BASE}/api/v1/balances?account.id=${encodeURIComponent(accountId)}`,
      { attempts: 2, delayMs: 500, timeoutMs: 8000 },
    );
    const tinybars = data.balances?.[0]?.balance;
    return typeof tinybars === "number" ? hbarFromTinybars(tinybars) : undefined;
  } catch {
    return undefined;
  }
}

async function checkBalances(): Promise<void> {
  const operator = value("OPERATOR_ID");
  const payer = value("PAYER_ID") || operator;
  const rows: Array<{ label: string; id: string; failBelow: number }> = [];
  if (operator) {
    rows.push({ label: "Operator", id: operator, failBelow: MIN_BALANCE_HBAR });
  }
  if (payer && payer !== operator) {
    rows.push({ label: "Payer", id: payer, failBelow: PROBE_PRICE_HBAR + 1 });
  }
  if (rows.length === 0) {
    line("FAIL", "Balances: no account to check.");
    return;
  }
  for (const row of rows) {
    const hbar = await accountBalance(row.id);
    if (hbar === undefined) {
      line("FAIL", `${row.label} balance (${row.id}): could not be read.`);
    } else if (hbar < row.failBelow) {
      line("FAIL", `${row.label} balance (${row.id}): ${hbar} HBAR. Too low to run a probe. Run npm run top-up.`);
    } else if (hbar < 25) {
      line("WARN", `${row.label} balance (${row.id}): ${hbar} HBAR. Under 25 HBAR. Consider npm run top-up.`);
    } else {
      line("PASS", `${row.label} balance (${row.id}): ${hbar} HBAR.`);
    }
  }
}

async function checkFacilitator(): Promise<void> {
  const url = value("FACILITATOR_URL") || DEFAULT_FACILITATOR_URL;
  try {
    const feePayer = await assertFacilitatorSupportsHedera(url);
    line("PASS", `Facilitator: ${url} supports Hedera testnet${feePayer ? ` (fee payer ${feePayer})` : ""}.`);
  } catch (error) {
    line("FAIL", `Facilitator: ${error instanceof Error ? error.message : "not reachable"}`);
  }
}

async function topicId(): Promise<string | undefined> {
  const fromEnv = value("HCS_TOPIC_ID");
  if (fromEnv) {
    return fromEnv;
  }
  try {
    const raw = JSON.parse(await readFile(TOPIC_FILE, "utf8")) as { topicId?: string };
    return raw.topicId;
  } catch {
    return undefined;
  }
}

async function checkTopic(): Promise<void> {
  const id = await topicId();
  if (!id) {
    line("FAIL", "HCS topic: no HCS_TOPIC_ID and no data/topic.json. Run npm run create-topic.");
    return;
  }
  try {
    const data = await getJsonWithRetry<{ messages?: unknown[] }>(
      `${MIRROR_BASE}/api/v1/topics/${encodeURIComponent(id)}/messages?limit=1&order=desc`,
      { attempts: 2, delayMs: 500, timeoutMs: 8000 },
    );
    line("PASS", `HCS topic ${id}: readable${(data.messages?.length ?? 0) > 0 ? ", has certificates" : ", empty"}.`);
  } catch (error) {
    line("FAIL", `HCS topic ${id}: ${error instanceof Error ? error.message : "not readable"}.`);
  }
}

const SAMPLE_TARGET: TargetProbeResult = {
  url: "http://127.0.0.1:3013/resource",
  reached: true,
  charged: true,
  refused: false,
  paymentStatus: "paid",
  status: 200,
  latencyMs: 900,
  askedTinybars: "100000000",
  askedHbar: "1",
  paidTinybars: "100000000",
  paidHbar: "1",
  body: { ok: true, service: "moven-demo-target" },
};

async function tryProvider(name: "groq" | "gemini", ai: AiConfig): Promise<boolean> {
  const only: AiConfig = {
    ...ai,
    provider: name,
    groqApiKey: name === "groq" ? ai.groqApiKey : undefined,
    geminiApiKey: name === "gemini" ? ai.geminiApiKey : undefined,
  };
  const notes: string[] = [];
  const realWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    notes.push(args.map(String).join(" "));
  };
  const started = Date.now();
  try {
    const report = await writeProbeReport(SAMPLE_TARGET, only, { deadlineMs: 30_000 });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (report.provider === name) {
      const note = notes.length > 0 ? ` after fallback (${notes[0]})` : "";
      line("PASS", `AI ${name}: valid report from ${report.model} in ${seconds}s, score ${report.trustScore}${note}.`);
      return true;
    }
    line("WARN", `AI ${name}: no valid report (${notes.slice(-1)[0] ?? "unknown reason"}).`);
    return false;
  } finally {
    console.warn = realWarn;
  }
}

async function checkGroqModels(ai: AiConfig): Promise<void> {
  try {
    const response = await fetch("https://api.groq.com/openai/v1/models", {
      headers: { Authorization: `Bearer ${ai.groqApiKey}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      line("WARN", `Groq models list: HTTP ${response.status}.`);
      return;
    }
    const data = (await response.json()) as { data?: Array<{ id: string }> };
    const ids = new Set((data.data ?? []).map((model) => model.id));
    if (ids.has(ai.groqModel)) {
      line("PASS", `Groq model ${ai.groqModel} is available.`);
    } else {
      const usable = groqModelCandidates(ai.groqModel).find((model) => ids.has(model));
      line(
        "WARN",
        `Groq model ${ai.groqModel} is not offered any more. Moven will use ${usable ?? "another model"}. Set GROQ_MODEL=${DEFAULT_GROQ_MODEL} in .env.`,
      );
    }
  } catch (error) {
    line("WARN", `Groq models list: ${error instanceof Error ? error.message : "not reachable"}.`);
  }
}

async function checkAi(): Promise<void> {
  const ai = loadAiConfig();
  if (!ai.groqApiKey && !ai.geminiApiKey) {
    line("WARN", "AI: no GROQ_API_KEY or GEMINI_API_KEY. Reports will be rule-based.");
    return;
  }
  let working = 0;
  if (ai.groqApiKey) {
    await checkGroqModels(ai);
    if (await tryProvider("groq", ai)) {
      working += 1;
    }
  } else {
    line("WARN", "AI groq: GROQ_API_KEY is not set.");
  }
  if (ai.geminiApiKey) {
    if (await tryProvider("gemini", ai)) {
      working += 1;
    }
  } else {
    line("WARN", "AI gemini: GEMINI_API_KEY is not set.");
  }
  if (working === 0) {
    line("FAIL", "AI: no provider answered. A probe now would show a rule-based report.");
  } else if (working === 1) {
    line("PASS", "AI: at least one provider works, so reports will be AI-written.");
  }
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, () => server.close(() => resolve(true)));
  });
}

async function checkPorts(): Promise<void> {
  const ports: Array<[string, number]> = [
    ["PORT", Number(value("PORT")) || DEFAULT_PORT],
    ["DEMO_TARGET_PORT", Number(value("DEMO_TARGET_PORT")) || DEFAULT_DEMO_TARGET_PORT],
  ];
  for (const [name, port] of ports) {
    if (await portFree(port)) {
      line("PASS", `Port ${port} (${name}) is free.`);
    } else {
      line("WARN", `Port ${port} (${name}) is in use. Fine if Moven is already running there. Otherwise set ${name} to a free port.`);
    }
  }
}

async function main() {
  console.log("Moven doctor. No HBAR is spent.");
  await checkEnvironment();
  await checkMirror();
  await checkBalances();
  await checkFacilitator();
  await checkTopic();
  await checkAi();
  await checkPorts();
  console.log("");
  console.log(`Result: ${counts.PASS} passed, ${counts.WARN} warnings, ${counts.FAIL} failed.`);
  if (counts.FAIL > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "The doctor could not finish.");
  process.exit(1);
});
