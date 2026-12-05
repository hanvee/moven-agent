export async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Run `fn` up to `attempts` times with a growing pause. Throws the last error. */
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: { attempts?: number; delayMs?: number } = {},
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const delayMs = options.delayMs ?? 500;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        await sleep(delayMs * attempt);
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("The request failed.");
}

/** fetch with a timeout, so a slow server cannot hang a probe. */
export function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 10_000,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  return fetchFn(url, { ...init, signal: init.signal ?? AbortSignal.timeout(timeoutMs) });
}

/** GET JSON with a timeout and retries on network errors and HTTP 429 or 5xx. */
export async function getJsonWithRetry<T>(
  url: string,
  options: { attempts?: number; delayMs?: number; timeoutMs?: number; fetchFn?: typeof fetch } = {},
): Promise<T> {
  return withRetry(
    async () => {
      const response = await fetchWithTimeout(url, {}, options.timeoutMs ?? 10_000, options.fetchFn);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} from ${new URL(url).host}`);
      }
      return (await response.json()) as T;
    },
    { attempts: options.attempts, delayMs: options.delayMs },
  );
}
