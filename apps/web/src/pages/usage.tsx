import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { ChartCard } from "@/components/charts/ChartCard";
import {
  CalendarHeatmap,
  DailyChart,
  HourDayHeatmap,
  HourlyChart,
  HourlyLegend,
  SwatchHatch,
  SwatchInline,
} from "@/components/charts/charts";
import { useChartTheme } from "@/components/charts/EChart";
import { LoadError, Loading, NoData } from "@/components/empty";
import { ExportButton } from "@/components/export-dialog";
import { PageHeader } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fmtNum2 } from "@/lib/format";
import { useLayer } from "@/lib/layer";
import { q } from "@/lib/queries";

const toInput = (t?: string) => (t ? t.replace(" ", "T") : "");
const fromInput = (v: string) => (v ? `${v.replace("T", " ").slice(0, 13)}:00` : undefined);

export function UsagePage() {
  const [range, setRange] = useState<{ from?: string; to?: string }>({});
  const [draft, setDraft] = useState<{ from: string; to: string } | null>(null);
  /** What the chart shows after a zoom, for "Adjust this range". */
  const [view, setView] = useState<{ from: string; to: string } | null>(null);
  const layer = useLayer();
  const h = useQuery(q.hourly(layer, range.from, range.to));
  const d = useQuery(q.daily(layer));
  const hm = useQuery(q.heatmap(layer));
  const t = useChartTheme();

  if (h.isPending) return <Loading />;
  if (h.error) return <LoadError error={h.error} />;
  if (!h.data.sensor || !h.data.range)
    return (
      <>
        <PageHeader title="Usage" />
        <NoData />
      </>
    );

  const points = h.data.points ?? [];
  const bands = h.data.bands ?? [];
  const days = d.data?.days ?? [];
  const cur = draft ?? { from: toInput(h.data.from), to: toInput(h.data.to) };

  function preset(days: number) {
    const last = h.data?.range?.last;
    if (!last) return;
    const end = new Date(`${last.replace(" ", "T")}:00Z`);
    const start = new Date(end.getTime() - (days * 24 - 1) * 3_600_000);
    setDraft(null);
    setView(null);
    setRange({ from: `${start.toISOString().slice(0, 13).replace("T", " ")}:00`, to: last });
  }

  return (
    <>
      <PageHeader
        title="Usage"
        description="All times are the sensor's device clock. Gaps and dropouts are shaded and never drawn as zero."
      >
        <ExportButton first={h.data.range?.first} last={h.data.range?.last} />
      </PageHeader>

      <ChartCard
        title="Hourly use"
        term="hourlyUse"
        unit="kWh per hour"
        description={`${h.data.from} → ${h.data.to}. Scroll or drag the slider to zoom.`}
        rows={points}
        csvName="coachpotato-hourly"
        columns={[
          { key: "t", label: "Hour (device time)", value: (r) => r.t },
          {
            key: "kwh",
            label: "kWh",
            value: (r) => r.kwh,
            format: (r) => fmtNum2(r.kwh),
            numeric: true,
          },
          { key: "cls", label: "Quality", value: (r) => r.cls },
          {
            key: "included",
            label: "In measured totals",
            value: (r) => (r.included ? "yes" : "no"),
          },
        ]}
        legend={<HourlyLegend />}
        actions={
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setView(null);
              setRange({ from: fromInput(cur.from), to: fromInput(cur.to) });
              setDraft(null);
            }}
          >
            <div className="grid gap-1">
              <Label htmlFor="from" className="text-xs">
                From
              </Label>
              <Input
                id="from"
                type="datetime-local"
                step={3600}
                className="h-8 w-56"
                value={cur.from}
                onChange={(e) => setDraft({ ...cur, from: e.target.value })}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="to" className="text-xs">
                To
              </Label>
              <Input
                id="to"
                type="datetime-local"
                step={3600}
                className="h-8 w-56"
                value={cur.to}
                onChange={(e) => setDraft({ ...cur, to: e.target.value })}
              />
            </div>
            <Button type="submit" size="sm" variant="secondary">
              Show
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => preset(7)}>
              7 d
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => preset(30)}>
              30 d
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => preset(366)}>
              All
            </Button>
            <Button type="button" size="sm" variant="outline" asChild>
              <Link
                to="/adjustments"
                search={{
                  from: view?.from ?? h.data.from ?? undefined,
                  to: view?.to ?? h.data.to ?? undefined,
                }}
                title="Open Adjustments with the hours in view"
              >
                <SlidersHorizontal /> Adjust this range
              </Link>
            </Button>
          </form>
        }
      >
        {h.isFetching && !points.length ? (
          <Loading />
        ) : (
          <HourlyChart
            points={points}
            bands={bands}
            onRange={(from, to) => setView({ from, to })}
          />
        )}
      </ChartCard>

      <div className="mt-4 grid gap-4">
        <ChartCard
          title="Daily use"
          term="dailyUse"
          unit="kWh per day"
          description="Measured hours only, with a 7-day mean."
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

        <ChartCard
          title="Calendar"
          term="calendarHeatmap"
          unit="kWh per day"
          description="One year of daily use; the stronger the colour, the more energy."
          rows={days}
          csvName="coachpotato-calendar"
          columns={[
            { key: "date", label: "Date", value: (r) => r.date },
            {
              key: "kwh",
              label: "Measured kWh",
              value: (r) => r.kwh,
              format: (r) => fmtNum2(r.kwh),
              numeric: true,
            },
            { key: "coverage", label: "Coverage", value: (r) => r.coverage },
          ]}
          legend={<SwatchHatch kind="gap" label="No measured hours" />}
        >
          {d.data ? <CalendarHeatmap days={days} metric="kwh" /> : <Loading />}
        </ChartCard>

        <ChartCard
          title="Load shape"
          term="loadShape"
          unit="kWh per hour"
          description="Every hour of the year: date across, hour of day down. Shows timers, heating and overnight loads."
          rows={hm.data?.cells ?? []}
          csvName="coachpotato-load-shape"
          columns={[
            { key: "date", label: "Date", value: (r) => hm.data?.dates?.[r[0]] ?? "" },
            { key: "hour", label: "Hour", value: (r) => r[1], numeric: true },
            {
              key: "kwh",
              label: "kWh",
              value: (r) => r[2],
              format: (r) => fmtNum2(r[2]),
              numeric: true,
            },
          ]}
          legend={<SwatchHatch kind="gap" label="No usable value (gap, dropout or excluded)" />}
        >
          {hm.data?.dates ? (
            <HourDayHeatmap dates={hm.data.dates} cells={hm.data.cells ?? []} />
          ) : (
            <Loading />
          )}
        </ChartCard>
      </div>
    </>
  );
}
