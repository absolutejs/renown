import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fetchCrossRepoPrsCount, fetchPackageDownloads, fetchPrCounts, fetchPrReviewsCount } from "../web/src/backend/merit.ts";
import { githubUserFromToken, OutsideServiceError } from "../web/src/backend/outside.ts";
import { clearRenownHealthLog, createRenownHealthChecks } from "../web/src/backend/outsideHealth.ts";
import { renownCounts, renownHealthEvents } from "../web/src/backend/outsideHealthLog.ts";
import { fetchRepoImportance, repoImportance } from "../web/src/backend/repoScore.ts";
import { computeVerifiedSkillXp } from "../web/src/backend/skillScore.ts";
import { fetchRecentCommits } from "../web/src/backend/substance.ts";

const originalFetch = globalThis.fetch;
const answer = (respond: (url: string) => Response | Promise<Response>) => {
  globalThis.fetch = (async (input: string | URL | Request) => respond(String(input instanceof Request ? input.url : input))) as typeof fetch;
};
const rateLimited = () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
const kinds = (series: "github" | "npm" | "onchain") => renownHealthEvents(series).map(({ key, kind }) => `${key}:${kind}`);

beforeEach(clearRenownHealthLog);
afterEach(() => { globalThis.fetch = originalFetch; });

describe("merit signals never answer 0 for an outage", () => {
  test("a rate limit throws (so the stored merit stays) and is recorded as busy", async () => {
    answer(rateLimited);
    await expect(fetchPrReviewsCount("alex", "t")).rejects.toBeInstanceOf(OutsideServiceError);
    await expect(fetchCrossRepoPrsCount("alex", "t")).rejects.toMatchObject({ kind: "busy" });
    await expect(fetchPrCounts("alex", "t")).rejects.toMatchObject({ kind: "busy" });
    expect(renownCounts("github", "search", 0).failed).toBeGreaterThanOrEqual(3);
    expect(kinds("github").every((entry) => entry === "search:busy")).toBe(true);
  });

  test("an unknown login (422) is an honest 0; real answers are counted", async () => {
    answer(() => new Response("{}", { status: 422 }));
    expect(await fetchPrReviewsCount("ghost", "t")).toBe(0);
    answer(() => Response.json({ total_count: 7 }));
    expect(await fetchPrCounts("alex", "t")).toEqual({ authored: 7, merged: 7 });
    expect(renownCounts("github", "search", 0)).toMatchObject({ failed: 0 });
  });

  test("npm down throws; a package with no download data (404) counts 0", async () => {
    answer(() => new Response("", { status: 503 }));
    await expect(fetchPackageDownloads("alex")).rejects.toMatchObject({ service: "npm", kind: "down" });
    answer((url) =>
      url.includes("/-/v1/search")
        ? Response.json({ objects: [{ package: { name: "a" } }, { package: { name: "@s/b" } }] })
        : url.includes("@s/b")
          ? new Response("{}", { status: 404 })
          : Response.json({ a: { downloads: 12 } }));
    expect(await fetchPackageDownloads("alex")).toBe(12);
  });
});

describe("GitHub token lookups", () => {
  test("a rejected token blames the token; GitHub failing says so", async () => {
    answer(() => new Response("{}", { status: 401 }));
    expect(await githubUserFromToken("bad")).toEqual({ error: "invalid or expired github token" });
    expect(kinds("github")).toEqual(["user:success"]);
    answer(() => new Response("", { status: 502 }));
    expect(await githubUserFromToken("good")).toEqual({ error: "GitHub couldn't be reached to check the token; try again shortly" });
    answer(rateLimited);
    expect(await githubUserFromToken("good")).toEqual({ error: "GitHub is rate limiting right now; try again in a few minutes" });
    answer(() => Response.json({ id: 42, login: "alex" }));
    expect(await githubUserFromToken("good")).toMatchObject({ user: { id: 42, login: "alex" } });
  });
});

describe("scores computed from samples keep the stored value on outage", () => {
  const search = Response.json({ items: [1, 2, 3, 4, 5, 6].map((n) => ({ sha: `s${n}`, repository: { full_name: "o/r" }, commit: { message: "m" } })) });

  test("skill XP throws when GitHub rate limits midway, instead of a smaller ledger", async () => {
    let commits = 0;
    answer((url) => {
      if (url.includes("/search/commits")) return search.clone();
      if (url.endsWith("/repos/o/r")) return Response.json({ private: false, stargazers_count: 3 });
      return ++commits > 2 ? rateLimited() : Response.json({ commit: { message: "feat: x" }, files: [{ filename: "a.ts", additions: 10 }] });
    });
    await expect(computeVerifiedSkillXp("alex", "t")).rejects.toMatchObject({ kind: "busy" });
  });

  test("substance throws on outage and drops only commits GitHub no longer has", async () => {
    answer((url) => (url.includes("/search/commits") ? search.clone() : new Response("", { status: 500 })));
    await expect(fetchRecentCommits("author:alex", 6, "t")).rejects.toMatchObject({ kind: "down" });
    answer((url) =>
      url.includes("/search/commits")
        ? search.clone()
        : url.endsWith("/s1")
          ? new Response("{}", { status: 404 })
          : Response.json({ stats: { additions: 1, deletions: 0 }, commit: { message: "m" } }));
    expect(await fetchRecentCommits("author:alex", 6, "t")).toHaveLength(5);
  });

  test("repo importance stays fail-closed for privacy, but the outage is recorded", async () => {
    answer(() => new Response("", { status: 503 }));
    expect(await fetchRepoImportance("o", "gone-" + Date.now())).toBeNull();
    await expect(repoImportance("o", "gone2-" + Date.now())).rejects.toMatchObject({ kind: "down" });
    expect(kinds("github")).toEqual(["repo:down", "repo:down"]);
  });
});

test("renown_github fails after repeated rate limits and says why", async () => {
  answer(rateLimited);
  for (let i = 0; i < 3; i++) await fetchPrReviewsCount("alex", "t").catch(() => undefined);
  const github = createRenownHealthChecks({ graceMs: 0 }).find((check) => check.name === "renown_github");
  const result = await github!.check();
  expect(result.status).toBe("fail");
  expect(result.message).toContain("it is rate limiting");
});
