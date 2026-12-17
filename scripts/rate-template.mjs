#!/usr/bin/env node
/**
 * Helps write a rate template (docs/RATE-TEMPLATES.md):
 *
 *   node scripts/rate-template.mjs inspect <https-url | file.html | file.pdf>
 *       every table with its index, the text above it (what `after` and a block's effectiveFrom
 *       search) and its cells; for a PDF, the extracted text
 *   node scripts/rate-template.mjs test <template.json> <https-url | file>
 *       a dry run like the app's Test button: every value, its check, and the proposed rows
 *
 * URLs go through the app's own fetch guard (https, public addresses only).
 */
import { readFileSync } from "node:fs";
import { safeFetch } from "../apps/api/src/rates/fetch.ts";
import { locate, locateHtml } from "../apps/api/src/rates/locate.ts";
import { parseWithTemplate } from "../packages/core/src/index.ts";
import { RateTemplate } from "../packages/schema/src/index.ts";

const [cmd, a, b] = process.argv.slice(2);

async function load(src) {
  if (/^https?:/i.test(src)) {
    const r = await safeFetch(src);
    return { body: r.body, contentType: r.contentType };
  }
  const body = readFileSync(src);
  return {
    body,
    contentType: src.toLowerCase().endsWith(".pdf") ? "application/pdf" : "text/html",
  };
}

if (cmd === "inspect" && a) {
  const { body, contentType } = await load(a);
  if (/pdf/i.test(contentType)) {
    const t = {
      schema: 1,
      target: "rpp",
      sourceType: "pdf-text",
      effectiveTo: { rule: "open" },
      blocks: [{ locator: { start: "^" }, records: [] }],
    };
    const doc = await locate(t, contentType, body);
    console.log("error" in doc ? doc.error : doc.pageText);
  } else {
    const html = body.toString("utf8");
    const count = (html.match(/<table[\s>]/gi) ?? []).length;
    const blocks = Array.from({ length: count }, (_, index) => ({
      locator: { selector: "table", index },
      records: [],
    }));
    const doc = locateHtml(
      { schema: 1, target: "rpp", sourceType: "html-table", effectiveTo: { rule: "open" }, blocks },
      html,
    );
    doc.blocks.forEach((blk, i) => {
      console.log(`\n── table index ${i} ──\ntext above: …${blk.text.slice(-200)}`);
      for (const row of blk.cells ?? []) console.log(`  | ${row.join(" | ")}`);
    });
  }
} else if (cmd === "test" && a && b) {
  const parsed = RateTemplate.safeParse(JSON.parse(readFileSync(a, "utf8")));
  if (!parsed.success) {
    for (const i of parsed.error.issues)
      console.error(`template: ${i.path.join(".")} ${i.message}`);
    process.exit(1);
  }
  const { body, contentType } = await load(b);
  const doc = await locate(parsed.data, contentType, body);
  if ("error" in doc) {
    console.error(doc.error);
    process.exit(1);
  }
  const r = parseWithTemplate(parsed.data, doc);
  for (const e of r.errors) console.log(`ERROR ${e}`);
  for (const c of r.checks)
    console.log(
      `${c.ok ? "ok  " : "FAIL"} ${c.key}.${c.field} = ${c.value ?? "—"} from “${c.raw}” [${c.range.join("–")}]${c.problem ? `: ${c.problem}` : ""}`,
    );
  console.log(
    r.ok
      ? `\nParsed completely:\n${JSON.stringify(r.rows, null, 2)}`
      : "\nNot complete: nothing would be applied.",
  );
  process.exit(r.ok ? 0 : 1);
} else {
  console.error("usage: rate-template.mjs inspect <url|file> | test <template.json> <url|file>");
  process.exit(2);
}
