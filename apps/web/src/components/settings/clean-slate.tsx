/**
 * EFC-11: two kinds of clean slate, each with its own confirmation screen built from the live
 * database: "Clear data, keep settings" (deleted / kept, side by side) and "Reset everything"
 * (every value that reverts, current → default; the instance name typed to confirm). Both take
 * a backup first; the result screen names it so the step can be undone by restoring it.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { Eraser, RotateCcw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Loading } from "@/components/empty";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  api,
  type CleanSlateResult,
  type ClearDataPreview,
  type DataCounts,
  type ResetAllPreview,
} from "@/lib/api";
import { invalidateData, queryClient } from "@/lib/queries";
import { field, hint } from "./common";

const COUNT_LABELS: [keyof DataCounts | "sensors", string][] = [
  ["files", "Imported files (and their archived copies)"],
  ["readings", "Readings"],
  ["rawRows", "Raw rows"],
  ["bills", "Hydro One bills"],
  ["conflicts", "Import conflicts"],
  ["qualityIssues", "Data-quality findings"],
  ["overrides", "Manual adjustments"],
  ["sensors", "Sensors (and their settings)"],
];

/** What the backup will be called; the server adds the exact time. */
const backupPattern = (name: string, tag: string) =>
  `coachpotato-${name === "coachpotato" ? "" : `${name}-`}<date-time>-${tag}.zip`;

function Deleted({ counts }: { counts: DataCounts & { sensors?: number } }) {
  return (
    <ul className="space-y-1 text-sm" data-testid="will-delete">
      {COUNT_LABELS.filter(([k]) => counts[k as keyof typeof counts] !== undefined).map(
        ([k, label]) => (
          <li key={k} className="flex justify-between gap-3">
            <span>{label}</span>
            <span className="tabular-nums">
              {(counts[k as keyof typeof counts] ?? 0).toLocaleString()}
            </span>
          </li>
        ),
      )}
    </ul>
  );
}

const refresh = async () => {
  await queryClient.invalidateQueries();
  await invalidateData();
};

function Done({ result, onClose }: { result: CleanSlateResult; onClose: () => void }) {
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Done"
      description="To undo it, restore this backup from the list above."
      closeIcon={false}
      footer={<Button onClick={onClose}>Close</Button>}
    >
      <p className="text-sm">
        Backup: <code data-testid="clean-slate-backup">{result.safetyBackup}</code>
      </p>
    </Dialog>
  );
}

export function CleanSlateCards({ instanceName }: { instanceName: string }) {
  const [open, setOpen] = useState<"clear" | "reset" | null>(null);
  const [result, setResult] = useState<CleanSlateResult | null>(null);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium">Clear data, keep settings</p>
          <p className={hint}>
            Deletes imported files, readings, bills and adjustments. Clocks, rates and every other
            setting stay, so a re-import gives the same numbers.
          </p>
        </div>
        <Button variant="outline" onClick={() => setOpen("clear")}>
          <Eraser /> Clear data…
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium">Reset everything (start from 0)</p>
          <p className={hint}>
            Data and settings back to the defaults. Users and the audit log stay.
          </p>
        </div>
        <Button variant="outline" onClick={() => setOpen("reset")}>
          <RotateCcw /> Reset everything…
        </Button>
      </div>
      {open === "clear" ? (
        <ClearDialog
          instanceName={instanceName}
          onClose={() => setOpen(null)}
          onDone={(r) => {
            setOpen(null);
            setResult(r);
          }}
        />
      ) : null}
      {open === "reset" ? (
        <ResetDialog
          onClose={() => setOpen(null)}
          onDone={(r) => {
            setOpen(null);
            setResult(r);
          }}
        />
      ) : null}
      {result ? <Done result={result} onClose={() => setResult(null)} /> : null}
    </>
  );
}

