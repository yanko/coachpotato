/**
 * Every ⓘ resolves to a glossary entry, and the glossary has no dead or empty entries.
 *
 * Typecheck already rejects an unknown key where it's a literal (`term="…"` is typed as a
 * glossary key, and Kpi/ChartCard require one). This test also covers keys held in maps
 * (ISSUE_INFO, LAYER_INFO, PLAN_TERM) by scanning the source for every quoted key next to a
 * `term`, so a renamed entry can't silently leave an ⓘ pointing nowhere at runtime.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { GLOSSARY, GLOSSARY_GROUPS, TERMS } from "../src/lib/glossary.ts";

const SRC = join(import.meta.dirname, "../src");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.tsx?$/.test(f) && !p.endsWith("glossary.ts") ? [p] : [];
  });
}

/** Every glossary key referenced in the app's source, with where it's used. */
function referencedKeys(): Map<string, string[]> {
  const refs = new Map<string, string[]>();
  const add = (key: string, where: string) => refs.set(key, [...(refs.get(key) ?? []), where]);
  for (const file of sources(SRC)) {
    const text = readFileSync(file, "utf8");
    const where = relative(SRC, file);
    // term="x", term: "x", and maps of terms: { tou: "planTou", ... } as const satisfies ... Term
    for (const m of text.matchAll(/\bterm(?:=|:\s*)"([A-Za-z0-9]+)"/g)) add(m[1] as string, where);
    for (const m of text.matchAll(/\{([^{}]*)\}\s*as const satisfies Record<[^>]*Term\s*>/g)) {
      for (const v of (m[1] as string).matchAll(/:\s*"([A-Za-z0-9]+)"/g))
        add(v[1] as string, where);
    }
  }
  return refs;
}

describe("glossary", () => {
  const refs = referencedKeys();

  it("every ⓘ in the app resolves to an entry", () => {
    const missing = [...refs].filter(([k]) => !(k in GLOSSARY)).map(([k, w]) => `${k} (${w})`);
    expect(missing).toEqual([]);
    // Sanity: the scan found the ⓘs (tiles, charts, health, coach statement, imports…).
    expect(refs.size).toBeGreaterThan(40);
  });

  it("every entry is used by at least one ⓘ", () => {
    const unused = TERMS.filter((t) => !refs.has(t));
    expect(unused).toEqual([]);
  });

  it("entries are complete and distinct", () => {
    const names = new Set<string>();
    for (const t of TERMS) {
      const e = GLOSSARY[t];
      expect(e.term.trim(), t).not.toBe("");
      expect(e.short.trim().length, t).toBeGreaterThan(20);
      expect(e.short.length, `${t}: keep tooltips short`).toBeLessThanOrEqual(240);
      expect(GLOSSARY_GROUPS).toContain(e.group);
      const name = `${e.group}/${e.term}`.toLowerCase();
      expect(names.has(name), `duplicate term ${name}`).toBe(false);
      names.add(name);
    }
  });

  it("states no tariff numbers (prices and rates live in Settings)", () => {
    for (const t of TERMS) {
      const e = GLOSSARY[t];
      const text = `${e.short} ${e.long ?? ""}`;
      expect(text, `${t}: no prices`).not.toMatch(/¢|\$\s?\d/);
      // Rates (OER, HST) change over time: name the setting, never the number.
      if (/\b(OER|HST|rebate|tax)\b/i.test(e.term)) expect(text, t).not.toMatch(/\d/);
    }
  });
});
