/**
 * Actual utility bills (Green Button UsageSummary): the last 12 bill periods' totals and a
 * stacked breakdown per period. Amounts are the utility's own; nothing is recomputed here.
 */
import { useMemo } from "react";
import { ChartCard } from "@/components/charts/ChartCard";
import { SwatchInline } from "@/components/charts/charts";
import { baseOption, EChart, useChartTheme } from "@/components/charts/EChart";
import { Kpi } from "@/components/kpi";
import type { Bill, BillComponent } from "@/lib/api";
import { fmtCad, fmtDate, fmtNum2 } from "@/lib/format";

/** Stack order = categorical slot order (energy by period, delivery, regulatory, HST, rebate). */
const PARTS: { key: BillComponent; label: string }[] = [
  { key: "offPeak", label: "Off-peak energy" },
  { key: "midPeak", label: "Mid-peak energy" },
  { key: "onPeak", label: "On-peak energy" },
  { key: "delivery", label: "Delivery" },
  { key: "regulatory", label: "Regulatory" },
  { key: "hst", label: "HST" },
  { key: "oer", label: "Ontario Electricity Rebate" },
];

const short = (d: string) => fmtDate(d).replace(/, \d{4}$/, "");
export const billLabel = (b: Bill) => `${short(b.periodStart)} – ${short(b.periodEnd)}`;

export function BillBreakdownChart({ bills, height = 340 }: { bills: Bill[]; height?: number }) {
  const t = useChartTheme();
  const option = useMemo(() => {
    const b = baseOption(t);
    return {
      textStyle: b.textStyle,
      grid: { left: 64, right: 16, top: 16, bottom: 56 },
      tooltip: {
        ...b.tooltip,
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter: (ps: { dataIndex: number }[]) => {
          const bill = bills[ps[0]?.dataIndex ?? 0];
          if (!bill) return "";
          const rows = PARTS.map((p) => `${p.label}: ${fmtCad(bill.components[p.key] ?? 0)}`).join(
            "<br/>",
          );
          return `<b>${fmtDate(bill.periodStart)} – ${fmtDate(bill.periodEnd)}</b> · ${fmtNum2(bill.kwh)} kWh<br/>${rows}<br/><b>Total charges: ${fmtCad(bill.totalCad)}</b>`;
        },
      },
      xAxis: {
        type: "category",
        data: bills.map(billLabel),
        ...b.axis,
        axisLabel: {
          ...b.axis.axisLabel,
          interval: 0,
          rotate: bills.length > 6 ? 30 : 0,
          // Start and end on two lines without weekdays, so a period's label fits under its bar
          // on a phone (the tooltip has the full dates).
          formatter: (v: string) => {
            const short = v.replace(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun), /g, "");
            return bills.length > 6 ? short : short.replace(" – ", " –\n");
          },
        },
        splitLine: { show: false },
      },
      yAxis: {
        type: "value",
        name: "$ (CAD)",
        ...b.axis,
        axisLabel: {
          ...b.axis.axisLabel,
          formatter: (v: number) => (v < 0 ? `−$${Math.abs(v)}` : `$${v}`),
        },
      },
      series: PARTS.map((p, i) => ({
        name: p.label,
        type: "bar",
        // The rebate is negative: ECharts stacks it below zero.
        stack: "bill",
        barMaxWidth: 40,
        data: bills.map((bill) => Math.round((bill.components[p.key] ?? 0) * 100) / 100),
        itemStyle: { color: t.series[i], borderColor: t.surface, borderWidth: 1 },
      })),
    };
  }, [bills, t]);
  return (
    <EChart option={option} height={height} label="Bill breakdown per billing period in dollars" />
  );
}

export function ActualBills({ bills }: { bills: Bill[] }) {
  const t = useChartTheme();
  const last = bills.slice(-12);
  const total = last.reduce((a, b) => a + (b.totalCad ?? 0), 0);
  const kwh = last.reduce((a, b) => a + (b.kwh ?? 0), 0);
  const equal = last.filter((b) => b.equalBilling).length;
  const first = last[0];
  const end = last.at(-1);
  return (
    <section className="mt-4 space-y-4" data-testid="actual-bills">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <Kpi
          label={`Actual bills, last ${last.length} periods`}
          term="actualBills"
          value={fmtCad(total)}
          sub={first && end ? `${fmtDate(first.periodStart)} – ${fmtDate(end.periodEnd)}` : ""}
        />
        <Kpi
          label="Billed use"
          term="billedUse"
          value={`${fmtNum2(kwh)} kWh`}
          sub="Whole account"
        />
        <Kpi
          label="All-in price"
          term="allInPrice"
          value={kwh ? `${fmtNum2((total / kwh) * 100)} ¢/kWh` : "—"}
          sub="Everything included"
          flag={
            equal
              ? { text: `${equal} on equal billing`, why: "Amount due differs from charges." }
              : undefined
          }
        />
      </div>
      <ChartCard
        title="Bill breakdown"
        term="billBreakdown"
        unit="$ per billing period"
        rows={last}
        csvName="coachpotato-bills"
        legend={PARTS.map((p, i) => (
          <SwatchInline key={p.key} color={t.series[i] ?? t.text} label={p.label} />
        ))}
        columns={[
          { key: "start", label: "From", value: (r) => r.periodStart },
          { key: "end", label: "To", value: (r) => r.periodEnd },
          { key: "days", label: "Days", value: (r) => r.days, numeric: true },
          {
            key: "kwh",
            label: "kWh",
            value: (r) => r.kwh,
            format: (r) => fmtNum2(r.kwh),
            numeric: true,
          },
          ...PARTS.map((p) => ({
            key: p.key,
            label: p.label,
            value: (r: Bill) => r.components[p.key] ?? null,
            format: (r: Bill) => fmtCad(r.components[p.key] ?? null),
            numeric: true,
          })),
          {
            key: "total",
            label: "Total charges",
            value: (r) => r.totalCad,
            format: (r) => fmtCad(r.totalCad),
            numeric: true,
          },
          {
            key: "cents",
            label: "All-in ¢/kWh",
            value: (r) => r.allInCentsPerKwh,
            format: (r) => fmtNum2(r.allInCentsPerKwh),
            numeric: true,
          },
          {
            key: "due",
            label: "Amount due",
            value: (r) => r.amountDueCad,
            format: (r) => `${fmtCad(r.amountDueCad)}${r.equalBilling ? " (equal billing)" : ""}`,
            numeric: true,
          },
        ]}
      >
        <BillBreakdownChart bills={last} />
      </ChartCard>
    </section>
  );
}
