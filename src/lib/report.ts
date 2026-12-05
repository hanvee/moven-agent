import { tinybarsToHbarString } from "./constants";
import type { TargetProbeResult } from "./target";

export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
const GEMINI_TIMEOUT_MS = 45_000;
const GEMINI_ATTEMPTS = 2;
const GEMINI_RETRY_MS = 1_000;

export const QUALITY_CHECK_IDS = ["correctness", "completeness", "speed", "value"] as const;
export type QualityCheckId = (typeof QUALITY_CHECK_IDS)[number];

export type QualityCheck = {
  id: QualityCheckId;
  score: number;
  reason: string;
};

export type ProbeReport = {
  result: "pass" | "fail";
  summary: string;
  provider: "gemini" | "rules";
  trustScore: number;
  checks: QualityCheck[];
  fixes: string[];
};

export type AiConfig = {
  provider: "gemini" | "rules";
  apiKey?: string;
  model: string;
};

const CHECK_LABEL: Record<QualityCheckId, string> = {
  correctness: "correctness",
  completeness: "completeness",
  speed: "speed",
  value: "value",
};

export function clampScore(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isFinite(n)) {
    return undefined;
  }
  return Math.round(Math.min(10, Math.max(0, n)) * 10) / 10;
}

export function deriveTrustScore(checks: QualityCheck[]): number {
  if (checks.length === 0) {
    return 0;
  }
  const total = checks.reduce((sum, check) => sum + check.score, 0);
  return clampScore(total / checks.length) ?? 0;
}

function trimText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const text = value.trim().replace(/\s+/g, " ");
  if (text.length === 0) {
    return undefined;
  }
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function speedScoreFromLatency(latencyMs: number, reached: boolean): QualityCheck {
  if (!reached) {
    return {
      id: "speed",
      score: 0,
      reason: "The endpoint was not reached, so latency could not be scored.",
    };
  }
  const ms = Math.max(0, Math.round(latencyMs));
  let score = 2;
  if (ms < 500) {
    score = 10;
  } else if (ms < 1000) {
    score = 9;
  } else if (ms < 2000) {
    score = 8;
  } else if (ms < 3000) {
    score = 7;
  } else if (ms < 5000) {
    score = 5;
  } else if (ms < 8000) {
    score = 3;
  }
  return {
    id: "speed",
    score,
    reason: `The measured response time was ${ms} ms.`,
  };
}

