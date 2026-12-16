import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { ActualBills } from "@/components/bills";
import { ChartCard } from "@/components/charts/ChartCard";
import { DailyChart, PLAN_NAMES, SwatchHatch, SwatchInline } from "@/components/charts/charts";
import { useChartTheme } from "@/components/charts/EChart";
import { LoadError, Loading, NoData } from "@/components/empty";
import { HealthSummary } from "@/components/health-summary";
import { InfoTip } from "@/components/info-tip";
import { Kpi } from "@/components/kpi";
import { PageHeader } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { OverviewResponse } from "@/lib/api";
import {
  fmtCents,
  fmtDate,
  fmtHour,
  fmtKwh,
  fmtMonthList,
  fmtNum2,
  fmtPct,
  fmtToronto,
  fmtW,
  fmtWhen,
  fmtWindow,
} from "@/lib/format";
import { useLayer } from "@/lib/layer";
import { q } from "@/lib/queries";

export function DashboardPage() {
  const layer = useLayer();
  const o = useQuery(q.overview(layer));
  const d = useQuery(q.daily(layer));
  const bills = useQuery(q.bills());
  const t = useChartTheme();
  if (o.isPending) return <Loading />;
  if (o.error) return <LoadError error={o.error} />;
  if (!o.data.sensor || !o.data.overview?.range)
    return (
      <>
        <PageHeader title="Dashboard" />
        <NoData />
      </>
    );

  const ov = o.data.overview;
  const l12 = ov.last12;
  const costs = o.data.costs;
  const lowCoverage = (l12?.coverage ?? 0) < 0.9;
  const days = d.data?.days ?? [];
  const cheapest = costs?.cheapest;
  const l12Window = l12 ? fmtWindow(l12.from, l12.to) : "";
  // Plans are compared on complete months only, as on Costs & Plans. No scaling to a year:
  // the complete months are mostly winter, so ×12/n would mislead (and could reorder plans).
  const completeMonths = costs?.months.filter((m) => !m.incomplete).map((m) => m.month) ?? [];

  return (
    <>
      <PageHeader
        title="Dashboard"
        description={
          <>
            {o.data.sensor.name} · data {fmtDate(ov.range?.first.slice(0, 10) ?? "")} →{" "}
            {fmtHour(ov.range?.last ?? "")} (device clock)
          </>
        }
      />
      <DataThrough through={o.data.dataThrough} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi
          label="Measured, last 12 months"
          term="measuredLast12"
          value={fmtKwh(l12?.measuredKwh)}
          sub={`${fmtPct(l12?.coverage)} of hours measured · ${l12Window}`}
          flag={
            lowCoverage
              ? {
                  text: "Incomplete",
                  why: "Fewer than 90 % of the hours in the last 12 months were measured (gaps and dropouts). The real total is higher.",
                }
              : undefined
          }
        />
        <Kpi
          label="Average per measured day"
          term="avgPerMeasuredDay"
          value={fmtKwh(l12?.avgDailyKwh)}
          sub={`Measured kWh ÷ measured hours × 24 · last 12 months, ${l12Window}`}
        />
        <Kpi
          label="Always-on load"
          term="alwaysOnLoad"
          value={fmtW(ov.baseloadW)}
          sub={`p05 of 00:00–05:00 hours · last 30 days, ${ov.baseloadWindow ? fmtWindow(ov.baseloadWindow.from, ov.baseloadWindow.to) : "—"}`}
        />
        <Kpi
          label="Peak hour, last 12 months"
          term="peakHour"
          value={fmtKwh(ov.peakHour?.kwh)}
          sub={ov.peakHour ? fmtHour(ov.peakHour.t) : "—"}
        />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Data health</CardTitle>
            <Button variant="ghost" size="sm" asChild>
              <Link to="/health">
                Details <ArrowRight />
              </Link>
            </Button>
          </CardHeader>
          <CardContent>
            <HealthSummary overview={ov} groups={o.data.issueGroups ?? []} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Cheapest plan</CardTitle>
            <Button variant="ghost" size="sm" asChild>
              <Link to="/costs">
                Compare <ArrowRight />
              </Link>
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            {costs && cheapest ? (
              <>
                <p className="text-2xl font-semibold">{PLAN_NAMES[cheapest]}</p>
                {costs.source === "account" ? (
                  <p className="text-sm font-medium" data-testid="dashboard-plan-scope">
                    for the whole Hydro One account
                  </p>
                ) : null}
                <p className="text-muted-foreground text-sm">
                  Energy cost over the {costs.complete.months} complete months (
                  {fmtNum2(costs.complete.kwh)} kWh):
                </p>
                <ul className="space-y-1 text-sm" data-testid="dashboard-plan-totals">
                  {(["tou", "ulo", "tiered"] as const).map((p) => (
                    <li key={p} className="flex justify-between gap-2">
                      <span>{PLAN_NAMES[p]}</span>
                      <span className="tabular-nums">{fmtCents(costs.complete[p])}</span>
                    </li>
                  ))}
                </ul>
                <p className="text-muted-foreground text-xs">
                  Complete months (≥ 90 % of hours measured): {fmtMonthList(completeMonths)}. Energy
                  charges only, at prices from {costs.pricesAsOf ?? "the time"}. Not a yearly
                  figure: these months are mostly winter.
                </p>
              </>
            ) : (
              <p className="text-muted-foreground text-sm">
                Not enough complete months, or some prices are missing, to pick a plan.
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      {bills.data?.bills.length ? <ActualBills bills={bills.data.bills} /> : null}

      <ChartCard
        className="mt-4"
        title="Daily use"
        term="dailyUse"
        unit="kWh per day"
        description={`Measured hours only. Whole series, ${fmtWindow(ov.range?.first ?? "", ov.range?.last ?? "")}.`}
        rows={days}
        csvName="coachpotato-daily"
        columns={[
          { key: "date", label: "Date", value: (r) => r.date },
          {
            key: "kwh",
            label: "Measured kWh",
            value: (r) => r.kwh,
            format: (r) => fmtNum2(r.kwh),
            numeric: true,
          },
          { key: "hours", label: "Measured hours", value: (r) => r.includedHours, numeric: true },
          {
            key: "avg7",
            label: "7-day mean kWh",
            value: (r) => r.avg7,
            format: (r) => fmtNum2(r.avg7),
            numeric: true,
          },
        ]}
        legend={
          <>
            <SwatchInline color={t.series[0]} label="Measured kWh (lighter = partial day)" />
            <SwatchInline color={t.series[1]} label="7-day mean" line />
            <SwatchHatch kind="gap" label="No measured hours" />
          </>
        }
      >
        {d.data ? <DailyChart days={days} /> : <Loading />}
      </ChartCard>
    </>
  );
}

/** ING-10: how fresh each source is, so a new import's effect is visible at a glance. */
function DataThrough({ through }: { through: OverviewResponse["dataThrough"] }) {
  if (!through) return null;
  const items: [string, string, string][] = [];
  if (through.clamp)
    items.push(["clamp", through.clamp.sensor, `${fmtHour(through.clamp.key)} (device clock)`]);
  if (through.meter?.startUtc)
    items.push(["meter", through.meter.sensor, fmtToronto(through.meter.startUtc)]);
  if (through.lastImport)
    items.push([
      "import",
      "Last import",
      `${fmtWhen(through.lastImport.at)} (${through.lastImport.filename})`,
    ]);
  if (!items.length) return null;
  return (
    <section
      aria-label="Data through"
      className="text-muted-foreground -mt-2 mb-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm"
    >
      <span className="text-foreground flex items-center gap-1 font-medium">
        Data through <InfoTip term="dataThrough" />
      </span>
      {items.map(([id, label, value]) => (
        <span key={id} data-testid={`data-through-${id}`}>
          {label}: <span className="text-foreground tabular-nums">{value}</span>
        </span>
      ))}
    </section>
  );
}
