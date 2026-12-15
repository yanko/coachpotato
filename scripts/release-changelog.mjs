/**
 * CHANGELOG.md for a release (used by scripts/release.mjs prepare; pure, so it is unit-tested).
 *
 * Moves the "## [Unreleased]" subsections into a new "## [x.y.z] - date" section and updates the
 * compare links. Forward-looking subsections (### Planned) are not part of a release: they stay
 * under Unreleased. Returns { next, released } or { error } when there is nothing to release.
 */
export const KEEP_UNRELEASED = ["Planned"];

export function releaseChangelog(changelog, { version, current, tag, date }) {
  const m = /## \[Unreleased\]\n([\s\S]*?)(?=\n## \[)/.exec(changelog);
  if (!m) return { error: 'CHANGELOG.md has no "## [Unreleased]" section followed by a release' };
  // Split the Unreleased body into "### Heading" blocks (text before the first heading is kept).
  const blocks = m[1].split(/\n(?=### )/).filter((b) => b.trim());
  const keep = [];
  const release = [];
  for (const b of blocks) {
    const h = /^### (.+)$/m.exec(b.trim())?.[1]?.trim();
    (h && KEEP_UNRELEASED.includes(h) ? keep : release).push(b.trim());
  }
  if (!release.length)
    return { error: 'CHANGELOG.md has nothing to release under "## [Unreleased]"' };
  const section = (parts) => (parts.length ? `\n${parts.join("\n\n")}\n` : "");
  const body =
    `## [Unreleased]\n${section(keep)}\n## [${version}] - ${date}\n${section(release)}`.replace(
      /\n+$/,
      "\n",
    );
  const next = changelog
    .replace(m[0], body)
    .replace(
      /^\[Unreleased\]: (.+\/compare\/)v[\d.]+\.\.\.HEAD$/m,
      `[Unreleased]: $1${tag}...HEAD\n[${version}]: $1v${current}...${tag}`,
    );
  return { next, released: release.join("\n\n") };
}
