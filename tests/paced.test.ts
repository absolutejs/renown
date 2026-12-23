import { afterEach, expect, test } from "bun:test";
import { outsideFetch, OutsideServiceError } from "../web/src/backend/outside.ts";
import { runPaced } from "../web/src/backend/paced.ts";

const busy = (retryAt?: number) =>
  new OutsideServiceError("github", "busy", 403, "GitHub is rate limiting", retryAt === undefined ? undefined : { retryAt });
const clock = () => {
  let t = 1_000_000;
  const slept: number[] = [];
  return { slept, now: () => t, sleep: async (ms: number) => { slept.push(ms); t += ms; } };
};

test("items run one at a time, spaced", async () => {
  const c = clock();
  const seen: number[] = [];
  const result = await runPaced([1, 2, 3], async (n) => { seen.push(n); }, { spacingMs: 10_000, maxWaitMs: 90_000, ...c });
  expect(seen).toEqual([1, 2, 3]);
  expect(c.slept).toEqual([10_000, 10_000]);
  expect(result).toEqual({ done: 3, failed: 0, stopped: false });
});

test("a rate limit with a near reset is waited out and the item retried", async () => {
  const c = clock();
  let calls = 0;
  const result = await runPaced(["a", "b"], async () => {
    if (++calls === 1) throw busy(c.now() + 30_000);
  }, { spacingMs: 10_000, maxWaitMs: 90_000, ...c });
  expect(result).toEqual({ done: 2, failed: 0, stopped: false });
  expect(c.slept).toEqual([31_000, 10_000]);
});

test("a far or unknown reset, or a second rate limit, stops the batch", async () => {
  for (const retryAt of [undefined, 1_000_000 + 600_000]) {
    const c = clock();
    const seen: string[] = [];
    const result = await runPaced(["a", "b", "c"], async (x) => { seen.push(x); if (x === "b") throw busy(retryAt); }, { spacingMs: 1, maxWaitMs: 90_000, ...c });
    expect(result).toEqual({ done: 1, failed: 0, stopped: true });
    expect(seen).toEqual(["a", "b"]);
  }
  const c = clock();
  const result = await runPaced(["a", "b"], async () => { throw busy(c.now() + 5_000); }, { spacingMs: 1, maxWaitMs: 90_000, ...c });
  expect(result).toEqual({ done: 0, failed: 0, stopped: true });
});

test("other failures are counted and the batch goes on", async () => {
  const c = clock();
  const result = await runPaced([1, 2, 3], async (n) => { if (n === 2) throw new Error("db"); }, { spacingMs: 1, maxWaitMs: 1, ...c });
  expect(result).toEqual({ done: 2, failed: 1, stopped: false });
});

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("a GitHub rate limit carries when it lifts", async () => {
  const reset = Math.floor(Date.now() / 1000) + 40;
  globalThis.fetch = (async () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) } })) as unknown as typeof fetch;
  await expect(outsideFetch("github", "search", "https://api.github.com/search/issues")).rejects.toMatchObject({ kind: "busy", retryAt: reset * 1000 });
  globalThis.fetch = (async () => new Response("", { status: 429, headers: { "retry-after": "7" } })) as unknown as typeof fetch;
  const error = await outsideFetch("npm", "search", "https://registry.npmjs.org/x").catch((e: unknown) => e) as OutsideServiceError;
  expect(error.retryAt! - Date.now()).toBeGreaterThan(5_000);
});
