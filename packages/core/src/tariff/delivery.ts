/**
 * Hydro One residential delivery and regulatory rates (SPEC §4.14 EFC-2/3/5): a dated table per
 * rate class, turned into the $/day + ¢/kWh shape the coach-house statement prices with.
 * Unknown values are null; nothing here is assumed beyond the published sources named per row.
 */

export const RATE_CLASSES = ["UR", "R1", "R2"] as const;
export type RateClass = (typeof RATE_CLASSES)[number];

export interface DeliveryRateRow {
  rateClass: RateClass;
  effectiveFrom: string;
  effectiveTo: string | null;
  /** Monthly service charge, CAD/month, net of its rate riders. */
  serviceChargeMonthly: number | null;
  /** Distribution volume charge, ¢/kWh (metered), net of credit adjustments; may be negative. */
  distributionCentsPerKwh: number | null;
  /** Retail transmission: network service, ¢/kWh (adjusted). */
  transmissionNetworkCentsPerKwh: number | null;
  /** Retail transmission: line and transformation connection, ¢/kWh (adjusted). */
  transmissionConnectionCentsPerKwh: number | null;
  /** Total loss factor, e.g. 1.057. */
  lossFactor: number | null;
  /** Wholesale market service incl. capacity-based recovery, ¢/kWh (adjusted). */
  wmsCentsPerKwh: number | null;
  /** Rural or remote electricity rate protection, ¢/kWh (adjusted). */
  rrrpCentsPerKwh: number | null;
  /** Smart Metering Entity charge, CAD/month. */
  smeMonthly: number | null;
  /** Standard supply service administrative charge, CAD/month. */
  sssAdminMonthly: number | null;
  /** Distribution Rate Protection cap on the base distribution charge, CAD/month (R1, R2). */
  drpCapMonthly: number | null;
  verified: boolean;
  source: string;
  sourceUrl: string | null;
}

const ORDER_URL =
  "https://www.hydroone.com/abouthydroone/RegulatoryInformation/rateschedules/Documents/Distribution%20Rates/dec_rate_order_HydroOne_20251223.PDF";
const ORDER_2025_URL =
  "https://www.hydroone.com/abouthydroone/RegulatoryInformation/rateschedules/Documents/Distribution%20Rates/Rate_order_Hydro_One_20241219_eSigned.pdf";
const RATES_URL = "https://www.hydroone.com/rates-and-billing";
const DRP_2026_URL = "https://www.rds.oeb.ca/CMWebDrawer/Record/945614/File/document";
const SOURCE_2026 =
  "OEB EB-2025-0030 tariff of rates and charges (effective 2026-01-01; riders to 2026-12-31), net of riders as listed on hydroone.com/rates-and-billing; loss factors from hydroone.com";
const SOURCE_2025 =
  "OEB EB-2024-0032 tariff of rates and charges (effective 2025-01-01), net of the riders in effect for RPP customers; loss factors from the same order";
/** OEB Distribution Rate Protection: the cap on the base distribution charge, from each July 1. */
const DRP = {
  /** EB-2024-0133 (May 30, 2024), as cited in the EB-2024-0032 rate order. */
  "2024-07": 41.39,
  /** EB-2025-0133 (June 17, 2025), as cited in EB-2025-0030 and EB-2026-0146. */
  "2025-07": 42.88,
  /** EB-2026-0146: $42.88 → $44.47 for consumption on or after July 1, 2026. */
  "2026-07": 44.47,
} as const;

type SeedLine = readonly [RateClass, number, number, number, number, number];

function seedRows(
  from: string,
  to: string,
  lines: readonly SeedLine[],
  common: { wms: number; rrrp: number; drp: number; source: string; sourceUrl: string },
): DeliveryRateRow[] {
  return lines.map(([rateClass, service, dist, network, connection, loss]) => ({
    rateClass,
    effectiveFrom: from,
    effectiveTo: to,
    serviceChargeMonthly: service,
    distributionCentsPerKwh: dist,
    transmissionNetworkCentsPerKwh: network,
    transmissionConnectionCentsPerKwh: connection,
    lossFactor: loss,
    wmsCentsPerKwh: common.wms,
    rrrpCentsPerKwh: common.rrrp,
    smeMonthly: 0.42,
    sssAdminMonthly: 0.25,
    // DRP applies to R1 and R2 only.
    drpCapMonthly: rateClass === "UR" ? null : common.drp,
    verified: true,
    source: common.source,
    sourceUrl: common.sourceUrl,
  }));
}

