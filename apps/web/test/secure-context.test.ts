/**
 * The app is usually opened over plain http on a LAN address, which browsers don't treat as a
 * secure context. APIs that only exist there would throw (v0.3.0 nearly shipped a blank page
 * because of crypto.randomUUID). Use a fallback, or guard the call and say why.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");
const SECURE_ONLY = [
  /crypto\.randomUUID/,
  /crypto\.subtle/,
  /navigator\.clipboard/,
  /serviceWorker/,
];

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [];
  });

describe("no secure-context-only APIs without a guard", () => {
  it("every use is next to an isSecureContext / optional-chaining guard", () => {
    const bad: string[] = [];
    for (const f of files(SRC)) {
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (line.trim().startsWith("*") || line.trim().startsWith("//")) return;
        for (const re of SECURE_ONLY) {
          if (!re.test(line)) continue;
          const near = lines.slice(Math.max(0, i - 3), i + 1).join("\n");
          if (!/isSecureContext|\?\.\s*(writeText|randomUUID|digest)|\?\./.test(near))
            bad.push(`${f.slice(SRC.length + 1)}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    expect(bad).toEqual([]);
  });
});
