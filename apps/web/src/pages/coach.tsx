/**
 * Coach house (SPEC §4.5, §4.14): the clamp's sub-unit costed per calendar month or bill
 * period. Works with the Efergy data alone (Estimated, from published prices and rates); where
 * a Hydro One bill covers the hours it's Billed. With the meter: main house = meter − coach.
 */
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ChartCard } from "@/components/charts/ChartCard";
import { SwatchInline } from "@/components/charts/charts";
import { baseOption, EChart, useChartTheme } from "@/components/charts/EChart";
import { LoadError, PageSkeleton } from "@/components/empty";
import { InfoTip } from "@/components/info-tip";
import { Kpi } from "@/components/kpi";
import { PageHeader } from "@/components/layout";
import { ProvenanceBadge } from "@/components/provenance";
import { SettingCard } from "@/components/settings/common";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Segmented } from "@/components/ui/toggle-group";
import type { CoachReport, StatementRow } from "@/lib/api";
import { fmtCad, fmtDate, fmtMonth, fmtNum2, fmtPct } from "@/lib/format";
import { q } from "@/lib/queries";
import { useCan } from "@/lib/role";
import { useSetting } from "@/lib/settings";

const PERIODS = [
  ["off", "Off-peak"],
  ["mid", "Mid-peak"],
  ["on", "On-peak"],
] as const;

const rowLabel = (r: StatementRow, by: "month" | "bill") =>
  r.key === "total"
    ? "Total"
    : by === "month"
      ? fmtMonth(r.key)
      : `${fmtDate(r.from)} – ${fmtDate(r.to)}`;

const cents = (cad: number, kwh: number) => (kwh ? `${fmtNum2((cad / kwh) * 100)} ¢` : "—");

const estKwh = (r: StatementRow) => r.kwhBySource.meter + r.kwhBySource.pattern;
const isEstimated = (r: StatementRow) => r.costProvenance !== "billed";
const costWhy = (r: StatementRow) =>
  r.costProvenance === "billed"
    ? "Every hour is covered by a Hydro One bill"
    : r.billedShare > 0
      ? `${fmtPct(r.billedShare)} of the kWh billed, the rest estimated`
      : "Published prices and rates";
/** The hours the statement actually has, not the whole months its rows span. */
const dataRange = (d: { dataRange: { from: string; to: string } | null }) =>
  d.dataRange ? `${fmtDate(d.dataRange.from)} – ${fmtDate(d.dataRange.to)}` : "no data";