/**
 * 2025 (EB-2024-0032). Service charge = the order's service charge minus its Group 2 rider
 * (UR 41.61 − 0.11, R1 71.05 − 0.21, R2 143.96 − 0.44 − the $60.50 RRRP credit). Distribution
 * volume = the volumetric rate (R2 1.21 ¢; none for UR and R1) plus the ¢/kWh riders for RPP
 * customers. The Global Adjustment riders are for non-RPP customers only (the order's note 13).
 * - to June 30: Group 1 2023 −0.07, Group 1 2024 +0.11 (R2 +0.12), account 1595 +0.02,
 *   CBR 2024 −0.06, Group 1 2025 −0.31 (R1, R2 −0.30), CBR 2025 +0.01;
 * - from July 1 the riders that ended June 30 (Group 1 2024, 1595, CBR 2024) drop out.
 * Network / connection: UR 1.37 / 0.98, R1 1.28 / 0.92, R2 1.18 / 0.86. WMS 0.41 + CBR 0.04;
 * RRRP 0.15. The DRP cap changed on July 1 (41.39 → 42.88).
 */
const SEEDS_2025: DeliveryRateRow[] = [
  ...seedRows(
    "2025-01-01",
    "2025-06-30",
    [
      ["UR", 41.5, -0.3, 1.37, 0.98, 1.057],
      ["R1", 70.84, -0.29, 1.28, 0.92, 1.076],
      ["R2", 83.02, 0.93, 1.18, 0.86, 1.105],
    ],
    { wms: 0.45, rrrp: 0.15, drp: DRP["2024-07"], source: SOURCE_2025, sourceUrl: ORDER_2025_URL },
  ),
  ...seedRows(
    "2025-07-01",
    "2025-12-31",
    [
      ["UR", 41.5, -0.37, 1.37, 0.98, 1.057],
      ["R1", 70.84, -0.36, 1.28, 0.92, 1.076],
      ["R2", 83.02, 0.85, 1.18, 0.86, 1.105],
    ],
    {
      wms: 0.45,
      rrrp: 0.15,
      drp: DRP["2025-07"],
      source: `${SOURCE_2025}; DRP cap from July 1, 2025 (OEB EB-2025-0133)`,
      sourceUrl: ORDER_2025_URL,
    },
  ),
];

/**
 * 2026 residential year-round rates. Service charge = the order's service charge minus its
 * earnings-sharing rider (UR 43.70 − 1.50, R1 74.62 − 2.56, R2 151.14 − 5.18 − the $60.50 RRRP
 * credit); distribution volume = the order's volumetric rate plus its ¢/kWh riders for RPP
 * customers (−0.17 − 0.32 − 0.06), which is the "credit adjustment" hydroone.com lists. The DRP
 * cap is $42.88 to June 30 and $44.47 from July 1 (OEB EB-2026-0146).
 */
const LINES_2026: readonly SeedLine[] = [
  ["UR", 42.2, -0.55, 1.41, 1.0, 1.057],
  ["R1", 72.06, -0.55, 1.31, 0.94, 1.076],
  ["R2", 85.46, 0.62, 1.21, 0.88, 1.105],
];
const SEEDS_2026: DeliveryRateRow[] = [
  ...seedRows("2026-01-01", "2026-06-30", LINES_2026, {
    wms: 0.47,
    rrrp: 0.06,
    drp: DRP["2025-07"],
    source: `${SOURCE_2026}; DRP cap $42.88 (OEB EB-2025-0133)`,
    sourceUrl: `${RATES_URL} · ${ORDER_URL}`,
  }),
  ...seedRows("2026-07-01", "2026-12-31", LINES_2026, {
    wms: 0.47,
    rrrp: 0.06,
    drp: DRP["2026-07"],
    source: `${SOURCE_2026}; DRP cap $44.47 from July 1, 2026 (OEB EB-2026-0146)`,
    sourceUrl: `${RATES_URL} · ${ORDER_URL} · ${DRP_2026_URL}`,
  }),
];

