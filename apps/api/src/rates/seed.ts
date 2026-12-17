/** Seeding the rate sources (SPEC §4.15 RS-1); separate so settings can call it without a cycle. */
import { RATE_SOURCE_SEEDS } from "@coachpotato/core";
import { writeAudit } from "../audit.ts";
import type { Db } from "../db/index.ts";
import { rateSources, rateTemplateVersions } from "../db/schema.ts";

const now = () => new Date().toISOString();

/** First start (and after a reset): the seed sources, version 1 each. */
export function ensureRateSourceSeeds(db: Db): void {
  if (db.select({ id: rateSources.id }).from(rateSources).limit(1).get()) return;
  const at = now();
  db.transaction((tx) => {
    for (const s of RATE_SOURCE_SEEDS) {
      const row = tx
        .insert(rateSources)
        .values({
          name: s.name,
          url: s.url,
          enabled: s.enabled,
          version: 1,
          createdAt: at,
          updatedAt: at,
          updatedBy: "seed",
        })
        .returning()
        .get();
      tx.insert(rateTemplateVersions)
        .values({
          sourceId: row.id,
          version: 1,
          templateJson: JSON.stringify(s.template),
          savedAt: at,
          savedBy: "seed",
          note: "seed",
        })
        .run();
    }
    writeAudit(db, {
      actor: { type: "system", name: "seed" },
      action: "rates.source.seed",
      entityType: "rate_sources",
      after: { sources: RATE_SOURCE_SEEDS.map((s) => s.name) },
    });
  });
}
