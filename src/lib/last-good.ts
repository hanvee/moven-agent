export type LastGood<T> = {
  value: T;
  stale: boolean;
  staleReason?: string;
};

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("The data source took too long to answer.")), ms);
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}

/**
 * Wrap a loader so a slow or failing source returns the last good value (marked stale)
 * instead of an error. If nothing has loaded yet, the error is thrown.
 */
export function withLastGood<T>(load: () => Promise<T>, timeoutMs = 25_000): () => Promise<LastGood<T>> {
  let cached: { value: T } | undefined;
  return async () => {
    try {
      const value = await withTimeout(load(), timeoutMs);
      cached = { value };
      return { value, stale: false };
    } catch (error) {
      if (cached) {
        const detail = error instanceof Error ? error.message : "The data source failed.";
        return { value: cached.value, stale: true, staleReason: detail };
      }
      throw error;
    }
  };
}
