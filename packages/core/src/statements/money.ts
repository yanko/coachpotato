/**
 * Tenant statements (SPEC §4.16): cents, line values and the true-up. Pure functions; the API
 * gathers the figures (the coach statement engine) and stores the snapshots.
 */
import type { CostRow } from "../analytics/statement.ts";

/**
 * Round each value to whole cents so they add up exactly to `totalCents` (largest remainder):
 * every line stays within a cent of its exact value when `totalCents` is the rounded sum.
 */
export function allocateCents(
  values: readonly number[],
  totalCents = Math.round(values.reduce((s, v) => s + v, 0) * 100),
): number[] {
  const n = values.length;
  if (n === 0) return [];
  // Tame float noise (0.1 + 0.2) before flooring.
  const exact = values.map((v) => Math.round(v * 100 * 1e6) / 1e6);
  const out = exact.map(Math.floor);
  const order = exact
    .map((x, i) => ({ i, r: x - Math.floor(x) }))
    .sort((a, b) => b.r - a.r || a.i - b.i)
    .map((x) => x.i);
  let left = totalCents - out.reduce((s, v) => s + v, 0);
  for (let k = 0; left > 0; k++, left--) {
    const i = order[k % n];
    if (i !== undefined) out[i] = (out[i] ?? 0) + 1;
  }
  for (let k = 0; left < 0; k++, left++) {
    const i = order[n - 1 - (k % n)];
    if (i !== undefined) out[i] = (out[i] ?? 0) - 1;
  }
  return out;
}

export const LINE_KEYS = [
  "off",
  "mid",
  "on",
  "delivery",
  "regulatory",
  "oer",
  "hst",
  "fixed",
] as const;
export type LineKey = (typeof LINE_KEYS)[number];
export type LineValues = Record<LineKey, number>;

/** A coach statement row as statement lines (dollars, exact). They add up to `totalCad`. */
export function lineValues(row: CostRow): LineValues {
  return {
    off: row.byPeriod.off.energyCad,
    mid: row.byPeriod.mid.energyCad,
    on: row.byPeriod.on.energyCad,
    delivery: row.deliveryCad,
    regulatory: row.regulatoryCad,
    oer: row.oerCad,
    hst: row.hstCad,
    fixed: row.fixedChargeCad ?? 0,
  };
}

export const zeroLines = (): LineValues => ({
  off: 0,
  mid: 0,
  on: 0,
  delivery: 0,
  regulatory: 0,
  oer: 0,
  hst: 0,
  fixed: 0,
});

/** What an issued statement charged: exact lines, the rounded total, its billed share. */
export interface IssuedFigures {
  number: string;
  lines: LineValues;
  totalCents: number;
  billedShare: number;
}

/** An adjustment for an earlier statement, as carried by a later (non-void) one. */
export interface Adjustment {
  /** The statement it adjusts. */
  number: string;
  reason: "estimated_to_billed" | "changed";
  /** Exact per-line change (dollars); what later true-ups count as settled. */
  exact: LineValues;
  /** The same, in cents, adding up to `cents`; zero lines left out. */
  lines: { key: LineKey; cents: number }[];
  cents: number;
  /** The billed share the statement is settled at after this adjustment. */
  billedShare: number;
}

/**
 * TS-4: the adjustment an issued statement needs now, or null when it's settled to the cent.
 * Settled = its issued total plus the adjustments later non-void statements already carried.
 */
export function trueUp(
  issued: IssuedFigures,
  carried: readonly Pick<Adjustment, "exact" | "cents" | "billedShare">[],
  now: { lines: LineValues; totalCad: number; billedShare: number },
): Adjustment | null {
  const settledCents = issued.totalCents + carried.reduce((s, a) => s + a.cents, 0);
  const cents = Math.round(now.totalCad * 100) - settledCents;
  if (cents === 0) return null;
  const exact = zeroLines();
  for (const k of LINE_KEYS)
    exact[k] = now.lines[k] - issued.lines[k] - carried.reduce((s, a) => s + a.exact[k], 0);
  const split = allocateCents(
    LINE_KEYS.map((k) => exact[k]),
    cents,
  );
  // "Estimated → billed" only when more of it is billed than when it was last settled.
  const settledShare = Math.max(issued.billedShare, ...carried.map((a) => a.billedShare));
  return {
    number: issued.number,
    reason: now.billedShare > settledShare + 1e-9 ? "estimated_to_billed" : "changed",
    exact,
    lines: LINE_KEYS.map((key, i) => ({ key, cents: split[i] as number })).filter(
      (l) => l.cents !== 0,
    ),
    cents,
    billedShare: now.billedShare,
  };
}

/** `CP-2027-001`. */
export const statementNumber = (prefix: string, year: number, seq: number) =>
  `${prefix}-${year}-${String(seq).padStart(3, "0")}`;

/** The next sequence for a prefix and year, after every number already used (void included). */
export function nextSequence(used: readonly string[], prefix: string, year: number): number {
  const head = `${prefix}-${year}-`;
  let max = 0;
  for (const n of used)
    if (n.startsWith(head)) {
      const k = Number(n.slice(head.length));
      if (Number.isInteger(k) && k > max) max = k;
    }
  return max + 1;
}