const signedCad = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : "±"}${fmtCad(Math.abs(x))}`;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Bill 2026-01-01" → "Bill from Jan 1, 2026"; other method names as they are. */
const methodLabel = (m: string) => {
  const d = /^Bill (\d{4})-(\d{2})-(\d{2})$/.exec(m);
  return d ? `Bill from ${MON[Number(d[2]) - 1]} ${Number(d[3])}, ${d[1]}` : m;
};
const METHOD_TEXT = {
  settings: "your rates from Settings",
  fit: "rates fitted to your bills",
  table: "the published Hydro One table",
} as const;

export function CoachPage() {
  const [by, setBy] = useState<"month" | "bill">("month");
  const r = useQuery(q.coach(by));
  const estimation = useSetting("coach.gapEstimation");
  const canEdit = useCan("editor");
  if (r.isPending) return <PageSkeleton title="Coach house" kpis={4} />;
  if (r.error) return <LoadError error={r.error} />;
  const d = r.data;
  if (!d.available)
    return (
      <>
        <PageHeader title="Coach house" />
        <Card>
          <CardContent
            className="text-muted-foreground py-8 text-sm"
            data-testid="coach-unavailable"
          >
            {d.reason} The coach-house statement needs an Efergy clamp set up as a sub-unit; the
            Hydro One meter and bills are optional.
          </CardContent>
        </Card>
      </>
    );
  const st = d.statement;
  const t = st.total;
  const anyBilled = st.rows.some((r) => r.billedShare > 0);
  return (
    <>
      <PageHeader
        title="Coach house"
        description={
          <>
            {d.meter
              ? `${d.clamp.name}: coach house · ${d.meter.name}: main house + coach house`
              : `${d.clamp.name}: coach house · costed from published prices and rates`}
            {d.dataRange ? (
              <span className="block" data-testid="coach-range">
                Data {dataRange(d)}
              </span>
            ) : null}
          </>
        }
      >
        <div className="flex flex-wrap items-end gap-2">
          <Segmented
            label="Group by"
            value={by}
            onChange={setBy}
            options={[
              { value: "month", label: "Calendar month" },
              ...(d.billsAvailable ? [{ value: "bill" as const, label: "Bill period" }] : []),
            ]}
          />
          {canEdit ? (
            <Segmented
              label="Clamp gaps"
              value={d.estimate ? "on" : "off"}
              onChange={(v) => estimation.save(v === "on")}
              options={[
                { value: "off", label: "Leave out" },
                { value: "on", label: "Estimate" },
              ]}
            />
          ) : null}
        </div>
      </PageHeader>

      {d.warnings.length ? (
        <Alert variant="warning" className="mb-4" data-testid="coach-warnings">
          <TriangleAlert />
          <AlertDescription className="text-foreground">
            {d.warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
          </AlertDescription>
        </Alert>
      ) : null}

      {st.rows.length ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="coach-kpis">
          <Kpi
            label="Coach house, usage all-in"
            term="coachUsageAllIn"
            value={fmtCad(t.usageAllInCad)}
            sub={`${dataRange(d)} · fixed charge ${d.fixedCharge.mode === "not_included" || d.fixedCharge.mode === "none" ? "not in it" : "included"}`}
            badge={
              <ProvenanceBadge
                kind={t.costProvenance}
                why={costWhy(t)}
                billedShare={t.billedShare}
              />
            }
          />
          <Kpi
            label="Coach-house use"
            term="coachUse"
            value={`${fmtNum2(t.kwh)} kWh`}
            sub={
              estKwh(t)
                ? `${fmtNum2(estKwh(t))} kWh estimated`
                : `${fmtPct(t.coverage)} of hours measured`
            }
            badge={<ProvenanceBadge kind={t.kwhProvenance} />}
          />
          {anyBilled ? (
            <Kpi
              label="Billed − estimate"
              term="estimateVsBilled"
              value={signedCad(t.billedMinusEstimateCad ?? 0)}
              sub={`on the billed periods · ${fmtPct(t.billedShare)} of kWh billed`}
            />
          ) : (
            <Kpi
              label="Rates for estimates"
              term="statementRates"
              value={
                d.rateMethod === "table"
                  ? `Table ${d.rateClass}`
                  : d.rateMethod === "fit"
                    ? "Fit to bills"
                    : "Settings"
              }
              sub={METHOD_TEXT[d.rateMethod]}
            />
          )}
          <Kpi
            label="Share of the meter's kWh"
            term="meterKwhShare"
            value={t.kwhShare === null ? "—" : fmtPct(t.kwhShare)}
            sub={
              d.meter
                ? `${cents(t.usageAllInCad, t.kwh)}/kWh all-in`
                : "Needs the Hydro One meter data"
            }
            footer={
              t.energyCostShare === null ? undefined : (
                <span className="flex items-center gap-1">
                  Energy cost share {fmtPct(t.energyCostShare)}
                  <InfoTip term="energyCostShare" />
                </span>
              )
            }
          />
        </div>
      ) : (
        <Card>
          <CardContent className="text-muted-foreground py-8 text-sm">
            No clamp hours in this range.
          </CardContent>
        </Card>
      )}

      {st.rows.length ? <Statement rows={st.rows} total={st.total} by={by} report={d} /> : null}
      {st.rows.length ? <PeriodChart rows={st.rows} by={by} /> : null}
      {d.mainHouse ? <MainHouse report={d} monthly={d.mainHouse.monthly} /> : null}
      {canEdit ? <CoachSettings report={d} /> : null}
    </>
  );
}

function Statement({
  rows,
  total,
  by,
  report,
}: {
  rows: StatementRow[];
  total: StatementRow;
  by: "month" | "bill";
  report: Extract<CoachReport, { available: true }>;
}) {
  const showFixed = report.fixedCharge.mode !== "none";
  const showDiff = rows.some((r) => r.billedMinusEstimateCad !== null);
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="flex items-center gap-1 text-base">
          Statement <InfoTip term="provenance" />
        </CardTitle>
        <CardDescription>
          {by === "month" ? "Per calendar month" : "Per Hydro One bill period"} · estimated rows use{" "}
          {METHOD_TEXT[report.rateMethod]}
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {/* Fits a 1360 px window with the sidebar open: each period's $ and % sit under its
            kWh, the rates under the period, and headers may wrap. Narrower screens scroll. */}
        <table
          className="w-full min-w-[52rem] text-sm tabular-nums [&_td]:px-2 [&_td:not(:first-child)]:whitespace-nowrap [&_td:first-child]:pl-0 [&_td:last-child]:pr-0 [&_th]:px-2 [&_th]:align-bottom [&_th:first-child]:pl-0 [&_th:last-child]:pr-0"
          aria-label="Coach-house statement"
        >
          <thead>
            <tr className="text-muted-foreground text-left text-xs">
              <th className="py-2 font-normal">
                {by === "month" ? "Month" : "Bill period"}
                <span className="block">
                  rates <InfoTip term="statementRates" />
                </span>
              </th>
              <th className="py-2 text-right font-normal">
                kWh <InfoTip term="kwhBySource" />
              </th>
              {PERIODS.map(([k, n]) => (
                <th key={k} className="py-2 text-right font-normal">
                  {n}
                  <span className="block">kWh · $ · %</span>
                </th>
              ))}
              <th className="py-2 text-right font-normal">
                Energy <InfoTip term="statementEnergy" />
              </th>
              <th className="py-2 text-right font-normal">
                Delivery + reg. <InfoTip term="statementDeliveryReg" />
              </th>
              <th className="py-2 text-right font-normal">
                OER <InfoTip term="statementOer" />
              </th>
              <th className="py-2 text-right font-normal">
                HST <InfoTip term="statementHst" />
              </th>
              <th className="py-2 text-right font-normal">
                Usage all-in <InfoTip term="coachUsageAllIn" />
              </th>
              {showDiff ? (
                <th className="py-2 text-right font-normal">
                  Billed − estimate <InfoTip term="estimateVsBilled" />
                </th>
              ) : null}
              {showFixed ? (
                <th className="py-2 text-right font-normal">
                  Fixed charge <InfoTip term="statementFixedCharge" />
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {[...rows, total].map((r) => (
              <tr
                key={r.key}
                data-testid="statement-row"
                className={r.key === "total" ? "border-t-2 font-semibold" : "border-t"}
              >
                <td className="py-1.5 align-top">
                  <span className="flex flex-wrap items-center gap-1">
                    {rowLabel(r, by)}
                    <ProvenanceBadge kind={r.costProvenance} why={costWhy(r)} />
                  </span>
                  {r.key === "total" ? null : (
                    <span className="text-muted-foreground flex flex-wrap gap-x-2 text-xs font-normal">
                      {r.methods.map((m) => (
                        <span key={m} className="whitespace-nowrap">
                          {methodLabel(m)}
                        </span>
                      ))}
                    </span>
                  )}
                </td>
                <td className="py-1.5 text-right">
                  {fmtNum2(r.kwh)}
                  {estKwh(r) ? (
                    <span
                      className="text-muted-foreground block text-xs font-normal"
                      title={`Estimated (meter) ${fmtNum2(r.kwhBySource.meter)} kWh · estimated (pattern) ${fmtNum2(r.kwhBySource.pattern)} kWh`}
                    >
                      {fmtNum2(estKwh(r))} est.
                    </span>
                  ) : null}
                </td>
                {PERIODS.map(([k]) => (
                  <td key={k} className="py-1.5 text-right">
                    {fmtNum2(r.byPeriod[k].kwh)}
                    <span className="text-muted-foreground block text-xs font-normal">
                      {fmtCad(r.byPeriod[k].allInCad)} ·{" "}
                      {r.kwh ? fmtPct(r.byPeriod[k].kwh / r.kwh) : "—"}
                    </span>
                  </td>
                ))}
                <td className="py-1.5 text-right">{fmtCad(r.energyCad)}</td>
                <td className="py-1.5 text-right">{fmtCad(r.deliveryCad + r.regulatoryCad)}</td>
                <td className="py-1.5 text-right">{fmtCad(r.oerCad)}</td>
                <td className="py-1.5 text-right">{fmtCad(r.hstCad)}</td>
                <td className="py-1.5 text-right">{fmtCad(r.usageAllInCad)}</td>
                {showDiff ? (
                  <td className="py-1.5 text-right">
                    {r.billedMinusEstimateCad === null ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      signedCad(r.billedMinusEstimateCad)
                    )}
                  </td>
                ) : null}
                {showFixed ? (
                  <td className="py-1.5 text-right">
                    {r.fixedChargeCad === null ? (
                      <>
                        {fmtCad(r.fixedChargeAccountCad)}
                        <span className="text-muted-foreground block text-xs font-normal">
                          not split
                        </span>
                      </>
                    ) : (
                      fmtCad(r.fixedChargeCad)
                    )}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-muted-foreground mt-3 text-xs">
          {report.rates
            ? `Estimated rows: delivery ${fmtNum2(report.rates.deliveryCentsPerKwh)} ¢/kWh + ${fmtCad(report.rates.deliveryFixedPerDay)}/day, regulatory ${fmtNum2(report.rates.regulatoryCentsPerKwh)} ¢/kWh (${METHOD_TEXT[report.rateMethod]}).`
            : `Estimated rows: the published ${report.rateClass} delivery rates for each date, plus line losses (Settings → Delivery rates).`}{" "}
          Billed rows: the meter's hourly prices and each bill's own delivery and regulatory rates.
        </p>
      </CardContent>
    </Card>
  );
}

function PeriodChart({ rows, by }: { rows: StatementRow[]; by: "month" | "bill" }) {
  const t = useChartTheme();
  const option = useMemo(() => {
    const b = baseOption(t);
    return {
      textStyle: b.textStyle,
      grid: { left: 64, right: 16, top: 16, bottom: 48 },
      tooltip: {
        ...b.tooltip,
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter: (ps: { dataIndex: number }[]) => {
          const r = rows[ps[0]?.dataIndex ?? 0];
          if (!r) return "";
          const lines = PERIODS.map(
            ([k, n]) =>
              `${n}: ${fmtNum2(r.byPeriod[k].kwh)} kWh · ${fmtCad(r.byPeriod[k].allInCad)}`,
          ).join("<br/>");
          return `<b>${rowLabel(r, by)}</b> (${r.costProvenance})<br/>${lines}<br/><b>Usage all-in ${fmtCad(r.usageAllInCad)}</b>`;
        },
      },
      xAxis: {
        type: "category",
        data: rows.map((r) => `${rowLabel(r, by)}${isEstimated(r) ? " *" : ""}`),
        ...b.axis,
        splitLine: { show: false },
      },
      yAxis: {
        type: "value",
        name: "$ (CAD)",
        ...b.axis,
        axisLabel: { ...b.axis.axisLabel, formatter: (v: number) => `$${v}` },
      },
      series: PERIODS.map(([k, n], i) => ({
        name: n,
        type: "bar",
        stack: "cost",
        barMaxWidth: 40,
        data: rows.map((r) => ({
          value: Math.round(r.byPeriod[k].allInCad * 100) / 100,
          itemStyle: { opacity: isEstimated(r) ? 0.45 : 1 },
        })),
        itemStyle: { color: t.series[i], borderColor: t.surface, borderWidth: 1 },
      })),
    };
  }, [rows, by, t]);
  return (
    <ChartCard
      className="mt-4"
      title="Coach-house cost by period"
      term="coachCostByPeriod"
      unit={by === "month" ? "$ all-in per month" : "$ all-in per bill period"}
      description="Lighter bars (*) = estimated, solid = billed"
      rows={rows}
      csvName={`coachpotato-coach-${by}`}
      legend={PERIODS.map(([k, n], i) => (
        <SwatchInline key={k} color={t.series[i] ?? t.text} label={n} />
      ))}
      columns={[
        { key: "period", label: by === "month" ? "Month" : "Bill period", value: (r) => r.key },
        {
          key: "kwh",
          label: "Coach kWh",
          value: (r) => r.kwh,
          format: (r) => fmtNum2(r.kwh),
          numeric: true,
        },
        ...PERIODS.flatMap(([k, n]) => [
          {
            key: `${k}kwh`,
            label: `${n} kWh`,
            value: (r: StatementRow) => r.byPeriod[k].kwh,
            format: (r: StatementRow) => fmtNum2(r.byPeriod[k].kwh),
            numeric: true,
          },
          {
            key: `${k}cad`,
            label: `${n} $`,
            value: (r: StatementRow) => r.byPeriod[k].allInCad,
            format: (r: StatementRow) => fmtCad(r.byPeriod[k].allInCad),
            numeric: true,
          },
        ]),
        {
          key: "allin",
          label: "Usage all-in $",
          value: (r) => r.usageAllInCad,
          format: (r) => fmtCad(r.usageAllInCad),
          numeric: true,
        },
        { key: "cost", label: "Cost", value: (r) => r.costProvenance },
        { key: "rates", label: "Rates", value: (r) => r.methods.join("; ") },
      ]}
    >
      <EChart option={option} height={320} label="Coach-house cost by TOU period in dollars" />
    </ChartCard>
  );
}

function MainHouse({
  report,
  monthly: months,
}: {
  report: Extract<CoachReport, { available: true }>;
  monthly: NonNullable<Extract<CoachReport, { available: true }>["mainHouse"]>["monthly"];
}) {
  const t = useChartTheme();
  const option = useMemo(() => {
    const b = baseOption(t);
    return {
      textStyle: b.textStyle,
      grid: { left: 56, right: 16, top: 16, bottom: 40 },
      tooltip: { ...b.tooltip, trigger: "axis", axisPointer: { type: "shadow" } },
      xAxis: {
        type: "category",
        data: months.map((m) => fmtMonth(m.month)),
        ...b.axis,
        splitLine: { show: false },
      },
      yAxis: { type: "value", name: "kWh", ...b.axis },
      series: [
        { name: "Coach house", key: "coachKwh" },
        { name: "Main house", key: "mainKwh" },
      ].map((s, i) => ({
        name: s.name,
        type: "bar",
        stack: "kwh",
        barMaxWidth: 40,
        data: months.map((m) => Math.round(m[s.key as "coachKwh"] * 100) / 100),
        itemStyle: { color: t.series[i], borderColor: t.surface, borderWidth: 1 },
      })),
    };
  }, [months, t]);
  return (
    <ChartCard
      className="mt-4"
      title="Main house vs coach house"
      term="mainVsCoach"
      unit="kWh per month"
      description={`${report.mainHouse?.negativeResidualHours ?? 0} h clipped to 0`}
      rows={months}
      csvName="coachpotato-main-house"
      legend={
        <>
          <SwatchInline color={t.series[0]} label="Coach house (clamp)" />
          <SwatchInline color={t.series[1]} label="Main house (meter − coach)" />
        </>
      }
      columns={[
        { key: "month", label: "Month", value: (r) => r.month },
        {
          key: "meter",
          label: "Meter kWh",
          value: (r) => r.meterKwh,
          format: (r) => fmtNum2(r.meterKwh),
          numeric: true,
        },
        {
          key: "coach",
          label: "Coach kWh",
          value: (r) => r.coachKwh,
          format: (r) => fmtNum2(r.coachKwh),
          numeric: true,
        },
        {
          key: "main",
          label: "Main kWh",
          value: (r) => r.mainKwh,
          format: (r) => fmtNum2(r.mainKwh),
          numeric: true,
        },
        {
          key: "est",
          label: "Estimated coach kWh",
          value: (r) => r.estimatedKwh,
          format: (r) => fmtNum2(r.estimatedKwh),
          numeric: true,
        },
        { key: "unknown", label: "Unknown hours", value: (r) => r.unknownHours, numeric: true },
      ]}
    >
      <EChart option={option} height={300} label="Monthly kWh, main house and coach house" />
    </ChartCard>
  );
}

const FIXED_LABELS = {
  not_included: "Not included (shown separately)",
  kwh_share: "Coach house's kWh share",
  half: "50/50",
  fixed_percent: "A fixed percentage",
  none: "None (don't show it)",
} as const;

function CoachSettings({ report }: { report: Extract<CoachReport, { available: true }> }) {
  const fixed = useSetting("coach.fixedCharge");
  const rates = useSetting("coach.rates");
  const [mode, setMode] = useState(report.fixedCharge.mode);
  const [pct, setPct] = useState(String(report.fixedCharge.percent ?? 50));
  const base = report.rates;
  const [vals, setVals] = useState({
    deliveryFixedPerDay: String(base?.deliveryFixedPerDay.toFixed(3) ?? ""),
    deliveryCentsPerKwh: String(base?.deliveryCentsPerKwh.toFixed(3) ?? ""),
    regulatoryCentsPerKwh: String(base?.regulatoryCentsPerKwh.toFixed(3) ?? ""),
  });
  useEffect(() => {
    if (!base) return;
    setVals({
      deliveryFixedPerDay: base.deliveryFixedPerDay.toFixed(3),
      deliveryCentsPerKwh: base.deliveryCentsPerKwh.toFixed(3),
      regulatoryCentsPerKwh: base.regulatoryCentsPerKwh.toFixed(3),
    });
  }, [base]);
  const dr = report.derivedRates;
  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-2">
      <SettingCard title="Fixed monthly charge" description="The $/day part of delivery">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            fixed.save({ mode, percent: mode === "fixed_percent" ? Number(pct) : null });
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="coach-fixed">Coach house pays</Label>
            <Select
              id="coach-fixed"
              value={mode}
              onChange={(e) => setMode(e.target.value as typeof mode)}
            >
              {Object.entries(FIXED_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </div>
          {mode === "fixed_percent" ? (
            <div className="space-y-1.5">
              <Label htmlFor="coach-fixed-pct">Percentage (%)</Label>
              <Input
                id="coach-fixed-pct"
                type="number"
                min={0}
                max={100}
                step="1"
                value={pct}
                onChange={(e) => setPct(e.target.value)}
              />
            </div>
          ) : null}
          <Button type="submit" size="sm" disabled={fixed.saving}>
            Save
          </Button>
        </form>
      </SettingCard>
      <SettingCard
        title="Delivery and regulatory rates"
        description={
          report.rateMethod === "settings"
            ? "Your own rates, used for every estimated hour"
            : dr
              ? `Fitted to ${dr.bills} bills · largest error ${fmtCad(dr.deliveryMaxErrorCad)} per bill. Save to fix them.`
              : `From the published ${report.rateClass} table until there are 3 bills to fit to. Enter rates here to override.`
        }
      >
        <form
          className="grid gap-3 sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            rates.save({
              deliveryFixedPerDay: Number(vals.deliveryFixedPerDay),
              deliveryCentsPerKwh: Number(vals.deliveryCentsPerKwh),
              regulatoryCentsPerKwh: Number(vals.regulatoryCentsPerKwh),
            });
          }}
        >
          {(
            [
              ["deliveryFixedPerDay", "Fixed, $/day"],
              ["deliveryCentsPerKwh", "Delivery, ¢/kWh"],
              ["regulatoryCentsPerKwh", "Regulatory, ¢/kWh"],
            ] as const
          ).map(([k, label]) => (
            <div key={k} className="space-y-1.5">
              <Label htmlFor={`coach-${k}`}>{label}</Label>
              <Input
                id={`coach-${k}`}
                type="number"
                min={0}
                step="0.001"
                value={vals[k]}
                onChange={(e) => setVals({ ...vals, [k]: e.target.value })}
              />
            </div>
          ))}
          <div className="flex gap-2 sm:col-span-3">
            <Button type="submit" size="sm" disabled={rates.saving}>
              Save rates
            </Button>
            {report.ratesSource === "settings" ? (
              <Button type="button" size="sm" variant="outline" onClick={() => rates.reset()}>
                {dr ? "Use the fit to the bills" : "Use the published table"}
              </Button>
            ) : null}
          </div>
        </form>
      </SettingCard>
    </div>
  );
}
