import express from "express";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@hiero-ledger/sdk";
import { assertFacilitatorSupportsHedera } from "../lib/facilitator";
import { certificateFailed, submitCertificateSafe, type CertificateSubmitResult } from "../lib/hcs";
import { DEFAULT_DEMO_TARGET_PORT } from "../lib/constants";
import { loadDemoTargetPort } from "../lib/env";
import { assertHttpUrl, firstTargetRequest, probeTarget } from "../lib/target";
import { FALLBACK_SUPPORTED, ResilientFacilitatorClient } from "../lib/facilitator";
import { healthUrlFor, warmHosts, warmUrl } from "../lib/warmup";
import { AccountId, PrivateKey } from "@hiero-ledger/sdk";
import { withLastGood } from "../lib/last-good";
import { environmentIssues, envFileIssues } from "../lib/preflight";
import { listenOrExplain } from "../lib/listen";
import { listTopicMessages } from "../lib/mirror";
import { getJsonWithRetry, withRetry } from "../lib/retry";

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function testHostedDemoTarget() {
  assert(
    environmentIssues({ DEMO_PAY_TO: "0.0.2222" }, { requireOperator: false }).every((i) => i.level !== "fail"),
    "demo target needs no operator keys",
  );
  assert(
    environmentIssues({ DEMO_PAY_TO: "0.0.2222" }).some((i) => i.level === "fail"),
    "the Moven server still requires the operator",
  );
  const saved = { port: process.env.PORT, render: process.env.RENDER, demo: process.env.DEMO_TARGET_PORT };
  process.env.PORT = "10000";
  delete process.env.DEMO_TARGET_PORT;
  delete process.env.RENDER;
  assert(loadDemoTargetPort() === DEFAULT_DEMO_TARGET_PORT, "PORT is ignored locally so the target never collides with the server");
  process.env.RENDER = "true";
  assert(loadDemoTargetPort() === 10000, "demo target uses the host PORT");
  process.env.DEMO_TARGET_PORT = "3011";
  assert(loadDemoTargetPort() === 3011, "DEMO_TARGET_PORT wins");
  for (const [key, value] of [["PORT", saved.port], ["RENDER", saved.render], ["DEMO_TARGET_PORT", saved.demo]] as const) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  console.log("hosted demo target: ok");
}

