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
 * (/api/docs) renders. Cross-platform: plain Node + the Playwright already in apps/web.
 */
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { judgeRequests } from "./lan-smoke-requests.mjs";

const root = join(import.meta.dirname, "..");
const { values: opt } = parseArgs({
  options: { url: { type: "string" }, "timeout-s": { type: "string", default: "120" } },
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
const setup = await fetch(`${origin}/api/setup`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ username: "lansmoke", password: randomBytes(18).toString("base64url") }),
});
check("first-run admin created through the API", setup.status === 201, `HTTP ${setup.status}`);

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
  const res = await page.goto(`${origin}/`, { waitUntil: "load" });
  const headers = res?.headers() ?? {};
  check(
    "no upgrade-insecure-requests in the page's CSP",
    !/upgrade-insecure-requests/.test(headers["content-security-policy"] ?? ""),
  );
  check("no Strict-Transport-Security header", !headers["strict-transport-security"]);
  const signIn = page.getByRole("button", { name: "Sign in" });
  let rendered = false;
  try {
    await signIn.waitFor({ state: "visible", timeout: 30_000 });
    rendered = true;
  } catch {}
  check("login page renders (Sign in button visible)", rendered, page.url());
  const js = assets.filter((a) => /\.js(\?|$)/.test(a.url));
  check(
    "the JS bundle loads over plain http from the same origin",
    js.length > 0 && assets.every((a) => a.url.startsWith(`${origin}/`) && a.status === 200),
    assets.map((a) => `${a.status} ${a.url}`).join(", ") || "no JS/CSS requests",
  );
  const verdict = judgeRequests(responses, failed);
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

  // Swagger UI ships its own CSP (also without upgrade-insecure-requests).
  const docsFailed = failed.length;
  const docsResponses = responses.length;
  await page.goto(`${origin}/api/docs`, { waitUntil: "load" });
  let docs = false;
  try {
    await page.locator(".swagger-ui .info").waitFor({ state: "visible", timeout: 30_000 });
    docs = true;
  } catch {}
  const docsVerdict = judgeRequests(responses.slice(docsResponses), failed.slice(docsFailed));
  check("API docs (/api/docs) render", docs && docsVerdict.ok, docsVerdict.problems.join("; "));
} finally {
  await browser.close();
}

const failedCount = results.filter((ok) => !ok).length;
console.log(`\nLAN smoke: ${results.length - failedCount}/${results.length} checks passed`);
process.exit(failedCount ? 1 : 0);
