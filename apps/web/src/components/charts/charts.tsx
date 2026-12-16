/**
 * Chart components. Each maps API output to an ECharts option; no aggregation happens here.
 * Missing data is never drawn as zero: gaps and dropouts are breaks in the line plus shaded
 * bands, missing days and cells are hatched.
 */
import { useMemo } from "react";
import type { Band, DayPoint, HourlyPoint, PlanComparison } from "@/lib/api";
import { fmtCents, fmtDate, fmtHour, fmtMonth, fmtNum2, fmtPct } from "@/lib/format";
import { baseOption, type ChartTheme, EChart, useChartTheme } from "./EChart";

const BAND_LABEL: Record<Band["kind"], string> = {
  gap: "No data (gap: hours missing from every file)",
  dropout: "Transmitter dropout (0.00 recorded, not real zero use)",
  excluded: "Excluded from measured totals (suspect edge or hard-cap outlier)",
};

function bandStyle(t: ChartTheme, kind: Band["kind"]) {
  if (kind === "gap")
    return { color: t.hatch(t.missing, t.missingInk), opacity: t.dark ? 0.6 : 0.8 };
  if (kind === "dropout")
    return { color: t.hatch(t.dark ? "#3a1f1f" : "#fde2e2", t.critical), opacity: 0.75 };
  return { color: t.warning, opacity: 0.25 };
}

/** Hourly kWh with gap/dropout/excluded bands, zoom and a range slider. */
export function HourlyChart({
  points,
  bands,
  height = 340,
  onRange,
}: {
  points: HourlyPoint[];
  bands: Band[];
  height?: number;
  /** The hours in view after a zoom (first and last device-time hour). */
  onRange?: (from: string, to: string) => void;
}) {
  const t = useChartTheme();
  const option = useMemo(() => {
    const b = baseOption(t);
    const byT = new Map(points.map((p) => [p.t, p]));
    return {
      textStyle: b.textStyle,
      grid: { left: 48, right: 16, top: 16, bottom: 64 },
      tooltip: {
        ...b.tooltip,
        trigger: "axis",
        axisPointer: { type: "line", lineStyle: { color: t.text2 } },
        formatter: (ps: { axisValue: string }[]) => {
          const p = byT.get(ps[0]?.axisValue ?? "");
          if (!p) return "";
          const head = `<b>${fmtHour(p.t)}</b><br/>`;
          if (p.cls === "gap") return `${head}No data (gap)`;
          if (p.cls === "dropout") return `${head}Dropout: 0.00 recorded, treated as missing`;
          const note = p.included
            ? ""
            : `<br/><i>Excluded from measured totals (${p.cls.replace("_", " ")})</i>`;
          return `${head}${fmtNum2(p.kwh)} kWh${note}`;
        },
      },
      xAxis: {
        type: "category",
        data: points.map((p) => p.t),
        boundaryGap: false,
        ...b.axis,
        axisLabel: {
          ...b.axis.axisLabel,
          formatter: (v: string) => `${v.slice(5, 10)}\n${v.slice(11, 16)}`,
        },
        splitLine: { show: false },
      },
      yAxis: { type: "value", name: "kWh", ...b.axis },
      dataZoom: [
        { type: "inside" },
        {
          type: "slider",
          height: 20,
          bottom: 8,
          borderColor: t.grid,
          textStyle: { color: t.text2 },
          fillerColor: t.dark ? "rgba(51,140,237,.25)" : "rgba(37,125,224,.15)",
        },
      ],
      series: [
        {
          name: "kWh",
          type: "line",
          data: points.map((p) => (p.included ? p.kwh : null)),
          showSymbol: false,
          connectNulls: false,
          lineStyle: { width: 2, color: t.series[0] },
          itemStyle: { color: t.series[0] },
          markArea: {
            silent: true,
            data: bands.map((x) => [
              { xAxis: x.start, itemStyle: bandStyle(t, x.kind) },
              { xAxis: x.end },
            ]),
          },
        },
        {
          // Excluded hours that still have a value: hollow markers so they're visible but distinct.
          name: "Excluded value",
          type: "line",
          data: points.map((p) => (!p.included && p.kwh !== null ? p.kwh : null)),
          showSymbol: true,
          symbol: "emptyCircle",
          symbolSize: 8,
          lineStyle: { width: 0 },
          itemStyle: { color: t.text2 },
          tooltip: { show: false },
        },
      ],
    };
  }, [points, bands, t]);
  return (
    <EChart
      option={option}
      height={height}
      label="Hourly energy use in kWh with shaded gaps and dropouts"
      onZoom={
        onRange
          ? (i, j) => {
              const a = points[i]?.t;
              const z = points[j]?.t;
              if (a && z) onRange(a, z);
            }
          : undefined
      }
    />
  );
}

