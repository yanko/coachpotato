/**
 * Green Button (NAESB ESPI) XML, as exported by Hydro One "Download My Data" (SPEC ING-3).
 *
 * Hydro One's 60-minute export (CONTEXT §5):
 * - ReadingType uom 72 (Wh) with powerOfTenMultiplier −3, so kWh = value × 10^m / 1000.
 * - IntervalBlocks of one day; each IntervalReading has a UTC epoch start, `cost` in
 *   1/100,000 CAD, `tou` (1 on-peak, 2 mid-peak, 3 off-peak) and ReadingQuality
 *   (0 valid, 8 estimated).
 * - One UsageSummary per bill with `costAdditionalDetailLastPeriod` lines keyed by `note`
 *   (amounts in 1/100,000 CAD; dates as UTC epoch seconds, shown as Toronto dates).
 * A customer-information (RetailCustomer) document is refused before anything is read.
 */
import { XMLParser } from "fast-xml-parser";

export type EspiTou = "on" | "mid" | "off";

export interface EspiReading {
  /** UTC instant, ISO 8601. */
  startUtc: string;
  durationS: number;
  kwh: number;
  /** Utility's energy cost for the interval in CAD, when given. */
  costCad: number | null;
  /** Utility's TOU period for the interval, when given. */
  tou: EspiTou | null;
  /** ESPI ReadingQuality code, when given (0 valid, 8 estimated). */
  quality: number | null;
}

/** Normalised bill components (CAD). */
export const BILL_COMPONENTS = [
  "offPeak",
  "midPeak",
  "onPeak",
  "ultraLow",
  "tier1",
  "tier2",
  "delivery",
  "regulatory",
  "oer",
  "hst",
  "totalElectricity",
  "totalCharges",
  "amountDue",
] as const;
export type BillComponent = (typeof BILL_COMPONENTS)[number];

export interface EspiBillLine {
  note: string;
  /** CAD, for money lines. */
  amountCad: number | null;
  /** Scaled measurement value (kWh for uom 72, epoch s for uom 27, days for uom 111). */
  value: number | null;
  uom: number | null;
}

export interface EspiBill {
  /** First day of the billing period (YYYY-MM-DD). */
  periodStart: string;
  /** Day after the last day (YYYY-MM-DD), i.e. the current read date. */
  periodEnd: string;
  days: number;
  billDate: string | null;
  dueDate: string | null;
  kwh: number | null;
  components: Partial<Record<BillComponent, number>>;
  /** Every detail line as given, unknown notes included. */
  lines: EspiBillLine[];
  /** Amount due differs from the period's total charges (equal billing or a balance carried). */
  equalBilling: boolean;
  /** UsageSummary qualityOfReading, when given. */
  quality: number | null;
}

export interface EspiParseResult {
  kind: "espi_xml";
  uom: number;
  powerOfTenMultiplier: number;
  readings: EspiReading[];
  bills: EspiBill[];
  errors: string[];
}

/** ESPI ReadingQuality codes treated as estimated (8 reference day, 9 interpolation). */
export const ESPI_ESTIMATED = new Set([8, 9]);
const TOU_CODES: Record<number, EspiTou> = { 1: "on", 2: "mid", 3: "off" };
/** ESPI money amounts are hundred-thousandths of the currency unit. */
const MONEY_SCALE = 100_000;

/** ESPI unit-of-measure code for watt-hours. */
export const UOM_WH = 72;

type Node = Record<string, unknown>;

function collect(node: unknown, key: string, out: Node[] = []): Node[] {
  if (Array.isArray(node)) {
    for (const n of node) collect(n, key, out);
  } else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (k === key) {
        for (const item of Array.isArray(v) ? v : [v]) {
          if (item && typeof item === "object") out.push(item as Node);
        }
      } else {
        collect(v, key, out);
      }
    }
  }
  return out;
}

const num = (v: unknown, fallback?: number): number => {
  const n =
    typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  if (Number.isFinite(n)) return n;
  if (fallback !== undefined) return fallback;
  throw new Error(`Expected a number, got ${JSON.stringify(v)}`);
};

