/**
 * Coach house on a shared meter (SPEC §4.5): the clamp's sub-unit priced at the utility's own
 * hourly price plus volumetric delivery and regulatory, minus OER, plus HST, per calendar month
 * or per bill period; and the main house = meter − coach house.
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { ChartCard } from "@/components/charts/ChartCard";
import { SwatchInline } from "@/components/charts/charts";
import { baseOption, EChart, useChartTheme } from "@/components/charts/EChart";
import { LoadError, Loading } from "@/components/empty";
import { InfoTip } from "@/components/info-tip";
import { Kpi } from "@/components/kpi";
import { PageHeader } from "@/components/layout";
import { SettingCard } from "@/components/settings/common";
import { Badge } from "@/components/ui/badge";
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

export function CoachPage() {
  const [by, setBy] = useState<"month" | "bill">("month");
  const r = useQuery(q.coach(by));
  const estimation = useSetting("coach.gapEstimation");
  const canEdit = useCan("editor");
  if (r.isPending) return <Loading />;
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
            {d.reason} The coach-house statement needs the clamp (a sub-unit) and the utility meter
            it shares with the main house.
          </CardContent>
        </Card>
      </>
    );
  const st = d.statement;
  const t = st?.total;
  return (
    <>
      <PageHeader
        title="Coach house"
        description={`${d.clamp.name} measures the coach house; ${d.meter.name} measures the main house plus the coach house. Energy at the utility's own hourly price, plus volumetric delivery and regulatory, minus the Ontario Electricity Rebate, plus HST.`}
      >
        <div className="flex flex-wrap items-end gap-2">
          <Segmented
            label="Group by"
            value={by}
            onChange={setBy}
            options={[
              { value: "month", label: "Calendar month" },
              { value: "bill", label: "Bill period" },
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

      {t ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="coach-kpis">
          <Kpi
            label="Coach house, usage all-in"
            term="coachUsageAllIn"
            value={fmtCad(t.usageAllInCad)}
            sub={`${fmtDate(t.from)} – ${fmtDate(t.to)} · fixed charge ${d.fixedCharge.mode === "not_included" ? "shown separately" : d.fixedCharge.mode === "none" ? "not shown" : "included below"}`}
            flag={
              t.estimated
                ? {
                    text: "Estimated",
                    why: "The clamp measured fewer than 90 % of the meter's hours.",
                  }
                : undefined
            }
          />
          <Kpi
            label="Coach-house use"
            term="coachUse"
            value={`${fmtNum2(t.coachKwh)} kWh`}
            sub={
              t.estimatedKwh
                ? `${fmtNum2(t.estimatedKwh)} kWh estimated for clamp gaps`
                : `${fmtPct(t.coverage)} of hours measured`
            }
          />
          <Kpi
            label="Share of the meter's kWh"
            term="meterKwhShare"
            value={fmtPct(t.kwhShare)}
            sub={`of ${fmtNum2(t.knownMeterKwh)} kWh the meter read in the same hours`}
          />
          <Kpi
            label="Share of the energy cost"
            term="energyCostShare"
            value={fmtPct(t.energyCostShare)}
            sub={`All-in ${cents(t.usageAllInCad, t.coachKwh)}/kWh on average`}
          />
        </div>
      ) : null}

      {st ? <Statement rows={st.rows} total={st.total} by={by} report={d} /> : null}
      {st ? <PeriodChart rows={st.rows} by={by} /> : null}
      <MainHouse report={d} />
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
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>Statement</CardTitle>
        <CardDescription>
          {by === "month" ? "Per calendar month" : "Per Hydro One bill period"}; rows marked
          estimated had clamp readings for fewer than 90 % of the meter's hours.
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table
          className="w-full min-w-[72rem] text-sm whitespace-nowrap tabular-nums [&_td]:px-2 [&_td:first-child]:pl-0 [&_td:last-child]:pr-0 [&_th]:px-2 [&_th:first-child]:pl-0 [&_th:last-child]:pr-0"
          aria-label="Coach-house statement"
        >
          <thead>
            <tr className="text-muted-foreground text-left text-xs">
              <th className="py-2 font-normal">{by === "month" ? "Month" : "Bill period"}</th>
              <th className="py-2 text-right font-normal">kWh</th>
              {PERIODS.map(([k, n]) => (
                <th key={k} className="py-2 text-right font-normal">
                  {n} kWh · $ · %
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
                className={r.key === "total" ? "border-t-2 font-semibold" : "border-t"}
              >
                <td className="py-1.5">
                  {rowLabel(r, by)}{" "}
                  {r.estimated ? (
                    <Badge
                      variant="outline"
                      title={`Clamp measured ${fmtPct(r.coverage)} of the hours`}
                    >
                      estimated
                    </Badge>
                  ) : null}
                </td>
                <td className="py-1.5 text-right">{fmtNum2(r.coachKwh)}</td>
                {PERIODS.map(([k]) => (
                  <td key={k} className="py-1.5 text-right">
                    {fmtNum2(r.byPeriod[k].kwh)} · {fmtCad(r.byPeriod[k].allInCad)} ·{" "}
                    {r.coachKwh ? fmtPct(r.byPeriod[k].kwh / r.coachKwh) : "—"}
                  </td>
                ))}
                <td className="py-1.5 text-right">{fmtCad(r.energyCad)}</td>
                <td className="py-1.5 text-right">{fmtCad(r.deliveryCad + r.regulatoryCad)}</td>
                <td className="py-1.5 text-right">{fmtCad(r.oerCad)}</td>
                <td className="py-1.5 text-right">{fmtCad(r.hstCad)}</td>
                <td className="py-1.5 text-right">{fmtCad(r.usageAllInCad)}</td>
                {showFixed ? (
                  <td className="py-1.5 text-right">
                    {r.fixedChargeCad === null
                      ? `${fmtCad(r.fixedChargeAccountCad)} (not split)`
                      : fmtCad(r.fixedChargeCad)}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-muted-foreground mt-3 text-xs">
          Per-period $ are all-in (energy + delivery + regulatory − OER + HST). Rates:{" "}
          {report.rates
            ? `delivery ${fmtNum2(report.rates.deliveryCentsPerKwh)} ¢/kWh + ${fmtCad(report.rates.deliveryFixedPerDay)}/day fixed, regulatory ${fmtNum2(report.rates.regulatoryCentsPerKwh)} ¢/kWh (${report.ratesSource === "settings" ? "from Settings" : "derived from the bills"})`
            : "none yet"}
          . OER and HST follow the effective-dated percentages in Settings → Tariffs.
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
          return `<b>${rowLabel(r, by)}</b>${r.estimated ? " (estimated)" : ""}<br/>${lines}<br/><b>Usage all-in ${fmtCad(r.usageAllInCad)}</b>`;
        },
      },
      xAxis: {
        type: "category",
        data: rows.map((r) => `${rowLabel(r, by)}${r.estimated ? " *" : ""}`),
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
          itemStyle: { opacity: r.estimated ? 0.45 : 1 },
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
      description="Lighter bars (*) are estimated: the clamp measured fewer than 90 % of the hours."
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
          value: (r) => r.coachKwh,
          format: (r) => fmtNum2(r.coachKwh),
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
        { key: "estimated", label: "Estimated", value: (r) => (r.estimated ? "yes" : "no") },
      ]}
    >
      <EChart option={option} height={320} label="Coach-house cost by TOU period in dollars" />
    </ChartCard>
  );
}

function MainHouse({ report }: { report: Extract<CoachReport, { available: true }> }) {
  const t = useChartTheme();
  const months = report.mainHouse.monthly;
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
      description={`Main house = meter − coach house, hour by hour. ${report.mainHouse.negativeResidualHours} hour(s) where the clamp read more than the meter (clamp error) were clipped to 0 and flagged. Hours the coach house is unknown are left out.`}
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
      <SettingCard
        title="Fixed monthly charge"
        description="The account's fixed delivery charge (the $/day part of delivery). By default it isn't split: it's shown separately."
      >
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
          dr
            ? `Derived from ${dr.bills} bills by least squares: delivery ≈ ${fmtCad(dr.deliveryFixedPerDay)}/day + ${fmtNum2(dr.deliveryCentsPerKwh)} ¢/kWh (largest error ${fmtCad(dr.deliveryMaxErrorCad)} per bill), regulatory ≈ ${fmtNum2(dr.regulatoryCentsPerKwh)} ¢/kWh. Edit to override.`
            : "Import the Green Button export (with its bill summaries) to derive these, or enter them."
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
                Re-derive from the bills
              </Button>
            ) : null}
          </div>
        </form>
      </SettingCard>
    </div>
  );
}