export function ruleBasedReport(target: TargetProbeResult): ProbeReport {
  const paymentStatus = target.paymentStatus ?? (target.paidTinybars ? "paid" : "none");
  const paidOk = Boolean(
    paymentStatus === "paid" && target.status && target.status >= 200 && target.status < 300,
  );
  const speed = speedScoreFromLatency(target.latencyMs, target.reached);

  let correctness: QualityCheck;
  let completeness: QualityCheck;
  let value: QualityCheck;
  const fixes: string[] = [];
  let result: "pass" | "fail" = "fail";
  let summary: string;

  if (!target.reached) {
    correctness = {
      id: "correctness",
      score: 0,
      reason: "The agent endpoint could not be reached.",
    };
    completeness = {
      id: "completeness",
      score: 0,
      reason: "No response was received.",
    };
    value = {
      id: "value",
      score: 0,
      reason: "A buyer could not complete a paid call.",
    };
    fixes.push("Make the endpoint reachable over HTTP and return a timely response.");
    summary = `The target at ${target.url} could not be reached${target.error ? `: ${target.error}` : "."}`;
  } else if (paymentStatus === "unknown") {
    correctness = {
      id: "correctness",
      score: 5,
      reason: "The outgoing payment timed out or the network failed, so the result could not be confirmed.",
    };
    completeness = {
      id: "completeness",
      score: 4,
      reason: "No confirmed settlement receipt was available after the paid request.",
    };
    value = {
      id: "value",
      score: 5,
      reason: "Payment may have been sent, but it was not confirmed on the mirror node in time.",
    };
    fixes.push("Return a settlement receipt quickly so a paid call can be confirmed without a retry.");
    summary = `The paid request to ${target.url} timed out or failed on the network. Payment status is unknown, not recorded as failed.`;
  } else if (target.refused && target.refuseReason) {
    correctness = {
      id: "correctness",
      score: 3,
      reason: target.refuseReason,
    };
    completeness = {
      id: "completeness",
      score: 3,
      reason: "The paid customer flow did not complete.",
    };
    value = {
      id: "value",
      score: 2,
      reason: "A buyer could not finish a paid call at the advertised price.",
    };
    if (/did not require an x402 payment/i.test(target.refuseReason)) {
      fixes.push("Require payment with an x402 HTTP 402 response before serving the resource.");
    } else if (/more than the 2 HBAR cap/i.test(target.refuseReason)) {
      fixes.push("Charge at most 2 HBAR so Moven can pay the probe and still keep a margin.");
    } else if (/no margin/i.test(target.refuseReason)) {
      fixes.push("Lower the endpoint price so the audit fee still leaves a margin after payout and fees.");
    } else {
      fixes.push("Complete the x402 payment flow and return HTTP 200 with the paid resource.");
    }
    summary = `${target.refuseReason} Status: ${target.status ?? "none"}. Latency: ${target.latencyMs} ms.`;
  } else if (paidOk) {
    result = "pass";
    correctness = {
      id: "correctness",
      score: 9,
      reason: `The agent accepted payment and returned HTTP ${target.status}.`,
    };
    completeness = {
      id: "completeness",
      score: target.body === undefined ? 6 : 8,
      reason:
        target.body === undefined
          ? "The paid call succeeded, but the response body was empty."
          : "The paid call returned a response body.",
    };
    value = {
      id: "value",
      score: 8,
      reason: `The agent returned a paid response for ${target.askedHbar ?? tinybarsToHbarString(BigInt(target.askedTinybars ?? "0"))} HBAR.`,
    };
    if (target.body === undefined) {
      fixes.push("Include a clear, machine-readable body in the paid response.");
    }
    if (speed.score <= 5) {
      fixes.push("Reduce paid-response latency so buyers get the resource quickly.");
    }
    if (fixes.length === 0) {
      fixes.push("Keep returning a timely paid response with a clear receipt.");
    }
    summary = `The target accepted ${target.askedHbar ?? tinybarsToHbarString(BigInt(target.askedTinybars ?? "0"))} HBAR and returned HTTP ${target.status} in ${target.latencyMs} ms.`;
  } else {
    correctness = {
      id: "correctness",
      score: 4,
      reason: `The probe did not complete successfully. Status: ${target.status ?? "none"}.`,
    };
    completeness = {
      id: "completeness",
      score: 4,
      reason: "The paid customer flow was incomplete.",
    };
    value = {
      id: "value",
      score: 3,
      reason: "A buyer could not rely on the paid response.",
    };
    fixes.push("Return HTTP 200 with the paid resource after a valid x402 payment.");
    summary = `The probe did not complete successfully. Status: ${target.status ?? "none"}. Latency: ${target.latencyMs} ms.`;
  }

  const checks = [correctness, completeness, speed, value];
  return {
    result,
    summary,
    provider: "rules",
    trustScore: deriveTrustScore(checks),
    checks,
    fixes,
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

function parseChecks(raw: unknown, latencyMs: number): QualityCheck[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const byId = new Map<QualityCheckId, QualityCheck>();
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const rec = item as { id?: unknown; score?: unknown; reason?: unknown };
    if (rec.id !== "correctness" && rec.id !== "completeness" && rec.id !== "speed" && rec.id !== "value") {
      continue;
    }
    const score = clampScore(rec.score);
    const reason = trimText(rec.reason, 180);
    if (score === undefined || !reason) {
      continue;
    }
    byId.set(rec.id, { id: rec.id, score, reason });
  }
  const checks = QUALITY_CHECK_IDS.map((id) => byId.get(id)).filter((check): check is QualityCheck => Boolean(check));
  if (checks.length !== 4) {
    return undefined;
  }
  const speed = checks.find((check) => check.id === "speed");
  if (speed && !/\d+\s*ms/i.test(speed.reason)) {
    speed.reason = `${speed.reason} Measured latency: ${Math.max(0, Math.round(latencyMs))} ms.`;
    if (speed.reason.length > 180) {
      speed.reason = `Measured latency was ${Math.max(0, Math.round(latencyMs))} ms.`;
    }
  }
  return checks;
}

function parseFixes(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  return raw
    .map((item) => trimText(item, 200))
    .filter((item): item is string => Boolean(item))
    .slice(0, 6);
}

function parseQualityReport(content: string, latencyMs: number): Omit<ProbeReport, "provider"> | undefined {
  let raw = content.trim();
  if (raw.startsWith("```")) {
    raw = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  }
  try {
    const parsed = JSON.parse(raw) as {
      result?: unknown;
      summary?: unknown;
      checks?: unknown;
      fixes?: unknown;
    };
    const checks = parseChecks(parsed.checks, latencyMs);
    const fixes = parseFixes(parsed.fixes);
    const summary = trimText(parsed.summary, 400);
    if (!checks || !fixes || !summary) {
      return undefined;
    }
    const result = parsed.result === "pass" || parsed.result === "fail" ? parsed.result : undefined;
    if (!result) {
      return undefined;
    }
    return {
      result,
      summary,
      trustScore: deriveTrustScore(checks),
      checks,
      fixes,
    };
  } catch {
    return undefined;
  }
}

const REPORT_SCHEMA = {
  type: "object",
  properties: {
    result: { type: "string", enum: ["pass", "fail"] },
    summary: { type: "string" },
    trustScore: { type: "number" },
    checks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string", enum: ["correctness", "completeness", "speed", "value"] },
          score: { type: "number" },
          reason: { type: "string" },
        },
        required: ["id", "score", "reason"],
      },
    },
    fixes: { type: "array", items: { type: "string" } },
  },
  required: ["result", "summary", "trustScore", "checks", "fixes"],
};

