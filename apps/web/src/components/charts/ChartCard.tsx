/**
 * Every chart: title + unit + ⓘ, a Chart/Table toggle and CSV download (SPEC §4.4, dataviz
 * a11y), a skeleton while loading and an empty state instead of a blank plot.
 */
import { BarChart3, Download, TableIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { ChartEmpty, ChartSkeleton } from "@/components/empty";
import { InfoTip } from "@/components/info-tip";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Segmented } from "@/components/ui/toggle-group";
import { downloadText, toCsv } from "@/lib/format";
import type { Term } from "@/lib/glossary";
import { cn } from "@/lib/utils";

export interface Column<R> {
  key: string;
  label: string;
  /** Raw value for CSV (exact, unrounded). */
  value: (r: R) => string | number | null;
  /** Display text in the table view. */
  format?: (r: R) => ReactNode;
  numeric?: boolean;
}

const TABLE_LIMIT = 1000;

export function ChartCard<R>({
  title,
  term,
  unit,
  description,
  legend,
  actions,
  rows,
  columns,
  csvName,
  children,
  className,
  loading = false,
  empty = false,
  height = 320,
}: {
  title: string;
  /** The glossary entry behind the ⓘ (required: every metric explains itself). */
  term: Term;
  unit: string;
  description?: ReactNode;
  legend?: ReactNode;
  actions?: ReactNode;
  rows: R[];
  columns: Column<R>[];
  csvName: string;
  children: ReactNode;
  className?: string;
  /** Data still loading: a skeleton in place of the chart. */
  loading?: boolean;
  /** Nothing to draw: "No data yet — import a file" instead of a blank chart. */
  empty?: boolean;
  /** The chart's height, so the skeleton and empty state match it. */
  height?: number;
}) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const shown = rows.slice(0, TABLE_LIMIT);
  return (
    <Card className={cn("min-w-0", className)}>
      <CardHeader className="flex-nowrap gap-3">
        <div className="min-w-0 flex-1">
          <CardTitle className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-base">
            {title}
            <span className="text-muted-foreground text-sm font-normal">({unit})</span>
            <InfoTip term={term} />
          </CardTitle>
          {description ? <CardDescription className="mt-1.5">{description}</CardDescription> : null}
        </div>
        {/* View and download controls: always top-right; icon-only on a phone. */}
        <div className="flex shrink-0 items-center gap-1.5">
          <Segmented
            label={`${title}: view`}
            value={view}
            onChange={setView}
            options={[
              {
                value: "chart",
                label: (
                  <span className="inline-flex items-center gap-1">
                    <BarChart3 className="size-3.5" />
                    <span className="sr-only sm:not-sr-only">Chart</span>
                  </span>
                ),
              },
              {
                value: "table",
                label: (
                  <span className="inline-flex items-center gap-1">
                    <TableIcon className="size-3.5" />
                    <span className="sr-only sm:not-sr-only">Table</span>
                  </span>
                ),
              },
            ]}
          />
          <Button
            variant="outline"
            size="sm"
            aria-label={`Download ${title} as CSV`}
            onClick={() =>
              downloadText(
                `${csvName}.csv`,
                toCsv(
                  columns.map((c) => c.label),
                  rows.map((r) => columns.map((c) => c.value(r))),
                ),
              )
            }
          >
            <Download />
            <span className="hidden sm:inline">CSV</span>
          </Button>
        </div>
      </CardHeader>
      {actions ? <div className="flex flex-wrap items-center gap-2 px-5">{actions}</div> : null}
      <CardContent>
        {loading ? (
          <ChartSkeleton height={height} />
        ) : empty ? (
          <ChartEmpty height={height} />
        ) : view === "chart" ? (
          <>
            {children}
            {legend ? (
              <div className="text-muted-foreground mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                {legend}
              </div>
            ) : null}
          </>
        ) : (
          <div className="max-h-[420px] overflow-auto rounded-md border">
            <Table aria-label={title}>
              <TableHeader className="bg-card sticky top-0">
                <TableRow>
                  {columns.map((c) => (
                    <TableHead key={c.key} className={c.numeric ? "text-right" : undefined}>
                      {c.label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((r, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional and static
                  <TableRow key={i}>
                    {columns.map((c) => (
                      <TableCell
                        key={c.key}
                        className={c.numeric ? "text-right tabular-nums" : undefined}
                      >
                        {c.format ? c.format(r) : (c.value(r) ?? "—")}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {rows.length > TABLE_LIMIT ? (
              <p className="text-muted-foreground p-2 text-xs">
                Showing the first {TABLE_LIMIT} of {rows.length} rows. The CSV has all of them.
              </p>
            ) : null}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
