/**
 * The coach-house statement as configured: the clamp (sub-unit) joined to the shared meter,
 * optional gap estimation, rates from Settings or derived from the bills, OER and HST from the
 * effective-dated tariff settings. Used by the coach route and the Excel export.
 */
import {
  type AlignedHour,
  alignClampToMeter,
  clockOf,
  coachStatement,
  deriveDeliveryRates,
  estimateCoachGaps,
  mainHouseSeries,
  overlapSummary,
} from "@coachpotato/core";
import type { Db } from "./db/index.ts";
import { sensorSettings } from "./ingest/derive.ts";
import { loadCleaned, loadMeterHours, meterSensor, pickSensor } from "./load.ts";
import { loadBills } from "./routes/bills.ts";
import { getSetting } from "./settings.ts";

export interface CoachQuery {
  sensor?: number;
  by?: "month" | "bill";
  from?: string;
  to?: string;
  /** Override the `coach.gapEstimation` setting. */
  estimate?: boolean;
}

export function coachReport(db: Db, q: CoachQuery = {}) {
  const clamp = pickSensor(db, q.sensor);
  const meter = meterSensor(db);
  if (clamp?.kind !== "ct") return { available: false as const, reason: "No clamp sensor yet." };
  if (!meter)
    return { available: false as const, reason: "Import the utility's Green Button export first." };
  const settings = sensorSettings(clamp.settingsJson);
  if (settings.role !== "sub_unit")
    return {
      available: false as const,
      reason: "The clamp is set up as the whole home, not a sub-unit.",
    };

  const clock = clockOf(settings);
  const meterHours = loadMeterHours(db, meter.id);
  const aligned = alignClampToMeter(loadCleaned(db, clamp.id), clock, meterHours);
  const estimate = q.estimate ?? getSetting(db, "coach.gapEstimation");
  const hours: AlignedHour[] = estimate ? estimateCoachGaps(aligned) : aligned;

  const bills = loadBills(db, meter.id);
  const derived = deriveDeliveryRates(
    bills.map((b) => ({
      days: b.days,
      kwh: b.kwh,
      delivery: b.components.delivery,
      regulatory: b.components.regulatory,
    })),
  );
  const configured = getSetting(db, "coach.rates");
  const rates = configured ?? derived;
  const fixedCharge = getSetting(db, "coach.fixedCharge");
  const main = mainHouseSeries(hours);

  const statement = rates
    ? coachStatement(hours, {
        deliveryFixedPerDay: rates.deliveryFixedPerDay,
        deliveryCentsPerKwh: rates.deliveryCentsPerKwh,
        regulatoryCentsPerKwh: rates.regulatoryCentsPerKwh,
        oer: getSetting(db, "tariff.oer"),
        hst: getSetting(db, "tariff.hst"),
        fixedCharge,
        by: q.by ?? "month",
        bills,
        from: q.from,
        to: q.to,
      })
    : null;

  // Main house vs coach house per month (Toronto local months).
  const monthly = new Map<
    string,
    {
      month: string;
      meterKwh: number;
      coachKwh: number;
      mainKwh: number;
      estimatedKwh: number;
      unknownHours: number;
    }
  >();
  hours.forEach((h, i) => {
    const month = h.local.slice(0, 7);
    let m = monthly.get(month);
    if (!m) {
      m = { month, meterKwh: 0, coachKwh: 0, mainKwh: 0, estimatedKwh: 0, unknownHours: 0 };
      monthly.set(month, m);
    }
    m.meterKwh += h.meterKwh;
    const mh = main[i];
    if (h.coachKwh === null || !mh || mh.kwh === null) {
      m.unknownHours++;
      return;
    }
    m.coachKwh += h.coachKwh;
    m.mainKwh += mh.kwh;
    if (h.coachEstimated) m.estimatedKwh += h.coachKwh;
  });

  return {
    available: true as const,
    clamp: { id: clamp.id, name: clamp.name },
    meter: { id: meter.id, name: meter.name },
    clock,
    estimate,
    fixedCharge,
    rates,
    ratesSource: configured ? ("settings" as const) : derived ? ("bills" as const) : null,
    derivedRates: derived,
    overlap: overlapSummary(aligned),
    mainHouse: {
      negativeResidualHours: main.filter((m) => m.negativeResidual).length,
      monthly: [...monthly.values()].sort((a, b) => a.month.localeCompare(b.month)),
    },
    statement,
  };
}

export type CoachReport = ReturnType<typeof coachReport>;
