import {
  reportProviderOrder,
  ruleBasedReport,
  writeProbeReport,
  type AiConfig,
  type ProbeReport,
  type ReportWriter,
} from "../lib/report";
import type { TargetProbeResult } from "../lib/target";

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

const paidTarget: TargetProbeResult = {
  url: "http://127.0.0.1:3013/resource",
  reached: true,
  charged: true,
  refused: false,
  paymentStatus: "paid",
  status: 200,
  latencyMs: 1234,
  askedTinybars: "100000000",
  askedHbar: "1",
  paidTinybars: "100000000",
  paidHbar: "1",
  body: { ok: true },
};

function bothKeys(provider: AiConfig["provider"]): AiConfig {
  return {
    provider,
    groqApiKey: "test-groq",
    geminiApiKey: "test-gemini",
    groqModel: "llama-3.3-70b-versatile",
    geminiModel: "gemini-3.8-flash",
  };
}

function assertShape(report: ProbeReport, expectedProvider: ProbeReport["provider"]): void {
  assert(report.provider === expectedProvider, `provider ${report.provider}`);
  assert(report.result === "pass" || report.result === "fail", "result");
  assert(typeof report.summary === "string" && report.summary.length > 0, "summary");
  assert(typeof report.trustScore === "number" && report.trustScore >= 0 && report.trustScore <= 10, "trustScore");
  assert(report.checks.length === 4, "four checks");
  const ids = report.checks.map((check) => check.id).sort().join(",");
  assert(ids === "completeness,correctness,speed,value", ids);
  for (const check of report.checks) {
    assert(check.score >= 0 && check.score <= 10, `score ${check.id}`);
    assert(check.reason.length > 0, `reason ${check.id}`);
  }
  assert(Array.isArray(report.fixes), "fixes");
  const blob = JSON.stringify(report);
  assert(!/blind|fragile|ownable/i.test(blob), "forbidden labels");
}

const validGemini: ReportWriter = async () => ({
  result: "pass",
  summary: "Gemini reviewed the paid response.",
  provider: "gemini",
  model: "gemini-3.8-flash",
  trustScore: 8,
  checks: [
    { id: "correctness", score: 8, reason: "HTTP 200 after payment." },
    { id: "completeness", score: 8, reason: "A response body was returned." },
    { id: "speed", score: 8, reason: "The measured response time was 1234 ms." },
    { id: "value", score: 8, reason: "The paid resource was returned." },
  ],
  fixes: ["Reduce latency."],
});

const validGroq: ReportWriter = async () => ({
  result: "pass",
  summary: "Groq reviewed the paid response.",
  provider: "groq",
  model: "llama-3.3-70b-versatile",
  trustScore: 7.5,
  checks: [
    { id: "correctness", score: 8, reason: "HTTP 200 after payment." },
    { id: "completeness", score: 7, reason: "A response body was returned." },
    { id: "speed", score: 8, reason: "The measured response time was 1234 ms." },
    { id: "value", score: 7, reason: "The paid resource was returned." },
  ],
  fixes: ["Add more detail to the response."],
});

