/**
 * Efergy E-Max CSV exports (HH / DD / MM). Format notes: CONTEXT §2.
 * - Header `Timestamp, Energy_<sensorId>_kWh` (one or more sensor columns)
 * - CRLF, space-padded values, double-quoted timestamps
 * - DD timestamps contain a NUL byte inside the quotes
 * - File type is detected from timestamp granularity, not the filename
 */

export type Granularity = "hour" | "day" | "month";

export interface EfergyRow {
  /** 1-based line number in the file. */
  line: number;
  sensorId: string;
  /** Timestamp text as written by the device, control characters and quotes removed. */
  deviceText: string;
  kwh: number;
}

export interface ParseError {
  line: number;
  message: string;
}

export interface EfergyParseResult {
  kind: "efergy_csv";
  granularity: Granularity;
  sensorIds: string[];
  rows: EfergyRow[];
  errors: ParseError[];
}

// Everything below 0x20 except TAB/LF/CR, plus DEL.
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping the firmware's NUL bytes is the point
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const SENSOR_COL = /^"?Energy_([A-Za-z0-9]+)_kWh"?$/i;

const GRANULARITY_PATTERNS: [Granularity, RegExp][] = [
  ["hour", /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/],
  ["day", /^\d{4}-\d{2}-\d{2}$/],
  ["month", /^\d{4}-\d{2}$/],
];

export function stripControlChars(s: string): string {
  return s.replace(CONTROL_CHARS, "");
}

export function detectGranularity(timestamp: string): Granularity | null {
  for (const [g, re] of GRANULARITY_PATTERNS) if (re.test(timestamp)) return g;
  return null;
}

function validTimestamp(ts: string, g: Granularity): boolean {
  try {
    if (g === "hour") {
      const [d = "", t = ""] = ts.split(" ");
      const [h, m] = t.split(":").map(Number);
      Temporal.PlainDate.from(d, { overflow: "reject" });
      return h !== undefined && m !== undefined && h < 24 && m < 60;
    }
    if (g === "day") Temporal.PlainDate.from(ts, { overflow: "reject" });
    else Temporal.PlainYearMonth.from(ts, { overflow: "reject" });
    return true;
  } catch {
    return false;
  }
}

const unquote = (s: string) =>
  s
    .trim()
    .replace(/^"(.*)"$/, "$1")
    .trim();

export function decodeText(input: Uint8Array | string): string {
  if (typeof input === "string") return input;
  return new TextDecoder("utf-8").decode(input).replace(/^﻿/, "");
}

/** Does this text look like an Efergy export header? */
export function isEfergyCsv(text: string): boolean {
  const first = stripControlChars(text.replace(/^﻿/, "")).split(/\r?\n/, 1)[0] ?? "";
  const cols = first.split(",").map((c) => c.trim());
  return /^"?Timestamp"?$/i.test(cols[0] ?? "") && cols.slice(1).some((c) => SENSOR_COL.test(c));
}

export function parseEfergyCsv(input: Uint8Array | string): EfergyParseResult {
  const text = decodeText(input);
  const lines = text.split(/\r?\n/);
  const errors: ParseError[] = [];
  const rows: EfergyRow[] = [];

  const headerIdx = lines.findIndex((l) => stripControlChars(l).trim() !== "");
  const header = stripControlChars(lines[headerIdx] ?? "")
    .split(",")
    .map((c) => c.trim());
  if (headerIdx < 0 || !/^"?Timestamp"?$/i.test(header[0] ?? "")) {
    throw new Error("Not an Efergy export: missing 'Timestamp' header");
  }
  const sensorIds = header.slice(1).map((c) => SENSOR_COL.exec(c)?.[1] ?? null);
  if (sensorIds.length === 0 || sensorIds.some((s) => s === null)) {
    throw new Error(`Not an Efergy export: unexpected columns ${JSON.stringify(header)}`);
  }
  const ids = sensorIds as string[];

  let granularity: Granularity | null = null;
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const raw = stripControlChars(lines[i] ?? "");
    if (raw.trim() === "") continue;
    const lineNo = i + 1;
    const cols = raw.split(",");
    const ts = unquote(cols[0] ?? "");
    const g = detectGranularity(ts);
    if (!g || !validTimestamp(ts, g)) {
      errors.push({ line: lineNo, message: `Invalid timestamp ${JSON.stringify(ts)}` });
      continue;
    }
    granularity ??= g;
    if (g !== granularity) {
      errors.push({ line: lineNo, message: `Mixed granularity: ${g} in a ${granularity} file` });
      continue;
    }
    if (cols.length - 1 !== ids.length) {
      errors.push({
        line: lineNo,
        message: `Expected ${ids.length} value(s), got ${cols.length - 1}`,
      });
      continue;
    }
    ids.forEach((sensorId, k) => {
      const v = unquote(cols[k + 1] ?? "");
      const kwh = v === "" ? Number.NaN : Number(v);
      if (!Number.isFinite(kwh) || kwh < 0) {
        errors.push({ line: lineNo, message: `Invalid kWh ${JSON.stringify(v)} for ${sensorId}` });
        return;
      }
      rows.push({ line: lineNo, sensorId, deviceText: ts, kwh });
    });
  }
  if (!granularity) throw new Error("Efergy export has no data rows");
  return { kind: "efergy_csv", granularity, sensorIds: ids, rows, errors };
}
