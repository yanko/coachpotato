import { useQuery } from "@tanstack/react-query";
import { Inbox } from "lucide-react";
import { DataTable } from "@/components/data-table";
import { ImportPanel } from "@/components/import-panel";
import { PageHeader } from "@/components/layout";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { fmtInt } from "@/lib/format";
import { q } from "@/lib/queries";
import { useCan } from "@/lib/role";

export function ImportsPage() {
  const canImport = useCan("editor");
  const files = useQuery(q.imports());
  const inbox = useQuery(q.inbox());
  return (
    <>
      <PageHeader
        title="Imports"
        description="Upload exports by hand, or drop them into the inbox folder for automatic import."
      />
      {canImport ? (
        <Card>
          <CardHeader>
            <CardTitle>Upload</CardTitle>
          </CardHeader>
          <CardContent>
            <ImportPanel />
          </CardContent>
        </Card>
      ) : null}

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="min-w-0 lg:col-span-2">
          <CardHeader>
            <CardTitle>Import history</CardTitle>
          </CardHeader>
          <CardContent>
            <DataTable
              label="Imported files"
              rows={files.data?.files ?? []}
              initialSort={[{ id: "at", desc: true }]}
              cols={[
                { id: "filename", header: "File", value: (r) => r.filename },
                { id: "kind", header: "Type", value: (r) => `${r.kind} · ${r.granularity}` },
                {
                  id: "range",
                  header: "Range",
                  value: (r) => `${r.rangeStart} → ${r.rangeEnd}`,
                  cell: (r) => (
                    <span className="text-xs">
                      {r.rangeStart} → {r.rangeEnd}
                    </span>
                  ),
                },
                {
                  id: "rows",
                  header: "Rows",
                  value: (r) => r.rowCount,
                  cell: (r) => fmtInt(r.rowCount),
                  numeric: true,
                },
                {
                  id: "at",
                  header: "Imported",
                  value: (r) => r.importedAt,
                  cell: (r) => (
                    <span className="text-xs">
                      {new Date(r.importedAt).toLocaleString("en-CA")}
                    </span>
                  ),
                },
                { id: "by", header: "By", value: (r) => r.importedBy },
              ]}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex-col">
            <CardTitle className="flex items-center gap-2">
              <Inbox className="size-4" /> Inbox folder
            </CardTitle>
            <CardDescription>
              {inbox.data?.problem
                ? `Paused: ${inbox.data.problem}. Give the folder to the container's user (PUID:PGID), or set INBOX_DIR empty to turn the inbox off.`
                : inbox.data?.enabled
                  ? `Checked every ${Math.round((inbox.data.pollMs ?? 5000) / 1000)} s. Files are imported once they stop changing, then moved to processed/ or failed/.`
                  : "The inbox is turned off (INBOX_DIR is empty)."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {inbox.data?.enabled && !inbox.data.problem ? (
              <>
                <p>
                  Waiting: <b>{inbox.data.pending.length}</b>
                  {inbox.data.pending.length ? ` (${inbox.data.pending.join(", ")})` : ""}
                </p>
                <ul className="space-y-2" aria-label="Recent inbox imports">
                  {inbox.data.recent.length === 0 ? (
                    <li className="text-muted-foreground">Nothing yet.</li>
                  ) : null}
                  {inbox.data.recent.map((r) => (
                    <li key={r.storedAs + r.at} className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{r.file}</span>
                        <span className="text-muted-foreground block text-xs">
                          {r.error ?? r.status ?? ""}
                        </span>
                      </span>
                      {r.ok ? (
                        <Badge variant="good">OK</Badge>
                      ) : (
                        <Badge variant="critical">Failed</Badge>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
