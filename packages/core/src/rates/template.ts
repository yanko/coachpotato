/**
 * Rate templates (SPEC §4.15 RS-2): declarative descriptions of where a published page keeps its
 * rates. A template is data, never code: it picks tables or text, names cells by row and column
 * regexes (or values by a text regex), declares units and validation ranges, and says how to
 * read the effective date. This module turns a located document into proposed dated rows.
 * Fetching and HTML/PDF extraction live in the API; everything here is pure.
 */
import type { RateClass } from "../tariff/delivery.ts";
import type { Plan } from "../tariff/seeds.ts";

export const RATE_TARGETS = ["rpp", "delivery"] as const;
export type RateTarget = (typeof RATE_TARGETS)[number];

export const RATE_SOURCE_TYPES = ["html-table", "pdf-text"] as const;
export type RateSourceType = (typeof RATE_SOURCE_TYPES)[number];

export const RATE_UNITS = [
  "cents_per_kwh",
  "dollars_per_kwh",
  "dollars_per_month",
  "cents_per_month",
  "factor",
] as const;
export type RateUnit = (typeof RATE_UNITS)[number];

export const RATE_DATE_FORMATS = [
  "MMMM d, yyyy",
  "MMM d, yyyy",
  "d MMMM yyyy",
  "yyyy-MM-dd",
] as const;
export type RateDateFormat = (typeof RATE_DATE_FORMATS)[number];

/** RPP plans and the periods each price row must have (all of them, no more). */
export const RPP_TEMPLATE_PERIODS: Record<Plan, readonly string[]> = {
  tou: ["off", "mid", "on"],
  ulo: ["ultra_low", "off", "mid", "on"],
  tiered: ["tier1", "tier2"],
};

/** Delivery-table fields a template can fill, with the unit each is stored in. */
export const DELIVERY_FIELD_UNITS = {
  serviceChargeMonthly: "dollars_per_month",
  distributionCentsPerKwh: "cents_per_kwh",
  transmissionNetworkCentsPerKwh: "cents_per_kwh",
  transmissionConnectionCentsPerKwh: "cents_per_kwh",
  lossFactor: "factor",
  wmsCentsPerKwh: "cents_per_kwh",
  rrrpCentsPerKwh: "cents_per_kwh",
  smeMonthly: "dollars_per_month",
  sssAdminMonthly: "dollars_per_month",
  drpCapMonthly: "dollars_per_month",
} as const satisfies Record<string, RateUnit>;
export type DeliveryField = keyof typeof DELIVERY_FIELD_UNITS;
export const DELIVERY_FIELDS = Object.keys(DELIVERY_FIELD_UNITS) as DeliveryField[];
export const DELIVERY_RATE_CLASSES: readonly RateClass[] = ["UR", "R1", "R2"];

/** A cell in an HTML table: the row whose first cell matches `row`, the column whose header matches `column`. */
export interface CellRef {
  row: string;
  column: string;
  unit: RateUnit;
  /** In a sum only: a row or column that isn't there counts as absent instead of failing. */
  optional?: boolean;
}
/** A value in PDF text: the first capture group of `pattern`. */
export interface TextRef {
  pattern: string;
  unit: RateUnit;
  /** In a sum only: no match counts as absent instead of failing. */
  optional?: boolean;
}
export type ValueRef = CellRef | TextRef;

export interface FieldSpec {
  /** One value, or… */
  value?: ValueRef;
  /** …the sum of several (absent parts count as 0; at least one must be present). */
  sum?: ValueRef[];
  /** Inclusive validation range, in the field's stored unit. */
  range: [number, number];
}

export interface DateSpec {
  /** A regex whose first capture group is the date. */
  pattern: string;
  format: RateDateFormat;
}

export type EndRule = { rule: "open" } | { rule: "months"; months: number } | { rule: "inherit" };

