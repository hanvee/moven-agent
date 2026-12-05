import { readFile } from "node:fs/promises";

export type Issue = { level: "fail" | "warn"; message: string };

type Env = Record<string, string | undefined>;

const ACCOUNT_ID = /^0\.0\.\d+$/;
const KNOWN_PROVIDERS = ["groq", "gemini", "rules", "none"];
// Variables where a leftover shell value can silently override .env.
const SHELL_OVERRIDE_KEYS = ["OPERATOR_ID", "OPERATOR_KEY", "PAYER_ID", "PAYER_KEY", "HCS_TOPIC_ID"];

export function parseEnvFile(text: string): Array<{ key: string; value: string }> {
  const rows: Array<{ key: string; value: string }> = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) {
      continue;
    }
    const index = trimmed.indexOf("=");
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim().replace(/^["']|["']$/g, "");
    rows.push({ key, value });
  }
  return rows;
}

function clean(value: string | undefined): string {
  return value?.trim() ?? "";
}

/** Problems in the .env file itself. Values are never included in messages. */
export function envFileIssues(text: string, env: Env = process.env): Issue[] {
  const issues: Issue[] = [];
  const rows = parseEnvFile(text);
  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(row.key, (counts.get(row.key) ?? 0) + 1);
  }
  for (const [key, count] of counts) {
    if (count > 1) {
      issues.push({
        level: "warn",
        message: `${key} appears ${count} times in .env. Only the first one is used. Remove the extra lines.`,
      });
    }
  }
  for (const key of SHELL_OVERRIDE_KEYS) {
    const fromFile = rows.find((row) => row.key === key)?.value;
    const fromShell = env[key];
    if (fromFile && fromShell !== undefined && fromShell !== fromFile) {
      issues.push({
        level: "warn",
        message: `${key} is set in your shell and overrides .env. Run the command with env -u ${key} or unset it.`,
      });
    }
  }
  return issues;
}

/** Problems with the values Moven will actually use. Values are never included in messages. */
export type EnvironmentOptions = {
  /** The demo target only receives payment, so it needs no operator account. Default true. */
  requireOperator?: boolean;
  /** The demo target writes no reports, so it skips the AI key warnings. Default true. */
  checkAi?: boolean;
};

export function environmentIssues(env: Env = process.env, options: EnvironmentOptions = {}): Issue[] {
  const issues: Issue[] = [];
  const fail = (message: string) => issues.push({ level: "fail", message });
  const warn = (message: string) => issues.push({ level: "warn", message });

  const requireOperator = options.requireOperator ?? true;
  const operatorId = clean(env.OPERATOR_ID);
  if (!operatorId) {
    if (requireOperator) {
      fail("OPERATOR_ID is missing. Copy .env.example to .env and fill it in.");
    }
  } else if (!ACCOUNT_ID.test(operatorId)) {
    fail("OPERATOR_ID must look like 0.0.12345.");
  }
  if (!clean(env.OPERATOR_KEY) && requireOperator) {
    fail("OPERATOR_KEY is missing.");
  }

  const payerId = clean(env.PAYER_ID);
  const payerKey = clean(env.PAYER_KEY);
  if (Boolean(payerId) !== Boolean(payerKey)) {
    fail("Set both PAYER_ID and PAYER_KEY, or neither (run `npm run create-payer`).");
  } else if (payerId && !ACCOUNT_ID.test(payerId)) {
    fail("PAYER_ID must look like 0.0.12345.");
  }
  if (payerId && payerId === operatorId) {
    warn("PAYER_ID is the same account as OPERATOR_ID. Moven would pay itself.");
  }

  const topic = clean(env.HCS_TOPIC_ID);
  if (topic && !ACCOUNT_ID.test(topic)) {
    fail("HCS_TOPIC_ID must look like 0.0.12345.");
  }

  for (const name of ["PORT", "DEMO_TARGET_PORT"]) {
    const raw = clean(env[name]);
    if (raw) {
      const port = Number(raw);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        fail(`${name} must be a whole number from 1 to 65535.`);
      }
    }
  }

  const cost = clean(env.AI_COST_HBAR);
  if (cost && (!Number.isFinite(Number(cost)) || Number(cost) < 0)) {
    fail("AI_COST_HBAR must be a number that is 0 or greater.");
  }

  const facilitator = clean(env.FACILITATOR_URL);
  if (facilitator) {
    try {
      new URL(facilitator);
    } catch {
      fail("FACILITATOR_URL is not a valid URL.");
    }
  }

  if (options.checkAi === false) {
    return issues;
  }
  const provider = clean(env.AI_PROVIDER).toLowerCase();
  if (provider && !KNOWN_PROVIDERS.includes(provider)) {
    warn(`AI_PROVIDER is not recognised. Use groq, gemini, or rules. The default order is used instead.`);
  }
  const hasGroq = Boolean(clean(env.GROQ_API_KEY));
  const hasGemini = Boolean(clean(env.GEMINI_API_KEY));
  if (provider === "groq" && !hasGroq) {
    warn("AI_PROVIDER is groq but GROQ_API_KEY is not set.");
  }
  if (provider === "gemini" && !hasGemini) {
    warn("AI_PROVIDER is gemini but GEMINI_API_KEY is not set.");
  }
  if (!hasGroq && !hasGemini && provider !== "rules" && provider !== "none") {
    warn("No GROQ_API_KEY or GEMINI_API_KEY is set. Reports will be rule-based.");
  }

  return issues;
}

async function readEnvFileText(): Promise<string> {
  try {
    return await readFile(".env", "utf8");
  } catch {
    return "";
  }
}

/** Check the environment at startup. Prints warnings and throws one clear error for failures. */
export async function assertStartupEnvironment(
  env: Env = process.env,
  options: EnvironmentOptions = {},
): Promise<void> {
  const issues = [...envFileIssues(await readEnvFileText(), env), ...environmentIssues(env, options)];
  for (const issue of issues.filter((item) => item.level === "warn")) {
    console.warn(`Warning: ${issue.message}`);
  }
  const failures = issues.filter((item) => item.level === "fail");
  if (failures.length > 0) {
    throw new Error(`Fix these in .env (or the host's environment variables) before starting:\n${failures.map((item) => `- ${item.message}`).join("\n")}`);
  }
}
