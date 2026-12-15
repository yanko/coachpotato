/**
 * Normalise free-text period labels such as the old spreadsheet's "Summer Off-Peak" and
 * "Summer-Off-Peak" (CONTEXT §5, pitfall 7).
 */
import type { Season, TouPeriod } from "./seeds.ts";

export interface PeriodLabel {
  season: Season | null;
  period: TouPeriod;
}

export function normalizePeriodLabel(label: string): PeriodLabel | null {
  const s = label.toLowerCase().replace(/[\s_-]+/g, "");
  const season: Season | null = s.startsWith("summer")
    ? "summer"
    : s.startsWith("winter")
      ? "winter"
      : null;
  const rest = season ? s.slice(season.length) : s;
  const period: TouPeriod | null =
    rest === "offpeak" || rest === "off"
      ? "off"
      : rest === "midpeak" || rest === "mid"
        ? "mid"
        : rest === "onpeak" || rest === "on"
          ? "on"
          : null;
  return period ? { season, period } : null;
}
