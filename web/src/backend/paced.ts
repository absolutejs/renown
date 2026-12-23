import { OutsideServiceError } from "./outside.ts";

export type PacedOptions = {
  /** Pause between items, so a batch stays under a per-minute rate limit. */
  spacingMs: number;
  /** The longest a rate limit's announced reset is waited out before the
   *  batch stops and leaves the rest for the next run. */
  maxWaitMs: number;
  /** For tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

export type PacedResult = { done: number; failed: number; stopped: boolean };

/**
 * Runs a scheduled batch one item at a time, spaced so it fits an outside
 * service's rate limit (GitHub search allows 30 calls a minute). When the
 * service still rate limits, waits until the reset it announced, then retries
 * that item once; if no reset is given, or it is too far off, the batch stops
 * and the remaining items stay due for the next run. Other failures are left
 * to `run` (it logs and moves on).
 */
export const runPaced = async <T>(
  items: readonly T[],
  run: (item: T) => Promise<void>,
  options: PacedOptions,
): Promise<PacedResult> => {
  const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
  const now = options.now ?? Date.now;
  const result: PacedResult = { done: 0, failed: 0, stopped: false };
  for (const [index, item] of items.entries()) {
    if (index > 0) await sleep(options.spacingMs);
    for (let attempt = 0; ; attempt++) {
      try {
        await run(item);
        result.done++;
        break;
      } catch (error) {
        const limited = error instanceof OutsideServiceError && error.kind === "busy";
        if (!limited) {
          result.failed++;
          break;
        }
        const wait = error.retryAt === undefined ? Infinity : error.retryAt - now() + 1000;
        if (attempt > 0 || wait > options.maxWaitMs) {
          result.stopped = true;
          return result;
        }
        await sleep(Math.max(0, wait));
      }
    }
  }
  return result;
};
