# Rate templates

A rate template tells Coach Potato where a published page keeps its rates (SPEC §4.15). It's JSON: data, never code. **Settings → Rate sources** holds one per source. **Test** reads the page and shows every value it found without saving anything. **Check for rate updates** reads every enabled source and shows a diff you approve.

This page is the reference, written so you (or a Claude Code session) can look at a page and write a template for it.

## Workflow

1. **Look at the page.** `node scripts/rate-template.mjs inspect <https-url | saved.html | saved.pdf>` lists every table with its index, the text above it and its cells. For a PDF it prints the extracted text. URLs go through the app's own fetch guard (https, public addresses only).
2. **Write the template**, starting from the worked example below or a seed (`packages/core/src/rates/seeds.ts`).
3. **Dry-run it:** `node scripts/rate-template.mjs test template.json <url | file>`. Every value is shown with its check. The output ends with the proposed rows, or with "Not complete: nothing would be applied".
4. **Use it.** In the app: Settings → Rate sources → Add source (or Edit & test), paste the template or import it as a file, click Test, then Save. A source starts disabled; enable it once Test passes.
5. **For a seed template** (one the app ships with):
   - save a trimmed snapshot of the page in `tests/fixtures/rates/`. Keep only the tables and the short text above each; strip scripts, navigation and comments. Name it `<host>_<path with / as _>.html`, which is how the test fetcher finds it;
   - make sure `pnpm test` passes (the parser tests and the API tests read the snapshots);
   - run `node scripts/rate-check.mjs`, the same check the monthly CI job runs.

## Shape

```jsonc
{
  "schema": 1,                       // always 1
  "target": "rpp" | "delivery",      // which dated table the rows go into
  "sourceType": "html-table" | "pdf-text",
  "absent": ["N/A", "-", "—", "–"],  // optional: cell texts meaning "no value" (this is the default)
  "effectiveFrom": { "pattern": "…", "format": "…" },  // optional here; else per block
  "effectiveTo": { "rule": "open" } | { "rule": "months", "months": 12 } | { "rule": "inherit" },
  "carryOver": ["drpCapMonthly"],    // delivery only: fields the page doesn't list
  "blocks": [ { "locator": {…}, "effectiveFrom": {…}, "records": [ { "key": "…", "fields": {…} } ] } ],
  "notes": "free text"
}
```

The app refuses a template that doesn't fit this shape, and says why.

### target and keys

| target | Fills | Record keys | Fields per key (all required) |
|---|---|---|---|
| `rpp` | Settings → Tariffs (RPP prices, ¢/kWh) | `tou`, `ulo`, `tiered` | `tou`: `off`, `mid`, `on`. `ulo`: `ultra_low`, `off`, `mid`, `on`. `tiered`: `tier1`, `tier2` |
| `delivery` | Settings → Delivery rates | `UR`, `R1`, `R2` | each of the fields below is either mapped or listed in `carryOver` |

Delivery fields and the unit each is stored in:

| Field | Stored as |
|---|---|
| `serviceChargeMonthly`, `smeMonthly`, `sssAdminMonthly`, `drpCapMonthly` | $/month |
| `distributionCentsPerKwh`, `transmissionNetworkCentsPerKwh`, `transmissionConnectionCentsPerKwh`, `wmsCentsPerKwh`, `rrrpCentsPerKwh` | ¢/kWh |
| `lossFactor` | factor (e.g. 1.057) |

A row is never partial. Every field gets a value from the page or is carried over, or the template is refused.

### Blocks and locators

A block is one table (HTML) or one stretch of text (PDF). Records with the same key in several blocks are merged into one row. For example, Hydro One lists delivery charges and regulatory charges in two tables. A field may be mapped only once, and the merged blocks must have the same effective date.

**html-table:**
- `selector`: a CSS selector, default `"table"`.
- `after`: optional regex. Only tables whose *text above* matches it count. The text above a table is everything between it and the previous table, at most the last 1,500 characters, with spaces collapsed.
- `index`: which of the remaining tables to use, default 0.

> **Anchor `after` with `$`** when the heading sits right above the table, e.g. `"Ultra-Low Overnight \\(ULO\\)$"`. An intro paragraph above the first table often names every plan, so an unanchored pattern matches the wrong table.

**pdf-text:**
- `start`: a regex for where the block's text begins (required).
- `end`: optional regex for where it stops; by default it runs to the end of the document.

### Values

Each field is `{ "value": ref, "range": [min, max] }` or `{ "sum": [ref, ref, …], "range": [min, max] }`.

- **HTML ref:** `{ "row": regex, "column": regex, "unit": unit }`.
  - `row` is tested against each row's first cell, except the header row.
  - `column` is tested against the header row, which is the table's first row.
  - Each must match exactly one, or the value fails and names the problem.
  - The fit is the same whether the table lists periods down the side (OEB) or rate classes across the top (Hydro One).
- **PDF ref:** `{ "pattern": regex, "unit": unit }`. The value is the first capture group of the first match in the block's text.
- **unit:** `cents_per_kwh`, `dollars_per_kwh`, `dollars_per_month`, `cents_per_month` or `factor`. Values are converted to the field's stored unit. A per-kWh value can't fill a per-month field, and vice versa.
- **Reading a cell:**
  - The first number counts, so footnote marks after it are ignored: `$42.20 1 6` reads 42.20. Markup that touches the number, like `$42.20<a>1</a>`, is separated first.
  - A minus sign (`-`, `−` or `–`) before or after the `$` makes it negative.
  - A `$` or `¢` next to the number must agree with the declared unit, or the value fails. This catches a column that moved.
