/**
 * No-op audit (v0.6.1), the UI half: every setting has an editor (`useSetting("key")`), and every
 * editor names a real setting. apps/api/test/settings-effect.test.ts proves each setting changes
 * an output; together, no settings control saves a value that nothing reads.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SETTING_KEYS } from "@coachpotato/schema";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "../src");
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );
const edited = new Set(
  files(SRC).flatMap((f) =>
    // `useSetting("key")`, or an editor component given its key as `k="key"` (tariffs.tsx).
    [...readFileSync(f, "utf8").matchAll(/(?:useSetting\(\s*|\bk=)"([\w.]+)"/g)].map(
      (m) => m[1] as string,
    ),
  ),
);

describe("settings editors", () => {
  it("every setting has an editor in the UI", () => {
    expect(SETTING_KEYS.filter((k) => !edited.has(k))).toEqual([]);
  });
  it("every editor edits a real setting", () => {
    expect([...edited].filter((k) => !(SETTING_KEYS as string[]).includes(k))).toEqual([]);
  });
});
