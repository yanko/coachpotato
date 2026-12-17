#!/usr/bin/env node
/**
 * Writes docs/DATA-MODEL.md from the Drizzle schema (apps/api/src/db/schema.ts).
 *   node scripts/data-model.mjs          write it
 *   node scripts/data-model.mjs --check  exit 1 if it's out of date (CI)
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { renderDataModel } from "../apps/api/src/db/data-model.ts";

const out = new URL("../docs/DATA-MODEL.md", import.meta.url);
const text = renderDataModel();
if (process.argv.includes("--check")) {
  const cur = existsSync(out) ? readFileSync(out, "utf8") : "";
  if (cur !== text) {
    console.error("docs/DATA-MODEL.md is out of date: run node scripts/data-model.mjs");
    process.exit(1);
  }
  console.log("docs/DATA-MODEL.md is up to date");
} else {
  writeFileSync(out, text);
  console.log("wrote docs/DATA-MODEL.md");
}