export function HourlyLegend() {
  const t = useChartTheme();
  return (
    <>
      <SwatchInline color={t.series[0]} label="kWh per hour" line />
      <SwatchHatch label={BAND_LABEL.gap} kind="gap" />
      <SwatchHatch label={BAND_LABEL.dropout} kind="dropout" />
      <SwatchInline
        color={`color-mix(in srgb, ${t.warning} 35%, transparent)`}
        label="Excluded hour (hollow marker = its value)"
      />
    </>
  );
}

function SwatchInline({ color, label, line }: { color: string; label: string; line?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        aria-hidden
        className={line ? "h-0.5 w-4" : "size-3 rounded-sm"}
        style={{ background: color }}
      />
      {label}
    </span>
  );
}

function SwatchHatch({ label, kind }: { label: string; kind: "gap" | "dropout" }) {
  const t = useChartTheme();
  const bg =
    kind === "gap"
      ? `repeating-linear-gradient(45deg, ${t.missing} 0 3px, ${t.missingInk} 3px 4px)`
      : `repeating-linear-gradient(45deg, ${t.dark ? "#3a1f1f" : "#fde2e2"} 0 3px, ${t.critical} 3px 4px)`;
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className="size-3 rounded-sm" style={{ background: bg }} />
      {label}
    </span>
  );
}

export { SwatchHatch, SwatchInline };

/** Contiguous runs of days without measured data, for "no data" bands. */
function missingRuns(days: DayPoint[]): [string, string][] {
  const out: [string, string][] = [];
  let start: string | null = null;
  let prev: string | null = null;
  for (const d of days) {
    if (d.kwh === null) {
      start ??= d.date;
      prev = d.date;
    } else if (start && prev) {
      out.push([start, prev]);
      start = null;
    }
  }
  if (start && prev) out.push([start, prev]);
  return out;
}

/** Daily measured kWh bars + 7-day mean; partial days lighter; no-data days hatched. */
export function DailyChart({ days, height = 320 }: { days: DayPoint[]; height?: number }) {
  const t = useChartTheme();
  const option = useMemo(() => {
    const b = baseOption(t);
    const byDate = new Map(days.map((d) => [d.date, d]));
    return {
      textStyle: b.textStyle,
      grid: { left: 48, right: 16, top: 16, bottom: 64 },
      tooltip: {
        ...b.tooltip,
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter: (ps: { axisValue: string }[]) => {
          const d = byDate.get(ps[0]?.axisValue ?? "");
          if (!d) return "";
          const head = `<b>${fmtDate(d.date)}</b><br/>`;
          if (d.kwh === null) return `${head}No measured hours`;
          const partial =
            d.includedHours < 24
              ? `<br/><i>Partial day: ${d.includedHours} of 24 hours measured</i>`
              : "";
          return `${head}${fmtNum2(d.kwh)} kWh<br/>7-day mean ${fmtNum2(d.avg7)} kWh${partial}`;
        },
      },
      xAxis: {
        type: "category",
        data: days.map((d) => d.date),
        ...b.axis,
        splitLine: { show: false },
        axisLabel: { ...b.axis.axisLabel, formatter: (v: string) => v.slice(5) },
      },
      yAxis: { type: "value", name: "kWh", ...b.axis },
      dataZoom: [
        { type: "inside" },
        {
          type: "slider",
          height: 20,
          bottom: 8,
          borderColor: t.grid,
          textStyle: { color: t.text2 },
        },
      ],
      series: [
        {
          name: "kWh per day",
          type: "bar",
          barCategoryGap: "20%",
          data: days.map((d) => ({
            value: d.kwh,
            itemStyle: {
              color: t.series[0],
              opacity: d.includedHours < 24 ? 0.4 : 1,
              borderRadius: [2, 2, 0, 0],
            },
          })),
          markArea: {
            silent: true,
            data: missingRuns(days).map(([s, e]) => [
              { xAxis: s, itemStyle: { color: t.hatch(t.missing, t.missingInk), opacity: 0.7 } },
              { xAxis: e },
            ]),
          },
        },
        {
          name: "7-day mean",
          type: "line",
          data: days.map((d) => d.avg7),
          showSymbol: false,
          lineStyle: { width: 2, color: t.series[1] },
          itemStyle: { color: t.series[1] },
        },
      ],
    };
  }, [days, t]);
  return (
    <EChart option={option} height={height} label="Daily energy use in kWh with a 7-day mean" />
  );
}