/** Residential year-round delivery rates, 2025 and 2026, each row with its sources. */
export const DELIVERY_RATE_SEEDS: DeliveryRateRow[] = [...SEEDS_2025, ...SEEDS_2026];

/** The shape every rate method produces: what one day and one kWh cost beyond the energy. */
export interface VolumetricRates {
  /** Fixed charges, CAD per day (the account's; the coach house shares them by option). */
  deliveryFixedPerDay: number;
  /** Delivery, ¢/kWh. */
  deliveryCentsPerKwh: number;
  /** Regulatory, ¢/kWh. */
  regulatoryCentsPerKwh: number;
  /** Line losses as a share of the energy cost (loss factor − 1); 0 when unknown or fitted. */
  lineLossShare: number;
}

const PER_DAY = 12 / 365;

/** Table row → rates; null when a value it needs is unknown. */
export function tableRates(r: DeliveryRateRow): VolumetricRates | null {
  const need = [
    r.serviceChargeMonthly,
    r.distributionCentsPerKwh,
    r.transmissionNetworkCentsPerKwh,
    r.transmissionConnectionCentsPerKwh,
    r.lossFactor,
    r.wmsCentsPerKwh,
    r.rrrpCentsPerKwh,
  ];
  if (need.some((v) => v === null)) return null;
  const service = r.serviceChargeMonthly as number;
  const loss = r.lossFactor as number;
  // DRP caps the base distribution charge (service + volume). Once the service charge alone
  // reaches the cap, extra kWh add no distribution charge.
  const capped = r.drpCapMonthly !== null && service >= r.drpCapMonthly;
  const base = capped ? (r.drpCapMonthly as number) : service;
  const dist = capped ? 0 : (r.distributionCentsPerKwh as number);
  return {
    deliveryFixedPerDay: (base + (r.smeMonthly ?? 0) + (r.sssAdminMonthly ?? 0)) * PER_DAY,
    deliveryCentsPerKwh:
      dist +
      ((r.transmissionNetworkCentsPerKwh as number) +
        (r.transmissionConnectionCentsPerKwh as number)) *
        loss,
    regulatoryCentsPerKwh: ((r.wmsCentsPerKwh as number) + (r.rrrpCentsPerKwh as number)) * loss,
    lineLossShare: loss - 1,
  };
}

export interface DatedRow {
  effectiveFrom: string;
  effectiveTo: string | null;
}

/**
 * The row in effect on a date, or else the nearest one (`outside` says which side), so a
 * number is always available; null only when there are no rows at all.
 */
export function rowOn<R extends DatedRow>(
  rows: readonly R[],
  date: string,
): { row: R; outside: "before" | "after" | null } | null {
  if (!rows.length) return null;
  const hit = rows.find(
    (r) => r.effectiveFrom <= date && (r.effectiveTo === null || date <= r.effectiveTo),
  );
  if (hit) return { row: hit, outside: null };
  const sorted = [...rows].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  const first = sorted[0] as R;
  if (date < first.effectiveFrom) return { row: first, outside: "before" };
  // After (or in a hole between rows): the latest row that started on or before the date.
  const prior = sorted.filter((r) => r.effectiveFrom <= date).at(-1) ?? first;
  return { row: prior, outside: "after" };
}

/**
 * Dates in [from, to] that no row covers, as warnings (EFC-5). `what` names the table, e.g.
 * "Delivery rates (R1)".
 */
export function coverageWarnings(
  rows: readonly DatedRow[],
  from: string,
  to: string,
  what: string,
): string[] {
  if (from > to) return [];
  if (!rows.length) return [`${what} not set — check hydroone.com/rates and the OEB`];
  const sorted = [...rows].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  const out: string[] = [];
  const first = (sorted[0] as DatedRow).effectiveFrom;
  if (from < first)
    out.push(`${what} before ${first} not set — check hydroone.com/rates and the OEB`);
  const ends = sorted.map((r) => r.effectiveTo);
  const last = ends.includes(null) ? null : ends.sort().at(-1);
  if (last && to > last)
    out.push(`${what} after ${last} not set — check hydroone.com/rates and the OEB`);
  return out;
}
