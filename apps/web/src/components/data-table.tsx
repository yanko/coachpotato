/**
 * shadcn-style data table on TanStack Table v9 (headless; markup and a11y are ours): sticky
 * header, sortable columns, an optional text filter and pagination past `pageSize` rows.
 */
import {
  createSortedRowModel,
  rowSortingFeature,
  type SortingState,
  sortFn_alphanumeric,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { InfoTip } from "@/components/info-tip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
  filter = false,
  pageSize = 25,
  rowProps,
  countNoun,
}: {
  rows: R[];
  cols: Col<R>[];
  label: string;
  initialSort?: SortingState;
  /** A text box above the table that keeps rows whose cells contain the text. */
  filter?: boolean;
  pageSize?: number;
  /** Extra attributes per row (e.g. a test id). */
  rowProps?: (r: R) => Record<string, string>;
  /** Shows "N <noun>" (or "n of N <noun>" while filtered) beside the filter. */
  countNoun?: string;
}) {
  const [sorting, setSorting] = useState<SortingState>(initialSort ?? []);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) =>
      cols.some((c) =>
        String(c.value(r) ?? "")
          .toLowerCase()
          .includes(q),
      ),
    );
  }, [rows, cols, query]);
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
    data: shown,
    state: { sorting },
    onSortingChange: setSorting,
  });
  const all = table.getRowModel().rows;
  const pages = Math.max(1, Math.ceil(all.length / pageSize));
  const current = Math.min(page, pages - 1);
  const visible = all.slice(current * pageSize, (current + 1) * pageSize);
  return (
    <div className="space-y-2">
      {filter || countNoun ? (
        <div className="flex flex-wrap items-center gap-3">
          {filter ? (
            <div className="relative max-w-xs">
              <Search className="text-muted-foreground pointer-events-none absolute top-2.5 left-2.5 size-4" />
              <Input
                type="search"
                aria-label={`Filter ${label}`}
                placeholder="Filter…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(0);
                }}
                className="h-9 pl-8"
              />
            </div>
          ) : null}
          {countNoun ? (
            <p className="text-muted-foreground text-sm" aria-live="polite">
              {shown.length === rows.length
                ? `${rows.length} ${countNoun}`
                : `${shown.length} of ${rows.length} ${countNoun}`}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="max-h-[640px] overflow-auto rounded-lg border">
        <Table aria-label={label}>
          <TableHeader className="bg-muted/60 sticky top-0 z-10 backdrop-blur">
            {table.getHeaderGroups().map((g) => (
              <TableRow key={g.id}>
                {g.headers.map((h) => {
                  const c = cols.find((x) => x.id === h.column.id);
                  const dir = h.column.getIsSorted();
                  return (
                    <TableHead
                      key={h.id}
                      className={c?.numeric ? "text-right" : undefined}
                      aria-sort={
                        dir === "asc" ? "ascending" : dir === "desc" ? "descending" : "none"
                      }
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
            {visible.map((row) => (
              <TableRow key={row.id} {...rowProps?.(row.original)}>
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
            {shown.length === 0 ? (
              <TableRow>
                <TableCell colSpan={cols.length} className="text-muted-foreground py-6 text-center">
                  {rows.length ? "No rows match the filter." : "Nothing to show."}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </div>
      {all.length > pageSize ? (
        <nav
          aria-label={`${label} pages`}
          className="text-muted-foreground flex items-center justify-end gap-2 text-xs"
        >
          <span className="tabular-nums">
            {current * pageSize + 1}–{Math.min(all.length, (current + 1) * pageSize)} of{" "}
            {all.length}
          </span>
          <Button
            variant="outline"
            size="icon"
            className="size-7"
            aria-label="Previous page"
            disabled={current === 0}
            onClick={() => setPage(current - 1)}
          >
            <ChevronLeft />
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="size-7"
            aria-label="Next page"
            disabled={current >= pages - 1}
            onClick={() => setPage(current + 1)}
          >
            <ChevronRight />
          </Button>
        </nav>
      ) : null}
    </div>
  );
}
