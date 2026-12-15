/** scripts/release-changelog.mjs: what `release.mjs prepare` writes to CHANGELOG.md. */
import { describe, expect, it } from "vitest";
import { releaseChangelog } from "../../../scripts/release-changelog.mjs";

const opts = { version: "0.2.0", current: "0.1.1", tag: "v0.2.0", date: "2027-01-10" };
const base = "https://github.com/o/r/compare";
const doc = (unreleased: string) => `# Changelog

## [Unreleased]
${unreleased}
## [0.1.1] - 2026-12-15

### Fixed
- Old fix.

[Unreleased]: ${base}/v0.1.1...HEAD
[0.1.1]: ${base}/v0.1.0...v0.1.1
`;

describe("release changelog", () => {
  it("keeps ### Planned under Unreleased and moves the rest (v0.1.1 regression)", () => {
    const r = releaseChangelog(
      doc("\n### Fixed\n- A fix.\n\n### Planned\n- Later.\n\n### Added\n- A feature.\n"),
      opts,
    );
    expect(r.error).toBeUndefined();
    expect(r.next).toBe(`# Changelog

## [Unreleased]

### Planned
- Later.

## [0.2.0] - 2027-01-10

### Fixed
- A fix.

### Added
- A feature.

## [0.1.1] - 2026-12-15

### Fixed
- Old fix.

[Unreleased]: ${base}/v0.2.0...HEAD
[0.2.0]: ${base}/v0.1.1...v0.2.0
[0.1.1]: ${base}/v0.1.0...v0.1.1
`);
    expect(r.released).toBe("### Fixed\n- A fix.\n\n### Added\n- A feature.");
  });

  it("leaves Unreleased empty when there is nothing planned", () => {
    const r = releaseChangelog(doc("\n### Fixed\n- A fix.\n"), opts);
    expect(r.next).toContain(
      "## [Unreleased]\n\n## [0.2.0] - 2027-01-10\n\n### Fixed\n- A fix.\n\n## [0.1.1]",
    );
  });

  it("refuses a release with only planned items, or no Unreleased section", () => {
    expect(releaseChangelog(doc("\n### Planned\n- Later.\n"), opts).error).toMatch(
      /nothing to release/,
    );
    expect(releaseChangelog(doc("\n"), opts).error).toMatch(/nothing to release/);
    expect(releaseChangelog("# Changelog\n", opts).error).toMatch(/no "## \[Unreleased\]"/);
  });
});
