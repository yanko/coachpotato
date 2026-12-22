#!/usr/bin/env node
/**
 * Checks that a running image reports the build it was made from (GET /api/about).
 *
 *   node scripts/about-check.mjs --url http://127.0.0.1:18080 --version 0.8.0 --commit <sha> \
 *     [--platform linux/amd64]
 *
 * The instance must be fresh: the script creates the first admin through the API (random
 * password, never printed) and reads /api/about with that session. Exits 1 on any mismatch.
 * Also imported by lan-smoke.mjs, which already holds such a session.
 */
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";

/** Create the first admin on a fresh instance; returns the session cookie. */
export async function firstAdmin(origin, username = "aboutcheck") {
  const res = await fetch(`${origin}/api/setup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password: randomBytes(18).toString("base64url") }),
  });
  if (res.status !== 201) throw new Error(`first-run setup: HTTP ${res.status}`);
  return cookieOf(res);
}

export const cookieOf = (res) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

/**
 * Compare /api/about with what the build was given. Returns a list of [check, ok, detail].
 * `expect.version` / `expect.commit` are what the build args said; `platform` is optional.
 */
export async function aboutChecks(origin, cookie, expect) {
  const res = await fetch(`${origin}/api/about`, { headers: { cookie } });
  if (!res.ok) return [["GET /api/about", false, `HTTP ${res.status}`]];
  const a = await res.json();
  const out = [
    ["about: version is the build's", a.app.version === expect.version, a.app.version],
    ["about: not a dev build", a.app.dev === false, String(a.app.dev)],
    ["about: commit is the build's", a.app.commit === expect.commit, String(a.app.commit)],
    [
      "about: build date is a UTC ISO time",
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(a.app.buildDate ?? ""),
      String(a.app.buildDate),
    ],
    [
      "about: release notes link to the tag",
      a.app.releaseNotesUrl.endsWith(`/releases/tag/v${expect.version}`),
      a.app.releaseNotesUrl,
    ],
    [
      "about: components listed",
      a.components.count > a.components.packages && a.components.packages > 0,
      `${a.components.count} components`,
    ],
    ["about: admin sees the runtime block", !!a.runtime, a.runtime ? "present" : "missing"],
  ];
  if (a.runtime)
    out.push(
      [
        "about: detects the container",
        a.runtime.container.kind === "Docker",
        a.runtime.container.kind,
      ],
      ["about: inbox is writable", a.runtime.database.inboxWritable === true, ""],
    );
  if (expect.platform && a.runtime)
    out.push([
      "about: platform is the image's",
      a.runtime.platform === expect.platform,
      a.runtime.platform,
    ]);
  return out;
}

async function main() {
  const { values: opt } = parseArgs({
    options: {
      url: { type: "string" },
      version: { type: "string" },
      commit: { type: "string" },
      platform: { type: "string" },
      "timeout-s": { type: "string", default: "120" },
    },
  });
  if (!opt.url || !opt.version || !opt.commit) {
    console.error(
      "usage: node scripts/about-check.mjs --url <origin> --version <x.y.z> --commit <sha> [--platform os/arch]",
    );
    process.exit(64);
  }
  const origin = new URL(opt.url).origin;
  const deadline = Date.now() + Number(opt["timeout-s"]) * 1000;
  let healthy = false;
  while (!healthy && Date.now() < deadline) {
    try {
      healthy = (await fetch(`${origin}/api/health`)).ok;
    } catch {}
    if (!healthy) await new Promise((r) => setTimeout(r, 1000));
  }
  if (!healthy) {
    console.error(`FAIL  server answers at ${origin}`);
    process.exit(1);
  }
  const cookie = await firstAdmin(origin);
  const checks = await aboutChecks(origin, cookie, {
    version: opt.version,
    commit: opt.commit.toLowerCase(),
    platform: opt.platform,
  });
  for (const [name, ok, detail] of checks)
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
}

if (import.meta.filename === process.argv[1]) await main();
