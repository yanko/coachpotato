/**
 * ING-10: what an import changed, per sensor and granularity, in numbers and one plain sentence.
 *
 * `computeDelta` compares the derived readings before and after a commit (period key → kWh).
 * `previewDelta` estimates the same from a dry run (the file's rows against what is stored).
 * `describeDelta` turns either into a sentence for the Imports page, the audit row and the inbox log.
 */
import type { Granularity } from "../parsers/efergy-csv.ts";

/** Readings closer than this are the same value (matches the API's conflict tolerance). */
export const DELTA_EPSILON = 0.0005;

export interface KeyRange {
  start: string;
  end: string;
}

export interface ImportDelta {
  sensor: string;
  granularity: Granularity;
  /** Periods that weren't stored before. */
  new: number;
  /** Periods whose stored kWh changed (a conflict resolved the other way, an override …). */
  changed: number;
  /** Periods stored before with the same kWh. */
  unchanged: number;
  /** Periods that were stored before and are gone (never expected: raw rows are immutable). */
  removed: number;
  /** kWh after − kWh before, over every period of this sensor and granularity. */
  kwhAdded: number;
  rangeBefore: KeyRange | null;
  rangeAfter: KeyRange | null;
  /** Conflicts after − conflicts before (a preview counts the file's disagreeing periods). */
  conflictsAdded: number;
  /** True for a dry-run estimate. */
  preview: boolean;
}

function range(keys: Iterable<string>): KeyRange | null {
  let start: string | undefined;
  let end: string | undefined;
  for (const k of keys) {
    if (start === undefined || k < start) start = k;
    if (end === undefined || k > end) end = k;
  }
  return start === undefined || end === undefined ? null : { start, end };
}

const r4 = (x: number) => Math.round(x * 10_000) / 10_000;

/** Exact delta from the stored readings before and after a commit. */
export function computeDelta(
  sensor: string,
  granularity: Granularity,
  before: ReadonlyMap<string, number>,
  after: ReadonlyMap<string, number>,
  conflictsBefore: number,
  conflictsAfter: number,
): ImportDelta {
  let added = 0;
  let changed = 0;
  let unchanged = 0;
  let removed = 0;
  let kwhBefore = 0;
  let kwhAfter = 0;
  for (const [k, v] of after) {
    kwhAfter += v;
    const old = before.get(k);
    if (old === undefined) added++;
    else if (Math.abs(old - v) > DELTA_EPSILON) changed++;
    else unchanged++;
  }
  for (const [k, v] of before) {
    kwhBefore += v;
    if (!after.has(k)) removed++;
  }
  return {
    sensor,
    granularity,
    new: added,
    changed,
    unchanged,
    removed,
    kwhAdded: r4(kwhAfter - kwhBefore),
    rangeBefore: range(before.keys()),
    rangeAfter: range(after.keys()),
    conflictsAdded: conflictsAfter - conflictsBefore,
    preview: false,
  };
}

/**
 * Dry-run estimate: `incoming` is the file's value per period (the last row of a duplicate).
 * New periods add their kWh; disagreeing ones are counted as conflicts, and may or may not change
 * the stored value (the conflict policy decides at commit).
 */
export function previewDelta(
  sensor: string,
  granularity: Granularity,
  stored: ReadonlyMap<string, number>,
  incoming: ReadonlyMap<string, readonly number[]>,
): ImportDelta {
  let added = 0;
  let unchanged = 0;
  let conflicting = 0;
  let kwhAdded = 0;
  for (const [k, values] of incoming) {
    const old = stored.get(k);
    if (old === undefined) {
      added++;
      kwhAdded += values.at(-1) ?? 0;
    } else if (values.some((v) => Math.abs(v - old) <= DELTA_EPSILON)) unchanged++;
    else conflicting++;
  }
  const rangeBefore = range(stored.keys());
  const rangeIn = range(incoming.keys());
  const rangeAfter =
    rangeBefore && rangeIn
      ? {
          // Period keys are strings: Math.min/max don't apply.
          // biome-ignore lint/complexity/useMathMinMax: string comparison
          start: rangeBefore.start < rangeIn.start ? rangeBefore.start : rangeIn.start,
          // biome-ignore lint/complexity/useMathMinMax: string comparison
          end: rangeBefore.end > rangeIn.end ? rangeBefore.end : rangeIn.end,
        }
      : (rangeBefore ?? rangeIn);
  return {
    sensor,
    granularity,
    new: added,
    changed: 0,
    unchanged,
    removed: 0,
    kwhAdded: r4(kwhAdded),
    rangeBefore,
    rangeAfter,
    conflictsAdded: conflicting,
    preview: true,
  };
}

const UNIT: Record<Granularity, [string, string]> = {
  hour: ["hour", "hours"],
  day: ["day", "days"],
  month: ["month", "months"],
};
const n = (x: number) => x.toLocaleString("en-CA");
const unit = (g: Granularity, x: number) => `${n(x)} ${UNIT[g][x === 1 ? 0 : 1]}`;
const kwh = (x: number) =>
  `${x.toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kWh`;

/** Meter keys are UTC instants; show them as Toronto wall time like the device keys. */
function showKey(key: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/.test(key)) return key;
  const t = Temporal.Instant.from(key).toZonedDateTimeISO("America/Toronto");
  return `${t.toPlainDate().toString()} ${String(t.hour).padStart(2, "0")}:${String(t.minute).padStart(2, "0")} (Toronto)`;
}

/** One plain-English sentence, e.g. "Added 27 hours (21.40 kWh); 8,367 already stored; …". */
export function describeDelta(d: ImportDelta): string {
  const parts: string[] = [];
  const stored = d.unchanged + (d.preview ? 0 : d.changed);
  if (d.new === 0 && d.changed === 0 && d.conflictsAdded === 0) {
    return stored
      ? `No change: all ${unit(d.granularity, stored)} are already stored.`
      : "No change.";
  }
  const verb = d.preview ? "Will add" : "Added";
  parts.push(
    d.new
      ? `${verb} ${unit(d.granularity, d.new)} (${kwh(d.kwhAdded)})`
      : `${verb} no new ${UNIT[d.granularity][1]}`,
  );
  // A preview counts the file's periods already stored; a commit, every earlier period that kept
  // its value (the file may not contain them all: the device keeps a rolling window).
  if (d.unchanged)
    parts.push(
      d.preview
        ? `${n(d.unchanged)} already stored`
        : `${n(d.unchanged)} earlier ${UNIT[d.granularity][d.unchanged === 1 ? 0 : 1]} unchanged`,
    );
  if (d.changed) parts.push(`${n(d.changed)} changed`);
  if (d.removed) parts.push(`${n(d.removed)} removed`);
  if (d.conflictsAdded > 0)
    parts.push(
      d.preview
        ? `${n(d.conflictsAdded)} disagree with stored values (conflicts)`
        : `${n(d.conflictsAdded)} new conflict${d.conflictsAdded === 1 ? "" : "s"}`,
    );
  else if (!d.preview) parts.push("no new conflicts");
  if (d.rangeAfter && d.rangeAfter.end !== d.rangeBefore?.end)
    parts.push(`data ${d.preview ? "will run" : "now runs"} through ${showKey(d.rangeAfter.end)}`);
  return `${parts.join("; ")}.`;
}
