/**
 * Runs `worker` over `items` with at most `concurrency` in flight, starting them in order.
 * Resolves once every started worker has settled. A worker that throws does not stop the others
 * (workers are expected to record their own failures); `shouldStop` is checked before each start,
 * so already-running workers finish but no new ones begin.
 */
export async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
  shouldStop: () => boolean = () => false,
): Promise<void> {
  let next = 0;
  const lanes = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
  await Promise.all(
    Array.from({ length: lanes }, async () => {
      while (!shouldStop()) {
        const index = next++;
        if (index >= items.length) return;
        try {
          await worker(items[index], index);
        } catch {
          // The worker owns its error handling; one failure must not starve the rest of the queue.
        }
      }
    }),
  );
}

/** HTTP statuses worth retrying: the request may well succeed a moment later. */
export const isRetryableStatus = (status: number): boolean => status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 504);

/** 600 ms, 1.2 s, 2.4 s … capped at 8 s. */
export const backoffMs = (attempt: number, baseMs = 600): number => Math.min(baseMs * 2 ** Math.max(0, attempt), 8000);