/**
 * ECharts' dev build asserts that every heatmap series is targeted by a visualMap ("Heatmap
 * must use with visualMap"); production strips the check. The hatched "missing" layers sit
 * outside the colour scale, so they get this hidden visualMap, which only pins opacity and
 * leaves their hatch fill alone.
 */
const hiddenVisualMap = (seriesIndex: number[]) => ({
  type: "continuous",
  show: false,
  seriesIndex,
  min: 0,
  max: 1,
  inRange: { opacity: [1, 1] },
});

/** One year of daily values on a calendar. `metric` = kWh or coverage %. */
export function CalendarHeatmap({
  days,
  metric,
  height = 190,
}: {
  days: { date: string; kwh: number | null; coverage: number; dropoutHours?: number }[];
  metric: "kwh" | "coverage";
  height?: number;
}) {
  const t = useChartTheme();
  const option = useMemo(() => {
    const b = baseOption(t);
    const first = days[0]?.date ?? "";
    const last = days.at(-1)?.date ?? "";
    const value = (d: (typeof days)[number]) => (metric === "kwh" ? d.kwh : d.coverage * 100);
    const present = days.filter(
      (d) => value(d) !== null && !(metric === "coverage" && d.coverage === 0),
    );
    const dropoutDays =
      metric === "coverage" ? days.filter((d) => (d.dropoutHours ?? 0) >= 12) : [];
    const dropSet = new Set(dropoutDays.map((d) => d.date));
    const missing = days.filter(
      (d) =>
        (value(d) === null || (metric === "coverage" && d.coverage === 0)) && !dropSet.has(d.date),
    );
    const max = Math.max(1, ...present.map((d) => value(d) as number));
    const byDate = new Map(days.map((d) => [d.date, d]));
    return {
      textStyle: b.textStyle,
      tooltip: {
        ...b.tooltip,
        formatter: (p: { data: [string, number | null] }) => {
          const d = byDate.get(p.data[0]);
          if (!d) return "";
          const head = `<b>${fmtDate(d.date)}</b><br/>`;
          const cov = `Coverage ${fmtPct(d.coverage)}`;
          if (d.kwh === null) return `${head}No measured hours`;
          const drop = (d.dropoutHours ?? 0) > 0 ? `<br/>${d.dropoutHours} h dropout` : "";
          return `${head}${fmtNum2(d.kwh)} kWh<br/>${cov}${drop}`;
        },
      },
      visualMap: [
        {
          type: "continuous",
          min: 0,
          max: metric === "coverage" ? 100 : Math.ceil(max),
          orient: "horizontal",
          left: "center",
          bottom: 0,
          itemHeight: 140,
          itemWidth: 10,
          seriesIndex: 0,
          text: metric === "coverage" ? ["100 %", "0 %"] : [`${Math.ceil(max)} kWh`, "0 kWh"],
          textStyle: { color: t.text2, fontSize: 11 },
          inRange: { color: t.seq },
        },
        hiddenVisualMap([1, 2]),
      ],
      calendar: {
        top: 24,
        left: 36,
        right: 8,
        range: [first, last],
        cellSize: ["auto", 14],
        splitLine: { lineStyle: { color: t.grid, width: 1 } },
        itemStyle: { color: "transparent", borderColor: t.surface, borderWidth: 2 },
        yearLabel: { show: false },
        monthLabel: { color: t.text2, fontSize: 11 },
        dayLabel: {
          color: t.text2,
          fontSize: 10,
          firstDay: 1,
          nameMap: ["S", "M", "T", "W", "T", "F", "S"],
        },
      },
      series: [
        {
          type: "heatmap",
          coordinateSystem: "calendar",
          data: present.map((d) => [d.date, value(d)]),
          itemStyle: { borderColor: t.surface, borderWidth: 2, borderRadius: 2 },
        },
        {
          type: "heatmap",
          coordinateSystem: "calendar",
          data: missing.map((d) => [d.date, 0]),
          itemStyle: {
            color: t.hatch(t.missing, t.missingInk),
            borderColor: t.surface,
            borderWidth: 2,
          },
        },
        {
          type: "heatmap",
          coordinateSystem: "calendar",
          data: dropoutDays.map((d) => [d.date, 0]),
          itemStyle: {
            color: t.hatch(t.dark ? "#3a1f1f" : "#fde2e2", t.critical),
            borderColor: t.surface,
            borderWidth: 2,
          },
        },
      ],
    };
  }, [days, metric, t]);
  // A year of day cells needs ~720 px to stay readable; narrower screens scroll sideways.
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[720px]">
        <EChart
          option={option}
          height={height}
          label={metric === "kwh" ? "Calendar of daily kWh" : "Calendar of daily data coverage"}
        />
      </div>
    </div>
  );
}

