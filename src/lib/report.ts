import { tinybarsToHbarString } from "./constants";
import type { TargetProbeResult } from "./target";

export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
const GEMINI_TIMEOUT_MS = 10_000;

export type ProbeReport = {
  result: "pass" | "fail";
  summary: string;
  provider: "gemini" | "rules";
};

export type AiConfig = {
  provider: "gemini" | "rules";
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

function geminiText(data: unknown): string | undefined {
  if (!data || typeof data !== "object") {
    return undefined;
  }
  const candidates = (data as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }).candidates;
  const parts = candidates?.[0]?.content?.parts ?? [];
  const text = parts
    .map((part) => part.text ?? "")
    .join("")
    .trim();
  return text.length > 0 ? text : undefined;
}

function parseReportJson(content: string): { result: "pass" | "fail"; summary: string } | undefined {
  let raw = content.trim();
  if (raw.startsWith("```")) {
    raw = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  }

  try {
    const parsed = JSON.parse(raw) as { result?: string; summary?: string };
    if (parsed.result !== "pass" && parsed.result !== "fail") {
      return undefined;
    }
    if (typeof parsed.summary !== "string" || parsed.summary.trim().length === 0) {
      return undefined;
    }
    return { result: parsed.result, summary: parsed.summary.trim() };
  } catch {
    return undefined;
  }
}

async function geminiReport(target: TargetProbeResult, ai: AiConfig): Promise<ProbeReport | undefined> {
  if (!ai.apiKey) {
    return undefined;
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(ai.model)}:generateContent`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "x-goog-api-key": ai.apiKey,
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
    body: JSON.stringify({
      systemInstruction: {
        parts: [
          {
            text: 'You write a short pass/fail report for an x402 probe. Reply with JSON only: {"result":"pass"|"fail","summary":"..."}. Keep the summary to two sentences. Do not invent payment amounts.',
          },
        ],
      },
      contents: [
        {
          role: "user",
          parts: [
            {
              text: JSON.stringify({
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
        },
      ],
      generationConfig: {
        temperature: 0,
        responseMimeType: "application/json",
      },
    }),
  });

  if (!response.ok) {
    return undefined;
  }

  const parsed = parseReportJson(geminiText(await response.json()) ?? "");
  if (!parsed) {
    return undefined;
  }

  return {
    result: parsed.result,
    summary: parsed.summary,
    provider: "gemini",
  };
}

export async function writeProbeReport(target: TargetProbeResult, ai: AiConfig): Promise<ProbeReport> {
  const fallback = ruleBasedReport(target);
  if (ai.provider !== "gemini" || !ai.apiKey) {
    return fallback;
  }

  try {
    return (await geminiReport(target, ai)) ?? fallback;
  } catch {
    return fallback;
  }
}
