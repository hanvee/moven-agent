import { assertFacilitatorSupportsHedera } from "../lib/facilitator";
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

async function main() {
  await testRetry();
  await testFacilitator();
  await testMirrorPagination();
  console.log("HARDENING_TEST_OK");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Hardening tests failed.");
  process.exit(1);
});
