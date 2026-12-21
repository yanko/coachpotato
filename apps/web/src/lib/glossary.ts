/**
 * Every metric's explanation, in one place: the ⓘ tooltips and the Glossary page both read it.
 *
 * Rules for this file:
 * - Say what a number means and how it's worked out. No tariff numbers (prices, OER and HST
 *   rates live in Settings and change over time); name the setting instead.
 * - `short` is the tooltip (one or two sentences). `long` adds detail on the Glossary page.
 * - A key used by an ⓘ but missing here fails typecheck, and `apps/web/test/glossary.test.ts`
 *   fails on unused, empty or duplicate entries.
 */

export interface GlossaryEntry {
  /** The name as the UI shows it. */
  term: string;
  /** Tooltip text. */
  short: string;
  /** More detail, shown on the Glossary page under `short`. */
  long?: string;
  /** Glossary page section. */
  group: GlossaryGroup;
}

export const GLOSSARY_GROUPS = [
  "Usage",
  "Data health",
  "Data layers",
  "Costs and plans",
  "Bills",
  "Coach house",
  "Clock check",
  "Imports",
  "Activity",
] as const;
export type GlossaryGroup = (typeof GLOSSARY_GROUPS)[number];

export const GLOSSARY = {
  // ---- Usage ------------------------------------------------------------------------------
  measuredLast12: {
    group: "Usage",
    term: "Measured, last 12 months",
    short:
      "Energy the clamp actually recorded in the last 12 months (8,760 hours). Gaps and dropouts add nothing, so with low coverage the real total is higher.",
    long: "Nothing is annualised or filled in. The coverage next to it says how much of the year was measured; below 90 % the tile is marked incomplete.",
  },
  avgPerMeasuredDay: {
    group: "Usage",
    term: "Average per measured day",
    short:
      "Measured kWh ÷ measured hours × 24, over the last 12 months: a typical day's use, unaffected by missing hours.",
  },
  alwaysOnLoad: {
    group: "Usage",
    term: "Always-on load",
    short:
      "The power that never switches off (fridge, standby, network gear): the 5th percentile of the 00:00–05:00 hours of the last 30 days, in watts.",
    long: "Using a low percentile of night hours rather than the minimum keeps one odd reading from setting it.",
  },
  recentChange: {
    group: "Usage",
    term: "Last 30 days vs the 30 before",
    short:
      "Average per measured day over the last 30 days of data, and how it changed against the 30 days before them. Shown only when both periods have at least half their hours measured.",
    long: "Calendar days of data, not today's date: if the newest import ends last month, so do these windows. Higher use isn't marked good or bad.",
  },
  peakHour: {
    group: "Usage",
    term: "Peak hour",
    short: "The single measured hour with the most energy in the last 12 months, and when it was.",
  },
  dailyUse: {
    group: "Usage",
    term: "Daily use",
    short:
      "kWh per day from measured hours only, so a day with missing hours shows less than it really used.",
  },
  hourlyUse: {
    group: "Usage",
    term: "Hourly use",
    short:
      "kWh in each hour. Missing hours are hatched, never drawn as zero; excluded hours are shaded.",
  },
  calendarHeatmap: {
    group: "Usage",
    term: "Calendar",
    short: "One square per day for a year; the darker, the more energy that day.",
  },
  loadShape: {
    group: "Usage",
    term: "Load shape",
    short:
      "Every hour of the year as a grid: date across, hour of day down. Timers, heating and overnight loads show up as stripes.",
  },

  // ---- Data health ------------------------------------------------------------------------
  coverage: {
    group: "Data health",
    term: "Coverage",
    short:
      "The share of expected hours with a real reading. Gaps, dropouts and excluded hours don't count.",
    long: "A month under 90 % (the complete-month threshold in Settings) is marked incomplete everywhere, because its totals and costs are too low.",
  },
  coverageCalendar: {
    group: "Data health",
    term: "Coverage calendar",
    short:
      "One cell per day; the stronger the colour, the more of that day's hours were measured. Hatching marks days with a gap or a long dropout.",
  },
  measuredHours: {
    group: "Data health",
    term: "Measured hours",
    short: "Hours that count towards totals: readings that are present and not excluded.",
  },
  measuredTotal: {
    group: "Data health",
    term: "Measured (default)",
    short:
      "Total kWh of the measured hours. This is the number every page uses unless you pick another data layer.",
  },
  cleanedTotal: {
    group: "Data health",
    term: "Cleaned (incl. suspect edges)",
    short: "The measured total plus the suspect edge hours that were excluded, for comparison.",
  },
  gap: {
    group: "Data health",
    term: "Gap",
    short: "Hours missing from every imported file. They count as missing, never as zero.",
  },
  dropout: {
    group: "Data health",
    term: "Dropout",
    short:
      "A run of 0.00 kWh readings (3 hours or more by default, set per sensor): the transmitter lost contact. Treated as missing.",
  },
  duplicate: {
    group: "Data health",
    term: "Duplicate",
    short:
      "An hour that appears twice in an export, usually after a device reset. The later value is kept unless it's 0.00; both raw values are stored.",
  },
  suspectEdge: {
    group: "Data health",
    term: "Suspect edge",
    short:
      "An hour right next to a gap or dropout, often a partial reading. Implausibly low ones are excluded; the rest count and are listed.",
    long: "Excluded when the hour is below the edge factor × that month's 5th-percentile hour (both per sensor, in Settings), or when it came from a duplicate whose two values differ by more than 2×.",
  },
  outlier: {
    group: "Data health",
    term: "Outlier",
    short:
      "An hour far above the same hour of the week nearby, or above the service cap. Hours over the cap are excluded; others are only flagged.",
    long: "The cap is the sensor's service amps × 240 V. The soft test is a robust z-score against the same hour of the week, four weeks either side.",
  },
  flatline: {
    group: "Data health",
    term: "Flat-line",
    short:
      "The same non-zero value for 6 hours or more, which usually means a stuck sensor. Flagged only.",
  },
  dstAnomaly: {
    group: "Data health",
    term: "DST anomaly",
    short:
      "Hours that don't fit the sensor's clock mode around a daylight-saving change. Check the clock mode.",
  },

  // ---- Data layers ------------------------------------------------------------------------
  layerRaw: {
    group: "Data layers",
    term: "Raw",
    short: "Every reading as imported, problems and all. Gaps stay missing.",
  },
  layerCleaned: {
    group: "Data layers",
    term: "Cleaned",
    short: "Duplicates resolved; dropouts and excluded suspect hours left out.",
  },
  layerAdjusted: {
    group: "Data layers",
    term: "Adjusted",
    short:
      "Cleaned, plus your overrides (set, scale, exclude, real zero). The raw data never changes.",
  },
  layerCalibrated: {
    group: "Data layers",
    term: "Calibrated",
    short: "Adjusted, multiplied by the sensor's calibration factor (Settings → Sensors).",
  },

  // ---- Costs and plans --------------------------------------------------------------------
  planTou: {
    group: "Costs and plans",
    term: "Time-of-use (TOU)",
    short:
      "Ontario's default plan: a different price for off-peak, mid-peak and on-peak hours, which change with the season. Holidays and weekends are off-peak.",
  },
  planUlo: {
    group: "Costs and plans",
    term: "Ultra-low overnight (ULO)",
    short:
      "A plan with a very cheap overnight price and an expensive weekday on-peak, plus weekend off-peak and mid-peak periods.",
  },
  planTiered: {
    group: "Costs and plans",
    term: "Tiered",
    short:
      "One price up to a monthly threshold and a higher price above it. The threshold depends on the season and is scaled by the month's coverage.",
    long: "Scaling keeps a half-measured month from looking cheaper than it was: the threshold shrinks with the share of hours measured.",
  },
  monthlyCostByPlan: {
    long: "A month with under 90 % of its hours measured is faded and marked *: its real cost was higher, so it doesn't decide the cheapest plan.",
    group: "Costs and plans",
    term: "Monthly cost by plan",
    short:
      "What the measured energy would have cost each month on each plan, at the prices in Settings. Energy charges only; delivery and taxes are on the bills.",
  },
  cheapestPlan: {
    group: "Costs and plans",
    term: "Cheapest plan",
    short:
      "Decided on complete months only. If any hour has no price, no plan is named: hours without a price would add nothing to that plan's cost.",
    long: "A complete month has at least 90 % of its hours measured. The totals are energy charges only, at the prices in Settings, and not a yearly figure: the complete months may be mostly one season, so scaling them to a year would mislead.",
  },
  touSplit: {
    group: "Costs and plans",
    term: "Time-of-use split",
    short:
      "How much of the measured energy fell in off-peak, mid-peak and on-peak hours each month.",
  },

  // ---- Bills ------------------------------------------------------------------------------
  actualBills: {
    group: "Bills",
    term: "Actual bills",
    short:
      "Total charges from the utility's Green Button bill summaries for the most recent billing periods: the whole account, not just the clamp.",
  },
  billedUse: {
    group: "Bills",
    term: "Billed use",
    short:
      "kWh the utility meter recorded over the same billing periods: everything on the account.",
  },
  allInPrice: {
    group: "Bills",
    term: "All-in price",
    short:
      "Total charges ÷ kWh, with energy, delivery, regulatory charges, the rebate and HST all included.",
    long: "On equal billing the amount you pay each month differs from the charges; this uses the charges.",
  },
  billBreakdown: {
    group: "Bills",
    term: "Bill breakdown",
    short:
      "Each bill split into energy by period, delivery, regulatory and HST, stacked; the Ontario Electricity Rebate sits below zero.",
  },

  // ---- Coach house ------------------------------------------------------------------------
  coachUsageAllIn: {
    group: "Coach house",
    term: "Coach house, usage all-in",
    short:
      "The coach house's cost on its own kWh: energy, delivery, regulatory, rebate and HST. Billed where a Hydro One bill covers the hours, estimated from published prices and rates elsewhere.",
    long: "The account's fixed monthly charge is shown separately unless the Coach house settings say how to split it. Each row says which rates it used and carries a badge: Billed, or Estimated.",
  },
  coachUse: {
    group: "Coach house",
    term: "Coach-house use",
    short:
      "kWh the clamp measured, plus gap estimates if you turned them on (from the meter where it has the hour, else the weekly pattern).",
  },
  meterKwhShare: {
    group: "Coach house",
    term: "Share of the meter's kWh",
    short:
      "Coach-house kWh ÷ the meter's kWh, over the hours the clamp measured (estimated hours left out).",
  },
  energyCostShare: {
    group: "Coach house",
    term: "Share of the energy cost",
    short:
      "The coach house's energy cost ÷ the meter's energy cost in the same hours, both at the utility's hourly prices. Differs from the kWh share when its use leans to cheaper or dearer hours.",
  },
  coachCostByPeriod: {
    group: "Coach house",
    term: "Coach-house cost by period",
    short:
      "The coach house's all-in cost per calendar month or per bill period. Lighter bars are estimated.",
  },
  mainVsCoach: {
    group: "Coach house",
    term: "Main house vs coach house",
    short:
      "Main house = meter − coach house, hour by hour. Hours where the clamp read more than the meter are clipped to 0 and counted.",
  },
  statementEnergy: {
    group: "Coach house",
    term: "Energy",
    short:
      "Coach-house kWh in each hour × the price for that hour: the meter's own price where a bill covers it, else the published RPP price for the account's plan plus line losses.",
  },
  statementDeliveryReg: {
    group: "Coach house",
    term: "Delivery + regulatory",
    short:
      "The per-kWh part of delivery and regulatory charges × coach-house kWh. Billed rows use that bill's own rates; estimated rows use the method in the Rates column.",
  },
  statementOer: {
    group: "Coach house",
    term: "OER",
    short:
      "Ontario Electricity Rebate: a percentage off the pre-rebate subtotal, at the rate in Settings for that date. Shown as a negative amount.",
  },
  statementHst: {
    group: "Coach house",
    term: "HST",
    short: "Harmonized sales tax on the same pre-rebate subtotal, at the rate in Settings.",
  },
  statementFixedCharge: {
    group: "Coach house",
    term: "Fixed charge",
    short:
      "The account's daily fixed delivery charge for the period. Split as chosen in Settings → Coach house, or shown separately.",
  },
  tenantFixedShare: {
    group: "Coach house",
    term: "Fixed charge on a statement",
    short:
      "Off unless chosen for this statement: the coach house's part of the account's fixed monthly delivery charge (with OER and HST), split by kWh, in half or by a fixed percentage.",
  },
  tenantHst: {
    group: "Coach house",
    term: "HST paid to Hydro One on this usage (recovered at cost)",
    short:
      "The HST Hydro One charged on the coach house's usage, passed on at cost and added to the amount due. The landlord adds no HST of their own unless registered (charged mode).",
  },
  tenantStatement: {
    group: "Coach house",
    term: "Tenant statement",
    short:
      "A numbered PDF for the tenant: the coach-house share of the household's Hydro One bills for a period, issued by the landlord (not Hydro One).",
    long: "Drafts always show live figures. Issuing freezes the document, PDF and a SHA-256. Void keeps the PDF downloadable; re-issue starts a new draft with the same period. Totals match the Coach house page for the same period and fixed-charge choice.",
  },

  statementRates: {
    group: "Coach house",
    term: "Rates",
    short:
      "Where each row's delivery and regulatory rates came from: a bill, your own rates in Settings, a fit to your bills, or the published Hydro One table.",
    long: "Estimated hours use the first that exists: the rates you entered, a fit to at least 3 bills, then the published table for your rate class.",
  },
  estimateVsBilled: {
    group: "Coach house",
    term: "Billed − estimate",
    short:
      "For billed rows: the billed cost minus what the estimate would have said for the same hours. Small numbers mean the estimates for unbilled months can be trusted.",
  },
  kwhBySource: {
    group: "Coach house",
    term: "kWh by source",
    short:
      "Measured by the clamp, estimated from the meter (meter minus the main house's usual use), or estimated from the pattern (the same hour of the week in the surrounding 4 weeks).",
  },
  provenance: {
    group: "Coach house",
    term: "Measured / Estimated / Billed",
    short:
      "Measured: from the clamp. Estimated: from published prices and rates, or a gap fill. Billed: from a Hydro One bill and the meter's own hourly prices.",
    long: "A row that mixes billed and estimated hours is Estimated; its tooltip gives the billed share. Imports list every month whose figures moved, and why.",
  },
  billedDelivery: {
    group: "Coach house",
    term: "Billed",
    short:
      "From a Hydro One bill: the meter's hourly prices and the bill's own delivery and regulatory charges. Mostly billed: at least half the kWh are billed, the rest estimated.",
    long: "A bill gives delivery as one line. Its fixed part (per day) comes from the rates fitted to all your bills (the published table until there are enough bills); the rest is shared by kWh. So when more bills arrive, the fit moves a little and billed months can shift slightly.",
  },
  rateSources: {
    group: "Costs and plans",
    term: "Rate sources",
    short:
      "The official pages Coach Potato may read published prices and delivery rates from: by default the OEB's electricity-prices page and Hydro One's rates page.",
    long: "Nothing is fetched until an admin clicks Check for rate updates or Test, and only these addresses (https, public) are fetched. No cookies, account details or anything about you is sent.",
  },
  rateTemplate: {
    group: "Costs and plans",
    term: "Rate template",
    short:
      "A JSON description of where a page keeps its rates: which table or text, which row and column, the unit, the effective date and a sane range for each value.",
    long: "It is read as data, never run as code. Each save is a new numbered version; load an old one and save it to go back. docs/RATE-TEMPLATES.md describes the format.",
  },
  rateCheck: {
    group: "Costs and plans",
    term: "Check for rate updates",
    short:
      "Fetches every enabled source and compares what it finds with the stored dated tables. Nothing changes until you apply it.",
    long: "A source that doesn't parse completely, or has a value outside its range, is reported and contributes nothing. Applied rows are marked verified and name the page and the check date. The check and the approval are both in the audit log.",
  },
  deliveryRates: {
    group: "Costs and plans",
    term: "Delivery rates",
    short:
      "Hydro One's published residential delivery and regulatory charges per rate class, by date. Used for estimated costs when there are no bills to fit to.",
    long: "Each row keeps its source and effective dates. When a date falls outside every row, the nearest row is used and a warning says so.",
  },
  rateClass: {
    group: "Costs and plans",
    term: "Rate class",
    short:
      "Your Hydro One density class (UR urban, R1 medium, R2 low density), printed on the bill. It picks the delivery rates.",
  },
  accountPlan: {
    group: "Costs and plans",
    term: "Account plan",
    short:
      "The price plan your account is billed on. Estimated energy uses its price for each hour (Tiered: the first-tier price).",
  },
  hydroOneDownload: {
    group: "Bills",
    term: "Download from Hydro One",
    short:
      "Hydro One's Green Button download gives hourly meter readings with prices and up to 24 months of bills, as one XML file.",
  },

  // ---- Clock check ------------------------------------------------------------------------
  clockCheck: {
    group: "Clock check",
    term: "Clock check",
    short:
      "Compares the clamp with the meter hour by hour under each possible clock setting and suggests the one that lines up best.",
    long: "The E-Max clock ignores daylight saving. A wrong clock setting shifts every hour into the wrong price period. The meter can measure more than the clamp (a shared meter): only the timing has to agree.",
  },
  correlationR: {
    group: "Clock check",
    term: "r (correlation)",
    short:
      "How closely the clamp's hours rise and fall with the meter's, from −1 to 1. Higher means a better fit. The clamp measures only part of the meter, so it never reaches 1.",
  },
  overlapHours: {
    group: "Clock check",
    term: "Hours compared",
    short: "Hours where both the clamp and the meter have a reading under that clock setting.",
  },
  meterEstimatedHours: {
    group: "Clock check",
    term: "Meter estimated hours",
    short:
      "Hours the utility filled in because the meter didn't report, usually during an outage. Counted, but flagged.",
  },

  // ---- Imports ----------------------------------------------------------------------------
  importNew: {
    group: "Imports",
    term: "New",
    short: "Readings for hours that weren't stored yet.",
  },
  importIdentical: {
    group: "Imports",
    term: "Identical",
    short: "Readings already stored with the same value. Re-importing overlapping exports is safe.",
  },
  importConflicting: {
    group: "Imports",
    term: "Conflicting",
    short:
      "Readings for an hour already stored with a different value. The conflict policy keeps one (a non-zero value first, then the newer export) and records the other.",
  },
  dataThrough: {
    group: "Imports",
    term: "Data through",
    short:
      "The last hour stored for each source (the clamp on its device clock, the utility meter in Toronto time) and when the last file was imported.",
    long: "Each Efergy export holds about the last 350 days, so a newer export adds only the hours since the previous one; older hours it no longer contains stay stored. Coach-house figures need both sources, so they only move once the meter data reaches the new clamp hours.",
  },
  // ---- Activity ---------------------------------------------------------------------------
  auditChain: {
    group: "Activity",
    term: "Audit chain",
    short:
      "Each audit entry includes a fingerprint (SHA-256) of the one before it. “Intact” means every entry was checked and none was changed, removed or reordered.",
    long: "Deleting the newest entries can only be noticed against a fingerprint kept elsewhere: each backup records the latest one. The audit log is never rotated; logs (Activity → Logs) are.",
  },
} as const satisfies Record<string, GlossaryEntry>;

export type Term = keyof typeof GLOSSARY;
export const TERMS = Object.keys(GLOSSARY) as Term[];
