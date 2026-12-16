import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ChartCard } from "@/components/charts/ChartCard";
import { CalendarHeatmap, SwatchHatch } from "@/components/charts/charts";
import { DataTable } from "@/components/data-table";
import { LoadError, Loading, NoData } from "@/components/empty";
import { HealthSummary, ISSUE_INFO } from "@/components/health-summary";
import { InfoTip } from "@/components/info-tip";
import { PageHeader } from "@/components/layout";
import { MeterCheckCard } from "@/components/meter-check";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Segmented } from "@/components/ui/toggle-group";
import type { QualityIssueRow } from "@/lib/api";
import { fmtInt, fmtKwh, fmtNum2, fmtPct, fmtWindow } from "@/lib/format";
import { q } from "@/lib/queries";

function action(i: QualityIssueRow): string {
  if (i.kind === "suspect_edge")
    return i.excluded
      ? "Excluded from measured totals. Check it if you think it's real."
      : "Counted. Check it if it looks too low.";
  return ISSUE_INFO[i.kind]?.action ?? "";
}

export function HealthPage() {
  const s = useQuery(q.quality());
  const [kind, setKind] = useState<string>("all");
  const issues = s.data?.issues ?? [];
  const shown = useMemo(
    () => (kind === "all" ? issues : issues.filter((i) => i.kind === kind)),
    [issues, kind],
  );
  if (s.isPending) return <Loading />;
  if (s.error) return <LoadError error={s.error} />;
  if (!s.data.sensor || !s.data.overview?.totals)
    return (
      <>
        <PageHeader title="Data Health" />
        <NoData />
      </>
    );
  const t = s.data.overview.totals;
  const kinds = s.data.groups?.map((g) => g.kind) ?? [];

  return (
    <>
      <PageHeader
        title="Data Health"
        description="Every gap, dropout, duplicate and suspicious hour the import found, and what is counted in the totals."
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Summary</CardTitle>
          </CardHeader>
          <CardContent>
            <HealthSummary overview={s.data.overview} groups={s.data.groups ?? []} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex-col">
            <CardTitle>Totals, whole series</CardTitle>
            <p className="text-muted-foreground text-xs" data-testid="totals-window">
              {s.data.overview.range
                ? fmtWindow(s.data.overview.range.first, s.data.overview.range.last)
                : ""}
              , all imported hours (the dashboard uses the last 12 months)
            </p>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground flex items-center gap-1">
                Coverage, whole series <InfoTip term="coverage" />
              </dt>
              <dd className="text-right font-semibold tabular-nums" data-testid="coverage-total">
                {fmtPct(t.coverage)}
              </dd>
              <dt className="text-muted-foreground flex items-center gap-1">
                Measured hours <InfoTip term="measuredHours" />
              </dt>
              <dd className="text-right tabular-nums">
                {fmtInt(t.includedHours)} of {fmtInt(t.expectedHours)}
              </dd>
              <dt className="text-muted-foreground flex items-center gap-1">
                Measured (default) <InfoTip term="measuredTotal" />
              </dt>
              <dd className="text-right tabular-nums">{fmtKwh(t.measuredKwh)}</dd>
              <dt className="text-muted-foreground flex items-center gap-1">
                Cleaned (incl. suspect edges) <InfoTip term="cleanedTotal" />
              </dt>
              <dd className="text-right tabular-nums">{fmtKwh(t.cleanedKwh)}</dd>
            </dl>
          </CardContent>
        </Card>
      </div>
      {s.data.sensor ? <MeterCheckCard sensorId={s.data.sensor.id} /> : null}

      <ChartCard
        className="mt-4"
        title="Coverage calendar"
        term="coverageCalendar"
        unit="% of hours measured"
        description="One cell per day; the stronger the colour, the more of the day was measured."
        rows={s.data.days ?? []}
        csvName="coachpotato-coverage"
        columns={[
          { key: "date", label: "Date", value: (r) => r.date },
          {
            key: "coverage",
            label: "Coverage",
            value: (r) => r.coverage,
            format: (r) => fmtPct(r.coverage),
            numeric: true,
          },
          {
            key: "kwh",
            label: "Measured kWh",
            value: (r) => r.kwh,
            format: (r) => fmtNum2(r.kwh),
            numeric: true,
          },
          { key: "gap", label: "Gap hours", value: (r) => r.gapHours, numeric: true },
          { key: "dropout", label: "Dropout hours", value: (r) => r.dropoutHours, numeric: true },
          {
            key: "excluded",
            label: "Excluded hours",
            value: (r) => r.excludedHours,
            numeric: true,
          },
        ]}
        legend={
          <>
            <SwatchHatch kind="gap" label="No data (gap)" />
            <SwatchHatch kind="dropout" label="Dropout (12 h or more that day)" />
          </>
        }
      >
        <CalendarHeatmap days={s.data.days ?? []} metric="coverage" />
      </ChartCard>

      <section className="mt-6 space-y-3" aria-labelledby="issues-h">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="issues-h" className="text-lg font-semibold">
            All findings ({fmtInt(shown.length)})
          </h2>
          <Segmented
            label="Filter issues by kind"
            value={kind}
            onChange={setKind}
            options={[
              { value: "all", label: "All" },
              ...kinds.map((k) => ({ value: k, label: ISSUE_INFO[k]?.label ?? k })),
            ]}
          />
        </div>
        <DataTable
          label="Data quality issues"
          rows={shown}
          initialSort={[{ id: "start", desc: false }]}
          cols={[
            {
              id: "kind",
              header: "Kind",
              value: (r) => r.kind,
              cell: (r) => ISSUE_INFO[r.kind]?.label ?? r.kind,
            },
            { id: "start", header: "Start", value: (r) => r.start },
            { id: "end", header: "End", value: (r) => r.end },
            { id: "hours", header: "Hours", value: (r) => r.hours, numeric: true },
            {
              id: "kwh",
              header: "kWh affected",
              value: (r) => r.kwhAffected,
              cell: (r) => (r.kind === "gap" ? "—" : fmtNum2(r.kwhAffected)),
              numeric: true,
            },
            {
              id: "excluded",
              header: "In totals",
              value: (r) => (r.excluded ? 0 : 1),
              cell: (r) =>
                r.excluded ? (
                  <Badge variant="warning">Excluded</Badge>
                ) : (
                  <Badge variant="outline">Counted</Badge>
                ),
            },
            {
              id: "action",
              header: "Suggested action",
              value: (r) => action(r),
              cell: (r) => (
                <span className="block w-72 text-xs whitespace-normal lg:w-auto lg:max-w-sm">
                  {r.detail ? (
                    <span className="text-muted-foreground block">{r.detail}</span>
                  ) : null}
                  {action(r)}
                </span>
              ),
            },
          ]}
        />
      </section>
    </>
  );
}
