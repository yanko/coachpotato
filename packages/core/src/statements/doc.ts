/**
 * The statement as a document (TS-1, TS-7): every figure and sentence the PDF and the HTML
 * preview show, built once here so both say exactly the same. Issued statements store this as
 * their snapshot.
 */
import type { CostRow } from "../analytics/statement.ts";
import { type Adjustment, allocateCents, LINE_KEYS, type LineKey, lineValues } from "./money.ts";
import {
  type DateRange,
  daysIn,
  fmtDate,
  fmtMonthShort,
  monthInitials,
  type PeriodKind,
  periodLabel,
  shortRange,
} from "./periods.ts";

export type HstMode = "pass_through" | "charged";
export type StatementStatus = "draft" | "issued" | "void";
export type FixedChargeChoice = {
  mode: "not_included" | "kwh_share" | "half" | "fixed_percent" | "none";
  percent?: number | null;
};

export interface Party {
  name: string | null;
  address: string;
  contact?: string;
  unit?: string;
}

export interface StatementInput {
  status: StatementStatus;
  /** The issued number, or what the next one would be (drafts). */
  number: string;
  issueDate: string;
  dueDate: string;
  kind: PeriodKind;
  period: DateRange;
  issuer: { name: string | null; address: string; contact: string };
  tenant: { name: string | null; unit: string; address: string };
  basis: string;
  payment: string;
  hst: { mode: HstMode; number: string | null };
  fixedCharge: FixedChargeChoice;
  /** The coach statement's total row for the period (TS-1). */
  figures: CostRow;
  /** `partial`: fewer days with data than the month has. */
  monthly: { month: string; kwh: number | null; estimated: boolean; partial?: boolean }[];
  daily: { date: string; kwh: number | null; estimated: boolean }[];
  previous: DateRange & { kwh: number | null };
  lastYear: DateRange & { kwh: number | null };
  /**
   * The Hydro One bills the period touches: the whole bill's total, and the coach-house usage
   * this statement charges for the days inside it.
   */
  bills: (DateRange & { accountTotalCad: number | null; chargedCad: number })[];
  /** Usage charged for days no bill covers yet (estimated). */
  unbilledCad: number;
  clampName: string;
  gapEstimation: boolean;
  adjustments: Adjustment[];
}

export interface DocLine {
  key: LineKey;
  label: string;
  detail: string | null;
  cents: number;
  /** Footnote marks: "*" priced in part from published rates, "†" kWh include estimated gaps. */
  marks: string[];
}

export interface DocAdjustment {
  number: string;
  reason: Adjustment["reason"];
  title: string;
  lines: { key: LineKey; label: string; cents: number }[];
  cents: number;
  /** Exact per-line change (dollars): what later true-ups count as settled. */
  exact: Record<LineKey, number>;
  /** The billed share the adjusted statement is settled at afterwards. */
  billedShare: number;
}

export interface Comparison extends DateRange {
  label: string;
  kwh: number | null;
  /** Percent change of this period's kWh against it; null without data. */
  changePct: number | null;
}

export interface StatementDoc {
  version: 1;
  status: StatementStatus;
  number: string;
  issueDate: string;
  /** The issue instant (UTC), the PDF's creation date; null until issued (TS-8). */
  issuedAt: string | null;
  dueDate: string;
  kind: PeriodKind;
  period: DateRange & { label: string; days: number };
  issuer: { name: string; address: string; contact: string };
  tenant: { name: string; unit: string; address: string };
  basis: string;
  glance: { kwh: number; avgPerDay: number; previous: Comparison; lastYear: Comparison };
  monthly: {
    month: string;
    /** "Nov 2026" (tooltips, tables); `short` is the chart label ("N", "D '25"). */
    label: string;
    short: string;
    kwh: number | null;
    estimated: boolean;
    partial: boolean;
  }[];
  daily: { date: string; kwh: number | null; estimated: boolean }[];
  lines: DocLine[];
  chargesCents: number;
  adjustments: DocAdjustment[];
  totalCents: number;
  /** HST included in the charges (pass-through) or charged; informational. */
  hstNote: string | null;
  footnotes: string[];
  method: string[];
  bills: {
    period: string;
    /** The bill's days inside the statement period: "Nov 1–5, 5 of 30 days" or "All 30 days". */
    covered: string;
    coveredDays: number;
    billDays: number;
    accountTotalCents: number | null;
    /** The coach-house usage this statement charges for those days. */
    chargedCents: number;
  }[];
  /** Usage on days no bill covers yet; null when there are none. */
  unbilledCents: number | null;
  /** Those days: "May 1–31, 31 days"; null when there are none. */
  unbilledCovered: string | null;
  payment: string;
  contact: string;
  footer: string;
  /** Exact figures for reconciliation and later true-ups (never shown). */
  figures: {
    totalCad: number;
    totalCents: number;
    billedShare: number;
    lines: Record<LineKey, number>;
    estimate: boolean;
  };
}

