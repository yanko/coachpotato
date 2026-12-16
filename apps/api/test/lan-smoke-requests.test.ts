/** The LAN smoke's "no failed requests" rule (scripts/lan-smoke-requests.mjs). */
import { describe, expect, it } from "vitest";
import { judgeRequests } from "../../../scripts/lan-smoke-requests.mjs";

const JS = "http://192.0.2.10:8080/assets/vendor.js";
const CSS = "http://192.0.2.10:8080/assets/index.css";

describe("LAN smoke: failed requests", () => {
  it("a reload's 200 clears an earlier cancellation of the same URL", () => {
    // First load: cancelled, never loaded. The reload's 200 is judged together with it.
    const failures = [{ url: JS, error: "net::ERR_NETWORK_CHANGED" }];
    expect(judgeRequests([], failures).retryable).toBe(true);
    expect(judgeRequests([{ url: JS, status: 200 }], failures).ok).toBe(true);
  });

  it("ignores a cancelled request whose URL also loaded with 200", () => {
    for (const error of ["net::ERR_NETWORK_CHANGED", "net::ERR_ABORTED"]) {
      const v = judgeRequests(
        [
          { url: JS, status: 200 },
          { url: CSS, status: 200 },
        ],
        [{ url: JS, error }],
      );
      expect(v).toEqual({
        ok: true,
        problems: [],
        ignored: [`${JS} (${error})`],
        retryable: false,
      });
    }
  });

  it("fails on a URL that never succeeds, cancelled or not", () => {
    // Cancelled, and no 200 for that URL (another URL's 200 doesn't count).
    expect(
      judgeRequests([{ url: CSS, status: 200 }], [{ url: JS, error: "net::ERR_NETWORK_CHANGED" }]),
    ).toMatchObject({
      ok: false,
      problems: [`${JS} (net::ERR_NETWORK_CHANGED)`],
      // Only a cancellation: the smoke may reload once, and judges both loads together.
      retryable: true,
    });
    // A 304 isn't a 200.
    expect(
      judgeRequests([{ url: JS, status: 304 }], [{ url: JS, error: "net::ERR_ABORTED" }]).ok,
    ).toBe(false);
    // Any other network error counts even when the URL loaded once.
    expect(
      judgeRequests([{ url: JS, status: 200 }], [{ url: JS, error: "net::ERR_CONNECTION_RESET" }]),
    ).toMatchObject({
      ok: false,
      problems: [`${JS} (net::ERR_CONNECTION_RESET)`],
      ignored: [],
      retryable: false,
    });
  });

  it("fails on any 4xx or 5xx, even when another attempt loaded", () => {
    const v = judgeRequests(
      [
        { url: JS, status: 200 },
        { url: JS, status: 503 },
        { url: CSS, status: 404 },
      ],
      [],
    );
    expect(v.ok).toBe(false);
    expect(v.retryable).toBe(false);
    expect(v.problems).toEqual([`${JS} (HTTP 503)`, `${CSS} (HTTP 404)`]);
    // A cancellation next to an HTTP error isn't retried either.
    expect(
      judgeRequests([{ url: CSS, status: 500 }], [{ url: JS, error: "net::ERR_ABORTED" }])
        .retryable,
    ).toBe(false);
  });

  it("allows only the listed expected answers, by exact path and status", () => {
    const me = "http://192.0.2.10:8080/api/auth/me";
    expect(judgeRequests([{ url: me, status: 401 }], []).ok).toBe(true);
    expect(judgeRequests([{ url: me, status: 500 }], []).ok).toBe(false);
    expect(judgeRequests([{ url: "http://192.0.2.10:8080/api/users", status: 401 }], []).ok).toBe(
      false,
    );
  });

  it("passes a clean run", () => {
    expect(judgeRequests([{ url: JS, status: 200 }], [])).toEqual({
      ok: true,
      problems: [],
      ignored: [],
      retryable: false,
    });
  });
});
