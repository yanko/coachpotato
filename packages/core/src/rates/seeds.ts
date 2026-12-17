/**
 * Seed rate sources (SPEC §4.15 RS-1). Templates were written against the pages as published on
 * 2026-12-17; the monthly CI job (RS-6) runs them against the live pages. Ranges are sanity
 * bounds, not expected values.
 */
import type { RateTemplate } from "./template.ts";

export interface RateSourceSeed {
  name: string;
  url: string;
  enabled: boolean;
  template: RateTemplate;
}

const OEB_PRICES: RateTemplate = {
  schema: 1,
  target: "rpp",
  sourceType: "html-table",
  effectiveFrom: {
    pattern: "set by the OEB for ([A-Za-z]+ \\d{1,2}, \\d{4})",
    format: "MMMM d, yyyy",
  },
  effectiveTo: { rule: "months", months: 12 },
  blocks: [
    {
      locator: { selector: "table", after: "Time-of-Use \\(TOU\\)$", index: 0 },
      records: [
        {
          key: "tou",
          fields: {
            off: {
              value: { row: "^Off-Peak", column: "Prices", unit: "cents_per_kwh" },
              range: [2, 40],
            },
            mid: {
              value: { row: "^Mid-Peak", column: "Prices", unit: "cents_per_kwh" },
              range: [3, 50],
            },
            on: {
              value: { row: "^On-Peak", column: "Prices", unit: "cents_per_kwh" },
              range: [5, 60],
            },
          },
        },
      ],
    },
    {
      locator: { selector: "table", after: "Ultra-Low Overnight \\(ULO\\)$", index: 0 },
      records: [
        {
          key: "ulo",
          fields: {
            ultra_low: {
              value: { row: "^Ultra-Low Overnight", column: "Prices", unit: "cents_per_kwh" },
              range: [0.5, 20],
            },
            off: {
              value: { row: "^Weekend Off-Peak", column: "Prices", unit: "cents_per_kwh" },
              range: [2, 40],
            },
            mid: {
              value: { row: "^Mid-Peak", column: "Prices", unit: "cents_per_kwh" },
              range: [3, 50],
            },
            on: {
              value: { row: "^On-Peak", column: "Prices", unit: "cents_per_kwh" },
              range: [5, 80],
            },
          },
        },
      ],
    },
    {
      locator: { selector: "table", after: "Tiered$", index: 0 },
      records: [
        {
          key: "tiered",
          fields: {
            tier1: {
              value: { row: "^Tier 1", column: "Prices", unit: "cents_per_kwh" },
              range: [3, 40],
            },
            tier2: {
              value: { row: "^Tier 2", column: "Prices", unit: "cents_per_kwh" },
              range: [3, 40],
            },
          },
        },
      ],
    },
  ],
  notes:
    "OEB RPP prices (¢/kWh). The OEB has set them once a year, on November 1; a mid-year change found by a later check end-dates the row it replaces.",
};

const CLASSES = [
  ["UR", "^Urban density year-round"],
  ["R1", "^Medium density year-round"],
  ["R2", "^Low density year-round"],
] as const;

const EFFECTIVE = {
  pattern: "Effective date:\\s*([A-Za-z]+ \\d{1,2}, \\d{4})",
  format: "MMMM d, yyyy",
} as const;

const HYDRO_ONE_DELIVERY: RateTemplate = {
  schema: 1,
  target: "delivery",
  sourceType: "html-table",
  effectiveTo: { rule: "inherit" },
  carryOver: ["drpCapMonthly"],
  blocks: [
    {
      locator: {
        selector: "table",
        after:
          "Residential \\(year-round\\) delivery rates Effective date: [A-Za-z]+ \\d{1,2}, \\d{4}$",
        index: 0,
      },
      effectiveFrom: EFFECTIVE,
      records: CLASSES.map(([key, column]) => ({
        key,
        fields: {
          serviceChargeMonthly: {
            value: { row: "^Monthly service charge", column, unit: "dollars_per_month" },
            range: [10, 250],
          },
          smeMonthly: {
            value: { row: "^Smart metering entity charge", column, unit: "dollars_per_month" },
            range: [0, 5],
          },
          distributionCentsPerKwh: {
            sum: [
              { row: "^Credit adjustment", column, unit: "cents_per_kwh" },
              // In the page's markup but commented out (2026-12): counted once it shows.
              { row: "^Cost adjustment", column, unit: "cents_per_kwh", optional: true },
              { row: "^Distribution volume charge", column, unit: "cents_per_kwh" },
            ],
            range: [-5, 15],
          },
          transmissionConnectionCentsPerKwh: {
            value: { row: "^Transmission connection charge", column, unit: "cents_per_kwh" },
            range: [0, 5],
          },
          transmissionNetworkCentsPerKwh: {
            value: { row: "^Transmission network charge", column, unit: "cents_per_kwh" },
            range: [0, 5],
          },
          lossFactor: {
            value: { row: "^Line loss adjustment factor", column, unit: "factor" },
            range: [1, 1.3],
          },
        },
      })),
    },
    {
      locator: {
        selector: "table",
        after:
          "Residential \\(year-round\\) regulatory charges Effective date: [A-Za-z]+ \\d{1,2}, \\d{4}$",
        index: 0,
      },
      effectiveFrom: EFFECTIVE,
      records: CLASSES.map(([key, column]) => ({
        key,
        fields: {
          sssAdminMonthly: {
            value: { row: "^Standard supply admin", column, unit: "dollars_per_month" },
            range: [0, 5],
          },
          rrrpCentsPerKwh: {
            value: { row: "^Rural or remote rate protection", column, unit: "cents_per_kwh" },
            range: [0, 2],
          },
          wmsCentsPerKwh: {
            value: { row: "wholesale market service", column, unit: "cents_per_kwh" },
            range: [0, 3],
          },
        },
      })),
    },
  ],
  notes:
    "Hydro One residential year-round delivery and regulatory rates. Distribution volume = credit adjustment + cost adjustment (optional: hidden on the page in 2026-12) + distribution volume charge; absent parts count as 0. The DRP cap isn't in these tables, so it's kept from the row in effect. Rows end where the row they replace ended (rate riders run to Dec 31).",
};

export const RATE_SOURCE_SEEDS: RateSourceSeed[] = [
  {
    name: "OEB electricity prices (RPP)",
    url: "https://www.oeb.ca/consumer-information-and-protection/electricity-rates",
    enabled: true,
    template: OEB_PRICES,
  },
  {
    name: "Hydro One residential delivery rates",
    url: "https://www.hydroone.com/rates-and-billing",
    enabled: true,
    template: HYDRO_ONE_DELIVERY,
  },
];
