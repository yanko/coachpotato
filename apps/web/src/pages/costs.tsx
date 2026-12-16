import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Trophy } from "lucide-react";
import { useState } from "react";
import { ChartCard } from "@/components/charts/ChartCard";
import { PLAN_NAMES, PlanMonthsChart, TouSplitChart } from "@/components/charts/charts";
import { useChartTheme } from "@/components/charts/EChart";
import { LoadError, Loading, NoData } from "@/components/empty";
import { ExportButton } from "@/components/export-dialog";
import { InfoTip } from "@/components/info-tip";
import { PageHeader } from "@/components/layout";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Segmented } from "@/components/ui/toggle-group";
import { fmtCents, fmtMonth, fmtMonthList, fmtNum2, fmtPct } from "@/lib/format";
import type { Term } from "@/lib/glossary";
import { useLayer } from "@/lib/layer";
import { q } from "@/lib/queries";
import { cn } from "@/lib/utils";

const PLAN_TERM = {
  tou: "planTou",
  ulo: "planUlo",
  tiered: "planTiered",
} as const satisfies Record<(typeof PLANS)[number], Term>;

const PLANS = ["tou", "ulo", "tiered"] as const;

export function CostsPage() {
  const [basis, setBasis] = useState<"measured" | "cleaned">("measured");
  const [prices, setPrices] = useState<"current" | "historical">("current");
  const [picked, setSource] = useState<"clamp" | "meter" | null>(null);
  const layer = useLayer();
  const sensors = useQuery(q.sensors());
  const meter = sensors.data?.sensors.find((x) => x.kind === "meter");
  const clamp = sensors.data?.sensors.find((x) => x.kind === "ct");
  const clampName = clamp?.name ?? "Clamp";
  // A sub-unit clamp on a shared meter isn't the account: plan advice comes from the meter, so
  // the page opens on it; the clamp view stays available as information.
  const subUnitOnMeter = !!meter && clamp?.settings.role === "sub_unit";
  const source = picked ?? (subUnitOnMeter ? "meter" : "clamp");
  const r = useQuery({
    ...q.costs(layer, basis, prices, source === "meter" ? meter?.id : undefined),
    enabled: !sensors.isPending,
  });
  const t = useChartTheme();
  const controls = (
    <div className="flex flex-wrap gap-2">
      {meter ? (
        <Segmented
          label="Source"
          value={source}
          onChange={setSource}
          options={[
            { value: "clamp", label: `${clampName} (clamp)` },
            { value: "meter", label: "Account (meter)" },
          ]}
        />
      ) : null}
      <Segmented
        label="Prices"
        value={prices}
        onChange={setPrices}
        options={[
          { value: "current", label: "Current prices" },
          { value: "historical", label: "Prices at the time" },
        ]}
      />
      <Segmented
        label="Basis"
        value={basis}
        onChange={setBasis}
        options={[
          { value: "measured", label: "Measured" },
          { value: "cleaned", label: "Incl. suspect edges" },
        ]}
      />
    </div>
  );
  if (sensors.isPending || r.isPending) return <Loading />;
  if (r.error) return <LoadError error={r.error} />;
  const c = r.data.comparison;
  if (!r.data.sensor || !c)
    return (
      <>
        <PageHeader title="Costs & Plans" />
        <NoData />
      </>
    );
  const unpriced = PLANS.filter((p) => c.unpricedKwh[p] > 0);
  const incomplete = c.months.filter((m) => m.incomplete).length;

  return (
    <>
      <PageHeader
        title="Costs & Plans"
        description={`${source === "meter" ? "The whole account (utility meter)" : r.data.sensor.name} run through each Ontario RPP plan. Energy (commodity) charges only, before delivery, regulatory, rebate and HST. ${c.pricesAsOf ? `All hours priced at the prices in effect from ${c.pricesAsOf}.` : "Each hour priced at the prices in effect at the time."}`}
      >
        <div className="flex flex-wrap items-end gap-2">
          {controls}
          <ExportButton />
        </div>
      </PageHeader>

      {source === "clamp" && subUnitOnMeter ? (
        <Alert className="mb-4" data-testid="clamp-informational">
          <AlertTitle>
            Coach house only — informational; the plan applies to the whole account
          </AlertTitle>
          <AlertDescription>
            The clamp measures one part of what the meter bills. Hydro One prices the whole account
            on one plan, so pick the plan on Account (meter).
          </AlertDescription>
        </Alert>
      ) : null}

      {unpriced.length ? (
        <Alert variant="warning" className="mb-4">
          <AlertTriangle />
          <AlertTitle>Some prices are missing</AlertTitle>
          <AlertDescription>
            {unpriced
              .map((p) => `${PLAN_NAMES[p]}: ${fmtNum2(c.unpricedKwh[p])} kWh unpriced`)
              .join(" · ")}
            . Coach Potato never guesses a tariff; those hours add $0, so no plan is named cheapest.
            Add the missing prices in Settings (Phase 6), or switch to current prices.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 md:grid-cols-3">
        {PLANS.map((p, i) => (
          <Card
            key={p}
            className={cn(
              "gap-1 px-5 py-4",
              c.cheapest === p && "ring-2 ring-[var(--status-good)]",
            )}
          >
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="inline-flex items-center gap-2">
                <span
                  aria-hidden
                  className="size-3 rounded-sm"
                  style={{ background: t.series[i] }}
                />
                {PLAN_NAMES[p]}
                <InfoTip term={PLAN_TERM[p]} />
              </span>
              {c.cheapest === p ? (
                <span className="inline-flex items-center gap-1">
                  <Badge variant="good">
                    <Trophy /> Cheapest
                  </Badge>
                  <InfoTip term="cheapestPlan" />
                </span>
              ) : null}
            </div>
            <div className="text-2xl font-semibold tabular-nums" data-testid={`plan-${p}`}>
              {fmtCents(c.complete[p])}
            </div>
            <div className="text-muted-foreground text-xs">
              {c.complete.months} complete months ({fmtNum2(c.complete.kwh)} kWh) · all months{" "}
              {fmtCents(c.all[p])}
            </div>
          </Card>
        ))}
      </div>
      <p className="text-muted-foreground mt-2 text-xs">
        Complete months: {fmtMonthList(c.months.filter((m) => !m.incomplete).map((m) => m.month))}.
        "All months" = every imported month,{" "}
        {c.months.length
          ? `${fmtMonth(c.months[0]?.month ?? "")} – ${fmtMonth(c.months.at(-1)?.month ?? "")}`
          : "—"}
        . The winner is decided on months with ≥ {fmtPct(c.threshold)} coverage only. {incomplete}{" "}
        month{incomplete === 1 ? " is" : "s are"} incomplete and marked *. Tiered thresholds are
        scaled by each month's coverage (unscaled total: {fmtCents(c.tieredUnscaled)}).
      </p>

      <ChartCard
        className="mt-4"
        title="Monthly cost by plan"
        term="monthlyCostByPlan"
        unit="$ CAD"
        description="Faded bars and * = month under 90 % coverage: real cost was higher."
        rows={c.months}
        csvName="coachpotato-plan-comparison"
        columns={[
          {
            key: "month",
            label: "Month",
            value: (m) => m.month,
            format: (m) => (
              <>
                {fmtMonth(m.month)}{" "}
                {m.incomplete ? <Badge variant="warning">Incomplete</Badge> : null}
              </>
            ),
          },
          {
            key: "kwh",
            label: "kWh",
            value: (m) => m.kwh,
            format: (m) => fmtNum2(m.kwh),
            numeric: true,
          },
          {
            key: "coverage",
            label: "Coverage",
            value: (m) => m.coverage,
            format: (m) => fmtPct(m.coverage),
            numeric: true,
          },
          {
            key: "tou",
            label: "TOU $",
            value: (m) => m.tou / 100,
            format: (m) => fmtCents(m.tou),
            numeric: true,
          },
          {
            key: "ulo",
            label: "ULO $",
            value: (m) => m.ulo / 100,
            format: (m) => fmtCents(m.ulo),
            numeric: true,
          },
          {
            key: "tiered",
            label: "Tiered $",
            value: (m) => m.tiered / 100,
            format: (m) => fmtCents(m.tiered),
            numeric: true,
          },
          {
            key: "cheapest",
            label: "Cheapest",
            value: (m) => m.cheapest ?? "",
            format: (m) => (m.cheapest ? PLAN_NAMES[m.cheapest] : "—"),
          },
        ]}
      >
        <PlanMonthsChart c={c} />
      </ChartCard>

      <ChartCard
        className="mt-4"
        title="Time-of-use split"
        term="touSplit"
        unit="kWh per month"
        description={`Off-peak ${fmtPct(c.touSplit.off)} · mid-peak ${fmtPct(c.touSplit.mid)} · on-peak ${fmtPct(c.touSplit.on)} of measured use.`}
        rows={c.months}
        csvName="coachpotato-tou-split"
        columns={[
          { key: "month", label: "Month", value: (m) => m.month, format: (m) => fmtMonth(m.month) },
          {
            key: "off",
            label: "Off-peak kWh",
            value: (m) => m.touKwh.off,
            format: (m) => fmtNum2(m.touKwh.off),
            numeric: true,
          },
          {
            key: "mid",
            label: "Mid-peak kWh",
            value: (m) => m.touKwh.mid,
            format: (m) => fmtNum2(m.touKwh.mid),
            numeric: true,
          },
          {
            key: "on",
            label: "On-peak kWh",
            value: (m) => m.touKwh.on,
            format: (m) => fmtNum2(m.touKwh.on),
            numeric: true,
          },
        ]}
      >
        <TouSplitChart c={c} />
      </ChartCard>
    </>
  );
}
