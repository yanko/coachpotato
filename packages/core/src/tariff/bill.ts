/**
 * Ontario residential bill arithmetic (CONTEXT §5): the Ontario Electricity Rebate and HST are
 * both percentages of the same pre-rebate subtotal (energy + delivery + regulatory), so
 * total = subtotal × (1 − OER + HST). Rates are inputs, never assumed here.
 */
import type { BillComponent } from "../parsers/espi.ts";

export interface BillInputs {
  energyCad: number;
  deliveryCad: number;
  regulatoryCad: number;
  /** OER as a fraction (0.2 = 20 %); null = not applied. */
  oerRate: number | null;
  /** HST as a fraction. */
  hstRate: number;
}

export interface BillResult {
  subtotalCad: number;
  oerCad: number;
  hstCad: number;
  totalCad: number;
}

const cents = (x: number) => Math.round(x * 100) / 100;

export function billFromComponents(i: BillInputs): BillResult {
  const subtotal = i.energyCad + i.deliveryCad + i.regulatoryCad;
  const oer = i.oerRate === null ? 0 : -cents(subtotal * i.oerRate);
  const hst = cents(subtotal * i.hstRate);
  return {
    subtotalCad: cents(subtotal),
    oerCad: oer,
    hstCad: hst,
    totalCad: cents(subtotal + oer + hst),
  };
}

/** Energy charges of a utility bill (all TOU / ULO / tier lines). */
export function billEnergy(c: Partial<Record<BillComponent, number>>): number {
  return cents(
    (c.offPeak ?? 0) +
      (c.midPeak ?? 0) +
      (c.onPeak ?? 0) +
      (c.ultraLow ?? 0) +
      (c.tier1 ?? 0) +
      (c.tier2 ?? 0),
  );
}

export interface ImpliedRates {
  subtotalCad: number;
  /** OER / subtotal as a positive fraction; null when the bill has no OER line. */
  oerRate: number | null;
  hstRate: number | null;
  /** Recomputed total minus the bill's total charges. */
  residualCad: number | null;
}

/** Rates implied by a bill's own lines, and how well the formula reproduces its total. */
export function impliedRates(c: Partial<Record<BillComponent, number>>): ImpliedRates {
  const subtotal = cents(billEnergy(c) + (c.delivery ?? 0) + (c.regulatory ?? 0));
  const oerRate = c.oer === undefined || subtotal === 0 ? null : -c.oer / subtotal;
  const hstRate = c.hst === undefined || subtotal === 0 ? null : c.hst / subtotal;
  const residual =
    c.totalCharges === undefined
      ? null
      : cents(subtotal + (c.oer ?? 0) + (c.hst ?? 0) - c.totalCharges);
  return { subtotalCad: subtotal, oerRate, hstRate, residualCad: residual };
}
