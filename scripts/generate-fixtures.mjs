#!/usr/bin/env node
/**
 * Regenerate the synthetic test fixtures in tests/fixtures/synthetic/ (deterministic: the same
 * output on every run; a test checks the committed files match). Every number is made up: see
 * scripts/fixtures/site.mjs for the site model and its quirks. Usage:
 *   node scripts/generate-fixtures.mjs          write the files
 *   node scripts/generate-fixtures.mjs --check  exit 1 if a committed file differs
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { espiXml } from "./fixtures/espi.mjs";
import { meterXml } from "./fixtures/meter.mjs";
import { efergyFiles, siteHours } from "./fixtures/site.mjs";
import { calculatorXlsx } from "./fixtures/xlsx.mjs";

const out = join(dirname(fileURLToPath(import.meta.url)), "../tests/fixtures/synthetic");
const hours = siteHours();
const efergy = efergyFiles(hours);
const files = {
  "HH.CSV": efergy.hh,
  "DD.CSV": efergy.dd,
  "MM.CSV": efergy.mm,
  "calculator.synthetic.xlsx": await calculatorXlsx(efergy.rows),
  "espi-hourly.synthetic.xml": espiXml(),
  "green-button.synthetic.xml": meterXml(hours),
};
const bytes = (c) => (typeof c === "string" ? Buffer.from(c, "utf8") : Buffer.from(c));
const check = process.argv.includes("--check");
let stale = 0;
for (const [name, content] of Object.entries(files)) {
  const p = join(out, name);
  const same = existsSync(p) && readFileSync(p).equals(bytes(content));
  if (check) {
    if (!same) {
      console.error(`stale: ${name} (run node scripts/generate-fixtures.mjs)`);
      stale++;
    }
  } else if (!same) {
    writeFileSync(p, bytes(content));
    console.log(`wrote ${name}`);
  }
}
process.exit(stale ? 1 : 0);