export interface RateBlock {
  /**
   * html-table: `selector` (CSS, default "table"), then optionally only tables with text matching
   * `after` above them, then the `index`-th (default 0). pdf-text: the text from `start` up to
   * `end` (or the end of the document).
   */
  locator: { selector?: string; index?: number; after?: string; start?: string; end?: string };
  /** Read from the text above this table (the closest match); overrides the template's. */
  effectiveFrom?: DateSpec;
  records: { key: string; fields: Record<string, FieldSpec> }[];
}

export interface RateTemplate {
  schema: 1;
  target: RateTarget;
  sourceType: RateSourceType;
  /** Cell texts meaning "no value" (default N/A, -, —). */
  absent?: string[];
  /** Read from the whole page (the first match). */
  effectiveFrom?: DateSpec;
  effectiveTo: EndRule;
  /** Delivery fields not on the page: kept from the row in effect on the new row's start date. */
  carryOver?: DeliveryField[];
  blocks: RateBlock[];
  notes?: string;
}

/** What the API hands over after fetching and locating: per block a table or a text section. */
export interface LocatedBlock {
  /** Table cells, header row first (html-table). */
  cells?: string[][];
  /** Text above the table (up to ~1,500 characters) or the PDF section. */
  text: string;
  /** Why the block couldn't be located. */
  error?: string;
}
export interface LocatedDocument {
  pageText: string;
  blocks: LocatedBlock[];
}

export interface ValueCheck {
  key: string;
  field: string;
  /** What the page said (for each summed part, joined by " + "). */
  raw: string;
  value: number | null;
  range: [number, number];
  ok: boolean;
  problem?: string;
}

export type ProposedRow =
  | {
      target: "rpp";
      plan: Plan;
      effectiveFrom: string;
      prices: Record<string, number>;
    }
  | {
      target: "delivery";
      rateClass: RateClass;
      effectiveFrom: string;
      values: Partial<Record<DeliveryField, number>>;
      carryOver: DeliveryField[];
    };

export interface ParseResult {
  /** True only when every value parsed and passed validation; only then may rows be applied. */
  ok: boolean;
  rows: ProposedRow[];
  checks: ValueCheck[];
  /** Problems that aren't about one value (a missing table, a date that didn't parse). */
  errors: string[];
  effectiveTo: EndRule;
}

const DEFAULT_ABSENT = ["N/A", "n/a", "-", "—", "–"];

export function regex(pattern: string, flags = "i"): RegExp {
  return new RegExp(pattern, flags);
}

const SCALE: Record<RateUnit, { per: "kwh" | "month" | "factor"; cents: number }> = {
  cents_per_kwh: { per: "kwh", cents: 1 },
  dollars_per_kwh: { per: "kwh", cents: 100 },
  cents_per_month: { per: "month", cents: 1 },
  dollars_per_month: { per: "month", cents: 100 },
  factor: { per: "factor", cents: 1 },
};

/** Converts `value` from `from` to `to`; throws when the dimensions differ (per kWh vs per month). */
export function convertUnit(value: number, from: RateUnit, to: RateUnit): number {
  const a = SCALE[from];
  const b = SCALE[to];
  if (a.per !== b.per)
    throw new Error(`a value in ${label(from)} can't fill a field in ${label(to)}`);
  return Math.round(((value * a.cents) / b.cents) * 1e6) / 1e6;
}

export const label = (u: RateUnit) =>
  ({
    cents_per_kwh: "¢/kWh",
    dollars_per_kwh: "$/kWh",
    dollars_per_month: "$/month",
    cents_per_month: "¢/month",
    factor: "a factor",
  })[u];

/**
 * The first number in a cell, e.g. "$42.20 1 6" → 42.2 (trailing footnote marks ignored),
 * "-0.55¢ 5" → -0.55. A "$" or "¢" next to it must agree with the declared unit.
 */
