#!/usr/bin/env node
/**
 * SPEC §4.15 RS-6: runs the seed rate templates against the live pages and compares what they
 * find with the rates this version ships (the RPP and delivery seeds). Used by the monthly
 * `rate-check` workflow; also handy locally:
 *
 *   node scripts/rate-check.mjs [--report report.md]
 *
 * Exit 0: every page parsed and matches. 1: a page didn't parse. 2: a rate differs (a new row,
 * a changed value). The report says which, in Markdown.
 */
import { writeFileSync } from "node:fs";
import { runSource } from "../apps/api/src/rates/index.ts";
import {
  DELIVERY_RATE_SEEDS,
  planRateChanges,
  RATE_SOURCE_SEEDS,
  RPP_PRICE_SEEDS,
} from "../packages/core/src/index.ts";

const args = process.argv.slice(2);
const reportPath = args.includes("--report") ? args[args.indexOf("--report") + 1] : null;
const today = new Date().toISOString().slice(0, 10);

const storedRpp = RPP_PRICE_SEEDS.map((r, i) => ({ ...r, id: i + 1 }));
const lines = [`Checked ${today} against the seeds shipped in this version.`, ""];
let failed = false;
let changed = false;

for (const [i, s] of RATE_SOURCE_SEEDS.entries()) {
  const run = await runSource({ id: i + 1, name: s.name, url: s.url }, s.template, {});
  lines.push(`### ${s.name}`, "", `<${s.url}>`, "");
  if (!run.ok) {
    failed = true;
    lines.push(`**Parse failed:** ${run.error}`, "");
    continue;
  }
  const plan = planRateChanges(
    [
      {
        rows: run.rows,
        effectiveTo: s.template.effectiveTo,
        meta: { name: s.name, url: s.url, checkedOn: today },
      },
    ],
    storedRpp,
    DELIVERY_RATE_SEEDS,
  );
  const moved = plan.changes.filter((c) => c.kind !== "unchanged");
  if (!moved.length) {
    lines.push(`Parsed ${run.parse?.checks.length ?? 0} values; all match the seeds.`, "");
    continue;
  }
  changed = true;
  lines.push("| Change | Row | Effective | Values |", "|---|---|---|---|");
  for (const c of moved) {
    const values =
      c.kind === "end-dated"
        ? `ends ${c.effectiveTo} (was ${c.beforeEffectiveTo ?? "open"})`
        : c.fields
            .filter((f) => c.kind === "new" || f.before !== f.after)
            .map(
              (f) =>
                `${f.name} ${f.before === undefined ? "" : `${f.before ?? "—"} → `}${f.after ?? "—"}${f.kept ? " (kept)" : ""}`,
            )
            .join(", ");
    lines.push(
      `| ${c.kind} | ${c.key} | ${c.effectiveFrom} → ${c.effectiveTo ?? "open"} | ${values} |`,
    );
  }
  lines.push("");
}

lines.push(
  failed
    ? "A page no longer parses: update its seed template (packages/core/src/rates/seeds.ts) and the snapshot in tests/fixtures/rates/ (docs/RATE-TEMPLATES.md)."
    : changed
      ? "Rates changed: users can apply them with Check for rate updates; update the shipped seeds (packages/core/src/tariff/) after checking the official sources."
      : "Nothing to do.",
);
const report = lines.join("\n");
console.log(report);
if (reportPath) writeFileSync(reportPath, `${report}\n`);
process.exit(failed ? 1 : changed ? 2 : 0);
