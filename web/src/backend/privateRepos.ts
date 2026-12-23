import { githubUserFromToken, OutsideServiceError, outsideFetch, outsideJson } from "./outside.ts";
// Authenticated private-repository discovery. Private repository identities are deliberately
// fetched live from GitHub and returned only to the session owner; they are never inserted into
// projects/player_projects, logged, or mixed into public repository loaders.

const GH = "https://api.github.com";
const headers = (token: string) => ({
  authorization: `Bearer ${token}`,
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
  "user-agent": "renown",
});

type GithubRepo = {
  full_name?: string; name?: string; private?: boolean; stargazers_count?: number;
  pushed_at?: string | null; updated_at?: string | null; permissions?: { admin?: boolean; maintain?: boolean; push?: boolean; triage?: boolean; pull?: boolean };
  owner?: { login?: string };
};

const roleOf = (permissions: GithubRepo["permissions"]): string => {
  if (permissions?.admin) return "admin";
  if (permissions?.maintain) return "maintain";
  if (permissions?.push) return "write";
  if (permissions?.triage) return "triage";
  return "read";
};

type PrivateRepoPageOptions = { page?: number; perPage?: number; query?: string };

export const loadAccessiblePrivateRepos = async (token: string, allowedLogins: string[], options: PrivateRepoPageOptions = {}) => {
  const page = Math.max(1, Math.min(100, Math.floor(Number(options.page) || 1)));
  const perPage = Math.max(1, Math.min(50, Math.floor(Number(options.perPage) || 24)));
  const query = String(options.query ?? "").trim().slice(0, 100);
  // GitHub failing is said as such (and recorded for renown_github), not as a sign-in problem.
  const unavailable = (reason: string) => ({ repos: [], needsGithubAuth: false, reason, page, perPage, total: 0, totalPages: 0, hasMore: false, query });
  const found = await githubUserFromToken(token);
  if ("error" in found) {
    return found.error === "invalid or expired github token"
      ? { repos: [], needsGithubAuth: true, reason: "Sign in with GitHub to load private repositories.", page, perPage, total: 0, totalPages: 0, hasMore: false, query }
      : unavailable(found.error);
  }
  const { response: userResponse } = found;
  const login = String(found.user.login ?? "");
  if (!login || !allowedLogins.some((allowed) => allowed.toLowerCase() === login.toLowerCase())) {
    return { repos: [], needsGithubAuth: true, reason: "This session is not backed by one of your linked GitHub accounts.", page, perPage, total: 0, totalPages: 0, hasMore: false, query };
  }

  const grantedScopes = (userResponse.headers.get("x-oauth-scopes") ?? "").split(",").map((s) => s.trim().toLowerCase());
  const hasPrivateScope = grantedScopes.includes("repo");
  // Authenticated GitHub search covers private repositories the linked identity can access and
  // returns total_count, which gives the UI real numbered pages instead of a guessed next button.
  const search = query ? `${query} in:name is:private` : "is:private";
  const endpoint = `${GH}/search/repositories?q=${encodeURIComponent(search)}&sort=updated&order=desc&per_page=${perPage}&page=${page}`;
  let response: Response;
  try {
    response = await outsideFetch("github", "repo-search", endpoint, { headers: headers(token), signal: AbortSignal.timeout(20_000), expected: [401, 403, 422] });
  } catch (error) {
    if (!(error instanceof OutsideServiceError)) throw error;
    return unavailable(error.kind === "busy" ? "GitHub is rate limiting right now; try again in a few minutes." : "GitHub couldn't be reached to list private repositories; try again shortly.");
  }
  if (!response.ok) {
    await response.body?.cancel();
    return { repos: [], needsGithubAuth: true, reason: "GitHub did not allow private repository access. Reconnect GitHub to grant it.", page, perPage, total: 0, totalPages: 0, hasMore: false, query };
  }
  const payload = await outsideJson<GithubRepo[] | { items?: GithubRepo[]; total_count?: number }>("github", "repo-search", response);
  const rows = Array.isArray(payload) ? payload : (payload.items ?? []);
  const repos = rows.filter((repo) => repo.private && repo.full_name);
  const total = Array.isArray(payload) ? repos.length : Math.max(0, Number(payload.total_count ?? rows.length));
  // GitHub Repository Search exposes at most the first 1,000 matches.
  const totalPages = Math.ceil(Math.min(total, 1_000) / perPage);
  const hasMore = page < totalPages;

  const needsGithubAuth = !hasPrivateScope && repos.length === 0;
  return {
    login,
    page,
    perPage,
    total,
    totalPages,
    hasMore,
    query,
    needsGithubAuth,
    reason: needsGithubAuth ? "Reconnect GitHub once to grant private repository access." : null,
    repos: repos.map((repo) => {
      const key = repo.full_name!;
      const [owner, ...rest] = key.split("/");
      return {
        key, owner, repo: rest.join("/") || repo.name || key, name: repo.name || key,
        stars: repo.stargazers_count ?? 0, pushedAt: repo.pushed_at ?? null,
        updatedAt: repo.updated_at ?? null, role: roleOf(repo.permissions), private: true as const,
      };
    }),
  };
};
