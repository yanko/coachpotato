/** docs/DATA-MODEL.md is generated from the schema; it must match it, and every table is described. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderDataModel, undocumentedTables } from "../src/db/data-model.ts";

describe("docs/DATA-MODEL.md", () => {
  it("is up to date with apps/api/src/db/schema.ts (run node scripts/data-model.mjs)", () => {
    const doc = readFileSync(new URL("../../../docs/DATA-MODEL.md", import.meta.url), "utf8");
    expect(doc === renderDataModel(), "out of date: run node scripts/data-model.mjs").toBe(true);
  });
  it("describes every table (a /** … */ comment above it in schema.ts)", () => {
    expect(undocumentedTables()).toEqual([]);
  });
  it("has the ER diagram and one line per column", () => {
    const doc = renderDataModel();
    expect(doc).toContain("```mermaid\nerDiagram");
    expect(doc).toContain('  users ||--o{ sessions : "user_id"');
    expect(doc).toMatch(/^- `password_hash` text, not null — Password hash \(argon2id/m);
  });
});
