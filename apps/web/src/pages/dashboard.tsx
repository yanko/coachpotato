import { meterDataStale, recentChange } from "@coachpotato/core/compare";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRight, CalendarClock, Clock, X } from "lucide-react";
import { useMemo, useState } from "react";
import { ActualBills } from "@/components/bills";
import { ChartCard } from "@/components/charts/ChartCard";
import { DailyChart, PLAN_NAMES, SwatchHatch, SwatchInline } from "@/components/charts/charts";
import { useChartTheme } from "@/components/charts/EChart";
import { ChartSkeleton, LoadError, NoData } from "@/components/empty";
import { HealthSummary } from "@/components/health-summary";
import { HydroOneDownloadButton } from "@/components/hydro-one-download";
import { InfoTip } from "@/components/info-tip";
import { DeltaBadge, Kpi, KpiSkeleton } from "@/components/kpi";
import { PageHeader } from "@/components/layout";
import { ProvenanceBadge } from "@/components/provenance";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
  fmtTorontoDate,
  fmtW,
  fmtWhen,
} from "@/lib/format";
import { useLayer } from "@/lib/layer";
import { q } from "@/lib/queries";

export function DashboardPage() {
  const layer = useLayer();
  const o = useQuery(q.overview(layer));
  const d = useQuery(q.daily(layer));
  const bills = useQuery(q.bills());
  const t = useChartTheme();
  const recent = useMemo(() => (d.data?.days ? recentChange(d.data.days) : null), [d.data]);
  if (o.isPending) return <DashboardSkeleton />;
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
  const account = o.data.accountCosts;
  const lowCoverage = (l12?.coverage ?? 0) < 0.9;
  const days = d.data?.days ?? [];
  const cheapest = costs?.cheapest;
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
      <StaleMeterBanner lastHourUtc={o.data.dataThrough?.meter?.startUtc} />
      <ClockProposal />
      <DataThrough through={o.data.dataThrough} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi
          label="Measured, last 12 months"
          term="measuredLast12"
          value={fmtKwh(l12?.measuredKwh)}
          sub={`${fmtPct(l12?.coverage)} of hours measured`}
          flag={
            lowCoverage ? { text: "Incomplete", why: "Under 90 % of hours measured." } : undefined
          }
        />
        <Kpi
          label="Average per measured day"
          term="avgPerMeasuredDay"
          value={fmtKwh(l12?.avgDailyKwh)}
          sub="Last 12 months"
          footer={
            recent?.current.avgDailyKwh != null ? (
              <span className="flex flex-wrap items-center gap-1.5" data-testid="kpi-recent">
                Last 30 days {fmtNum2(recent.current.avgDailyKwh)}
                {recent.change != null ? (
                  <>
                    {" · "}
                    <DeltaBadge change={recent.change} /> vs prior 30
                  </>
                ) : null}
                <InfoTip term="recentChange" />
              </span>
            ) : undefined
          }
        />
        <Kpi
          label="Always-on load"
          term="alwaysOnLoad"
          value={fmtW(ov.baseloadW)}
          sub="Last 30 days"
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
          <CardHeader className="items-center">
            <CardTitle className="text-base">Data health</CardTitle>
            <CardAction>
              <Button variant="ghost" size="sm" asChild>
                <Link to="/health">
                  Details <ArrowRight />
                </Link>
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent>
            <HealthSummary overview={ov} groups={o.data.issueGroups ?? []} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="items-center">
            <CardTitle className="flex items-center gap-1 text-base">
              Cheapest plan <InfoTip term="cheapestPlan" />
            </CardTitle>
            <CardAction>
              <Button variant="ghost" size="sm" asChild>
                <Link to="/costs">
                  Compare <ArrowRight />
                </Link>
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent className="space-y-3">
            {costs && cheapest ? (
              <>
                <p className="flex flex-wrap items-center gap-2 text-2xl font-semibold">
                  {PLAN_NAMES[cheapest]}
                  <ProvenanceBadge
                    kind="estimated"
                    why="Clamp kWh × the published prices of each plan"
                  />
                </p>
                <p className="text-muted-foreground text-sm">
                  {costs.complete.months} complete months · {fmtNum2(costs.complete.kwh)} kWh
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
                  {fmtMonthList(completeMonths)} · energy only · prices{" "}
                  {costs.pricesAsOf ?? "of the time"}
                </p>
                {account?.cheapest ? (
                  <p className="border-t pt-2 text-sm" data-testid="dashboard-plan-account">
                    <span className="inline-flex items-center gap-1 font-medium">
                      Whole account <InfoTip term="accountPlans" />
                    </span>
                    : {PLAN_NAMES[account.cheapest]} ·{" "}
                    <span className="tabular-nums">
                      {fmtCents(account.complete[account.cheapest])}
                    </span>{" "}
                    <span className="text-muted-foreground">
                      over {account.complete.months} complete months
                    </span>
                  </p>
                ) : null}
              </>
            ) : (
              <p className="text-muted-foreground text-sm">No plan picked yet.</p>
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
        rows={days}
        csvName="coachpotato-daily"
        loading={!d.data}
        empty={!!d.data && days.length === 0}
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
        <DailyChart days={days} />
      </ChartCard>
    </>
  );
}

const STALE_KEY = "coachpotato-stale-meter-dismissed";

/**
 * A reminder when the Hydro One meter data is over 35 days old. Dismissing it hides it for this
 * data date only: it comes back when a newer file still leaves the data stale.
 */
function StaleMeterBanner({ lastHourUtc }: { lastHourUtc: string | undefined }) {
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(STALE_KEY));
  if (!lastHourUtc || dismissed === lastHourUtc || !meterDataStale(lastHourUtc, Date.now()))
    return null;
  const dismiss = () => {
    localStorage.setItem(STALE_KEY, lastHourUtc);
    setDismissed(lastHourUtc);
  };
  return (
    <Alert variant="warning" className="mb-4 pr-12" data-testid="stale-meter-banner">
      <CalendarClock />
      <AlertDescription className="text-foreground">
        <p>
          Hydro One meter data ends {fmtTorontoDate(lastHourUtc)} — download a new Green Button file
          (up to 24 months) and drop it into the inbox.{" "}
          <Link to="/guide" className="underline underline-offset-4">
            How to download
          </Link>
        </p>
        <div className="mt-2">
          <HydroOneDownloadButton />
        </div>
      </AlertDescription>
      <Button
        variant="ghost"
        size="icon"
        className="absolute top-2 right-2 size-8"
        aria-label="Dismiss until new meter data"
        onClick={dismiss}
      >
        <X />
      </Button>
    </Alert>
  );
}

