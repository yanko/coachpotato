/**
 * Rate-update diff (SPEC §4.15 RS-4): proposed rows from a parse against the stored dated
 * tables. Gives the changes to show (new, changed, end-dated, unchanged) and the tables as they
 * would be after applying them, so applying is a plain write of `next*`.
 */
import type { DeliveryRateRow, RateClass } from "../tariff/delivery.ts";
import type { Plan } from "../tariff/seeds.ts";
import {
  DELIVERY_FIELDS,
  type DeliveryField,
  type EndRule,
  endFromRule,
  type ProposedRow,
  type RateTarget,
} from "./template.ts";

/** A stored RPP price row (id null = not stored yet). */
export interface StoredPriceRow {
  id: number | null;
  plan: Plan;
  effectiveFrom: string;
  effectiveTo: string | null;
  prices: Record<string, number | null>;
  verified: boolean;
  source: string;
}

export interface RateSourceMeta {
  name: string;
  url: string;
  /** YYYY-MM-DD of the check. */
  checkedOn: string;
}

export interface RateChange {
  kind: "new" | "changed" | "end-dated" | "unchanged";
  target: RateTarget;
  /** Plan or rate class. */
  key: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  /** The stored end date before the change (changed, end-dated). */
  beforeEffectiveTo?: string | null;
  /** Every value of the row: before (undefined for a new row) and after; `kept` = carried over. */
  fields: { name: string; before?: number | null; after: number | null; kept?: boolean }[];
  sourceName: string;
  sourceUrl: string;
}

export interface RatePlan {
  changes: RateChange[];
  nextRpp: StoredPriceRow[];
  nextDelivery: DeliveryRateRow[];
}

interface Dated {
  effectiveFrom: string;
  effectiveTo: string | null;
}

const dayBefore = (d: string) => Temporal.PlainDate.from(d).subtract({ days: 1 }).toString();

/** Where a new row starting on `from` sits among a key's stored rows. */
function place<R extends Dated>(rows: R[], from: string, rule: EndRule) {
  const same = rows.find((r) => r.effectiveFrom === from);
  const covering = rows.find(
    (r) => r.effectiveFrom < from && (r.effectiveTo === null || r.effectiveTo >= from),
  );
  const before = [...rows]
    .filter((r) => r.effectiveFrom < from)
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
  const next = [...rows]
    .filter((r) => r.effectiveFrom > from)
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))[0];
  const ruled = endFromRule(rule, from);
  let end: string | null = ruled === "inherit" ? ((same ?? covering)?.effectiveTo ?? null) : ruled;
  if (next && (end === null || end >= next.effectiveFrom)) end = dayBefore(next.effectiveFrom);
  return { same, covering, before, end };
}

const sourceText = (m: RateSourceMeta) => `${m.name}, checked ${m.checkedOn}`.slice(0, 500);

/**
 * Plans the changes `proposed` would make. Rows for one key are handled in date order against a
 * working copy, so several rows from one page (or two pages) stack correctly.
 */
