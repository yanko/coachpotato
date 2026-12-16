/** Number formats from BUILD-PROMPT §9: kWh and $ to 2 decimals, ¢/kWh to 1. CAD. */
const kwh2 = new Intl.NumberFormat("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const int = new Intl.NumberFormat("en-CA", { maximumFractionDigits: 0 });
const cad = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" });
const pct1 = new Intl.NumberFormat("en-CA", {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

export const fmtKwh = (v: number | null | undefined) =>
  v === null || v === undefined ? "—" : `${kwh2.format(v)} kWh`;
export const fmtNum2 = (v: number | null | undefined) =>
  v === null || v === undefined ? "—" : kwh2.format(v);
export const fmtInt = (v: number | null | undefined) =>
  v === null || v === undefined ? "—" : int.format(v);
/** Dollars (CAD) to currency text. */
export const fmtCad = (d: number | null | undefined) =>
  d === null || d === undefined ? "—" : cad.format(d);
export const fmtCents = (c: number | null | undefined) =>
  c === null || c === undefined ? "—" : cad.format(c / 100);
export const fmtPct = (v: number | null | undefined) =>
  v === null || v === undefined ? "—" : pct1.format(v);
export const fmtW = (v: number | null | undefined) =>
  v === null || v === undefined ? "—" : `${int.format(v)} W`;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-10" → "Oct 2026" */
export const fmtMonth = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
/** "2026-10-04" → "Sun, Oct 4, 2026" (calendar date, no time zone involved) */
export function fmtDate(d: string): string {
  const [y, m, day] = d.split("-").map(Number) as [number, number, number];
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][
    new Date(Date.UTC(y, m - 1, day)).getUTCDay()
  ];
  return `${dow}, ${MONTHS[m - 1]} ${day}, ${y}`;
}
/** Device hour "2026-10-04 13:00" → "Sun, Oct 4, 2026 13:00" */
export const fmtHour = (t: string) => `${fmtDate(t.slice(0, 10))} ${t.slice(11, 16)}`;

/** "2025-12-14 12:00" → "Dec 14, 2025 12:00" (date only when there is no time part). */
export function fmtShort(t: string): string {
  const [y, m, d] = t.slice(0, 10).split("-").map(Number) as [number, number, number];
  return `${MONTHS[m - 1]} ${d}, ${y}${t.length > 10 ? ` ${t.slice(11, 16)}` : ""}`;
}
/** The date window a total covers, e.g. "Dec 14, 2025 12:00 – Dec 14, 2026 11:00". */
export const fmtWindow = (from: string, to: string) => `${fmtShort(from)} – ${fmtShort(to)}`;

/** ["2026-01", "2026-02", "2026-11", "2027-01"] → "Jan, Feb, Nov 2026; Jan 2027" */
export function fmtMonthList(months: string[]): string {
  const byYear = new Map<string, string[]>();
  for (const m of [...months].sort()) {
    const y = m.slice(0, 4);
    byYear.set(y, [...(byYear.get(y) ?? []), MONTHS[Number(m.slice(5, 7)) - 1] as string]);
  }
  return [...byYear].map(([y, ms]) => `${ms.join(", ")} ${y}`).join("; ") || "none";
}

/** CSV text with RFC 4180 quoting. */
export function toCsv(columns: string[], rows: (string | number | null | undefined)[][]): string {
  const cell = (v: string | number | null | undefined) => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [columns, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
}

export function downloadText(filename: string, text: string, type = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A UTC instant as Toronto date and time (the utility meter's clock). */
export const fmtToronto = (iso: string) =>
  new Date(iso).toLocaleString("en-CA", {
    timeZone: "America/Toronto",
    dateStyle: "medium",
    timeStyle: "short",
  });

/** A UTC instant as a Toronto date, e.g. "Apr 30, 2026". */
export const fmtTorontoDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Toronto", dateStyle: "medium" });

/** A timestamp as local date and time, e.g. "Dec 15, 2026, 3:04 p.m.". */
export const fmtWhen = (iso: string) =>
  new Date(iso).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" });
