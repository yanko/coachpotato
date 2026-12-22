#!/usr/bin/env node
/**
 * LAN smoke test: loads a running Coach Potato through a non-localhost plain-HTTP address in
 * Chromium, the way a browser on the LAN does, and checks the UI actually renders.
 *
 *   node scripts/lan-smoke.mjs --url http://<lan-or-bridge-ip>:<port>
 *
 * Browsers treat localhost as a secure origin and exempt it from `upgrade-insecure-requests`,
 * so tests against localhost can't catch a policy that blanks the page on a LAN IP (the v0.1.0
 * bug). The URL must therefore not be localhost. The instance should be fresh: the script
 * creates the first admin through the API, then expects the login page.
 *
 * Checks: no CSP `upgrade-insecure-requests` and no HSTS on the page; every JS/CSS asset loads
 * over plain http from the same origin; no failed requests (a cancelled request counts only if
 * its URL never loaded; see lan-smoke-requests.mjs); the login page renders; Swagger UI
 * (/api/docs) renders. With --expect-version/--expect-commit (CI passes the build args): the
 * login page shows the version, /api/about reports that build, and the About dialog opens and
 * copies diagnostics (plain http has no async clipboard API; the fallback must work).
 * Cross-platform: plain Node + the Playwright already in apps/web.
 */
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { aboutChecks, cookieOf } from "./about-check.mjs";
import { judgeRequests } from "./lan-smoke-requests.mjs";

const root = join(import.meta.dirname, "..");
const { values: opt } = parseArgs({
  options: {
    url: { type: "string" },
    "timeout-s": { type: "string", default: "120" },
    "expect-version": { type: "string" },
    "expect-commit": { type: "string" },
  },
});
if (!opt.url) {
  console.error("usage: node scripts/lan-smoke.mjs --url http://<non-localhost address>:<port>");
  process.exit(64);
}
const base = new URL(opt.url);
if (base.protocol !== "http:")
  throw new Error("Use a plain http:// URL: that is the case under test.");
if (
  /^(localhost|127\.|\[::1\]$|::1$)/.test(base.hostname) ||
  base.hostname.endsWith(".localhost")
) {
  console.error(
    `${base.hostname} is exempt from upgrade-insecure-requests: use a LAN or bridge IP.`,
  );
  process.exit(64);
}
const origin = base.origin;
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  return ok;
};

// 1. Wait for the server, then create the first admin so "/" leads to the login page.
const deadline = Date.now() + Number(opt["timeout-s"]) * 1000;
let healthy = false;
while (!healthy && Date.now() < deadline) {
  try {
    healthy = (await fetch(`${origin}/api/health`)).ok;
  } catch {}
  if (!healthy) await new Promise((r) => setTimeout(r, 1000));
}
if (!check(`server answers at ${origin}`, healthy)) process.exit(1);
const password = randomBytes(18).toString("base64url");
const setup = await fetch(`${origin}/api/setup`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ username: "lansmoke", password }),
});
check("first-run admin created through the API", setup.status === 201, `HTTP ${setup.status}`);
const version = opt["expect-version"];
if (version) {
  const checks = await aboutChecks(origin, cookieOf(setup), {
    version,
    commit: (opt["expect-commit"] ?? "").toLowerCase(),
  });
  for (const [name, ok, detail] of checks) check(name, ok, detail);
}