export function planRateChanges(
  proposed: { rows: ProposedRow[]; effectiveTo: EndRule; meta: RateSourceMeta }[],
  storedRpp: readonly StoredPriceRow[],
  storedDelivery: readonly DeliveryRateRow[],
): RatePlan {
  const rpp = storedRpp.map((r) => ({ ...r, prices: { ...r.prices } }));
  const delivery = storedDelivery.map((r) => ({ ...r }));
  const changes: RateChange[] = [];

  for (const { rows, effectiveTo, meta } of proposed) {
    const sorted = [...rows].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
    for (const p of sorted) {
      const base = {
        target: p.target,
        effectiveFrom: p.effectiveFrom,
        sourceName: meta.name,
        sourceUrl: meta.url,
      };
      if (p.target === "rpp") {
        const mine = rpp.filter((r) => r.plan === p.plan);
        const { same, covering, end } = place(mine, p.effectiveFrom, effectiveTo);
        const names = Object.keys(p.prices);
        const fields = names.map((n) => ({
          name: n,
          ...(same ? { before: same.prices[n] ?? null } : {}),
          after: p.prices[n] as number,
        }));
        const row: StoredPriceRow = {
          id: same?.id ?? null,
          plan: p.plan,
          effectiveFrom: p.effectiveFrom,
          effectiveTo: end,
          prices: { ...p.prices },
          verified: true,
          source: sourceText(meta),
        };
        if (same) {
          const equal =
            names.every((n) => same.prices[n] === p.prices[n]) && same.effectiveTo === end;
          changes.push({
            ...base,
            kind: equal ? "unchanged" : "changed",
            key: p.plan,
            effectiveTo: end,
            beforeEffectiveTo: same.effectiveTo,
            fields,
          });
          if (!equal) Object.assign(same, row, { id: same.id });
          continue;
        }
        if (covering && names.every((n) => covering.prices[n] === p.prices[n])) {
          // The page restates the row already in effect: nothing to split.
          changes.push(unchanged(p.target, p.plan, covering, meta, fields));
          continue;
        }
        if (covering) {
          changes.push(
            endDated(
              p.target,
              p.plan,
              covering,
              p.effectiveFrom,
              meta,
              names.map((n) => [n, covering.prices[n] ?? null]),
            ),
          );
          covering.effectiveTo = dayBefore(p.effectiveFrom);
        }
        changes.push({ ...base, kind: "new", key: p.plan, effectiveTo: end, fields });
        rpp.push(row);
      } else {
        const mine = delivery.filter((r) => r.rateClass === p.rateClass);
        const { same, covering, before, end } = place(mine, p.effectiveFrom, effectiveTo);
        const keepFrom = same ?? covering ?? before;
        const after = Object.fromEntries(
          DELIVERY_FIELDS.map((f) => [
            f,
            p.carryOver.includes(f) ? (keepFrom?.[f] ?? null) : (p.values[f] ?? null),
          ]),
        ) as Record<DeliveryField, number | null>;
        const fields = DELIVERY_FIELDS.map((f) => ({
          name: f,
          ...(same ? { before: same[f] } : {}),
          after: after[f],
          ...(p.carryOver.includes(f) ? { kept: true } : {}),
        }));
        const row: DeliveryRateRow = {
          rateClass: p.rateClass as RateClass,
          effectiveFrom: p.effectiveFrom,
          effectiveTo: end,
          ...after,
          verified: true,
          source: sourceText(meta),
          sourceUrl: meta.url.slice(0, 500),
        };
        if (same) {
          const equal =
            DELIVERY_FIELDS.every((f) => same[f] === after[f]) && same.effectiveTo === end;
          changes.push({
            ...base,
            kind: equal ? "unchanged" : "changed",
            key: p.rateClass,
            effectiveTo: end,
            beforeEffectiveTo: same.effectiveTo,
            fields,
          });
          if (!equal) Object.assign(same, row);
          continue;
        }
        if (covering && DELIVERY_FIELDS.every((f) => covering[f] === after[f])) {
          changes.push(unchanged(p.target, p.rateClass, covering, meta, fields));
          continue;
        }
        if (covering) {
          changes.push(
            endDated(
              p.target,
              p.rateClass,
              covering,
              p.effectiveFrom,
              meta,
              DELIVERY_FIELDS.map((f) => [f, covering[f]]),
            ),
          );
          covering.effectiveTo = dayBefore(p.effectiveFrom);
        }
        changes.push({ ...base, kind: "new", key: p.rateClass, effectiveTo: end, fields });
        delivery.push(row);
      }
    }
  }
  const order = (a: Dated & { k: string }, b: Dated & { k: string }) =>
    a.k.localeCompare(b.k) || a.effectiveFrom.localeCompare(b.effectiveFrom);
  return {
    changes,
    nextRpp: rpp
      .map((r) => ({ ...r, k: r.plan }))
      .sort(order)
      .map(({ k: _k, ...r }) => r),
    nextDelivery: delivery
      .map((r) => ({ ...r, k: r.rateClass }))
      .sort(order)
      .map(({ k: _k, ...r }) => r),
  };
}

function unchanged(
  target: RateTarget,
  key: string,
  row: Dated,
  meta: RateSourceMeta,
  fields: RateChange["fields"],
): RateChange {
  return {
    kind: "unchanged",
    target,
    key,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    fields: fields.map((f) => ({ ...f, before: f.after })),
    sourceName: meta.name,
    sourceUrl: meta.url,
  };
}

function endDated(
  target: RateTarget,
  key: string,
  row: Dated,
  newFrom: string,
  meta: RateSourceMeta,
  values: [string, number | null][],
): RateChange {
  return {
    kind: "end-dated",
    target,
    key,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: dayBefore(newFrom),
    beforeEffectiveTo: row.effectiveTo,
    fields: values.map(([name, v]) => ({ name, before: v, after: v })),
    sourceName: meta.name,
    sourceUrl: meta.url,
  };
}

/** True when a plan would write anything. */
export const hasRateChanges = (p: RatePlan) => p.changes.some((c) => c.kind !== "unchanged");
