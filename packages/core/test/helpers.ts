import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../tests/fixtures/", import.meta.url));

/** Synthetic fixtures (scripts/generate-fixtures.mjs); every number is made up. */
export const fixture = (name: string): Uint8Array => readFileSync(`${root}synthetic/${name}`);
export const synthetic = (name: string): Uint8Array => readFileSync(`${root}synthetic/${name}`);

export const XLSX = "calculator.synthetic.xlsx";

/** Build hourly CSV text for synthetic tests. */
export function hhCsv(start: string, values: readonly number[], sensor = "000001"): string {
  const lines = [`Timestamp, Energy_${sensor}_kWh`];
  let t = Temporal.PlainDateTime.from(start.replace(" ", "T"));
  for (const v of values) {
    lines.push(`"${t.toString().slice(0, 16).replace("T", " ")}",   ${v.toFixed(2)}`);
    t = t.add({ hours: 1 });
  }
  return `${lines.join("\r\n")}\r\n`;
}

export const round2 = (x: number) => Math.round(x * 100) / 100;
