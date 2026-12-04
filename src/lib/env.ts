import { config } from "dotenv";
import { AccountId, type PrivateKey } from "@hiero-ledger/sdk";
import {
  DEFAULT_FACILITATOR_URL,
  DEFAULT_PORT,
  DEFAULT_PROBE_URL,
} from "./constants";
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