async function main() {
  const paid = await writeProbeReport(paidTarget, {
    provider: "rules",
    groqModel: "llama-3.3-70b-versatile",
    geminiModel: "gemini-3.8-flash",
  });
  assertShape(paid, "rules");
  assert(paid.result === "pass", "paid should pass");
  const speed = paid.checks.find((check) => check.id === "speed");
  assert(speed?.reason.includes("1234"), "speed uses measured latency");
  assert(paid.fixes.length > 0, "rule-based fixes");
  console.log(`paid rule-based trust score: ${paid.trustScore} / 10`);

  const unknown = ruleBasedReport({
    url: "http://127.0.0.1:3013/resource",
    reached: true,
    charged: true,
    refused: false,
    paymentStatus: "unknown",
    latencyMs: 8000,
    askedTinybars: "100000000",
    askedHbar: "1",
    error: "timeout",
  });
  assertShape(unknown, "rules");
  assert(unknown.result === "fail", "unknown payment is not a pass");
  assert(/unknown/i.test(unknown.summary), "summary mentions unknown");
  console.log(`unknown-payment rule-based trust score: ${unknown.trustScore} / 10`);

  const missed = ruleBasedReport({
    url: "http://127.0.0.1:9/missing",
    reached: false,
    charged: false,
    refused: false,
    paymentStatus: "none",
    latencyMs: 20,
    error: "connect failed",
  });
  assertShape(missed, "rules");
  assert(missed.result === "fail", "unreachable fails");
  assert(missed.trustScore < paid.trustScore, "unreachable scores lower than a paid pass");
  console.log(`unreachable rule-based trust score: ${missed.trustScore} / 10`);

  assert(
    reportProviderOrder(bothKeys("groq")).join(",") === "groq,gemini",
    "default and groq override try Groq first",
  );
  assert(
    reportProviderOrder({ ...bothKeys("groq"), provider: "groq" }).join(",") === "groq,gemini",
    "AI_PROVIDER=groq keeps Groq first",
  );
  assert(reportProviderOrder(bothKeys("gemini")).join(",") === "gemini,groq", "AI_PROVIDER=gemini tries Gemini first");
  assert(reportProviderOrder(bothKeys("rules")).join(",") === "", "AI_PROVIDER=rules skips AI providers");
  assert(
    reportProviderOrder({
      provider: "groq",
      geminiApiKey: "test-gemini",
      groqModel: "llama-3.3-70b-versatile",
      geminiModel: "gemini-3.8-flash",
    }).join(",") === "gemini",
    "missing Groq key falls through to Gemini",
  );

  const called: string[] = [];
  const track =
    (name: string, writer: ReportWriter): ReportWriter =>
    async (target, ai) => {
      called.push(name);
      return writer(target, ai);
    };

  called.length = 0;
  const groqFirst = await writeProbeReport(paidTarget, bothKeys("groq"), {
    writers: { groq: track("groq", validGroq), gemini: track("gemini", validGemini) },
  });
  assertShape(groqFirst, "groq");
  assert(groqFirst.model === "llama-3.3-70b-versatile", "groq model recorded");
  assert(called.join(",") === "groq", `Groq success should not call Gemini, got ${called.join(",")}`);
  console.log("default order uses Groq when it returns a valid report: ok");

  called.length = 0;
  const invalidGroq: ReportWriter = async () => undefined;
  const afterInvalid = await writeProbeReport(paidTarget, bothKeys("groq"), {
    writers: { groq: track("groq", invalidGroq), gemini: track("gemini", validGemini) },
  });
  assertShape(afterInvalid, "gemini");
  assert(called.join(",") === "groq,gemini", `invalid Groq JSON should fall through, got ${called.join(",")}`);
  console.log("malformed Groq report falls through to Gemini: ok");

  called.length = 0;
  const failingGroq: ReportWriter = async () => {
    throw new Error("HTTP 500");
  };
  const afterError = await writeProbeReport(paidTarget, bothKeys("groq"), {
    writers: { groq: track("groq", failingGroq), gemini: track("gemini", validGemini) },
  });
  assertShape(afterError, "gemini");
  assert(called.join(",") === "groq,gemini", `Groq error should fall through, got ${called.join(",")}`);
  console.log("failed Groq call falls through to Gemini: ok");

  called.length = 0;
  const geminiFirst = await writeProbeReport(paidTarget, bothKeys("gemini"), {
    writers: { groq: track("groq", validGroq), gemini: track("gemini", validGemini) },
  });
  assertShape(geminiFirst, "gemini");
  assert(called.join(",") === "gemini", `Gemini override should not call Groq first, got ${called.join(",")}`);
  console.log("AI_PROVIDER=gemini tries Gemini first: ok");

  called.length = 0;
  const bothFail = await writeProbeReport(paidTarget, bothKeys("groq"), {
    writers: { groq: track("groq", invalidGroq), gemini: track("gemini", async () => undefined) },
  });
  assertShape(bothFail, "rules");
  assert(called.join(",") === "groq,gemini", `both AI failures should reach rules, got ${called.join(",")}`);
  console.log("both AI providers failing uses the rule-based report: ok");

  called.length = 0;
  const forcedRules = await writeProbeReport(paidTarget, bothKeys("rules"), {
    writers: { groq: track("groq", validGroq), gemini: track("gemini", validGemini) },
  });
  assertShape(forcedRules, "rules");
  assert(called.join(",") === "", `rules override should skip AI, got ${called.join(",")}`);
  console.log("AI_PROVIDER=rules skips Groq and Gemini: ok");

  console.log("REPORT_FALLBACK_OK");
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Report tests failed.";
  console.error(message);
  process.exit(1);
});
