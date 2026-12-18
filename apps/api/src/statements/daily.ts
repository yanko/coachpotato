/** Daily coach-house kWh for a statement period (hatched when missing). */
import { clockOf, coachHours, fillCoachGaps } from "@coachpotato/core";
import type { Db } from "../db/index.ts";
import { sensorSettings } from "../ingest/derive.ts";
import { loadCleaned, loadMeterHours, meterSensor, pickSensor } from "../load.ts";
import { getSetting } from "../settings.ts";

export function dailyCoachKwh(
  db: Db,
  from: string,
  to: string,
): { date: string; kwh: number | null; estimated: boolean }[] {
  const clamp = pickSensor(db, undefined);
  if (clamp?.kind !== "ct") return emptyDays(from, to);
  const settings = sensorSettings(clamp.settingsJson);
  if (settings.role !== "sub_unit") return emptyDays(from, to);
  const meter = meterSensor(db);
  const clock = clockOf(settings);
  const meterHours = meter ? loadMeterHours(db, meter.id) : [];
  const base = coachHours(loadCleaned(db, clamp.id), clock, meterHours);
  const estimate = getSetting(db, "coach.gapEstimation");
  const hours = estimate ? fillCoachGaps(base) : base;

  const byDay = new Map<string, { kwh: number; estimated: boolean; any: boolean }>();
  for (const h of hours) {
    const date = h.local.slice(0, 10);
    if (date < from || date > to) continue;
    let d = byDay.get(date);
    if (!d) {
      d = { kwh: 0, estimated: false, any: false };
      byDay.set(date, d);
    }
    if (h.kwh === null) continue;
    d.kwh += h.kwh;
    d.any = true;
    if (h.source !== "measured") d.estimated = true;
  }

  const out: { date: string; kwh: number | null; estimated: boolean }[] = [];
  let d = Temporal.PlainDate.from(from);
  const end = Temporal.PlainDate.from(to);
  while (Temporal.PlainDate.compare(d, end) <= 0) {
    const date = d.toString();
    const hit = byDay.get(date);
    out.push({
      date,
      kwh: hit?.any ? Math.round(hit.kwh * 1000) / 1000 : null,
      estimated: hit?.estimated ?? false,
    });
    d = d.add({ days: 1 });
  }
  return out;
}

function emptyDays(from: string, to: string) {
  const out: { date: string; kwh: number | null; estimated: boolean }[] = [];
  let d = Temporal.PlainDate.from(from);
  const end = Temporal.PlainDate.from(to);
  while (Temporal.PlainDate.compare(d, end) <= 0) {
    out.push({ date: d.toString(), kwh: null, estimated: false });
    d = d.add({ days: 1 });
  }
  return out;
}