/** Load shape: date × hour of day. Hours without a usable value are hatched. */
export function HourDayHeatmap({
  dates,
  cells,
  height = 360,
}: {
  dates: string[];
  cells: [number, number, number | null][];
  height?: number;
}) {
  const t = useChartTheme();
  const option = useMemo(() => {
    const b = baseOption(t);
    const present = cells.filter((c) => c[2] !== null);
    // ECharts skips heatmap points whose value is null, so the hatched layer gets a dummy 0
    // (the visualMap only colours series 0).
    const missing = cells.filter((c) => c[2] === null).map((c) => [c[0], c[1], 0]);
    const values = present.map((c) => c[2] as number).sort((a, b2) => a - b2);
    // p98 as the top of the scale so a few spikes don't wash the shape out.
    const top = values.length ? (values[Math.floor(values.length * 0.98)] ?? 1) : 1;
    return {
      textStyle: b.textStyle,
      grid: { left: 44, right: 16, top: 8, bottom: 56 },
      tooltip: {
        ...b.tooltip,
        formatter: (p: { seriesIndex: number; data: [number, number, number] }) => {
          const [di, h, v] = p.data;
          const head = `<b>${fmtDate(dates[di] ?? "")} ${String(h).padStart(2, "0")}:00</b><br/>`;
          return p.seriesIndex === 1
            ? `${head}No usable value (gap, dropout or excluded)`
            : `${head}${fmtNum2(v)} kWh`;
        },
      },
      xAxis: {
        type: "category",
        data: dates,
        ...b.axis,
        splitLine: { show: false },
        axisLabel: { ...b.axis.axisLabel, formatter: (v: string) => v.slice(5) },
      },
      yAxis: {
        type: "category",
        data: Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`),
        inverse: true,
        ...b.axis,
        splitLine: { show: false },
        axisLabel: { ...b.axis.axisLabel, interval: 2 },
      },
      visualMap: [
        {
          type: "continuous",
          min: 0,
          max: Math.max(0.5, Math.round(top * 10) / 10),
          orient: "horizontal",
          left: "center",
          bottom: 0,
          itemHeight: 160,
          itemWidth: 10,
          seriesIndex: 0,
          text: [`≥ ${fmtNum2(top)} kWh`, "0 kWh"],
          textStyle: { color: t.text2, fontSize: 11 },
          inRange: { color: t.seq },
        },
        hiddenVisualMap([1]),
      ],
      series: [
        { type: "heatmap", data: present, progressive: 4000 },
        {
          type: "heatmap",
          data: missing,
          itemStyle: { color: t.hatch(t.missing, t.missingInk) },
          progressive: 4000,
        },
      ],
    };
  }, [dates, cells, t]);
  return <EChart option={option} height={height} label="Load shape: kWh by date and hour of day" />;
}

const PLAN_NAMES = { tou: "Time-of-use", ulo: "Ultra-low overnight", tiered: "Tiered" } as const;

export { PLAN_NAMES };

/** Monthly energy cost per plan; incomplete months are faded and starred. */
export function PlanMonthsChart({ c, height = 320 }: { c: PlanComparison; height?: number }) {
  const t = useChartTheme();
  const option = useMemo(() => {
    const b = baseOption(t);
    const label = (m: (typeof c.months)[number]) =>
      `${fmtMonth(m.month)}${m.incomplete ? " *" : ""}`;
    const plans = ["tou", "ulo", "tiered"] as const;
    return {
      textStyle: b.textStyle,
      // The card's HTML legend names the series (it wraps cleanly on a phone).
      legend: { show: false },
      grid: { left: 56, right: 16, top: 28, bottom: 40 },
      tooltip: {
        ...b.tooltip,
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter: (ps: { dataIndex: number }[]) => {
          const m = c.months[ps[0]?.dataIndex ?? 0];
          if (!m) return "";
          const rows = plans.map((p) => `${PLAN_NAMES[p]}: ${fmtCents(m[p])}`).join("<br/>");
          const inc = m.incomplete
            ? `<br/><i>Incomplete: ${fmtPct(m.coverage)} of hours measured</i>`
            : "";
          return `<b>${fmtMonth(m.month)}</b> · ${fmtNum2(m.kwh)} kWh<br/>${rows}${inc}`;
        },
      },
      xAxis: { type: "category", data: c.months.map(label), ...b.axis, splitLine: { show: false } },
      yAxis: {
        type: "value",
        name: "$ (CAD)",
        ...b.axis,
        axisLabel: { ...b.axis.axisLabel, formatter: (v: number) => `$${v}` },
      },
      series: plans.map((p, i) => ({
        name: PLAN_NAMES[p],
        type: "bar",
        barGap: "10%",
        // Series-level colour feeds the tooltip; per-bar styles only add the fade.
        itemStyle: { color: t.series[i] },
        data: c.months.map((m) => ({
          value: Math.round(m[p]) / 100,
          itemStyle: {
            color: t.series[i],
            opacity: m.incomplete ? 0.35 : 1,
            borderRadius: [2, 2, 0, 0],
          },
        })),
      })),
    };
  }, [c, t]);
  return <EChart option={option} height={height} label="Monthly energy cost by plan in dollars" />;
}

/** kWh by TOU period per month, stacked. */
export function TouSplitChart({ c, height = 300 }: { c: PlanComparison; height?: number }) {
  const t = useChartTheme();
  const option = useMemo(() => {
    const b = baseOption(t);
    const periods = [
      ["off", "Off-peak"],
      ["mid", "Mid-peak"],
      ["on", "On-peak"],
    ] as const;
    return {
      textStyle: b.textStyle,
      // The card's HTML legend names the series (it wraps cleanly on a phone).
      legend: { show: false },
      grid: { left: 56, right: 16, top: 28, bottom: 40 },
      tooltip: {
        ...b.tooltip,
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter: (ps: { dataIndex: number }[]) => {
          const m = c.months[ps[0]?.dataIndex ?? 0];
          if (!m) return "";
          const rows = periods
            .map(
              ([k, n]) =>
                `${n}: ${fmtNum2(m.touKwh[k])} kWh (${fmtPct(m.kwh ? m.touKwh[k] / m.kwh : 0)})`,
            )
            .join("<br/>");
          return `<b>${fmtMonth(m.month)}</b>${m.incomplete ? " (incomplete)" : ""}<br/>${rows}`;
        },
      },
      xAxis: {
        type: "category",
        data: c.months.map((m) => `${fmtMonth(m.month)}${m.incomplete ? " *" : ""}`),
        ...b.axis,
        splitLine: { show: false },
      },
      yAxis: { type: "value", name: "kWh", ...b.axis },
      series: periods.map(([k, n], i) => ({
        name: n,
        type: "bar",
        stack: "tou",
        data: c.months.map((m) => Math.round(m.touKwh[k] * 100) / 100),
        itemStyle: { color: t.series[i], borderColor: t.surface, borderWidth: 1 },
      })),
    };
  }, [c, t]);
  return <EChart option={option} height={height} label="Monthly kWh by time-of-use period" />;
}