/**
 * True for a Green Button customer-information document (RetailCustomer / Customer,
 * CustomerAccount, ServiceLocation …). Element tags only: usage feeds link to
 * `…/RetailCustomer/<id>/UsagePoint` in attributes, which must not match.
 */
export function isRetailCustomerXml(text: string): boolean {
  return (
    /<(?:[\w-]+:)?(?:RetailCustomer|Customer|CustomerAccount|CustomerAgreement|ServiceLocation|ServiceSupplier)[\s>/]/.test(
      text,
    ) ||
    /type="espi-(?:entry|feed)\/(?:RetailCustomer|Customer|CustomerAccount|ServiceLocation)"/.test(
      text,
    )
  );
}

export class RetailCustomerError extends Error {
  constructor() {
    super(
      "This is a Green Button customer-information file (name, address, account). Coach Potato doesn't import it; nothing was stored.",
    );
  }
}

export function isEspiXml(text: string): boolean {
  const head = text.slice(0, 4096);
  return (
    /^\s*(<\?xml[^>]*>\s*)?</.test(head) &&
    /(IntervalBlock|IntervalReading|espi|<feed)/i.test(text.slice(0, 65536))
  );
}

export function parseEspi(input: Uint8Array | string): EspiParseResult {
  const text = typeof input === "string" ? input : new TextDecoder("utf-8").decode(input);
  if (isRetailCustomerXml(text)) throw new RetailCustomerError();
  const parser = new XMLParser({
    removeNSPrefix: true,
    ignoreAttributes: true,
    parseTagValue: false,
  });
  const doc = parser.parse(text) as unknown;
  const errors: string[] = [];

  const readingTypes = collect(doc, "ReadingType");
  if (readingTypes.length > 1) {
    const sigs = new Set(
      readingTypes.map((r) => `${r.uom}|${r.powerOfTenMultiplier}|${r.flowDirection}`),
    );
    if (sigs.size > 1) {
      throw new Error("Multiple different ReadingTypes in one feed are not supported yet");
    }
  }
  const rt = readingTypes[0] ?? {};
  const uom = num(rt.uom, UOM_WH);
  const powerOfTenMultiplier = num(rt.powerOfTenMultiplier, 0);
  if (uom !== UOM_WH) throw new Error(`Unsupported unit of measure ${uom} (expected 72 = Wh)`);
  const scale = 10 ** powerOfTenMultiplier / 1000;

  const byStart = new Map<number, EspiReading>();
  for (const block of collect(doc, "IntervalBlock")) {
    for (const r of collect(block, "IntervalReading")) {
      const tp = (r.timePeriod ?? {}) as Node;
      let start: number;
      let duration: number;
      let value: number;
      try {
        start = num(tp.start);
        duration = num(tp.duration);
        value = num(r.value);
      } catch (e) {
        errors.push(`IntervalReading skipped: ${(e as Error).message}`);
        continue;
      }
      const cost = optNum(r.cost);
      const touCode = optNum(r.tou);
      const rq = r.ReadingQuality as Node | Node[] | undefined;
      const quality = optNum((Array.isArray(rq) ? rq[0] : rq)?.quality);
      const reading: EspiReading = {
        startUtc: Temporal.Instant.fromEpochMilliseconds(start * 1000).toString(),
        durationS: duration,
        kwh: Math.round(value * scale * 1e6) / 1e6,
        costCad: cost === null ? null : cost / MONEY_SCALE,
        tou: touCode === null ? null : (TOU_CODES[touCode] ?? null),
        quality,
      };
      const prev = byStart.get(start);
      if (prev && (prev.kwh !== reading.kwh || prev.durationS !== reading.durationS)) {
        errors.push(`Conflicting readings at ${reading.startUtc}: ${prev.kwh} vs ${reading.kwh}`);
        continue;
      }
      byStart.set(start, reading);
    }
  }
  const readings = [...byStart.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => r);
  const bills = parseUsageSummaries(doc, errors);
  return { kind: "espi_xml", uom, powerOfTenMultiplier, readings, bills, errors };
}

const optNum = (v: unknown): number | null => {
  const n = num(v, Number.NaN);
  return Number.isFinite(n) ? n : null;
};

