import {
  groqModelCandidates,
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

function chatResponse(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

const goodReportJson = JSON.stringify({
  result: "pass",
  summary: "Looks fine.",
  trustScore: 99,
  checks: [
    { id: "correctness", score: 14, reason: "Returned HTTP 200." },
    { id: "completeness", score: -3, reason: "Body present." },
    { id: "speed", score: "7.26", reason: "Fast enough." },
    { id: "value", score: 8, reason: "Worth 1 HBAR." },
  ],
  fixes: ["Add detail."],
});

async function testGroqHttp() {
  const groqOnly: AiConfig = {
    provider: "groq",
    groqApiKey: "test-groq",
    groqModel: "llama-3.3-70b-versatile",
    geminiModel: "gemini-3.8-flash",
  };
  assert(
    groqModelCandidates("llama-3.3-70b-versatile").join(",") ===
      "llama-3.3-70b-versatile,openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b",
    "candidate list starts with the configured model, then known good ones",
  );
  assert(
    groqModelCandidates("openai/gpt-oss-120b")[0] === "openai/gpt-oss-120b" &&
      groqModelCandidates("openai/gpt-oss-120b").length === 3,
    "duplicate models are removed",
  );

  const requested: string[] = [];
  const formats: string[] = [];
  const missingModelThenOk = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model: string; response_format: { type: string } };
    requested.push(body.model);
    formats.push(body.response_format.type);
    if (body.model === "llama-3.3-70b-versatile") {
      return new Response(JSON.stringify({ error: { code: "model_not_found" } }), { status: 404 });
    }
    return chatResponse(goodReportJson);
  }) as typeof fetch;
  const recovered = await writeProbeReport(paidTarget, groqOnly, { fetchFn: missingModelThenOk });
  assertShape(recovered, "groq");
  assert(recovered.model === "openai/gpt-oss-120b", `model recorded, got ${recovered.model}`);
  assert(requested.join(",") === "llama-3.3-70b-versatile,openai/gpt-oss-120b", requested.join(","));
  assert(formats.join(",") === "json_object,json_schema", formats.join(","));
  const scores = recovered.checks.map((check) => check.score);
  assert(scores.every((score) => score >= 0 && score <= 10), "scores are clamped to 0..10");
  assert(recovered.checks.find((c) => c.id === "speed")?.score === 7.3, "string scores are rounded");
  assert(recovered.trustScore <= 10 && recovered.trustScore === 6.3, `trust derived from checks, got ${recovered.trustScore}`);
  console.log("missing Groq model falls back to a live model and clamps scores: ok");

  const malformed = (async () => chatResponse("not json at all")) as typeof fetch;
  const afterMalformed = await writeProbeReport(paidTarget, groqOnly, { fetchFn: malformed });
  assertShape(afterMalformed, "rules");
  console.log("malformed Groq JSON ends in the rule-based report: ok");

  const emptyReason = (async () =>
    chatResponse(
      JSON.stringify({
        result: "pass",
        summary: "ok",
        trustScore: 5,
        checks: [
          { id: "correctness", score: 5, reason: "" },
          { id: "completeness", score: 5, reason: "x" },
          { id: "speed", score: 5, reason: "x" },
          { id: "value", score: 5, reason: "x" },
        ],
        fixes: [],
      }),
    )) as typeof fetch;
  const afterEmpty = await writeProbeReport(paidTarget, groqOnly, { fetchFn: emptyReason });
  assertShape(afterEmpty, "rules");
  console.log("empty check reasons are rejected: ok");

  let rateLimitCalls = 0;
  const rateLimited = (async () => {
    rateLimitCalls += 1;
    return rateLimitCalls === 1 ? new Response("{}", { status: 429 }) : chatResponse(goodReportJson);
  }) as typeof fetch;
  const afterRateLimit = await writeProbeReport(paidTarget, { ...groqOnly, groqModel: "openai/gpt-oss-120b" }, { fetchFn: rateLimited });
  assertShape(afterRateLimit, "groq");
  assert(rateLimitCalls === 2, "HTTP 429 is retried once");
  console.log("HTTP 429 is retried: ok");

  const hang: ReportWriter = () => new Promise(() => undefined);
  const started = Date.now();
  const afterDeadline = await writeProbeReport(paidTarget, bothKeys("groq"), {
    writers: { groq: hang, gemini: hang },
    deadlineMs: 50,
  });
  assertShape(afterDeadline, "rules");
  assert(Date.now() - started < 2000, "deadline stops a stuck provider");
  console.log("a stuck provider cannot block the probe: ok");
}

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

  await testGroqHttp();
  console.log("REPORT_FALLBACK_OK");
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Report tests failed.";
  console.error(message);
  process.exit(1);
});
