import { config } from "dotenv";
import { AccountId, type PrivateKey } from "@hiero-ledger/sdk";
import { readFile } from "node:fs/promises";
import {
  DEFAULT_DEMO_TARGET_PORT,
  DEFAULT_FACILITATOR_URL,
  DEFAULT_PORT,
  DEFAULT_PROBE_URL,
  TOPIC_FILE,
} from "./constants";
import { DEFAULT_GEMINI_MODEL, DEFAULT_GROQ_MODEL, type AiConfig } from "./report";
import { parsePrivateKey } from "./keys";

config({ quiet: true });

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing ${name}. Copy .env.example to .env and fill it in.`);
  }
  return value;
}

function optional(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

export type Operator = {
  operatorId: AccountId;
  operatorKey: PrivateKey;
};

export type Payer = {
  payerId: AccountId;
  payerKey: PrivateKey;
};

export function loadOperator(): Operator {
  return {
    operatorId: AccountId.fromString(required("OPERATOR_ID")),
    operatorKey: parsePrivateKey(required("OPERATOR_KEY")),
  };
}

export function loadPayer(): Payer {
  const payerIdRaw = optional("PAYER_ID");
  const payerKeyRaw = optional("PAYER_KEY");

  if (payerIdRaw || payerKeyRaw) {
    if (!payerIdRaw || !payerKeyRaw) {
      throw new Error(
        "Set both PAYER_ID and PAYER_KEY, or run `npm run create-payer`.",
      );
    }
    return {
      payerId: AccountId.fromString(payerIdRaw),
      payerKey: parsePrivateKey(payerKeyRaw),
    };
  }

  const operator = loadOperator();
  return { payerId: operator.operatorId, payerKey: operator.operatorKey };
}

export function loadServerConfig() {
  const operator = loadOperator();
  const port = Number(optional("PORT") ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error("PORT must be a positive integer.");
  }

  return {
    ...operator,
    port,
    facilitatorUrl: optional("FACILITATOR_URL") ?? DEFAULT_FACILITATOR_URL,
    topicId: optional("HCS_TOPIC_ID"),
  };
}

export function loadProbeUrl(): string {
  return optional("PROBE_URL") ?? DEFAULT_PROBE_URL;
}

export function loadTargetUrl(): string | undefined {
  return optional("TARGET_URL");
}


export function loadFacilitatorUrl(): string {
  return optional("FACILITATOR_URL") ?? DEFAULT_FACILITATOR_URL;
}

/** On a host that injects PORT (Render sets RENDER), the demo target listens there when DEMO_TARGET_PORT is unset. */
export function loadDemoTargetPort(): number {
  const raw = optional("DEMO_TARGET_PORT") ?? (process.env.RENDER ? optional("PORT") : undefined);
  if (!raw) {
    return DEFAULT_DEMO_TARGET_PORT;
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error("DEMO_TARGET_PORT must be a positive integer.");
  }
  return port;
}

export function loadDemoPayTo(): string | undefined {
  return optional("DEMO_PAY_TO") ?? optional("PAYER_ID");
}

export async function loadTopicId(): Promise<string> {
  const fromEnv = optional("HCS_TOPIC_ID");
  if (fromEnv) {
    return fromEnv;
  }
  try {
    const raw = JSON.parse(await readFile(TOPIC_FILE, "utf8")) as { topicId?: string };
    if (raw.topicId) {
      return raw.topicId;
    }
  } catch {
    // Fall through to the error below.
  }
  throw new Error("Missing HCS_TOPIC_ID. Run `npm run create-topic` or set HCS_TOPIC_ID in .env.");
}

export function loadAiCostHbar(): number {
  const raw = optional("AI_COST_HBAR");
  if (!raw) {
    return 0;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error("AI_COST_HBAR must be a number that is 0 or greater.");
  }
  return value;
}

export function loadAiConfig(): AiConfig {
  const groqApiKey = optional("GROQ_API_KEY");
  const geminiApiKey = optional("GEMINI_API_KEY");
  const groqModel = optional("GROQ_MODEL") ?? DEFAULT_GROQ_MODEL;
  const geminiModel = optional("GEMINI_MODEL") ?? DEFAULT_GEMINI_MODEL;
  const requested = optional("AI_PROVIDER")?.toLowerCase();
  const keys = { groqApiKey, geminiApiKey, groqModel, geminiModel };

  if (requested === "rules" || requested === "none") {
    return { provider: "rules", ...keys };
  }
  if (requested === "gemini") {
    const provider = geminiApiKey ? "gemini" : groqApiKey ? "groq" : "rules";
    return { provider, ...keys };
  }
  if (requested === "groq") {
    const provider = groqApiKey ? "groq" : geminiApiKey ? "gemini" : "rules";
    return { provider, ...keys };
  }
  const provider = groqApiKey ? "groq" : geminiApiKey ? "gemini" : "rules";
  return { provider, ...keys };
}
