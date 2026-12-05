import { ruleBasedReport, writeProbeReport, type ProbeReport } from "../lib/report";

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

function assertShape(report: ProbeReport, expectedProvider: "rules"): void {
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
  assert(Array.isArray(report.fixes) && report.fixes.length > 0, "fixes");
  const blob = JSON.stringify(report);
  assert(!/blind|fragile|ownable/i.test(blob), "forbidden labels");
}

async function main() {
  const paid = await writeProbeReport(
    {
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
    },
    { provider: "rules", model: "gemini-3.8-flash" },
  );
  assertShape(paid, "rules");
  assert(paid.result === "pass", "paid should pass");
  const speed = paid.checks.find((check) => check.id === "speed");
  assert(speed?.reason.includes("1234"), "speed uses measured latency");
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
  console.log("REPORT_FALLBACK_OK");
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Report tests failed.";
  console.error(message);
  process.exit(1);
});