function ClearDialog({
  instanceName,
  onClose,
  onDone,
}: {
  instanceName: string;
  onClose: () => void;
  onDone: (r: CleanSlateResult) => void;
}) {
  const p = useQuery({
    queryKey: ["maintenance", "clear-data"],
    queryFn: () => api.get<ClearDataPreview>("/api/maintenance/clear-data"),
    gcTime: 0,
  });
  const run = useMutation({
    mutationFn: () => api.post<CleanSlateResult>("/api/maintenance/clear-data", { confirm: true }),
    onSuccess: async (r) => {
      toast.success(`Data cleared. Backup: ${r.safetyBackup}`);
      await refresh();
      onDone(r);
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Clear data, keep settings?"
      className="max-w-3xl"
      description={
        <>
          First a backup is written: <code>{backupPattern(instanceName, "pre-clear-data")}</code>
        </>
      }
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={!p.data || run.isPending}
            onClick={() => run.mutate()}
          >
            {run.isPending ? "Clearing…" : "Clear data"}
          </Button>
        </>
      }
    >
      {p.data ? (
        <div className="grid gap-6 sm:grid-cols-2">
          <section>
            <h3 className="mb-2 text-sm font-semibold">Will be deleted</h3>
            <Deleted counts={p.data.deleted} />
          </section>
          <section>
            <h3 className="mb-2 text-sm font-semibold">Will be kept</h3>
            <ul className="space-y-1 text-sm" data-testid="will-keep">
              {p.data.kept.map((k) => (
                <li key={k.label} className="flex justify-between gap-3">
                  <span>{k.label}</span>
                  <span className="text-muted-foreground text-right">{k.value}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      ) : (
        <Loading />
      )}
    </Dialog>
  );
}

function ResetDialog({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (r: CleanSlateResult) => void;
}) {
  const [name, setName] = useState("");
  const p = useQuery({
    queryKey: ["maintenance", "reset-all"],
    queryFn: () => api.get<ResetAllPreview>("/api/maintenance/reset-all"),
    gcTime: 0,
  });
  const run = useMutation({
    mutationFn: () => api.post<CleanSlateResult>("/api/maintenance/reset-all", { confirm: name }),
    onSuccess: async (r) => {
      toast.success(`Everything reset. Backup: ${r.safetyBackup}`);
      await refresh();
      onDone(r);
    },
    onError: (e) => toast.error(e.message),
  });
  const instance = p.data?.instanceName ?? "";
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Reset everything?"
      className="max-w-3xl"
      description={
        <>
          Data and settings go back to the defaults; users and the audit log stay. First a backup is
          written: <code>{backupPattern(instance, "pre-reset-all")}</code>
        </>
      }
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={!p.data || name.trim() !== instance || run.isPending}
            onClick={() => run.mutate()}
          >
            {run.isPending ? "Resetting…" : "Reset everything"}
          </Button>
        </>
      }
    >
      {p.data ? (
        <div className="grid gap-6 sm:grid-cols-2">
          <section>
            <h3 className="mb-2 text-sm font-semibold">Will be deleted</h3>
            <Deleted counts={p.data.deleted} />
            <h3 className="mt-4 mb-2 text-sm font-semibold">Will be kept</h3>
            <ul className="space-y-1 text-sm">
              {p.data.kept.map((k) => (
                <li key={k.label} className="flex justify-between gap-3">
                  <span>{k.label}</span>
                  <span className="text-muted-foreground">{k.value}</span>
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h3 className="mb-2 text-sm font-semibold">Will revert (current → default)</h3>
            {p.data.reverted.length ? (
              <ul className="space-y-1 text-sm" data-testid="will-revert">
                {p.data.reverted.map((r) => (
                  <li key={r.label}>
                    <span className="font-medium">{r.label}</span>
                    <span className="text-muted-foreground block">
                      {r.current} → {r.default}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground text-sm">Every setting is already a default.</p>
            )}
          </section>
          <div className={`${field} sm:col-span-2`}>
            <Label htmlFor="reset-all-confirm">
              Type the instance name, <b>{instance}</b>, to confirm
            </Label>
            <Input
              id="reset-all-confirm"
              value={name}
              autoComplete="off"
              onChange={(e) => setName(e.target.value)}
            />
          </div>
        </div>
      ) : (
        <Loading />
      )}
    </Dialog>
  );
}