export function readNumber(
  text: string,
  unit: RateUnit,
  absent: readonly string[] = DEFAULT_ABSENT,
): { value: number } | { absent: true } | { problem: string } {
  // Words split on single spaces, so no pattern below can backtrack on a run of them; a cell
  // is short, and anything past 400 characters isn't a rate.
  const words = text.slice(0, 400).split(/\s/).filter(Boolean);
  const t = words.join(" ");
  const bare = [...words];
  while (bare.length > 1 && /^\d{1,2}$/.test(bare.at(-1) as string)) bare.pop(); // footnote marks
  if (absent.includes(t) || absent.includes(bare.join(" "))) return { absent: true };
  const m = /([-−–]?) ?([$¢]?) ?([-−–]?) ?(\d[\d,]*(?:\.\d+)?) ?([¢$]?)/.exec(t);
  if (!m) return { problem: `no number in “${t}”` };
  const symbol = m[2] || m[5];
  if (symbol === "$" && unit.startsWith("cents"))
    return { problem: `“${t}” is in dollars but the template says ${label(unit)}` };
  if (symbol === "¢" && unit.startsWith("dollars"))
    return { problem: `“${t}” is in cents but the template says ${label(unit)}` };
  const negative = !!(m[1] || m[3]);
  const n = Number((m[4] as string).replaceAll(",", ""));
  return { value: negative ? -n : n };
}

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

