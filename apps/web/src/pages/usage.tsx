import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CalendarRange, SlidersHorizontal } from "lucide-react";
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
import { LoadError, NoData, PageSkeleton } from "@/components/empty";
import { ExportButton } from "@/components/export-dialog";
import { PageHeader, TopBarActions } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { fmtHour, fmtNum2 } from "@/lib/format";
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
  const [pickerOpen, setPickerOpen] = useState(false);

  if (h.isPending) return <PageSkeleton title="Usage" />;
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
      <PageHeader title="Usage" description="Device clock">
        <ExportButton first={h.data.range?.first} last={h.data.range?.last} />
      </PageHeader>
      <TopBarActions>
        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger asChild>
            <Button variant="outline" size="sm" aria-label="Date range">
              <CalendarRange />
              <span className="hidden tabular-nums lg:inline">
                {h.data.from && h.data.to ? `${fmtHour(h.data.from)} – ${fmtHour(h.data.to)}` : ""}
              </span>
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-72">
            <form
              className="grid gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                setView(null);
                setRange({ from: fromInput(cur.from), to: fromInput(cur.to) });
                setDraft(null);
                setPickerOpen(false);
              }}
            >
              <div className="flex gap-1">
                {(
                  [
                    [7, "Last 7 days"],
                    [30, "Last 30 days"],
                    [366, "All"],
                  ] as const
                ).map(([n, label]) => (
                  <Button
                    key={n}
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="flex-1"
                    onClick={() => {
                      preset(n);
                      setPickerOpen(false);
                    }}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <div className="grid gap-1">
                <Label htmlFor="from" className="text-xs">
                  From
                </Label>
                <Input
                  id="from"
                  type="datetime-local"
                  step={3600}
                  className="h-8"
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
                  className="h-8"
                  value={cur.to}
                  onChange={(e) => setDraft({ ...cur, to: e.target.value })}
                />
              </div>
              <Button type="submit" size="sm">
                Show
              </Button>
            </form>
          </PopoverContent>
        </Popover>
      </TopBarActions>

      <ChartCard
        title="Hourly use"
        term="hourlyUse"
        unit="kWh per hour"
        description={
          h.data.from && h.data.to ? `${fmtHour(h.data.from)} – ${fmtHour(h.data.to)}` : undefined
        }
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
        }
        loading={h.isFetching && !points.length}
        empty={!points.length && !h.isFetching}
      >
        <HourlyChart points={points} bands={bands} onRange={(from, to) => setView({ from, to })} />
      </ChartCard>

      <div className="mt-4 grid gap-4">
        <ChartCard
          title="Daily use"
          term="dailyUse"
          unit="kWh per day"
          rows={days}
          csvName="coachpotato-daily"
          loading={!d.data}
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

        <ChartCard
          title="Calendar"
          term="calendarHeatmap"
          unit="kWh per day"
          rows={days}
          csvName="coachpotato-calendar"
          loading={!d.data}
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
          <CalendarHeatmap days={days} metric="kwh" />
        </ChartCard>

        <ChartCard
          title="Load shape"
          term="loadShape"
          unit="kWh per hour"
          rows={hm.data?.cells ?? []}
          csvName="coachpotato-load-shape"
          loading={!hm.data}
          height={420}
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
          <HourDayHeatmap dates={hm.data?.dates ?? []} cells={hm.data?.cells ?? []} />
        </ChartCard>
      </div>
    </>
  );
}
