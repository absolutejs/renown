import { OutsideServiceError, outsideFetch, outsideJson } from "./outside.ts";
// Server-verified skill XP — recomputes a player's per-skill XP from their real GitHub commits so
// the /top?skill board ranks GitHub-scored skill XP instead of self-reported players.skill_xp
// (see docs/trust-model.md). Reuses the EXACT routing the local engine uses: core/craftScore.ts
// scores each commit, then core/skills.ts `awardCraft` routes that into per-skill XP — so verified
// skill XP matches what the CLI would compute, just over commits the server fetched itself.
//
// A consistent recent-window SAMPLE (not all-time): everyone is sampled the same way, the server
// uses its own token, and nothing is taken from the client — so it can't be spoofed. Per-repo
// importance (stars/oss/owner) is fetched (cached per repo) so the project multiplier applies and
// the opensource/stargazing/foreign skills train too — matching the local engine. The 10 agent-*
// skills are excluded (no GitHub signal).
import { scoreCommitData } from "@absolutejs/renown-core/craftScore";
import { awardCraft } from "@absolutejs/renown-core/skills";
import type { CraftResult } from "@absolutejs/renown-core/craft";
import { repoImportance, type RepoImportance } from "./repoScore.ts";

const GH = "https://api.github.com";
const headers = (token?: string): Record<string, string> => ({
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
  "user-agent": "renown",
  ...(token ? { authorization: `Bearer ${token}` } : {}),
});
const searchHeaders = (token?: string) => ({ ...headers(token), accept: "application/vnd.github.cloak-preview+json" });

type SearchItem = { sha?: string; repository?: { full_name?: string }; commit?: { author?: { date?: string }; message?: string } };

export const computeVerifiedSkillXp = async (login: string, token = process.env.GITHUB_TOKEN, sample = 20): Promise<Record<string, number>> => {
  const ledger: Record<string, number> = {};
  // GitHub failing (rate limit, outage) throws an OutsideServiceError: the caller keeps the
  // stored skills, since a ledger from a partial sample would overwrite them with less.
  let stopped: OutsideServiceError | undefined;
  const sr = await outsideFetch("github", "commit-search", `${GH}/search/commits?q=${encodeURIComponent(`author:${login}`)}&sort=committer-date&order=desc&per_page=${Math.min(100, sample)}`, { headers: searchHeaders(token), signal: AbortSignal.timeout(15_000), expected: [422] });
  if (sr.status === 422) return ledger;
  const items = ((await outsideJson<{ items?: SearchItem[] }>("github", "commit-search", sr)).items ?? []).slice(0, sample);
  // Repo importance (stars/oss/owner) per unique repo, fetched once and shared across workers,
  // so the project-importance multiplier applies (matching the local engine) and the
  // opensource / stargazing / foreign skills train. myOwners = [login] → a repo the player
  // doesn't own counts as "foreign".
  const metaCache = new Map<string, Promise<RepoImportance | null>>();
  const metaFor = (fullName: string) => {
    let p = metaCache.get(fullName);
    if (!p) { const [o, ...rest] = fullName.split("/"); p = repoImportance(o, rest.join("/"), token); metaCache.set(fullName, p); }
    return p;
  };
  const queue = items.slice();
  const worker = async () => {
    while (queue.length > 0) {
      const it = queue.shift();
      if (!it?.sha || !it.repository?.full_name) continue;
      try {
        // A commit GitHub no longer has (deleted repo, rewritten history) is dropped.
        const r = await outsideFetch("github", "commit", `${GH}/repos/${it.repository.full_name}/commits/${it.sha}`, { headers: headers(token), signal: AbortSignal.timeout(15_000), expected: [404, 409, 422] });
        if (!r.ok) continue;
        const j = (await r.json()) as { commit?: { message?: string; author?: { date?: string } }; files?: Array<{ filename?: string; additions?: number }> };
        const files = (j.files ?? []).map((f) => ({ path: f.filename ?? "", additions: f.additions ?? 0 })).filter((f) => f.path);
        const meta = await metaFor(it.repository.full_name);
        const scored = scoreCommitData({ subject: (j.commit?.message ?? "").split("\n")[0], files, meta: meta ? { stars: meta.stars, oss: meta.oss, owner: meta.owner } : null, myOwners: [login], recentFps: [], craftXpToday: 0 });
        const cr: CraftResult = {
          xp: scored.xp, lines: scored.lines, oss: scored.oss, ext: scored.ext, stars: scored.stars,
          langs: scored.langs, paths: scored.paths, hasTests: scored.hasTests, subject: scored.subject,
          committedAt: new Date(j.commit?.author?.date ?? it.commit?.author?.date ?? 0).getTime(), breakdown: scored.breakdown,
          repoVisibility: meta ? (meta.private ? "private" : "public") : "unknown",
        };
        for (const [id, x] of Object.entries(awardCraft(cr))) {
          if (id.startsWith("agent-")) continue;   // not GitHub-verifiable
          ledger[id] = (ledger[id] ?? 0) + x;
        }
      } catch (error) {
        if (error instanceof OutsideServiceError) { stopped ??= error; queue.length = 0; }
        // anything else: drop this commit
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker(), worker()]);
  if (stopped) throw stopped;
  return ledger;
};
