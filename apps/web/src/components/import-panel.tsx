/**
 * Drag-and-drop upload with the dry-run diff before commit (ING-4). The API does the diff;
 * this only shows it.
 */
import { CheckCircle2, FileWarning, Loader2, Upload, XCircle } from "lucide-react";
import { type DragEvent, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { InfoTip } from "@/components/info-tip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { api, type ImportResult, type MovedFigure } from "@/lib/api";
import { fmtInt } from "@/lib/format";
import { invalidateData } from "@/lib/queries";
import { cn } from "@/lib/utils";

const KIND: Record<string, string> = {
  efergy_csv: "Efergy CSV",
  xlsx: "Spreadsheet",
  espi_xml: "Green Button XML",
};
const GRAN: Record<string, string> = { hour: "hourly", day: "daily", month: "monthly" };

function StatusBadge({ r }: { r: ImportResult }) {
  if (r.status === "imported")
    return (
      <Badge variant="good">
        <CheckCircle2 />
        Imported
      </Badge>
    );
  if (r.status === "already_imported") return <Badge variant="secondary">Already imported</Badge>;
  if (r.status === "rejected")
    return (
      <Badge variant="critical">
        <XCircle />
        Rejected
      </Badge>
    );
  return <Badge variant="outline">Ready</Badge>;
}

export function ImportPanel({ onCommitted }: { onCommitted?: (results: ImportResult[]) => void }) {
  const [files, setFiles] = useState<File[]>([]);
  const [results, setResults] = useState<ImportResult[] | null>(null);
  const [busy, setBusy] = useState<"dry" | "commit" | null>(null);
  const [drag, setDrag] = useState(false);
  const [committed, setCommitted] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const inputId = useId();

  async function send(list: File[], dryRun: boolean) {
    const fd = new FormData();
    for (const f of list) fd.append("file", f, f.name);
    return api.post<{ files: ImportResult[] }>(`/api/imports?dryRun=${dryRun}`, fd);
  }

  async function choose(list: File[]) {
    if (list.length === 0) return;
    setFiles(list);
    setCommitted(false);
    setBusy("dry");
    try {
      setResults((await send(list, true)).files);
    } catch (e) {
      toast.error(`Dry run failed: ${(e as Error).message}`);
      setResults(null);
    } finally {
      setBusy(null);
    }
  }

  async function commit() {
    const ok = files.filter((_, i) => results?.[i]?.status === "dry_run");
    if (!ok.length) return;
    setBusy("commit");
    try {
      const r = (await send(ok, false)).files;
      const byName = new Map(r.map((x) => [x.filename, x]));
      setResults((prev) => prev?.map((p) => byName.get(p.filename) ?? p) ?? r);
      setCommitted(true);
      const n = r.filter((x) => x.status === "imported").length;
      toast.success(`Imported ${n} file${n === 1 ? "" : "s"}`);
      await invalidateData();
      onCommitted?.(r);
    } catch (e) {
      toast.error(`Import failed: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDrag(false);
    void choose([...e.dataTransfer.files]);
  }

  const ready = results?.filter((r) => r.status === "dry_run").length ?? 0;

  return (
    <div className="space-y-4">
      <section
        aria-label="Drop files to import"
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={onDrop}
        className={cn(
          "flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors",
          drag ? "border-series-1 bg-series-1/5" : "border-border",
        )}
      >
        <Upload className="text-muted-foreground size-8" aria-hidden />
        <div>
          <p className="font-medium">
            Drop Efergy CSVs (HH, DD, MM), the spreadsheet or Green Button XML here
          </p>
          <p className="text-muted-foreground text-sm">
            Nothing is saved until you review the dry run and choose Import.
          </p>
        </div>
        <input
          id={inputId}
          ref={input}
          type="file"
          multiple
          accept=".csv,.CSV,.xlsx,.xml"
          className="sr-only"
          aria-label="Choose files to import"
          onChange={(e) => void choose([...(e.target.files ?? [])])}
        />
        <Button variant="outline" onClick={() => input.current?.click()} disabled={busy !== null}>
          {busy === "dry" ? <Loader2 className="animate-spin" /> : <Upload />}
          Choose files
        </Button>
      </section>

      {results ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">
              {committed ? "Import result" : "Dry run: what would change"}
            </h3>
            {!committed ? (
              <Button onClick={commit} disabled={busy !== null || ready === 0}>
                {busy === "commit" ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}
                Import {ready} file{ready === 1 ? "" : "s"}
              </Button>
            ) : null}
          </div>
          <div className="rounded-lg border">
            <Table aria-label="Dry-run diff">
              <TableHeader>
                <TableRow>
                  <TableHead>File</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Sensor</TableHead>
                  <TableHead>Range (device time)</TableHead>
                  <TableHead className="text-right">Rows</TableHead>
                  <TableHead className="text-right">
                    New <InfoTip term="importNew" />
                  </TableHead>
                  <TableHead className="text-right">
                    Identical <InfoTip term="importIdentical" />
                  </TableHead>
                  <TableHead className="text-right">
                    Conflicting <InfoTip term="importConflicting" />
                  </TableHead>
                  <TableHead className="text-right">
                    Duplicates <InfoTip term="duplicate" />
                  </TableHead>
                  <TableHead className="text-right">
                    Dropout h <InfoTip term="dropout" />
                  </TableHead>
                  <TableHead className="text-right">
                    Gap h <InfoTip term="gap" />
                  </TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {results.map((r) => (
                  <TableRow key={r.sha256 + r.filename}>
                    <TableCell className="font-medium">{r.filename}</TableCell>
                    <TableCell>
                      {r.kind
                        ? `${KIND[r.kind]}${r.granularity ? ` · ${GRAN[r.granularity]}` : ""}`
                        : "—"}
                    </TableCell>
                    <TableCell>{r.sensors?.join(", ") ?? "—"}</TableCell>
                    <TableCell className="text-xs">
                      {r.range ? `${r.range.start} → ${r.range.end}` : "—"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {fmtInt(r.diff?.rows)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{fmtInt(r.diff?.new)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {fmtInt(r.diff?.identical)}
                    </TableCell>
                    <TableCell
                      className={cn(
                        "text-right tabular-nums",
                        (r.diff?.conflicting ?? 0) > 0 && "font-semibold",
                      )}
                    >
                      {fmtInt(r.diff?.conflicting)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {fmtInt(r.diff?.duplicatesInFile)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {fmtInt(r.diff?.dropoutHours)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {fmtInt(r.diff?.gapHours)}
                    </TableCell>
                    <TableCell>
                      <StatusBadge r={r} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {results.some((r) => r.summary) ? (
            <ul aria-label="Import summary" className="space-y-1 text-sm">
              {results
                .filter((r) => r.summary)
                .map((r) => (
                  <li
                    key={`s-${r.filename}`}
                    data-testid={`import-summary-${r.filename}`}
                    className="flex items-start gap-2"
                  >
                    <CheckCircle2
                      className={cn(
                        "mt-0.5 size-4 shrink-0",
                        r.status === "imported" ? "text-primary" : "text-muted-foreground",
                      )}
                      aria-hidden
                    />
                    <span className="min-w-0">
                      <b>{r.filename}:</b> {r.summary?.split(" Moved: ")[0]}
                      {r.moved?.length ? <MovedList moved={r.moved} /> : null}
                    </span>
                  </li>
                ))}
            </ul>
          ) : null}
          {results
            .filter((r) => r.message || (r.skippedRows ?? 0) > 0 || (r.errors?.length ?? 0) > 0)
            .map((r) => (
              <p
                key={`m-${r.filename}`}
                className="text-muted-foreground flex items-start gap-2 text-sm"
              >
                <FileWarning className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span>
                  <b className="text-foreground">{r.filename}:</b> {r.message ?? ""}
                  {(r.skippedRows ?? 0) > 0 ? ` ${r.skippedRows} formula-only rows skipped.` : ""}
                  {(r.errors?.length ?? 0) > 0
                    ? ` ${r.errors?.length} lines could not be read (first: line ${r.errors?.[0]?.line}: ${r.errors?.[0]?.message}).`
                    : ""}
                </span>
              </p>
            ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * EFC-9: the months this import changed, from what to what and why. A collapsed list past six,
 * so a first Green Button import (which can move every month) stays readable.
 */
function MovedList({ moved }: { moved: MovedFigure[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? moved : moved.slice(0, 6);
  return (
    <div className="mt-1" data-testid="import-moved">
      <p className="text-muted-foreground text-xs">
        {moved.length} {moved.length === 1 ? "figure" : "figures"} moved:
      </p>
      <ul className="mt-1 space-y-0.5 text-xs tabular-nums">
        {shown.map((m) => (
          <li key={`${m.month}-${m.figure}`}>{m.text}</li>
        ))}
      </ul>
      {moved.length > 6 ? (
        <Button
          variant="link"
          size="sm"
          className="h-auto p-0 text-xs"
          onClick={() => setAll(!all)}
        >
          {all ? "Show fewer" : `Show all ${moved.length}`}
        </Button>
      ) : null}
    </div>
  );
}
