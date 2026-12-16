/** Sortable table on TanStack Table v9 (headless; markup and a11y are ours). */
import {
  createSortedRowModel,
  rowSortingFeature,
  type SortingState,
  sortFn_alphanumeric,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { InfoTip } from "@/components/info-tip";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Term } from "@/lib/glossary";

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { alphanumeric: sortFn_alphanumeric },
});

export interface Col<R> {
  id: string;
  header: string;
  value: (r: R) => string | number | boolean | null;
  cell?: (r: R) => ReactNode;
  numeric?: boolean;
  /** Glossary entry for a metric column: an ⓘ beside the header. */
  term?: Term;
}

export function DataTable<R extends object>({
  rows,
  cols,
  label,
  initialSort,
}: {
  rows: R[];
  cols: Col<R>[];
  label: string;
  initialSort?: SortingState;
}) {
  const [sorting, setSorting] = useState<SortingState>(initialSort ?? []);
  const columns = useMemo(
    () =>
      cols.map((c) => ({
        id: c.id,
        header: c.header,
        accessorFn: (r: R) => c.value(r),
        sortUndefined: "last" as const,
        meta: c,
      })),
    [cols],
  );
  const table = useTable({
    features,
    columns,
    data: rows,
    state: { sorting },
    onSortingChange: setSorting,
  });
  return (
    <div className="rounded-lg border">
      <Table aria-label={label}>
        <TableHeader>
          {table.getHeaderGroups().map((g) => (
            <TableRow key={g.id}>
              {g.headers.map((h) => {
                const c = cols.find((x) => x.id === h.column.id);
                const dir = h.column.getIsSorted();
                return (
                  <TableHead
                    key={h.id}
                    className={c?.numeric ? "text-right" : undefined}
                    aria-sort={dir === "asc" ? "ascending" : dir === "desc" ? "descending" : "none"}
                  >
                    <button
                      type="button"
                      className="hover:text-foreground inline-flex items-center gap-1"
                      onClick={h.column.getToggleSortingHandler()}
                    >
                      {c?.header}
                      {dir === "asc" ? (
                        <ArrowUp className="size-3" />
                      ) : dir === "desc" ? (
                        <ArrowDown className="size-3" />
                      ) : (
                        <ArrowUpDown className="size-3 opacity-40" />
                      )}
                    </button>
                    {c?.term ? <InfoTip term={c.term} className="ml-1" /> : null}
                  </TableHead>
                );
              })}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.map((row) => (
            <TableRow key={row.id}>
              {row.getAllCells().map((cell) => {
                const c = cols.find((x) => x.id === cell.column.id);
                return (
                  <TableCell
                    key={cell.id}
                    className={c?.numeric ? "text-right tabular-nums" : undefined}
                  >
                    {c?.cell ? c.cell(row.original) : String(c?.value(row.original) ?? "—")}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
          {rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={cols.length} className="text-muted-foreground py-6 text-center">
                Nothing to show.
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
    </div>
  );
}