- **sum:**
  - A sum adds its parts. Parts that read as `absent` (`N/A`, `-`) count as 0, but at least one part needs a value.
  - A part marked `"optional": true` may be missing from the page entirely; it then counts as absent. Use this for a row the publisher sometimes hides, such as Hydro One's "Cost adjustment", which was commented out of the page in December 2026.
- **range:** the value must fall inside it (inclusive, in the stored unit). It's a sanity bound, not an expected value: on-peak TOU 5–60 ¢, for example.
- **Regex:** patterns are case-insensitive JavaScript regular expressions. In JSON, a backslash is written twice: `"\\d"`. Reading a page runs in a separate worker thread that is stopped after 10 s, so a pattern that backtracks badly (such as `(a+)+$`) fails that source with "took over 10 s and was stopped" instead of stalling the app. Prefer plain, anchored patterns.

**Any problem fails the whole source:** a value out of range, a missing row, a date that doesn't parse. Test shows each problem, Check reports the source as failed, and nothing from it can be applied.

### Effective dates

- `effectiveFrom`: `{ "pattern": regex with one capture group, "format": format }`.
  - On the template: the first match anywhere on the page.
  - On a block: the last match in that block's text above (HTML) or its section (PDF). This is how Hydro One's "Effective date: July 1, 2026" headings are read per table.
- `format`: `"MMMM d, yyyy"` (July 1, 2026), `"MMM d, yyyy"` (Jul. 1, 2026), `"d MMMM yyyy"` (1 July 2026) or `"yyyy-MM-dd"`. Impossible dates are refused.
- `effectiveTo` (`rule`):
  - `open`: no end date.
  - `months`: ends `months` months after the start, minus one day. The OEB sets RPP prices once a year, so 12 months from November 1 ends October 31.
  - `inherit`: ends where the row it replaces ended. Hydro One's riders run to December 31, so a July 1 change keeps December 31.
- In every case, a new row stops the day before a later stored row starts.

### What a check does with the rows

For each proposed row, against the stored rows with the same plan or rate class:

| Situation | Result |
|---|---|
| A stored row starts the same day, with the same values and end | **Unchanged** |
| A stored row starts the same day, with different values or end | **Changed** (old → new per value) |
| Another row covers the start date, with the same values | **Unchanged** (the page restates the row in effect; nothing is split) |
| Another row covers the start date, with different values | That row is **End-dated** the day before; the new row is **New** |
| No row covers it | **New** |

Delivery fields in `carryOver` are copied from the row in effect on the start date, or the latest row before it, and marked "kept". With no such row they stay empty (unknown).

Applied rows are marked verified. Their source reads "<source name>, checked <date>", and delivery rows also keep the page's address. A check can be applied once, within 30 minutes, and only while the stored tables haven't changed since it ran. Both the check and the approval are in the audit log.

## Worked example

A synthetic page (`tests/fixtures/rates/rates.example_tiered.html`, made-up prices):

```html
<p>Tiered prices effective May 1, 2027</p>
<table>
  <tr><th>Tier</th><th>Price (¢/kWh)</th></tr>
  <tr><td>Tier 1</td><td>11.5</td></tr>
  <tr><td>Tier 2</td><td>13.5</td></tr>
</table>
```

`inspect` shows:

```
── table index 0 ──
text above: …Synthetic utility Tiered prices effective May 1, 2027
  | Tier | Price (¢/kWh)
  | Tier 1 | 11.5
  | Tier 2 | 13.5
```

The template:

```json
{
  "schema": 1,
  "target": "rpp",
  "sourceType": "html-table",
  "effectiveFrom": { "pattern": "effective ([A-Za-z]+ \\d{1,2}, \\d{4})", "format": "MMMM d, yyyy" },
  "effectiveTo": { "rule": "open" },
  "blocks": [
    {
      "locator": { "selector": "table", "after": "Tiered prices effective [A-Za-z]+ \\d{1,2}, \\d{4}$", "index": 0 },
      "records": [
        {
          "key": "tiered",
          "fields": {
            "tier1": { "value": { "row": "^Tier 1", "column": "Price", "unit": "cents_per_kwh" }, "range": [3, 40] },
            "tier2": { "value": { "row": "^Tier 2", "column": "Price", "unit": "cents_per_kwh" }, "range": [3, 40] }
          }
        }
      ]
    }
  ]
}
```

Against the shipped Tiered row (November 1, 2026 to October 31, 2027), a check shows:
- that row **End-dated** 2027-04-30;
- a **New** row from 2027-05-01, with no end, at 11.5 and 13.5 ¢/kWh.

The Playwright test `apps/web/e2e/01h-rate-sources.spec.ts` does exactly this.

### A transposed table with a sum (from the Hydro One seed)

Rate classes run across the top and charges down the side. The distribution volume charge is the credit adjustment, plus the cost adjustment when it's shown, plus the distribution volume charge:

```json
"distributionCentsPerKwh": {
  "sum": [
    { "row": "^Credit adjustment", "column": "^Urban density year-round", "unit": "cents_per_kwh" },
    { "row": "^Cost adjustment", "column": "^Urban density year-round", "unit": "cents_per_kwh", "optional": true },
    { "row": "^Distribution volume charge", "column": "^Urban density year-round", "unit": "cents_per_kwh" }
  ],
  "range": [-5, 15]
}
```

For UR, `-0.55¢ 5` + (not on the page) + `N/A` gives −0.55 ¢/kWh. For R2, `-` + (not on the page) + `0.62¢ 5 6` gives 0.62.

## Privacy and network

Templates and pages are only ever read: a template can't run code or point the app anywhere new, because the address belongs to the source, not the template. Fetches use https only, refuse private, loopback and link-local addresses (also after redirects), send no cookies or credentials, and happen only on an admin's Test or Check click (SPEC RS-5).