async function testColdStartAndWarmup() {
  // Facilitator /supported hangs: answer from the defaults quickly, then from the last good answer.
  const hanging = new ResilientFacilitatorClient(
    { getSupported: () => new Promise(() => undefined), verify: async () => ({ isValid: true }), settle: async () => ({ success: true }) } as never,
    { timeoutMs: 40 },
  );
  const started = Date.now();
  const fallback = await hanging.getSupported();
  assert(Date.now() - started < 1000, "a hanging /supported does not block");
  assert(fallback === FALLBACK_SUPPORTED, "uses the Hedera defaults when nothing is cached");

  let healthy = true;
  const good = { kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet", extra: { feePayer: "0.0.1" } }], extensions: [], signers: {} };
  const flaky = new ResilientFacilitatorClient(
    {
      getSupported: async () => {
        if (!healthy) {
          throw new Error("down");
        }
        return good;
      },
      verify: async () => ({ isValid: true }),
      settle: async () => ({ success: true }),
    } as never,
    { timeoutMs: 40 },
  );
  assert((await flaky.getSupported()) === good, "returns the live answer");
  healthy = false;
  assert((await flaky.getSupported()) === good, "reuses the last good answer when the facilitator fails");
  assert((await flaky.verify({} as never, {} as never)).isValid === true, "verify passes through");

  // First target request: retry once on 5xx or network errors, never on 402 or 404.
  const calls: string[] = [];
  const scripted = (steps: Array<Response | Error>): typeof fetch => (async (_url: unknown, init?: RequestInit) => {
    calls.push(String(init?.method));
    const step = steps.shift();
    if (step instanceof Error) {
      throw step;
    }
    return step ?? new Response("", { status: 500 });
  }) as typeof fetch;

  let res = await firstTargetRequest("http://t.test/r", { delayMs: 1, fetchFn: scripted([new Response("", { status: 503 }), new Response("{}", { status: 402 })]) });
  assert(res.status === 402 && calls.length === 2, "503 then 402 is retried once");
  calls.length = 0;
  res = await firstTargetRequest("http://t.test/r", { delayMs: 1, fetchFn: scripted([new TypeError("fetch failed"), new Response("{}", { status: 402 })]) });
  assert(res.status === 402 && calls.length === 2, "a network error is retried once");
  calls.length = 0;
  res = await firstTargetRequest("http://t.test/r", { delayMs: 1, fetchFn: scripted([new Response("{}", { status: 402 })]) });
  assert(res.status === 402 && calls.length === 1, "402 is not retried");
  calls.length = 0;
  res = await firstTargetRequest("http://t.test/r", { delayMs: 1, fetchFn: scripted([new Response("", { status: 404 })]) });
  assert(res.status === 404 && calls.length === 1, "404 is not retried");
  calls.length = 0;
  res = await firstTargetRequest("http://t.test/r", { delayMs: 1, fetchFn: scripted([new Response("", { status: 502 }), new Response("", { status: 502 })]) });
  assert(res.status === 502 && calls.length === 2, "two 5xx answers stop after two tries");
  let threw = false;
  try {
    await firstTargetRequest("http://t.test/r", { delayMs: 1, fetchFn: scripted([new TypeError("a"), new TypeError("b")]) });
  } catch {
    threw = true;
  }
  assert(threw, "two network errors give up");

  // Warm-up never throws and only asks for /health once per host.
  const warmCalls: string[] = [];
  const warmFetch = (async (url: unknown) => {
    warmCalls.push(String(url));
    if (String(url).includes("down")) {
      throw new TypeError("fetch failed");
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const warmed = await warmHosts(["https://a.test/probe", "https://a.test/other", "https://down.test/x", "not a url"], { fetchFn: warmFetch });
  assert(warmed.length === 2 && warmCalls.length === 2, "one /health per host, bad urls skipped");
  assert(warmed.find((item) => item.url.includes("a.test"))?.ok === true, "any HTTP answer counts as warm");
  assert(warmed.find((item) => item.url.includes("down.test"))?.ok === false, "a dead host is reported, not thrown");
  assert(healthUrlFor("https://a.test/probe") === "https://a.test/health", "health url");
  assert((await warmUrl("https://down.test/", { fetchFn: warmFetch })).ok === false, "warmUrl never throws");

  // A target that keeps answering 5xx is never paid.
  const realFetch = globalThis.fetch;
  const seen: Array<{ method?: string; paid: boolean }> = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seen.push({ method: init?.method, paid: headers.has("payment-signature") || headers.has("x-payment") });
    return new Response("bad gateway", { status: 502 });
  }) as typeof fetch;
  try {
    const result = await probeTarget({
      url: "http://cold.test/resource",
      operatorId: AccountId.fromString("0.0.1001"),
      operatorKey: PrivateKey.generateED25519(),
      ourPriceTinybars: 1_000_000_000n,
    });
    assert(result.refused && !result.charged && result.status === 502, "a 5xx target is refused without charge");
    assert(result.paymentStatus === undefined, "no payment state for an unpaid target");
    assert(seen.every((item) => !item.paid), "no payment header was ever sent");
    assert(seen.length === 3, "one warm-up GET and two unpaid POSTs");
  } finally {
    globalThis.fetch = realFetch;
  }

  // The demo target skips the AI key warnings.
  const quiet = environmentIssues({ DEMO_PAY_TO: "0.0.2222" }, { requireOperator: false, checkAi: false });
  assert(quiet.length === 0, "demo target prints no AI warning");
  assert(environmentIssues({ OPERATOR_ID: "0.0.1", OPERATOR_KEY: "x" }).some((i) => i.message.includes("GROQ_API_KEY")), "Moven still warns about missing AI keys");
  console.log("cold start and warm-up: ok");
}

async function testRetry() {
  let calls = 0;
  const value = await withRetry(
    async () => {
      calls += 1;
      if (calls < 3) {
        throw new Error("temporary");
      }
      return "ok";
    },
    { attempts: 3, delayMs: 1 },
  );
  assert(value === "ok" && calls === 3, "withRetry retries until success");

  let failures = 0;
  let threw = false;
  try {
    await withRetry(
      async () => {
        failures += 1;
        throw new Error("always");
      },
      { attempts: 2, delayMs: 1 },
    );
  } catch {
    threw = true;
  }
  assert(threw && failures === 2, "withRetry gives up after the last attempt");

  let httpCalls = 0;
  const data = await getJsonWithRetry<{ ok: boolean }>("https://example.test/x", {
    attempts: 3,
    delayMs: 1,
    fetchFn: async () => {
      httpCalls += 1;
      return httpCalls === 1 ? jsonResponse({}, 503) : jsonResponse({ ok: true });
    },
  });
  assert(data.ok && httpCalls === 2, "getJsonWithRetry retries HTTP 503");
  console.log("retry helpers: ok");
}

async function testFacilitator() {
  let calls = 0;
  const feePayer = await assertFacilitatorSupportsHedera("https://fac.test", async () => {
    calls += 1;
    if (calls === 1) {
      throw new TypeError("fetch failed");
    }
    return jsonResponse({ kinds: [{ network: "hedera:testnet", extra: { feePayer: "0.0.7162784" } }] });
  });
  assert(feePayer === "0.0.7162784" && calls === 2, "facilitator check retries a network error");

  let message = "";
  try {
    await assertFacilitatorSupportsHedera("https://fac.test", async () => jsonResponse({ kinds: [] }));
  } catch (error) {
    message = error instanceof Error ? error.message : "";
  }
  assert(/does not advertise/.test(message), "facilitator without Hedera gives a clear error");
  console.log("facilitator check: ok");
}

async function testMirrorPagination() {
  const realFetch = globalThis.fetch;
  const seen: string[] = [];
  let first = true;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    seen.push(url);
    if (first) {
      first = false;
      return jsonResponse({
        messages: [{ sequence_number: 1, consensus_timestamp: "1.0", message: "" }],
        links: { next: "/api/v1/topics/0.0.1/messages?order=asc&limit=100&sequencenumber=gt:1" },
      });
    }
    return jsonResponse({
      messages: [{ sequence_number: 2, consensus_timestamp: "2.0", message: "" }],
      links: { next: null },
    });
  }) as typeof fetch;
  try {
    const messages = await listTopicMessages("0.0.1");
    assert(messages.length === 2, `expected 2 messages across pages, got ${messages.length}`);
    assert(seen[1].startsWith("https://testnet.mirrornode.hedera.com/api/v1/"), "relative next link is made absolute");
  } finally {
    globalThis.fetch = realFetch;
  }
  console.log("mirror pagination with relative next links: ok");
}