const LABELS: Record<LineKey, string> = {
  off: "Off-peak",
  mid: "Mid-peak",
  on: "On-peak",
  delivery: "Delivery",
  regulatory: "Regulatory",
  oer: "Ontario Electricity Rebate (credit)",
  hst: "",
  fixed: "",
};

const kwhText = (x: number) =>
  x.toLocaleString("en-CA", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const pct = (x: number, digits = 0) =>
  `${(x * 100).toLocaleString("en-CA", { maximumFractionDigits: digits, minimumFractionDigits: digits })} %`;
export const fmtCents = (c: number) => {
  const s = (Math.abs(c) / 100).toLocaleString("en-CA", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${c < 0 ? "−" : ""}$${s}`;
};
export const fmtSignedCents = (c: number) => (c > 0 ? `+${fmtCents(c)}` : fmtCents(c));

const SAMPLE_ISSUER = "the landlord";

function fixedLabel(f: FixedChargeChoice, share: number | null): string {
  const what = "Fixed monthly charge, coach-house share";
  if (f.mode === "half") return `${what} (half, incl. OER and HST)`;
  if (f.mode === "fixed_percent") return `${what} (${f.percent ?? 0} %, incl. OER and HST)`;
  return `${what} (${share === null ? "kWh share" : pct(share, 1)} of kWh, incl. OER and HST)`;
}

export function buildStatementDoc(i: StatementInput): StatementDoc {
  const f = i.figures;
  const exact = lineValues(f);
  const totalCents = Math.round(f.totalCad * 100);
  const cents = allocateCents(
    LINE_KEYS.map((k) => exact[k]),
    totalCents,
  );
  const estimatedKwh = f.kwhBySource.meter + f.kwhBySource.pattern;
  const costMark = f.billedShare < 1 && f.kwh > 0 ? ["*"] : [];
  const kwhMark = estimatedKwh > 0.0005 ? ["†"] : [];
  const sub = f.energyCad + f.deliveryCad + f.regulatoryCad;
  const hstPct = sub > 0 ? Math.round((f.hstCad / sub) * 1000) / 10 : null;
  const showFixed =
    f.fixedChargeCad !== null &&
    i.fixedCharge.mode !== "not_included" &&
    i.fixedCharge.mode !== "none";

  const lines: DocLine[] = [];
  LINE_KEYS.forEach((key, n) => {
    const c = cents[n] as number;
    if (key === "off" || key === "mid" || key === "on") {
      const p = f.byPeriod[key];
      if (p.kwh <= 0 && c === 0) return;
      const rate = p.kwh > 0 ? (p.energyCad / p.kwh) * 100 : 0;
      lines.push({
        key,
        label: LABELS[key],
        detail: `${kwhText(p.kwh)} kWh × ${rate.toFixed(2)} ¢/kWh`,
        cents: c,
        marks: [...costMark, ...kwhMark],
      });
      return;
    }
    if (key === "fixed") {
      if (showFixed)
        lines.push({
          key,
          label: fixedLabel(i.fixedCharge, f.kwhShare),
          detail: null,
          cents: c,
          marks: [],
        });
      return;
    }
    if (key === "hst") {
      const rate = hstPct === null ? "" : ` (${hstPct} %)`;
      const label =
        i.hst.mode === "charged"
          ? `HST${rate}${i.hst.number ? ` · registration no. ${i.hst.number}` : ""}`
          : "HST paid to Hydro One on this usage (recovered at cost)";
      const detail =
        hstPct === null
          ? null
          : `${hstPct} % of ${fmtCents(Math.round(sub * 100))} before the rebate`;
      lines.push({ key, label, detail, cents: c, marks: costMark });
      return;
    }
    lines.push({ key, label: LABELS[key], detail: null, cents: c, marks: costMark });
  });

  const adjustments: DocAdjustment[] = i.adjustments.map((a) => ({
    number: a.number,
    reason: a.reason,
    exact: { ...a.exact },
    billedShare: a.billedShare,
    title: `Adjustment for statement ${a.number} (${a.reason === "estimated_to_billed" ? "estimated, now billed" : "rates or data changed"})`,
    lines: a.lines.map((l) => ({ key: l.key, label: adjustmentLabel(l.key), cents: l.cents })),
    cents: a.cents,
  }));
  const adjCents = adjustments.reduce((s, a) => s + a.cents, 0);

  const issuerName = i.issuer.name?.trim() || SAMPLE_ISSUER;
  const compare = (c: DateRange & { kwh: number | null }, label: string): Comparison => ({
    from: c.from,
    to: c.to,
    label,
    kwh: c.kwh,
    changePct: c.kwh && c.kwh > 0 ? ((f.kwh - c.kwh) / c.kwh) * 100 : null,
  });

  const footnotes: string[] = [];
  if (costMark.length)
    footnotes.push(
      `* Estimated: ${pct(1 - f.billedShare)} of this period's kWh aren't on a Hydro One bill yet and are priced from the published prices and rates. A later statement corrects them when the bill arrives.`,
    );
  if (kwhMark.length)
    footnotes.push(
      `† Includes ${kwhText(estimatedKwh)} kWh estimated for hours the energy monitor missed.`,
    );

  const method: string[] = [
    `Measured by the in-house energy monitor (${i.clampName}) on the coach house's supply: a sub-meter inside the household's Hydro One account.`,
  ];
  if (estimatedKwh > 0.0005)
    method.push(
      `${kwhText(estimatedKwh)} kWh (${pct(f.kwh > 0 ? estimatedKwh / f.kwh : 0, 1)}) of the ${kwhText(f.kwh)} kWh fills hours the monitor missed: estimated from the Hydro One meter (the household's use minus the main house's usual use) or, without it, from the same hour in the surrounding weeks.`,
    );
  else if (f.coverage < 1 && !i.gapEstimation)
    method.push("Hours the monitor missed aren't charged: gap estimation is off.");
  else method.push("No hours were estimated: the monitor recorded the whole period.");
  if (i.bills.length)
    method.push(
      `Priced with the Hydro One bills for ${i.bills.map((b) => periodLabel("custom", b)).join("; ")}: the meter's hourly energy prices, and each bill's own delivery and regulatory charges per kWh.`,
    );
  const otherMethods = f.methods.filter((m) => !m.startsWith("Bill "));
  if (otherMethods.length)
    method.push(
      `Hours no bill covers yet are priced with the published prices for the account's plan and these delivery and regulatory rates: ${otherMethods.join("; ")}.`,
    );
  method.push(
    f.costProvenance === "billed"
      ? "Every charge on this statement comes from a Hydro One bill."
      : `${pct(f.billedShare)} of the kWh are priced from Hydro One bills; the rest are estimated (*).`,
  );
  if (i.fixedCharge.mode === "not_included" || i.fixedCharge.mode === "none")
    method.push("The account's fixed monthly charge isn't shared on this statement.");
  method.push(`Basis: ${i.basis}`);

  return {
    version: 1,
    status: i.status,
    number: i.number,
    issueDate: i.issueDate,
    issuedAt: null,
    dueDate: i.dueDate,
    kind: i.kind,
    period: { ...i.period, label: periodLabel(i.kind, i.period), days: f.days },
    issuer: { name: issuerName, address: i.issuer.address, contact: i.issuer.contact },
    tenant: {
      name: i.tenant.name?.trim() || "the tenant",
      unit: i.tenant.unit,
      address: i.tenant.address,
    },
    basis: i.basis,
    glance: {
      kwh: f.kwh,
      avgPerDay: f.days > 0 ? f.kwh / f.days : 0,
      previous: compare(i.previous, "Previous period"),
      lastYear: compare(i.lastYear, "Same period last year"),
    },
    monthly: (() => {
      const short = monthInitials(i.monthly.map((m) => m.month));
      return i.monthly.map((m, n) => ({
        ...m,
        label: fmtMonthShort(m.month),
        short: short[n] as string,
        partial: m.partial ?? false,
      }));
    })(),
    daily: i.daily,
    lines,
    chargesCents: totalCents,
    adjustments,
    totalCents: totalCents + adjCents,
    hstNote:
      i.hst.mode === "pass_through"
        ? "The landlord charges no HST of their own: the HST line is what Hydro One charged on this usage, passed on at cost."
        : null,
    footnotes,
    method,
    bills: i.bills.map((b) => {
      // ISO dates: the later start and the earlier end (strings, so not Math.max/min).
      const [from, to] = [[b.from, i.period.from].sort()[1], [b.to, i.period.to].sort()[0]] as [
        string,
        string,
      ];
      const coveredDays = from <= to ? daysIn({ from, to }) : 0;
      const billDays = daysIn(b);
      return {
        period: periodLabel("custom", b),
        covered:
          coveredDays === billDays
            ? `All ${billDays} days`
            : `${shortRange(from, to)}, ${coveredDays} of ${billDays} days`,
        coveredDays,
        billDays,
        accountTotalCents: b.accountTotalCad === null ? null : Math.round(b.accountTotalCad * 100),
        chargedCents: Math.round(b.chargedCad * 100),
      };
    }),
    unbilledCents: Math.abs(i.unbilledCad) >= 0.005 ? Math.round(i.unbilledCad * 100) : null,
    unbilledCovered: Math.abs(i.unbilledCad) >= 0.005 ? uncoveredDays(i.period, i.bills) : null,
    payment: i.payment,
    contact: i.issuer.contact,
    footer: `Prepared by ${issuerName} from this household's Hydro One bills. This is not a bill from Hydro One.`,
    figures: {
      totalCad: f.totalCad,
      totalCents,
      billedShare: f.billedShare,
      lines: exact,
      estimate: i.gapEstimation,
    },
  };
}

/** The period's days no bill covers: "May 1–31, 31 days", or "12 days" when not one run. */
function uncoveredDays(period: DateRange, bills: readonly DateRange[]): string {
  const days: string[] = [];
  const end = Temporal.PlainDate.from(period.to);
  for (
    let d = Temporal.PlainDate.from(period.from);
    Temporal.PlainDate.compare(d, end) <= 0;
    d = d.add({ days: 1 })
  ) {
    const s = d.toString();
    if (!bills.some((b) => b.from <= s && s <= b.to)) days.push(s);
  }
  const n = days.length;
  const first = days[0];
  const last = days.at(-1);
  if (!first || !last) return "0 days";
  const run = daysIn({ from: first, to: last }) === n;
  return run ? `${shortRange(first, last)}, ${n} ${n === 1 ? "day" : "days"}` : `${n} days`;
}

/** An address as its lines, as typed (blank lines and stray spaces dropped). */
export const addressLines = (s: string): string[] =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

/** kWh with one decimal, en-CA. */
export const fmtKwh = (x: number) => kwhText(x);

/** The "At a glance" lines, worded once for the PDF and the preview. */
export function glanceLines(d: StatementDoc): string[] {
  const cmp = (c: Comparison) => {
    if (c.kwh === null) return `${c.label}: —`;
    const change =
      c.changePct === null
        ? ""
        : ` (${c.changePct > 0 ? "+" : c.changePct < 0 ? "−" : ""}${Math.abs(c.changePct).toFixed(0)} %)`;
    return `${c.label} (${periodLabel("custom", c)}): ${kwhText(c.kwh)} kWh${change}`;
  };
  return [
    `Use: ${kwhText(d.glance.kwh)} kWh over ${d.period.days} days`,
    `Average: ${d.glance.avgPerDay.toFixed(2)} kWh/day`,
    cmp(d.glance.previous),
    cmp(d.glance.lastYear),
  ];
}

/** The bills table rows, worded once: bill period, dates covered, bill total, charged here. */
export function billRows(d: StatementDoc): [string, string, string, string][] {
  const rows = d.bills.map((b): [string, string, string, string] => [
    b.period,
    b.covered,
    b.accountTotalCents === null ? "—" : fmtCents(b.accountTotalCents),
    fmtCents(b.chargedCents),
  ]);
  if (d.unbilledCents !== null)
    rows.push([
      "Not on a Hydro One bill yet (estimated *)",
      d.unbilledCovered ?? "—",
      "—",
      fmtCents(d.unbilledCents),
    ]);
  return rows;
}

export const BILL_COLUMNS = [
  "Bill period",
  "Dates covered",
  "Bill total",
  "Charged on this statement",
] as const;

function adjustmentLabel(k: LineKey): string {
  if (k === "hst") return "HST";
  if (k === "fixed") return "Fixed charge share";
  return LABELS[k].replace(" (credit)", "");
}

/** "Due Dec 31, 2026" etc. for renderers. */
export { fmtDate };
