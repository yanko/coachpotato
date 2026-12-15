/**
 * Import a `Sense`-style worksheet (DateTime + kWh columns) from an .xlsx workbook, e.g. the
 * old manual calculator. Pitfalls handled (CONTEXT §5): formula-only trailing rows are skipped;
 * cached formula results are used instead of formulas.
 */
import ExcelJS from "exceljs";

export interface XlsxRow {
  /** 1-based worksheet row number. */
  row: number;
  /** Naive hourly timestamp `YYYY-MM-DD HH:MM`. */
  deviceText: string;
  kwh: number;
}

export interface XlsxParseResult {
  kind: "xlsx";
  sheet: string;
  rows: XlsxRow[];
  /** Rows without both a DateTime and a kWh value (e.g. formula-only rows). */
  skippedRows: number[];
  errors: { row: number; message: string }[];
}

const norm = (s: string) => s.toLowerCase().replace(/[\s_\-/]+/g, "");

type CellValue = ExcelJS.CellValue;

/** Plain value of a cell: cached result for formulas, text for rich text. */
export function plainCellValue(v: CellValue): string | number | boolean | Date | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date || typeof v !== "object") return v;
  if ("result" in v) {
    const r = v.result;
    if (r === undefined || r === null || (typeof r === "object" && !(r instanceof Date)))
      return null;
    return r;
  }
  if ("formula" in v || "sharedFormula" in v) return null;
  if ("richText" in v) return v.richText.map((t) => t.text).join("");
  if ("text" in v) return String(v.text);
  return null;
}

const MS_PER_DAY = 86_400_000;
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);
const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** Excel stores naive local date-times; ExcelJS exposes them as UTC Dates. */
function toDeviceText(v: Date | number): string {
  const ms = typeof v === "number" ? EXCEL_EPOCH_MS + v * MS_PER_DAY : v.getTime();
  const d = new Date(Math.round(ms / 60_000) * 60_000); // serials carry float noise
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function findColumns(ws: ExcelJS.Worksheet): { dt: number; kwh: number } | null {
  const header = ws.getRow(1);
  let dt = -1;
  let kwh = -1;
  header.eachCell((cell, col) => {
    const v = plainCellValue(cell.value);
    if (typeof v !== "string") return;
    if (norm(v) === "datetime" && dt < 0) dt = col;
    if (norm(v) === "kwh" && kwh < 0) kwh = col;
  });
  return dt > 0 && kwh > 0 ? { dt, kwh } : null;
}

export async function parseXlsxHourly(
  input: Uint8Array,
  opts: { sheet?: string } = {},
): Promise<XlsxParseResult> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(input as unknown as ArrayBuffer);
  const sheets = opts.sheet
    ? [wb.getWorksheet(opts.sheet)].filter((s) => s !== undefined)
    : wb.worksheets;
  for (const ws of sheets) {
    const cols = findColumns(ws);
    if (!cols) continue;
    const rows: XlsxRow[] = [];
    const skippedRows: number[] = [];
    const errors: XlsxParseResult["errors"] = [];
    ws.eachRow({ includeEmpty: false }, (row, rowNo) => {
      if (rowNo === 1) return;
      const dt = plainCellValue(row.getCell(cols.dt).value);
      const kwh = plainCellValue(row.getCell(cols.kwh).value);
      if (dt === null || dt === "" || kwh === null || kwh === "") {
        skippedRows.push(rowNo);
        return;
      }
      if (!(dt instanceof Date) && typeof dt !== "number") {
        errors.push({ row: rowNo, message: `DateTime is not a date: ${JSON.stringify(dt)}` });
        return;
      }
      const n = typeof kwh === "number" ? kwh : Number(kwh);
      if (!Number.isFinite(n) || n < 0) {
        errors.push({ row: rowNo, message: `Invalid kWh ${JSON.stringify(kwh)}` });
        return;
      }
      rows.push({ row: rowNo, deviceText: toDeviceText(dt), kwh: n });
    });
    return { kind: "xlsx", sheet: ws.name, rows, skippedRows, errors };
  }
  throw new Error("No worksheet with 'DateTime' and 'kWh' header columns found");
}