async function testSafeSubmit() {
  const dir = await mkdtemp(join(tmpdir(), "moven-"));
  const file = join(dir, "pending.jsonl");
  const client = {} as Client;
  const certificate = { type: "moven-probe-certificate", result: "pass" };

  const failed = await submitCertificateSafe(client, "0.0.1", certificate, {
    submit: async () => {
      throw new Error("BUSY");
    },
    file,
  });
  assert(certificateFailed(failed), "a failed submit returns an error outcome instead of throwing");
  const saved = (await readFile(file, "utf8")).trim().split("\n");
  assert(saved.length === 1 && JSON.parse(saved[0]).certificate.result === "pass", "failed certificate is saved locally");

  let submits = 0;
  const ok: CertificateSubmitResult = {
    topicId: "0.0.1",
    sequence: "5",
    transactionId: "0.0.2@1.2",
    hashscanTopic: "t",
    hashscanTransaction: "x",
    hashscanMessage: "m",
  };
  const posted = await submitCertificateSafe(client, "0.0.1", certificate, {
    submit: async () => {
      submits += 1;
      return ok;
    },
    file,
  });
  assert(!certificateFailed(posted) && posted.sequence === "5", "success passes through");
  assert(submits === 1, "a certificate is submitted once, never retried here");
  console.log("certificate submit never throws, saves a copy, and never double posts: ok");

  let rejected = 0;
  for (const bad of ["", "ftp://x", "not a url", "http://user:pw@host/"]) {
    try {
      assertHttpUrl(bad);
    } catch {
      rejected += 1;
    }
  }
  assert(rejected === 4, "bad probe urls are rejected");
  assert(assertHttpUrl("http://127.0.0.1:3013/resource").startsWith("http://127.0.0.1:3013/"), "good url accepted");
  console.log("probe url validation (used before payment): ok");
}