function isRetryableGeminiFailure(status: number | undefined, error: unknown): boolean {
  if (status === 429 || status === 500 || status === 503) {
    return true;
  }
  if (!error || typeof error !== "object") {
    return false;
  }
  const name = "name" in error ? String(error.name) : "";
  return name === "TimeoutError" || name === "AbortError" || name === "TypeError";
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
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
            text: [
              "You write a structured quality report for an x402 agent probe.",
              "Reply with JSON only, matching the schema.",
              "Score four checks from 0 to 10: correctness, completeness, speed, and value.",
              "Each check needs a short reason.",
              "Give one overall trustScore from 0 to 10 derived from those four checks.",
              "Give a short list of concrete fixes the agent should make.",
              "Keep result as pass or fail for compatibility.",
              "For the speed check, you MUST use the measured latencyMs from the probe. Do not invent a latency.",
              "Do not invent payment amounts. Do not use labels other than the four check ids.",
            ].join(" "),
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
                paymentStatus: target.paymentStatus ?? (target.paidTinybars ? "paid" : "none"),
                error: target.error,
                bodyPreview:
                  target.body === undefined
                    ? undefined
                    : typeof target.body === "string"
                      ? target.body.slice(0, 500)
                      : JSON.stringify(target.body).slice(0, 500),
              }),
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: REPORT_SCHEMA,
      },
    }),
  });

  if (!response.ok) {
    console.warn(`Gemini report failed (HTTP ${response.status}); using a rule-based report.`);
    return undefined;
  }

  const parsed = parseQualityReport(geminiText(await response.json()) ?? "", target.latencyMs);
  if (!parsed) {
    console.warn("Gemini report was invalid; using a rule-based report.");
    return undefined;
  }

  return { ...parsed, provider: "gemini" };
}

export async function writeProbeReport(target: TargetProbeResult, ai: AiConfig): Promise<ProbeReport> {
  const fallback = ruleBasedReport(target);
  if (ai.provider !== "gemini" || !ai.apiKey) {
    return fallback;
  }

  let lastError: unknown;
  for (let attempt = 1; attempt <= GEMINI_ATTEMPTS; attempt++) {
    try {
      const report = await geminiReport(target, ai);
      if (report) {
        return report;
      }
    } catch (error) {
      lastError = error;
      if (attempt < GEMINI_ATTEMPTS && isRetryableGeminiFailure(undefined, error)) {
        console.warn(`Gemini report failed (${error instanceof Error ? error.name : "error"}); retrying.`);
        await delay(GEMINI_RETRY_MS);
        continue;
      }
      const name = error instanceof Error ? error.name : "error";
      console.warn(`Gemini report failed (${name}); using a rule-based report.`);
      return fallback;
    }
    if (attempt < GEMINI_ATTEMPTS) {
      await delay(GEMINI_RETRY_MS);
    }
  }
  if (lastError) {
    const name = lastError instanceof Error ? lastError.name : "error";
    console.warn(`Gemini report failed (${name}); using a rule-based report.`);
  }
  return fallback;
}

export function checkLabel(id: QualityCheckId): string {
  return CHECK_LABEL[id];
}
