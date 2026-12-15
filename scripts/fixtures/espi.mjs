/**
 * Synthetic Green Button (ESPI) feed with the structure of Hydro One's 60-minute export:
 * LocalTimeParameters, ReadingType (uom 72, powerOfTenMultiplier −3), daily IntervalBlocks whose
 * readings carry cost (1/100,000 CAD), tou (1 on, 2 mid, 3 off) and ReadingQuality (8 =
 * estimated), and UsageSummary bills with costAdditionalDetailLastPeriod lines.
 * Every number is made up; prices are round synthetic values, not tariffs.
 */
const UUID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BASE = "https://example.invalid/espi/1_1/resource";
const epoch = (iso) => Date.parse(iso) / 1000;
/** Local (Toronto) midnight of a date, as Hydro One stamps bill periods and daily blocks. */
const day = (iso) =>
  Temporal.PlainDate.from(iso).toZonedDateTime("America/Toronto").epochMilliseconds / 1000;
const money = (cad) => Math.round(cad * 100_000);

/** [UTC start, kWh, tou, quality] */
const DAYS = [
  [
    ["2026-01-15T05:00:00Z", 1.25, 3, 0],
    ["2026-01-15T06:00:00Z", 0.98, 3, 0],
    ["2026-01-15T07:00:00Z", 1.105, 3, 0],
  ],
  [
    ["2026-01-16T12:00:00Z", 2.4, 1, 0],
    ["2026-01-16T17:00:00Z", 1.6, 2, 8],
  ],
];
const PRICE = { 1: 0.2, 2: 0.15, 3: 0.1 };

/** Synthetic bills: energy by period, delivery, regulatory; OER and HST on the subtotal. */
const BILLS = [
  {
    start: "2025-12-05",
    end: "2026-01-07",
    kwh: 900,
    off: 60,
    mid: 20,
    on: 25,
    delivery: 80,
    regulatory: 6,
    due: 150,
  },
  {
    start: "2026-01-07",
    end: "2026-02-05",
    kwh: 780,
    off: 50,
    mid: 15,
    on: 20,
    delivery: 70,
    regulatory: 5,
    due: null,
  },
];
const OER = 0.2;
const HST = 0.13;

const r2 = (x) => Math.round(x * 100) / 100;

function reading([start, kwh, tou, quality, costCad]) {
  const cost = money(costCad ?? kwh * PRICE[tou]);
  if (compact)
    return `<IntervalReading><cost>${cost}</cost><ReadingQuality><quality>${quality}</quality></ReadingQuality><timePeriod><duration>3600</duration><start>${epoch(start)}</start></timePeriod><value>${Math.round(kwh * 1_000_000)}</value><tou>${tou}</tou></IntervalReading>`;
  return `        <IntervalReading>
          <cost>${cost}</cost>
          <ReadingQuality>
            <quality>${quality}</quality>
          </ReadingQuality>
          <timePeriod>
            <duration>3600</duration>
            <start>${epoch(start)}</start>
          </timePeriod>
          <value>${Math.round(kwh * 1_000_000)}</value>
          <tou>${tou}</tou>
        </IntervalReading>`;
}

let compact = false;

function block(rows, i) {
  const start = day(rows[0][5] ?? rows[0][0].slice(0, 10));
  return `  <entry>
    <id>urn:uuid:${UUID(1000 + i)}</id>
    <link href="${BASE}/UsagePoint/${UUID(2)}/MeterReading/${UUID(3)}/IntervalBlock/${UUID(1000 + i)}" rel="self" type="espi-entry/IntervalBlock"/>
    <title>IntervalBlock - KWH</title>
    <content>
      <IntervalBlock xmlns="http://naesb.org/espi">
        <interval>
          <duration>86400</duration>
          <start>${start}</start>
        </interval>
${rows.map(reading).join("\n")}
      </IntervalBlock>
    </content>
  </entry>`;
}

function detail(note, { amount, value, uom, p10, start, duration }) {
  const m =
    value === undefined
      ? `<measurement>\n            <uom>80</uom>\n          </measurement>`
      : `<measurement>\n            <powerOfTenMultiplier>${p10 ?? 0}</powerOfTenMultiplier>\n            <uom>${uom}</uom>\n            <value>${value}</value>\n          </measurement>`;
  return `        <costAdditionalDetailLastPeriod>
${amount === undefined ? "" : `          <amount>${money(amount)}</amount>\n`}          <note>${note}</note>
          ${m}
          <itemKind>10</itemKind>
          <itemPeriod>
            <duration>${duration}</duration>
            <start>${start}</start>
          </itemPeriod>
        </costAdditionalDetailLastPeriod>`;
}

