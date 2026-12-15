/**
 * Local-only real-data tests. Expected values live outside the repo in
 * $COACHPOTATO_REAL_DIR/coachpotato-goldens.local.json; without it these tests skip. Only the files
 * named in that JSON are read, and a customer-information export is never opened.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe } from "vitest";

const dir = process.env.COACHPOTATO_REAL_DIR;
const file = dir ? join(dir, "coachpotato-goldens.local.json") : null;

// biome-ignore lint/suspicious/noExplicitAny: shape is defined by the local JSON
export const goldens: any =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;

export const describeReal = describe.skipIf(!goldens);

export function realFile(key: "hh" | "dd" | "mm" | "espi"): Buffer {
  const rel = String(goldens?.files?.[key] ?? "");
  if (!rel || /retail[_-]?customer/i.test(rel)) throw new Error(`Refusing to read ${key}`);
  return readFileSync(join(dir as string, rel));
}
