#!/usr/bin/env node
/**
 * Release helper for a protected `main` (no direct pushes; changes land through pull requests).
 * It never pushes: it prints the commands to run.
 *
 *   node scripts/release.mjs prepare <x.y.z> [--dry-run]
 *     From an up-to-date, clean main: creates branch release/v<x.y.z>, bumps every package.json,
 *     moves CHANGELOG "Unreleased" under the version, commits. Then push the branch, open a pull
 *     request, and merge it once the checks are green.
 *
 *   node scripts/release.mjs tag <x.y.z> [--dry-run]
 *     On main after the merge (pulled, clean, level with origin/main): checks that the merged
 *     commit carries version <x.y.z> and its CHANGELOG section, then creates the annotated tag
 *     v<x.y.z> on it. Pushing the tag starts .github/workflows/release.yml (image build, OPS-6
 *     gate, GHCR, GitHub release).
 *
 * Cross-platform: plain Node + git.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const dry = args.includes("--dry-run");
const [mode, version] = args.filter((a) => !a.startsWith("--"));
const git = (...a) =>
  execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tryGit = (...a) => {
  try {
    return git(...a);
  } catch {
    return null;
  }
};
const fail = (m) => {
  console.error(`release: ${m}`);
  process.exit(1);
};

const USAGE = "usage: node scripts/release.mjs prepare|tag <x.y.z> [--dry-run]";
if (!["prepare", "tag"].includes(mode) || !/^\d+\.\d+\.\d+$/.test(version ?? "")) fail(USAGE);
const PACKAGES = [
  "package.json",
  "apps/api/package.json",
  "apps/web/package.json",
  "packages/core/package.json",
  "packages/schema/package.json",
];
const tag = `v${version}`;
const branch = `release/${tag}`;
const readJson = (f) => JSON.parse(readFileSync(join(root, f), "utf8"));
const current = readJson("apps/api/package.json").version;
const changelogPath = join(root, "CHANGELOG.md");
const changelog = readFileSync(changelogPath, "utf8");

/** Shared preconditions: on main, clean, level with origin/main, tag unused. */
function onCleanMain() {
  if (git("rev-parse", "--abbrev-ref", "HEAD") !== "main") fail("switch to main first");
  if (!dry && git("status", "--porcelain")) fail("the working tree has changes");
  if (tryGit("rev-parse", "--verify", "--quiet", `refs/tags/${tag}`)) fail(`tag ${tag} exists`);
  const upstream = tryGit("rev-parse", "--verify", "--quiet", "origin/main");
  if (upstream && upstream !== git("rev-parse", "HEAD"))
    fail("main isn't level with origin/main: run `git fetch` and `git pull --ff-only`");
}

if (mode === "prepare") {
  const num = (v) => v.split(".").map(Number);
  const [x, y] = [num(version), num(current)];
  const newer = x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  if (newer <= 0) fail(`${version} isn't newer than the current ${current}`);
  onCleanMain();
  if (tryGit("rev-parse", "--verify", "--quiet", `refs/heads/${branch}`))
    fail(`branch ${branch} exists`);
  const m = /## \[Unreleased\]\n([\s\S]*?)(?=\n## \[)/.exec(changelog);
  if (!m?.[1].trim()) fail('CHANGELOG.md has nothing under "## [Unreleased]"');
  const date = new Date().toISOString().slice(0, 10);
  const next = changelog
    .replace("## [Unreleased]\n", `## [Unreleased]\n\n## [${version}] - ${date}\n`)
    .replace(
      /^\[Unreleased\]: (.+\/compare\/)v[\d.]+\.\.\.HEAD$/m,
      `[Unreleased]: $1${tag}...HEAD\n[${version}]: $1v${current}...${tag}`,
    );

  console.log(`Prepare ${current} → ${version} (${date}) on ${branch}${dry ? " [dry run]" : ""}`);
  for (const f of PACKAGES) console.log(`  ${f}: ${readJson(f).version ?? "(none)"} → ${version}`);
  if (dry) {
    console.log(`\nCHANGELOG section:\n${m[1].trim()}`);
    process.exit(0);
  }
  git("switch", "-c", branch);
  for (const f of PACKAGES)
    writeFileSync(join(root, f), `${JSON.stringify({ ...readJson(f), version }, null, 2)}\n`);
  writeFileSync(changelogPath, next);
  git("add", ...PACKAGES, "CHANGELOG.md");
  git("commit", "-m", `Release ${tag}`);
  console.log(`
Committed "Release ${tag}" on ${branch}. Next:
  git push -u origin ${branch}
  gh pr create --base main --head ${branch} --title "Release ${tag}" --body "Version bump and CHANGELOG for ${tag}."
When the checks are green, merge it (rebase or squash), then:
  git switch main && git pull --ff-only
  node scripts/release.mjs tag ${version}`);
} else {
  onCleanMain();
  const bad = PACKAGES.filter((f) => readJson(f).version !== version);
  if (bad.length) fail(`not at ${version} yet: ${bad.join(", ")} (merge the release PR first?)`);
  if (!changelog.includes(`## [${version}]`)) fail(`CHANGELOG.md has no "## [${version}]" section`);
  const head = git("rev-parse", "--short", "HEAD");
  const subject = git("log", "-1", "--format=%s");
  console.log(`Tag ${tag} on main at ${head}: ${subject}${dry ? " [dry run]" : ""}`);
  if (dry) process.exit(0);
  git("tag", "-a", tag, "-m", tag);
  console.log(`\nTagged ${tag}. Pushing the tag starts the release:\n  git push origin ${tag}`);
}
