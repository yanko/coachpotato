/**
 * The LAN smoke's "no failed requests" verdict, kept pure so it can be unit-tested.
 *
 * Chromium sometimes cancels a request and issues it again, for instance a module preload that
 * races the module script, or every in-flight request when the runner's network changes
 * (net::ERR_NETWORK_CHANGED). Such a cancellation is harmless only if the same URL also loaded
 * with 200 during the run. Every other failure counts: a URL that never succeeded, any other
 * network error, and any 4xx/5xx response, except the few the app gives on purpose (EXPECTED).
 *
 * Chromium doesn't always reissue a request it cancelled, so the URL never gets its 200.
 * `retryable` says the only problems are such cancellations: the smoke then reloads the page
 * once and judges both loads together (still: every URL must load with 200 at least once).
 */

/** Errors that mean "cancelled", not "broken". */
export const CANCELLED = ["net::ERR_NETWORK_CHANGED", "net::ERR_ABORTED"];

/**
 * Error statuses that are the app's normal answer, by exact path and status: the signed-out
 * login page asks who is signed in and gets 401. Keep this list short and exact.
 */
export const EXPECTED = [{ path: "/api/auth/me", status: 401 }];

const expected = (r) => {
  const path = new URL(r.url).pathname;
  return EXPECTED.some((e) => e.path === path && e.status === r.status);
};

/**
 * @param {{ url: string, status: number }[]} responses every response seen in the run
 * @param {{ url: string, error: string }[]} failures every request that failed in the run
 */
export function judgeRequests(responses, failures) {
  const loaded = new Set(responses.filter((r) => r.status === 200).map((r) => r.url));
  const problems = [];
  const ignored = [];
  let hard = 0;
  for (const r of responses) {
    if (r.status >= 400 && !expected(r)) {
      problems.push(`${r.url} (HTTP ${r.status})`);
      hard++;
    }
  }
  for (const f of failures) {
    const line = `${f.url} (${f.error})`;
    if (CANCELLED.includes(f.error) && loaded.has(f.url)) ignored.push(line);
    else {
      problems.push(line);
      if (!CANCELLED.includes(f.error)) hard++;
    }
  }
  const ok = problems.length === 0;
  return { ok, problems, ignored, retryable: !ok && hard === 0 };
}
