/**
 * The shared meter's synthetic Green Button export: main house + coach house per hour, priced at
 * the seeded RPP TOU prices of the day, with monthly bills whose delivery and regulatory charges
 * follow made-up rates (DELIVERY_*, REGULATORY_*). OER and HST come from the seeded percentages
 * and are applied to the pre-rebate subtotal (billFromComponents).
 */
import {
  billFromComponents,
  HST_SEEDS,
  OER_SEEDS,
  percentFor,
  priceFor,
} from "../../packages/core/src/index.ts";
import { espiXml } from "./espi.mjs";
import { METER_ESTIMATED, METER_FIRST, METER_LAST, mulberry32, TOU_CODE } from "./site.mjs";

export const DELIVERY_PER_DAY = 1.15;
export const DELIVERY_PER_KWH = 0.034;
export const REGULATORY_PER_KWH = 0.0061;
/** Bill periods [start, end), Toronto dates. The second bill is on equal billing (AMOUNT_DUE). */
export const BILL_PERIODS = [
  ["2026-01-01", "2026-02-01"],
  ["2026-02-01", "2026-03-02"],
  ["2026-03-02", "2026-04-01"],
  ["2026-04-01", "2026-05-01"],
];
const EQUAL_BILLING = { 1: 250 };

const r2 = (x) => Math.round(x * 100) / 100;

export function meterHours(hours) {
  return hours
    .filter((h) => h.local.slice(0, 10) >= METER_FIRST && h.local.slice(0, 10) <= METER_LAST)
    .map((h) => {
      const cents = priceFor("tou", h.tou, h.parts.date);
      const e = METER_ESTIMATED;
      const estimated =
        h.parts.date === e.date &&
        h.parts.hour >= e.fromHour &&
        h.parts.hour < e.fromHour + e.hours;
      return {
        startUtc: h.startUtc,
        date: h.parts.date,
        kwh: h.meterKwh,
        tou: TOU_CODE[h.tou],
        quality: estimated ? 8 : 0,
        costCad: (h.meterKwh * cents) / 100,
      };
    });
}

export function meterBills(meter) {
  const rnd = mulberry32(7);
  return BILL_PERIODS.map(([start, end], i) => {
    const hs = meter.filter((h) => h.date >= start && h.date < end);
    const kwh = Math.round(hs.reduce((a, h) => a + h.kwh, 0) * 1000) / 1000;
    const by = (code) =>
      r2(
        hs
          .filter((h) => h.tou === code)
          .reduce((a, h) => a + Math.round(h.costCad * 100_000) / 100_000, 0),
      );
    const days = (Date.parse(end) - Date.parse(start)) / 864e5;
    const delivery = r2(DELIVERY_PER_DAY * days + DELIVERY_PER_KWH * kwh + (rnd() - 0.5) * 2);
    const regulatory = r2(REGULATORY_PER_KWH * kwh);
    const [off, mid, on] = [by(3), by(2), by(1)];
    const b = billFromComponents({
      energyCad: off + mid + on,
      deliveryCad: delivery,
      regulatoryCad: regulatory,
      oerRate: (percentFor(OER_SEEDS, start) ?? 0) / 100,
      hstRate: (percentFor(HST_SEEDS, start) ?? 0) / 100,
    });
    return {
      start,
      end,
      kwh,
      off,
      mid,
      on,
      delivery,
      regulatory,
      oer: (percentFor(OER_SEEDS, start) ?? 0) / 100,
      hst: (percentFor(HST_SEEDS, start) ?? 0) / 100,
      due: EQUAL_BILLING[i] ?? null,
      expectedTotal: b.totalCad,
    };
  });
}

export function meterXml(hours) {
  const meter = meterHours(hours);
  const byDay = new Map();
  for (const h of meter) {
    const row = [h.startUtc, h.kwh, h.tou, h.quality, h.costCad, h.date];
    byDay.set(h.date, [...(byDay.get(h.date) ?? []), row]);
  }
  return espiXml({
    days: [...byDay.values()],
    bills: meterBills(meter),
    updated: "2026-05-08",
    compact: true,
  });
}
