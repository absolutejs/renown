import {
  recordRenownProblem,
  recordRenownSuccess,
  type RenownFailureKind,
  type RenownHealthSeries,
} from "./outsideHealthLog.ts";

/** An outside service (GitHub, npm, the anchor adapter) couldn't answer: it
 *  timed out, couldn't be reached, rate limited, refused the app's token, or
 *  failed. Callers keep what they had instead of treating this as "none". */
export class OutsideServiceError extends Error {
  constructor(
    readonly service: RenownHealthSeries,
    readonly kind: RenownFailureKind,
    readonly status: number,
    message: string,
    options?: ErrorOptions & { retryAt?: number },
  ) {
    super(message, options);
    this.name = "OutsideServiceError";
    if (options?.retryAt !== undefined) this.retryAt = options.retryAt;
  }
  /** When a rate limit says it lifts (epoch ms), from GitHub's
   *  x-ratelimit-reset or a retry-after header. */
  readonly retryAt?: number;
}

const retryAtOf = (response: Response) => {
  const after = Number(response.headers.get("retry-after"));
  if (after > 0) return Date.now() + after * 1000;
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  return reset > 0 ? reset * 1000 : undefined;
};

const NAMES: Record<RenownHealthSeries, string> = {
  github: "GitHub",
  npm: "The npm registry",
  onchain: "The anchor adapter",
};

const kindOf = (response: Response): RenownFailureKind => {
  const { status, headers } = response;
  if (status === 429) return "busy";
  // GitHub reports rate limits as 403 with remaining 0 or a retry-after.
  if (
    status === 403 &&
    (headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after"))
  )
    return "busy";
  if (status === 401) return "credentials";
  if (status === 403) return "permission";
  if (status === 408 || status === 504) return "timeout";
  if (status >= 500) return "down";
  return "rejected";
};

const timedOut = (error: unknown) =>
  error instanceof Error &&
  (error.name === "TimeoutError" || error.name === "AbortError");

const rateLimited = (response: Response) =>
  response.status === 429 ||
  (response.status === 403 &&
    (response.headers.get("x-ratelimit-remaining") === "0" ||
      response.headers.has("retry-after")));

/** Records a call made without outsideFetch (where the caller needs the raw
 *  response, e.g. to read rate-limit reset headers). `response` is null when
 *  the fetch threw `error`. */
export const recordOutsideResponse = (
  service: RenownHealthSeries,
  operation: string,
  response: Response | null,
  error?: unknown,
  expected: readonly number[] = [],
) => {
  if (!response)
    return recordRenownProblem(service, operation, timedOut(error) ? "timeout" : "down");
  if (response.ok || (expected.includes(response.status) && !rateLimited(response)))
    return recordRenownSuccess(service, operation);
  recordRenownProblem(service, operation, kindOf(response));
};

/**
 * Fetches an outside service and records the outcome for /api/admin/health.
 * Answers with an OK status, or one listed in `expected` (a 404 for a missing
 * repository, a 422 for a search about a login GitHub doesn't know, a 401 for
 * a user's own expired token), are returned; anything else throws an
 * OutsideServiceError. Expected answers count as the service working; a rate
 * limit is never expected, even as a 403.
 */
export const outsideFetch = async (
  service: RenownHealthSeries,
  operation: string,
  url: string | URL,
  init: RequestInit & { expected?: readonly number[] } = {},
) => {
  const { expected = [], ...request } = init;
  let response: Response;
  try {
    response = await fetch(url, request);
  } catch (error) {
    recordOutsideResponse(service, operation, null, error);
    const late = timedOut(error);
    throw new OutsideServiceError(
      service,
      late ? "timeout" : "down",
      0,
      `${NAMES[service]} ${late ? "didn't answer in time" : "couldn't be reached"}`,
      { cause: error },
    );
  }
  recordOutsideResponse(service, operation, response, undefined, expected);
  if (response.ok || (expected.includes(response.status) && !rateLimited(response)))
    return response;
  const kind = kindOf(response);
  await response.body?.cancel().catch(() => undefined);
  const retryAt = kind === "busy" ? retryAtOf(response) : undefined;
  throw new OutsideServiceError(
    service,
    kind,
    response.status,
    kind === "busy"
      ? `${NAMES[service]} is rate limiting`
      : `${NAMES[service]} answered HTTP ${response.status}`,
    retryAt === undefined ? undefined : { retryAt },
  );
};

/** Reads a JSON body, treating an unreadable one as the service failing. */
export const outsideJson = async <T>(
  service: RenownHealthSeries,
  operation: string,
  response: Response,
): Promise<T> => {
  try {
    return (await response.json()) as T;
  } catch (error) {
    recordRenownProblem(service, operation, "protocol");
    throw new OutsideServiceError(
      service,
      "protocol",
      response.status,
      `${NAMES[service]} answered something unreadable`,
      { cause: error },
    );
  }
};

/** Who a user's GitHub token belongs to. A rejected token is the user's
 *  problem and says so; GitHub failing says that instead of blaming the
 *  token. */
export const githubUserFromToken = async (
  token: string,
): Promise<
  { user: { id?: number | string; login?: string }; response: Response } | { error: string }
> => {
  try {
    const response = await outsideFetch("github", "user", "https://api.github.com/user", {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "renown",
      },
      signal: AbortSignal.timeout(10_000),
      expected: [401],
    });
    if (response.status === 401) {
      await response.body?.cancel().catch(() => undefined);
      return { error: "invalid or expired github token" };
    }
    return {
      response,
      user: await outsideJson<{ id?: number | string; login?: string }>("github", "user", response),
    };
  } catch (error) {
    if (!(error instanceof OutsideServiceError)) throw error;
    return {
      error:
        error.kind === "busy"
          ? "GitHub is rate limiting right now; try again in a few minutes"
          : "GitHub couldn't be reached to check the token; try again shortly",
    };
  }
};