/** ESPI times are UTC instants; bill dates are shown as Toronto dates (as on the bill). */
const utcDate = (epochS: number) =>
  Temporal.Instant.fromEpochMilliseconds(epochS * 1000)
    .toZonedDateTimeISO("America/Toronto")
    .toPlainDate()
    .toString();

/** Bill-line notes → normalised components (Hydro One wording, case-insensitive). */
const NOTE_COMPONENTS: [RegExp, BillComponent][] = [
  [/^off-?peak charge/i, "offPeak"],
  [/^mid-?peak charge/i, "midPeak"],
  [/^on-?peak charge/i, "onPeak"],
  [/^ultra-?low/i, "ultraLow"],
  [/^tier ?1/i, "tier1"],
  [/^tier ?2/i, "tier2"],
  [/^delivery charge/i, "delivery"],
  [/^regulatory charge/i, "regulatory"],
  [/^ontario electricity rebate/i, "oer"],
  [/^hst\b/i, "hst"],
  [/^total electricity charges/i, "totalElectricity"],
  [/^total charges/i, "totalCharges"],
  [/^amount due/i, "amountDue"],
];

function parseUsageSummaries(doc: unknown, errors: string[]): EspiBill[] {
  const bills: EspiBill[] = [];
  for (const us of collect(doc, "UsageSummary")) {
    const bp = (us.billingPeriod ?? {}) as Node;
    const start = optNum(bp.start);
    const duration = optNum(bp.duration);
    if (start === null || duration === null) {
      errors.push("UsageSummary skipped: no billingPeriod");
      continue;
    }
    const lines: EspiBillLine[] = [];
    const components: Partial<Record<BillComponent, number>> = {};
    const byNote = new Map<string, EspiBillLine>();
    const details = us.costAdditionalDetailLastPeriod;
    for (const d of (Array.isArray(details) ? details : details ? [details] : []) as Node[]) {
      const note = String(d.note ?? "").trim();
      const m = (d.measurement ?? {}) as Node;
      const amount = optNum(d.amount);
      const raw = optNum(m.value);
      const uomCode = optNum(m.uom);
      const p10 = optNum(m.powerOfTenMultiplier) ?? 0;
      const value =
        raw === null ? null : uomCode === 72 ? (raw * 10 ** p10) / 1000 : raw * 10 ** p10;
      const line: EspiBillLine = {
        note,
        amountCad: amount === null ? null : amount / MONEY_SCALE,
        value,
        uom: uomCode,
      };
      lines.push(line);
      byNote.set(note.toLowerCase(), line);
      const comp = NOTE_COMPONENTS.find(([re]) => re.test(note))?.[1];
      if (comp && line.amountCad !== null) components[comp] = line.amountCad;
    }
    const lineValue = (note: string) => byNote.get(note.toLowerCase())?.value ?? null;
    const dateOf = (note: string) => {
      const v = lineValue(note);
      return v === null ? null : utcDate(v);
    };
    const total = optNum(us.costAdditionalLastPeriod);
    if (components.totalCharges === undefined && total !== null)
      components.totalCharges = total / MONEY_SCALE;
    const oc = (us.overallConsumptionLastPeriod ?? {}) as Node;
    const ocValue = optNum(oc.value);
    const ocKwh =
      ocValue === null ? null : (ocValue * 10 ** (optNum(oc.powerOfTenMultiplier) ?? -3)) / 1000;
    const kwh =
      lineValue("Usage (unadjusted)") ?? lineValue("Primary Metered Consumption") ?? ocKwh;
    const due = components.amountDue;
    const totalCharges = components.totalCharges;
    bills.push({
      periodStart: utcDate(start),
      periodEnd: utcDate(start + duration),
      days: lineValue("Number of days in bill period") ?? Math.round(duration / 86400),
      billDate: dateOf("Bill Date"),
      dueDate: dateOf("Due Date"),
      kwh: kwh === null ? null : Math.round(kwh * 1e6) / 1e6,
      components,
      lines,
      equalBilling:
        due !== undefined && totalCharges !== undefined && Math.abs(due - totalCharges) > 0.005,
      quality: optNum(us.qualityOfReading),
    });
  }
  return bills.sort((a, b) => a.periodStart.localeCompare(b.periodStart));
}
