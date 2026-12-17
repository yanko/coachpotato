import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Trophy } from "lucide-react";
import { useState } from "react";
import { ChartCard } from "@/components/charts/ChartCard";
import {
  PLAN_NAMES,
  PlanMonthsChart,
  SwatchInline,
  TouSplitChart,
} from "@/components/charts/charts";
import { useChartTheme } from "@/components/charts/EChart";
import { LoadError, NoData, PageSkeleton } from "@/components/empty";
import { ExportButton } from "@/components/export-dialog";
import { InfoTip } from "@/components/info-tip";
import { PageHeader } from "@/components/layout";
import { ProvenanceBadge } from "@/components/provenance";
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
  // EFC-10: the price plan applies to the whole account, so with meter data the page leads with
  // the meter; the clamp-only comparison is the fallback (and stays one click away).
  const subUnit = clamp?.settings.role === "sub_unit";
  const subUnitOnMeter = !!meter && subUnit;
  const source = picked ?? (subUnitOnMeter ? "meter" : "clamp");
  const r = useQuery({
    ...q.costs(layer, basis, prices, source === "meter" ? meter?.id : undefined),
    enabled: !sensors.isPending,
  });
  const t = useChartTheme();
  const controls = (
    <div className="flex flex-wrap items-end gap-2">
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
      {source === "clamp" && subUnit ? (
        <ProvenanceBadge
          kind="estimated"
          className="mb-2"
          why="Coach-house kWh only; the plan applies to the whole account"
        />
      ) : null}
    </div>
  );
  if (sensors.isPending || r.isPending) return <PageSkeleton title="Costs & Plans" kpis={3} />;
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
        description={`${source === "meter" ? "The whole account (utility meter)" : r.data.sensor.name} · energy charges only · ${c.pricesAsOf ? `prices from ${c.pricesAsOf}` : "prices at the time"}`}
      >
        <ExportButton />
      </PageHeader>
      <div className="mb-4">{controls}</div>

      {source === "clamp" && subUnit ? (
        <Alert className="mb-4" data-testid="clamp-informational">
          <AlertTitle>
            coach house only — estimate; the plan applies to the whole account
          </AlertTitle>
          {meter ? null : (
            <AlertDescription>
              Import the Hydro One Green Button file to compare plans on the whole account.
            </AlertDescription>
          )}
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
            . Add them in Settings.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 md:grid-cols-3">
        {PLANS.map((p, i) => (
          <Card
            key={p}
            className={cn(
              "from-primary/[0.03] to-card dark:to-card gap-2 bg-gradient-to-t px-5 py-4 dark:from-white/[0.02]",
              c.cheapest === p && "ring-2 ring-[var(--status-good)]",
            )}
          >
            <div className="text-muted-foreground flex items-center justify-between gap-2 text-sm">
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
            <div
              className="text-3xl font-semibold tracking-tight tabular-nums"
              data-testid={`plan-${p}`}
            >
              {fmtCents(c.complete[p])}
            </div>
            <div className="text-muted-foreground text-xs">
              {c.complete.months} complete months · all months {fmtCents(c.all[p])}
            </div>
          </Card>
        ))}
      </div>
      <p className="text-muted-foreground mt-2 text-xs">
        Complete: {fmtMonthList(c.months.filter((m) => !m.incomplete).map((m) => m.month))} · all
        months:{" "}
        {c.months.length
          ? `${fmtMonth(c.months[0]?.month ?? "")} – ${fmtMonth(c.months.at(-1)?.month ?? "")}`
          : "—"}{" "}
        · {incomplete} incomplete (*, under {fmtPct(c.threshold)})
      </p>

      <ChartCard
        className="mt-4"
        title="Monthly cost by plan"
        term="monthlyCostByPlan"
        unit="$ CAD"
        rows={c.months}
        csvName="coachpotato-plan-comparison"
        legend={PLANS.map((p, i) => (
          <SwatchInline key={p} color={t.series[i] ?? t.text} label={PLAN_NAMES[p]} />
        ))}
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
        description={`Off ${fmtPct(c.touSplit.off)} · mid ${fmtPct(c.touSplit.mid)} · on ${fmtPct(c.touSplit.on)}`}
        rows={c.months}
        csvName="coachpotato-tou-split"
        legend={(["Off-peak", "Mid-peak", "On-peak"] as const).map((n, i) => (
          <SwatchInline key={n} color={t.series[i] ?? t.text} label={n} />
        ))}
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
