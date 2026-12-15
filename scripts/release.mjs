#!/usr/bin/env node
/**
 * Prepare a release: bump the version everywhere, move CHANGELOG "Unreleased" under the new
 * version, commit and create an annotated tag. It never pushes; it prints the two push commands.
 * Pushing the tag starts .github/workflows/release.yml (image build, OPS-6 gate, GHCR, release).
 *
 *   node scripts/release.mjs 0.2.0 [--dry-run]
 *
 * Cross-platform: plain Node + git.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const dry = args.includes("--dry-run");
const version = args.find((a) => !a.startsWith("--"));
const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();
const fail = (m) => {
  console.error(`release: ${m}`);
  process.exit(1);
};

if (!version || !/^\d+\.\d+\.\d+$/.test(version))
  fail("usage: node scripts/release.mjs <x.y.z> [--dry-run]");
const PACKAGES = [
  "package.json",
  "apps/api/package.json",
  "apps/web/package.json",
  "packages/core/package.json",
  "packages/schema/package.json",
];
const current = JSON.parse(readFileSync(join(root, "apps/api/package.json"), "utf8")).version;
const num = (v) => v.split(".").map(Number);
const newer = (a, b) => {
  const [x, y] = [num(a), num(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};
if (!newer(version, current)) fail(`${version} isn't newer than the current ${current}`);
if (!dry && git("status", "--porcelain"))
  fail("the working tree has changes; commit or stash them first");
if (git("rev-parse", "--abbrev-ref", "HEAD") !== "main") fail("release from main");
if (git("tag", "--list", `v${version}`)) fail(`tag v${version} already exists`);

const changelogPath = join(root, "CHANGELOG.md");
const changelog = readFileSync(changelogPath, "utf8");
const m = /## \[Unreleased\]\n([\s\S]*?)(?=\n## \[)/.exec(changelog);
if (!m?.[1].trim()) fail('CHANGELOG.md has nothing under "## [Unreleased]"');
const date = new Date().toISOString().slice(0, 10);
let next = changelog.replace("## [Unreleased]\n", `## [Unreleased]\n\n## [${version}] - ${date}\n`);
next = next.replace(
  /^\[Unreleased\]: (.+\/compare\/)v[\d.]+\.\.\.HEAD$/m,
  `[Unreleased]: $1v${version}...HEAD\n[${version}]: $1v${current}...v${version}`,
);

console.log(`Release ${current} → ${version} (${date})${dry ? " [dry run]" : ""}`);
for (const f of PACKAGES) {
  const p = join(root, f);
  const j = JSON.parse(readFileSync(p, "utf8"));
  console.log(`  ${f}: ${j.version ?? "(none)"} → ${version}`);
  if (!dry) writeFileSync(p, `${JSON.stringify({ ...j, version }, null, 2)}\n`);
}
if (dry) {
  console.log(`\nCHANGELOG section:\n${m[1].trim()}`);
  process.exit(0);
}
writeFileSync(changelogPath, next);
git("add", ...PACKAGES, "CHANGELOG.md");
git("commit", "-m", `Release v${version}`);
git("tag", "-a", `v${version}`, "-m", `v${version}`);
console.log(
  `\nCommitted and tagged v${version}. To publish:\n  git push origin main\n  git push origin v${version}`,
);