async function testLastGood() {
  let mode: "ok" | "fail" | "slow" = "ok";
  let n = 0;
  const load = withLastGood(async () => {
    if (mode === "fail") {
      throw new Error("mirror down");
    }
    if (mode === "slow") {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    n += 1;
    return { n };
  }, 100);

  const first = await load();
  assert(!first.stale && first.value.n === 1, "fresh value is not stale");
  mode = "fail";
  const second = await load();
  assert(second.stale && second.value.n === 1 && /mirror down/.test(second.staleReason ?? ""), "failure serves the last good value");
  mode = "slow";
  const third = await load();
  assert(third.stale && third.value.n === 1, "a slow source serves the last good value");

  const neverLoaded = withLastGood(async () => {
    throw new Error("down at start");
  });
  let threw = false;
  try {
    await neverLoaded();
  } catch {
    threw = true;
  }
  assert(threw, "with no good data yet, the error is reported");
  console.log("dashboard data falls back to the last good copy: ok");

  const taken = await listenOrExplain(express(), 0, "PORT");
  const port = (taken.address() as { port: number }).port;
  let message = "";
  try {
    await listenOrExplain(express(), port, "PORT");
  } catch (error) {
    message = error instanceof Error ? error.message : "";
  } finally {
    taken.close();
  }
  assert(/already in use/.test(message) && message.includes("PORT="), `clear port message, got: ${message}`);
  console.log("port in use gives a clear message: ok");
}

function testEnvChecks() {
  const good = {
    OPERATOR_ID: "0.0.123",
    OPERATOR_KEY: "k",
    GROQ_API_KEY: "g",
    AI_PROVIDER: "groq",
  };
  assert(environmentIssues(good).length === 0, "a good environment has no issues");

  const missing = environmentIssues({});
  assert(missing.filter((i) => i.level === "fail").length === 2, "missing operator id and key fail");

  const payerHalf = environmentIssues({ ...good, PAYER_ID: "0.0.9" });
  assert(payerHalf.some((i) => i.level === "fail" && /PAYER_ID and PAYER_KEY/.test(i.message)), "payer id without key fails");

  const badIds = environmentIssues({ ...good, OPERATOR_ID: "abc", HCS_TOPIC_ID: "x", PORT: "99999", AI_COST_HBAR: "-1" });
  assert(badIds.filter((i) => i.level === "fail").length === 4, "bad id, topic, port, and cost fail");

  const typo = environmentIssues({ ...good, AI_PROVIDER: "grok" });
  assert(typo.some((i) => i.level === "warn" && /not recognised/.test(i.message)), "provider typo warns");

  const noKeys = environmentIssues({ OPERATOR_ID: "0.0.1", OPERATOR_KEY: "k" });
  assert(noKeys.some((i) => /rule-based/.test(i.message)), "no AI keys warns about rule-based reports");

  const dup = envFileIssues("PAYER_ID=\nPAYER_KEY=\nPAYER_ID=0.0.5\n", {});
  assert(dup.some((i) => /PAYER_ID appears 2 times/.test(i.message)), "duplicate keys warn");

  const shadow = envFileIssues("OPERATOR_ID=0.0.77665\n", { OPERATOR_ID: "0.0.99887" });
  assert(shadow.some((i) => /overrides \.env/.test(i.message)), "a shell value that overrides .env warns");
  const same = envFileIssues("OPERATOR_ID=0.0.77665\n", { OPERATOR_ID: "0.0.77665" });
  assert(same.length === 0, "matching shell and .env values do not warn");

  const text = JSON.stringify([...dup, ...shadow, ...badIds]);
  assert(!text.includes("99887") && !text.includes("77665"), "messages never include values");
  console.log("startup environment checks: ok");
}

async function main() {
  testEnvChecks();
  testHostedDemoTarget();
  await testColdStartAndWarmup();
  await testLastGood();
  await testSafeSubmit();
  await testRetry();
  await testFacilitator();
  await testMirrorPagination();
  console.log("HARDENING_TEST_OK");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Hardening tests failed.");
  process.exit(1);
});