// 2. The page as a LAN browser sees it.
const { chromium } = createRequire(join(root, "apps/web/package.json"))("@playwright/test");
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const failed = [];
  const responses = [];
  const assets = [];
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("requestfailed", (r) =>
    failed.push({ url: r.url(), error: r.failure()?.errorText ?? "unknown" }),
  );
  page.on("response", (r) => {
    responses.push({ url: r.url(), status: r.status() });
    if (/\.(js|css)(\?|$)/.test(r.url())) assets.push({ url: r.url(), status: r.status() });
  });
  /**
   * Load a page, wait for `ready`, and judge its requests. If the only problems are cancelled
   * requests that never got their 200 (see lan-smoke-requests.mjs), reload once and judge both
   * loads together.
   */
  async function loadAndJudge(path, ready) {
    const from = { responses: responses.length, failed: failed.length };
    const res = await page.goto(`${origin}${path}`, { waitUntil: "load" });
    const visible = async () => {
      try {
        await ready().waitFor({ state: "visible", timeout: 30_000 });
        return true;
      } catch {
        return false;
      }
    };
    let rendered = await visible();
    const judge = () => judgeRequests(responses.slice(from.responses), failed.slice(from.failed));
    let verdict = judge();
    if (verdict.retryable) {
      console.log(`note  ${path}: only cancelled requests failed; reloading once`);
      await page.reload({ waitUntil: "load" });
      rendered = await visible();
      verdict = judge();
    }
    return { res, rendered, verdict };
  }

  const app = await loadAndJudge("/", () => page.getByRole("button", { name: "Sign in" }));
  const res = app.res;
  const headers = res?.headers() ?? {};
  check(
    "no upgrade-insecure-requests in the page's CSP",
    !/upgrade-insecure-requests/.test(headers["content-security-policy"] ?? ""),
  );
  check("no Strict-Transport-Security header", !headers["strict-transport-security"]);
  check("login page renders (Sign in button visible)", app.rendered, page.url());
  const js = assets.filter((a) => /\.js(\?|$)/.test(a.url));
  check(
    "the JS bundle loads over plain http from the same origin",
    js.length > 0 && assets.every((a) => a.url.startsWith(`${origin}/`) && a.status === 200),
    assets.map((a) => `${a.status} ${a.url}`).join(", ") || "no JS/CSS requests",
  );
  const verdict = app.verdict;
  check(
    "no failed requests",
    verdict.ok,
    [...verdict.problems, ...verdict.ignored.map((l) => `ignored, loaded with 200 too: ${l}`)].join(
      "; ",
    ),
  );
  // Plain http on a LAN address is not a secure context: APIs such as crypto.randomUUID are
  // missing there, and a call at start-up leaves a blank page.
  check(
    "no script errors (plain http is not a secure context)",
    errors.length === 0,
    errors.join("; "),
  );

  if (version) {
    check(
      "login page shows the version",
      await page
        .getByText(`v${version}`, { exact: true })
        .isVisible()
        .catch(() => false),
    );
    // Sign in as the browser would, open About, copy diagnostics (fallback copy on plain http).
    await page.getByLabel("Username").fill("lansmoke");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    const label = page.getByRole("button", { name: /^About Coach Potato/ });
    const opened = await label
      .waitFor({ state: "visible", timeout: 30_000 })
      .then(async () => {
        await label.click();
        await page.getByRole("dialog", { name: "About Coach Potato" }).waitFor({ timeout: 10_000 });
        return true;
      })
      .catch(() => false);
    check("About dialog opens from the version label", opened);
    const copied =
      opened &&
      (await page
        .getByRole("button", { name: "Copy diagnostics" })
        .click()
        .then(() => page.getByText("Diagnostics copied").waitFor({ timeout: 10_000 }))
        .then(() => true)
        .catch(() => false));
    check("Copy diagnostics works on plain http", copied);
    check("no script errors after signing in", errors.length === 0, errors.join("; "));
  }

  // Swagger UI ships its own CSP (also without upgrade-insecure-requests).
  const docs = await loadAndJudge("/api/docs", () => page.locator(".swagger-ui .info"));
  check(
    "API docs (/api/docs) render",
    docs.rendered && docs.verdict.ok,
    docs.verdict.problems.join("; "),
  );
} finally {
  await browser.close();
}

const failedCount = results.filter((ok) => !ok).length;
console.log(`\nLAN smoke: ${results.length - failedCount}/${results.length} checks passed`);
process.exit(failedCount ? 1 : 0);
