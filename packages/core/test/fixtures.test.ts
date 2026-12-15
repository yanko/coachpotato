/** The committed synthetic fixtures are exactly what scripts/generate-fixtures.mjs produces. */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../../../scripts/generate-fixtures.mjs", import.meta.url));

describe("synthetic fixtures", () => {
  it("regenerate byte-identically", () => {
    expect(() =>
      execFileSync(process.execPath, [script, "--check"], { stdio: "pipe" }),
    ).not.toThrow();
  }, 60_000);
});