/** Parses a date in one of the supported formats into YYYY-MM-DD; null when it doesn't fit. */
export function parseRateDate(text: string, format: RateDateFormat): string | null {
  const t = text.replace(/\s+/g, " ").trim();
  let y: number;
  let mo: number;
  let d: number;
  const month = (name: string, short: boolean) => {
    const n = name.toLowerCase().replace(/\.$/, "");
    const i = MONTHS.findIndex((m) => (short ? m.startsWith(n) && n.length >= 3 : m === n));
    return i + 1;
  };
  if (format === "yyyy-MM-dd") {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
    if (!m) return null;
    [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  } else if (format === "d MMMM yyyy") {
    const m = /^(\d{1,2}) ([A-Za-z]+) (\d{4})$/.exec(t);
    if (!m) return null;
    [d, mo, y] = [Number(m[1]), month(m[2] as string, false), Number(m[3])];
  } else {
    const m = /^([A-Za-z]+\.?) (\d{1,2}),? (\d{4})$/.exec(t);
    if (!m) return null;
    [mo, d, y] = [month(m[1] as string, format === "MMM d, yyyy"), Number(m[2]), Number(m[3])];
  }
  if (mo < 1) return null;
  try {
    return Temporal.PlainDate.from(
      { year: y, month: mo, day: d },
      { overflow: "reject" },
    ).toString();
  } catch {
    return null;
  }
}

/** The end date a rule gives a row starting on `from` (inherit is resolved against stored rows). */
export function endFromRule(rule: EndRule, from: string): string | null | "inherit" {
  if (rule.rule === "open") return null;
  if (rule.rule === "inherit") return "inherit";
  return Temporal.PlainDate.from(from)
    .add({ months: rule.months })
    .subtract({ days: 1 })
    .toString();
}

function findDate(spec: DateSpec, text: string, last: boolean): string | { problem: string } {
  const all = [...text.matchAll(regex(spec.pattern, "gi"))];
  const m = last ? all.at(-1) : all[0];
  if (!m) return { problem: `no effective date matching /${spec.pattern}/` };
  const raw = m[1] ?? m[0];
  return (
    parseRateDate(raw, spec.format) ?? {
      problem: `“${raw}” isn't a date in the form ${spec.format}`,
    }
  );
}

function cellValue(ref: CellRef, cells: string[][]): { raw: string } | { problem: string } {
  const header = cells[0] ?? [];
  const cols = header.flatMap((h, i) => (regex(ref.column).test(h.trim()) ? [i] : []));
  if (cols.length !== 1)
    return {
      problem: cols.length
        ? `${cols.length} columns match /${ref.column}/; make it more specific`
        : `no column matches /${ref.column}/`,
    };
  const rows = cells.slice(1).filter((r) => regex(ref.row).test((r[0] ?? "").trim()));
  if (rows.length !== 1)
    return {
      problem: rows.length
        ? `${rows.length} rows match /${ref.row}/; make it more specific`
        : `no row matches /${ref.row}/`,
    };
  const raw = (rows[0] as string[])[cols[0] as number];
  return raw === undefined ? { problem: `row /${ref.row}/ has no cell in that column` } : { raw };
}

function textValue(ref: TextRef, text: string): { raw: string } | { problem: string } {
  const m = regex(ref.pattern).exec(text);
  if (!m) return { problem: `no text matches /${ref.pattern}/` };
  return { raw: m[1] ?? m[0] };
}

/** Problems with a template that don't depend on the page (also checked by the Zod schema). */
export function templateProblems(t: RateTemplate): string[] {
  const out: string[] = [];
  const html = t.sourceType === "html-table";
  // Records with the same key in several blocks make one row (e.g. delivery + regulatory tables).
  const byKey = new Map<string, string[]>();
  for (const [bi, b] of t.blocks.entries()) {
    if (!(b.effectiveFrom ?? t.effectiveFrom)) out.push(`block ${bi + 1}: no effective date rule`);
    if (html && (b.locator.start || b.locator.end))
      out.push(
        `block ${bi + 1}: start/end locate PDF text; html-table blocks use selector, after and index`,
      );
    if (!html && !b.locator.start)
      out.push(`block ${bi + 1}: pdf-text blocks need a start pattern`);
    for (const r of b.records) {
      const where = `block ${bi + 1}, ${r.key}`;
      const seen = byKey.get(r.key) ?? [];
      for (const f of Object.keys(r.fields))
        if (seen.includes(f)) out.push(`${where}: ${f} is mapped twice`);
      byKey.set(r.key, [...seen, ...Object.keys(r.fields)]);
      for (const [f, spec] of Object.entries(r.fields)) {
        const refs = spec.sum ?? (spec.value ? [spec.value] : []);
        if (!refs.length || (spec.sum && spec.value))
          out.push(`${where}, ${f}: give either "value" or "sum"`);
        for (const ref of refs) {
          if (ref.optional && !spec.sum)
            out.push(`${where}, ${f}: "optional" is only for parts of a sum`);
          if (html !== "row" in ref)
            out.push(
              `${where}, ${f}: ${html ? "html-table values need row and column" : "pdf-text values need a pattern"}`,
            );
        }
        if (!(spec.range[0] <= spec.range[1])) out.push(`${where}, ${f}: the range is backwards`);
      }
    }
  }
  for (const [key, fields] of byKey) {
    if (t.target === "rpp") {
      const want = RPP_TEMPLATE_PERIODS[key as Plan];
      if (!want) {
        out.push(`${key}: the key must be one of ${Object.keys(RPP_TEMPLATE_PERIODS).join(", ")}`);
        continue;
      }
      if ([...fields].sort().join() !== [...want].sort().join())
        out.push(`${key}: a ${key} row needs exactly these periods: ${want.join(", ")}`);
    } else {
      if (!DELIVERY_RATE_CLASSES.includes(key as RateClass))
        out.push(`${key}: the key must be one of ${DELIVERY_RATE_CLASSES.join(", ")}`);
      for (const f of fields)
        if (!(f in DELIVERY_FIELD_UNITS)) out.push(`${key}: unknown field ${f}`);
      for (const f of t.carryOver ?? [])
        if (fields.includes(f)) out.push(`${key}: ${f} is both mapped and carried over`);
      const covered = new Set([...fields, ...(t.carryOver ?? [])]);
      const missing = DELIVERY_FIELDS.filter((f) => !covered.has(f));
      if (missing.length)
        out.push(`${key}: map or carry over ${missing.join(", ")} (a row is never partial)`);
    }
  }
  return out;
}

/** Applies a template to a located document. Never throws for page problems: they're reported. */
export function parseWithTemplate(t: RateTemplate, doc: LocatedDocument): ParseResult {
  const errors = templateProblems(t);
  const checks: ValueCheck[] = [];
  if (errors.length) return { ok: false, rows: [], checks, errors, effectiveTo: t.effectiveTo };
  const absent = t.absent ?? DEFAULT_ABSENT;
  const pageDate = t.effectiveFrom ? findDate(t.effectiveFrom, doc.pageText, false) : null;
  // Values go in a Map: field names come from the template, never onto an object directly.
  const merged = new Map<string, { date: string; values: Map<string, number> }>();

  for (const [bi, b] of t.blocks.entries()) {
    const loc = doc.blocks[bi];
    if (!loc || loc.error) {
      errors.push(`block ${bi + 1}: ${loc?.error ?? "not found on the page"}`);
      continue;
    }
    const date = b.effectiveFrom ? findDate(b.effectiveFrom, loc.text, true) : pageDate;
    if (date === null || typeof date !== "string") {
      errors.push(`block ${bi + 1}: ${date?.problem ?? "no effective date"}`);
      continue;
    }
    for (const r of b.records) {
      const into: { date: string; values: Map<string, number> } = merged.get(r.key) ?? {
        date,
        values: new Map(),
      };
      if (into.date !== date) {
        errors.push(
          `${r.key}: block ${bi + 1} is effective ${date}, an earlier block ${into.date}`,
        );
        continue;
      }
      merged.set(r.key, into);
      for (const [field, spec] of Object.entries(r.fields)) {
        const check = readField(t, field, spec, loc, absent);
        checks.push({ key: r.key, ...check });
        if (check.ok) into.values.set(field, check.value as number);
      }
    }
  }
  const ok = !errors.length && checks.length > 0 && checks.every((c) => c.ok);
  const rows: ProposedRow[] = [...merged].map(([key, { date, values: v }]) => {
    const values = Object.fromEntries(v);
    return t.target === "rpp"
      ? { target: "rpp", plan: key as Plan, effectiveFrom: date, prices: values }
      : {
          target: "delivery",
          rateClass: key as RateClass,
          effectiveFrom: date,
          values,
          carryOver: [...(t.carryOver ?? [])],
        };
  });
  return { ok, rows: ok ? rows : [], checks, errors, effectiveTo: t.effectiveTo };
}

function readField(
  t: RateTemplate,
  field: string,
  spec: FieldSpec,
  loc: LocatedBlock,
  absent: readonly string[],
): Omit<ValueCheck, "key"> {
  const target: RateUnit =
    t.target === "rpp" ? "cents_per_kwh" : DELIVERY_FIELD_UNITS[field as DeliveryField];
  const refs = spec.sum ?? [spec.value as ValueRef];
  const raws: string[] = [];
  let total = 0;
  let present = 0;
  let problem: string | undefined;
  for (const ref of refs) {
    const found =
      "row" in ref
        ? loc.cells
          ? cellValue(ref, loc.cells)
          : { problem: "no table" }
        : textValue(ref, loc.text);
    if ("problem" in found) {
      if (ref.optional) {
        raws.push("(not on the page)");
        continue;
      }
      problem = found.problem;
      break;
    }
    raws.push(found.raw.replace(/\s+/g, " ").trim());
    const n = readNumber(found.raw, ref.unit, absent);
    if ("problem" in n) {
      problem = n.problem;
      break;
    }
    if ("absent" in n) {
      if (!spec.sum) {
        problem = `“${raws.at(-1)}”: no value on the page`;
        break;
      }
      continue;
    }
    try {
      total += convertUnit(n.value, ref.unit, target);
      present++;
    } catch (e) {
      problem = (e as Error).message;
      break;
    }
  }
  if (!problem && present === 0) problem = "none of the summed cells has a value";
  const value = problem ? null : Math.round(total * 1e6) / 1e6;
  const [lo, hi] = spec.range;
  if (!problem && ((value as number) < lo || (value as number) > hi))
    problem = `${value} is outside ${lo}–${hi} ${label(target)}`;
  return {
    field,
    raw: raws.join(" + "),
    value,
    range: spec.range,
    ok: !problem,
    ...(problem ? { problem } : {}),
  };
}
