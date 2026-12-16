/**
 * Every chart: title + unit, a Chart/Table toggle and CSV download (SPEC §4.4, dataviz a11y).
 */
import { BarChart3, Download, TableIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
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
}) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const shown = rows.slice(0, TABLE_LIMIT);
  return (
    <Card className={cn("min-w-0", className)}>
      <CardHeader>
        <div className="min-w-0">
          <CardTitle>
            {title} <span className="text-muted-foreground text-sm font-normal">({unit})</span>{" "}
            <InfoTip term={term} />
          </CardTitle>
          {description ? <CardDescription className="mt-1.5">{description}</CardDescription> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {actions}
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
                    Chart
                  </span>
                ),
              },
              {
                value: "table",
                label: (
                  <span className="inline-flex items-center gap-1">
                    <TableIcon className="size-3.5" />
                    Table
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
            CSV
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {view === "chart" ? (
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
            <Table>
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
