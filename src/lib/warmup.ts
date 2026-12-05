import { fetchWithTimeout } from "./retry";

export type WarmResult = { url: string; ok: boolean; status?: number; ms: number };

/** One cheap unpaid GET. Any HTTP answer counts, because the goal is only to wake a cold host. Never throws. */
export async function warmUrl(url: string, options: { timeoutMs?: number; fetchFn?: typeof fetch } = {}): Promise<WarmResult> {
  const started = Date.now();
  try {
    const response = await fetchWithTimeout(
      url,
      { method: "GET", headers: { Accept: "application/json" } },
      options.timeoutMs ?? 10_000,
      options.fetchFn,
    );
    return { url, ok: true, status: response.status, ms: Date.now() - started };
  } catch {
    return { url, ok: false, ms: Date.now() - started };
  }
}

/** The /health page of a url's host, which Moven and the demo target both serve. */
export function healthUrlFor(url: string): string | undefined {
  try {
    return new URL("/health", url).toString();
  } catch {
    return undefined;
  }
}

export async function warmHosts(urls: string[], options: { timeoutMs?: number; fetchFn?: typeof fetch } = {}): Promise<WarmResult[]> {
  const targets = [...new Set(urls.map(healthUrlFor).filter((item): item is string => Boolean(item)))];
  return Promise.all(targets.map((url) => warmUrl(url, options)));
}
