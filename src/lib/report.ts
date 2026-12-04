import { tinybarsToHbarString } from "./constants";
import type { TargetProbeResult } from "./target";

export type ProbeReport = {
  result: "pass" | "fail";
  summary: string;
  provider: "openai" | "rules";
};

export type AiConfig = {
  provider: "openai" | "rules";
  apiKey?: string;
  model: string;
};

function ruleBasedReport(target: TargetProbeResult): ProbeReport {
  if (!target.reached) {
    return {
      result: "fail",
      summary: `The target at ${target.url} could not be reached${target.error ? `: ${target.error}` : "."}`,
      provider: "rules",
    };
  }

  if (target.refused && target.refuseReason) {
    return {
      result: "fail",
      summary: `${target.refuseReason} Status: ${target.status ?? "none"}. Latency: ${target.latencyMs} ms.`,
      provider: "rules",
    };
  }

  if (target.paidTinybars && target.status && target.status >= 200 && target.status < 300) {
    return {
      result: "pass",
      summary: `The target accepted ${target.askedHbar ?? tinybarsToHbarString(BigInt(target.askedTinybars ?? "0"))} HBAR and returned HTTP ${target.status} in ${target.latencyMs} ms.`,
      provider: "rules",
    };
  }

  return {
    result: "fail",
    summary: `The probe did not complete successfully. Status: ${target.status ?? "none"}. Latency: ${target.latencyMs} ms.`,
    provider: "rules",
  };
}

export async function writeProbeReport(target: TargetProbeResult, ai: AiConfig): Promise<ProbeReport> {
  const fallback = ruleBasedReport(target);
  if (ai.provider !== "openai" || !ai.apiKey) {
    return fallback;
  }

  try {
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ai.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: ai.model,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              'You write a short pass/fail report for an x402 probe. Reply with JSON only: {"result":"pass"|"fail","summary":"..."}. Keep the summary to two sentences. Do not invent payment amounts.',
          },
          {
            role: "user",
            content: JSON.stringify({
              url: target.url,
              reached: target.reached,
              refused: target.refused,
              refuseReason: target.refuseReason,
              status: target.status,
              latencyMs: target.latencyMs,
              askedHbar: target.askedHbar,
              paidHbar: target.paidHbar,
              error: target.error,
            }),
          },
        ],
      }),
    });

    if (!response.ok) {
      return fallback;
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    if (!content) {
      return fallback;
    }

    const parsed = JSON.parse(content) as { result?: string; summary?: string };
    if (parsed.result !== "pass" && parsed.result !== "fail") {
      return fallback;
    }
    if (typeof parsed.summary !== "string" || parsed.summary.trim().length === 0) {
      return fallback;
    }

    return {
      result: parsed.result,
      summary: parsed.summary.trim(),
      provider: "openai",
    };
  } catch {
    return fallback;
  }
}