function summary(b, i) {
  const start = day(b.start);
  const duration = day(b.end) - start;
  const energy = b.off + b.mid + b.on;
  const subtotal = energy + b.delivery + b.regulatory;
  const oer = -r2(subtotal * (b.oer ?? OER));
  const hst = r2(subtotal * (b.hst ?? HST));
  const total = r2(subtotal + oer + hst);
  const due = b.due ?? total;
  const p = { start, duration };
  const lines = [
    detail("Delivery Charge", { ...p, amount: b.delivery }),
    detail("HST", { ...p, amount: hst }),
    detail("Mid-Peak Charge", { ...p, amount: b.mid }),
    detail("Off-Peak Charge", { ...p, amount: b.off }),
    detail("On-Peak Charge", { ...p, amount: b.on }),
    detail("Ontario Electricity Rebate", { ...p, amount: oer }),
    detail("Regulatory Charge", { ...p, amount: b.regulatory }),
    detail("Total Charges", { ...p, amount: total }),
    detail("Total Electricity Charges", { ...p, amount: energy }),
    detail("Usage (unadjusted)", { ...p, value: Math.round(b.kwh * 1_000_000), uom: 72, p10: -3 }),
    detail("Number of days in bill period", {
      ...p,
      value: Math.round(duration / 86400),
      uom: 111,
    }),
    detail("Bill Date", { ...p, value: day(b.end) + 6 * 86400, uom: 27 }),
    detail("Due Date", { ...p, value: day(b.end) + 26 * 86400, uom: 27 }),
    detail("Billing Period - Current Read Date", { ...p, value: day(b.end), uom: 27 }),
    detail("Amount Due", { ...p, amount: due }),
    detail("Commodity Pricing Method - TOU (Time-of-Use)", p).replace(
      /\n {10}<measurement>[\s\S]*?<\/measurement>/,
      "",
    ),
  ];
  return `  <entry>
    <id>urn:uuid:${UUID(9000 + i)}</id>
    <link href="${BASE}/UsagePoint/${UUID(2)}/UsageSummary/${UUID(9000 + i)}" rel="self" type="espi-entry/UsageSummary"/>
    <title>Usage Summary</title>
    <content>
      <UsageSummary xmlns="http://naesb.org/espi">
        <billingPeriod>
          <duration>${duration}</duration>
          <start>${start}</start>
        </billingPeriod>
        <billLastPeriod>0</billLastPeriod>
        <billToDate>0</billToDate>
        <costAdditionalLastPeriod>${money(total)}</costAdditionalLastPeriod>
${lines.join("\n")}
        <currency>124</currency>
        <overallConsumptionLastPeriod>
          <powerOfTenMultiplier>-3</powerOfTenMultiplier>
          <timeStamp>${day(b.end)}</timeStamp>
          <uom>72</uom>
          <value>${Math.round(b.kwh * 1_000_000)}</value>
        </overallConsumptionLastPeriod>
        <qualityOfReading>0</qualityOfReading>
        <statusTimeStamp>${day(b.end) + 6 * 86400}</statusTimeStamp>
      </UsageSummary>
    </content>
  </entry>`;
}

/**
 * The feed. `days`: per Toronto day, readings [UTC start, kWh, tou, quality, cost CAD?, local date?];
 * `bills`: UsageSummaries. `compact` writes one line per reading (for the long fixture).
 */
export function espiXml({
  days = DAYS,
  bills = BILLS,
  updated = "2026-02-12",
  compact: c = false,
} = {}) {
  compact = c;
  return `<?xml version='1.0' encoding='UTF-8'?>
<!-- SYNTHETIC Green Button fixture generated by scripts/generate-fixtures.mjs. Not real data. -->
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>urn:uuid:${UUID(0)}</id>
  <title>Usage Feed</title>
  <updated>${updated}T00:00:00.000Z</updated>
  <entry>
    <id>urn:uuid:${UUID(1)}</id>
    <link href="${BASE}/LocalTimeParameters/${UUID(1)}" rel="self" type="espi-entry/LocalTimeParameters"/>
    <title>DST For North America</title>
    <content>
      <LocalTimeParameters xmlns="http://naesb.org/espi">
        <dstEndRule>B40E2000</dstEndRule>
        <dstOffset>3600</dstOffset>
        <dstStartRule>360E2000</dstStartRule>
        <tzOffset>-18000</tzOffset>
      </LocalTimeParameters>
    </content>
  </entry>
  <entry>
    <id>urn:uuid:${UUID(2)}</id>
    <link href="${BASE}/UsagePoint/${UUID(2)}" rel="self" type="espi-entry/UsagePoint"/>
    <title>Electric</title>
    <content>
      <UsagePoint xmlns="http://naesb.org/espi">
        <ServiceCategory>
          <kind>0</kind>
        </ServiceCategory>
      </UsagePoint>
    </content>
  </entry>
  <entry>
    <id>urn:uuid:${UUID(4)}</id>
    <link href="${BASE}/ReadingType/${UUID(4)}" rel="self" type="espi-entry/ReadingType"/>
    <title>Energy Delivered (kWh)</title>
    <content>
      <ReadingType xmlns="http://naesb.org/espi">
        <accumulationBehaviour>4</accumulationBehaviour>
        <commodity>1</commodity>
        <currency>124</currency>
        <dataQualifier>12</dataQualifier>
        <flowDirection>1</flowDirection>
        <intervalLength>3600</intervalLength>
        <kind>12</kind>
        <phase>0</phase>
        <powerOfTenMultiplier>-3</powerOfTenMultiplier>
        <uom>72</uom>
      </ReadingType>
    </content>
  </entry>
  <entry>
    <id>urn:uuid:${UUID(3)}</id>
    <link href="${BASE}/UsagePoint/${UUID(2)}/MeterReading/${UUID(3)}" rel="self" type="espi-entry/MeterReading"/>
    <title>Meter Reading - KWH</title>
    <content>
      <MeterReading xmlns="http://naesb.org/espi"/>
    </content>
  </entry>
${days.map(block).join("\n")}
${bills.map(summary).join("\n")}
</feed>
`;
}
