/**
 * Thin typed ECharts wrapper (SPEC D3): modular imports only, ResizeObserver, dispose on
 * unmount, option replaced (not merged) on every change. Theming comes from `useChartTheme`,
 * which re-reads the CSS tokens when light/dark changes.
 */
import { useEffect, useMemo, useRef } from "react";
import { echarts } from "@/lib/echarts";
import { useIsDark } from "@/lib/theme";

export type EChartsOption = echarts.EChartsCoreOption;

export function EChart({
  option,
  height = 320,
  label,
  onZoom,
}: {
  option: EChartsOption;
  height?: number;
  label: string;
  /** Called with the visible category indexes after the user zooms (dataZoom). */
  onZoom?: (startIndex: number, endIndex: number) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);
  const zoomCb = useRef(onZoom);
  zoomCb.current = onZoom;

  useEffect(() => {
    if (!el.current) return;
    const c = echarts.init(el.current, undefined, { renderer: "canvas" });
    chart.current = c;
    guardPainter(c);
    c.on("datazoom", () => {
      const dz = (c.getOption() as { dataZoom?: { startValue?: number; endValue?: number }[] })
        .dataZoom?.[0];
      if (dz?.startValue !== undefined && dz.endValue !== undefined)
        zoomCb.current?.(dz.startValue, dz.endValue);
    });
    // On the next frame, and never on a disposed chart (StrictMode's dev remount).
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!c.isDisposed()) c.resize();
      });
    });
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
      c.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    chart.current?.setOption(
      {
        backgroundColor: "transparent",
        aria: { enabled: true, label: { description: label } },
        ...option,
      },
      // Lazy: render on zrender's next frame, not inside setOption.
      { notMerge: true, lazyUpdate: true },
    );
  }, [option, label]);

  return <div ref={el} role="img" aria-label={label} style={{ height, width: "100%" }} />;
}

/**
 * zrender 6.1 paints a long display list (the hour × day heatmap on a slow CPU) over several
 * frames, and the next frame doesn't check whether the chart was disposed in between: it threw
 * "Cannot read properties of null (reading 'layerStack')" when a chart unmounted mid-paint (React
 * StrictMode's dev remount, or leaving the page). Disposing nulls the painter's internals, so a
 * frame that finds them gone just stops. Patched once on the painter's prototype; if a zrender
 * update renames the method, nothing is patched and e2e/03-dev-smoke.spec.ts fails again.
 */
function guardPainter(c: echarts.ECharts) {
  type PaintList = (this: { _i: unknown }, ...args: unknown[]) => unknown;
  const proto = Object.getPrototypeOf(c.getZr().painter) as {
    _paintList?: PaintList;
    __coachpotatoGuard?: true;
  };
  const paint = proto._paintList;
  if (proto.__coachpotatoGuard || typeof paint !== "function") return;
  proto._paintList = function (...args) {
    if (this._i == null) return;
    return paint.apply(this, args);
  };
  proto.__coachpotatoGuard = true;
}

export interface ChartTheme {
  dark: boolean;
  text: string;
  text2: string;
  grid: string;
  surface: string;
  /** The page's font stack (canvas text can't inherit it), and the popover/tooltip surface. */
  font: string;
  popover: string;
  popoverText: string;
  border: string;
  /** Categorical slots 1–7 in fixed order (never cycled). */
  series: [string, string, string, string, string, string, string];
  seq: string[];
  missing: string;
  missingInk: string;
  warning: string;
  critical: string;
  /** Diagonal hatch for "missing" marks (never reads as a low value). */
  hatch: (base: string, ink: string) => { image: HTMLCanvasElement; repeat: "repeat" };
}

function hatch(base: string, ink: string) {
  const c = document.createElement("canvas");
  c.width = 8;
  c.height = 8;
  const g = c.getContext("2d");
  if (g) {
    g.fillStyle = base;
    g.fillRect(0, 0, 8, 8);
    g.strokeStyle = ink;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(-2, 10);
    g.lineTo(10, -2);
    g.moveTo(-2, 2);
    g.lineTo(2, -2);
    g.moveTo(6, 10);
    g.lineTo(10, 6);
    g.stroke();
  }
  return { image: c, repeat: "repeat" as const };
}

export function useChartTheme(): ChartTheme {
  const dark = useIsDark();
  return useMemo(() => {
    const css = getComputedStyle(document.documentElement);
    const v = (n: string) => css.getPropertyValue(n).trim();
    return {
      dark,
      text: v("--chart-text"),
      text2: v("--chart-text-2"),
      grid: v("--chart-grid"),
      surface: v("--card"),
      font: getComputedStyle(document.body).fontFamily,
      popover: v("--popover"),
      popoverText: v("--popover-foreground"),
      border: v("--border"),
      series: [1, 2, 3, 4, 5, 6, 7].map((i) => v(`--series-${i}`)) as ChartTheme["series"],
      seq: [v("--seq-0"), v("--seq-1"), v("--seq-2"), v("--seq-3"), v("--seq-4")],
      missing: v("--missing"),
      missingInk: v("--missing-ink"),
      warning: v("--status-warning"),
      critical: v("--status-critical"),
      hatch,
    };
  }, [dark]);
}

/**
 * Shared axis/tooltip styling from the same CSS tokens as the cards: recessive grid, text inks,
 * the page font, and tooltips that look like the app's popovers in both modes.
 */
export function baseOption(t: ChartTheme) {
  const axis = {
    axisLine: { lineStyle: { color: t.grid } },
    axisTick: { lineStyle: { color: t.grid } },
    axisLabel: { color: t.text2, fontSize: 11 },
    splitLine: { lineStyle: { color: t.grid } },
    nameTextStyle: { color: t.text2, fontSize: 11 },
  };
  return {
    textStyle: { color: t.text, fontFamily: t.font },
    tooltip: {
      backgroundColor: t.popover,
      borderColor: t.border,
      borderWidth: 1,
      padding: [6, 10],
      textStyle: { color: t.popoverText, fontSize: 12, fontFamily: t.font },
      extraCssText:
        "border-radius: calc(var(--radius) - 2px); box-shadow: 0 4px 12px rgba(0,0,0,.12);",
    },
    legend: {
      textStyle: { color: t.text2, fontFamily: t.font },
      icon: "roundRect",
      itemWidth: 12,
      itemHeight: 8,
    },
    axis,
  };
}