/**
 * EFC-8: the clock never changes by itself. When the meter suggests another clock, say so here
 * and link to the evidence on Data Health, where applying it is one audited click.
 */
function ClockProposal() {
  const m = useQuery(q.meterCheck());
  const s = m.data?.suggestion;
  if (!s) return null;
  return (
    <Alert className="mb-4" data-testid="clock-proposal">
      <Clock />
      <AlertDescription className="text-foreground flex flex-wrap items-center gap-x-2">
        <span>
          The clamp's clock looks like <b>{s.label}</b> against the meter (r {s.r?.toFixed(3)}).
          Nothing changes until you apply it.
        </span>
        <Link to="/health" className="underline underline-offset-4">
          Review the clock check
        </Link>
      </AlertDescription>
    </Alert>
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
      className="text-muted-foreground -mt-2 mb-5 flex flex-wrap items-center gap-2 text-xs"
    >
      <span className="text-foreground flex items-center gap-1 text-sm font-medium">
        Data through <InfoTip term="dataThrough" />
      </span>
      {items.map(([id, label, value]) => (
        <span
          key={id}
          data-testid={`data-through-${id}`}
          className="bg-card rounded-full border px-2.5 py-1"
        >
          {label}: <span className="text-foreground tabular-nums">{value}</span>
        </span>
      ))}
    </section>
  );
}

/** The page's shape while the overview loads, so nothing jumps when it arrives. */
function DashboardSkeleton() {
  return (
    <div role="status" aria-label="Loading the dashboard">
      <PageHeader title="Dashboard" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiSkeleton />
        <KpiSkeleton />
        <KpiSkeleton />
        <KpiSkeleton />
      </div>
      <Card className="mt-4 px-5">
        <ChartSkeleton height={280} />
      </Card>
    </div>
  );
}
