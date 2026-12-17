/**
 * Backups & maintenance (SPEC §4.10): backups, restore, rebuild, factory reset, audit log.
 * Every destructive action names the automatic backup it takes first.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  Archive,
  Database,
  Download,
  RotateCcw,
  ShieldCheck,
  TriangleAlert,
  Upload,
  Wrench,
} from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { toast } from "sonner";
import { type Col, DataTable } from "@/components/data-table";
import { LoadError, Loading } from "@/components/empty";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, type BackupInfo, type MaintenanceResponse, setCsrf } from "@/lib/api";
import { fmtWhen } from "@/lib/format";
import { invalidateData, q, queryClient } from "@/lib/queries";
import { useSetting } from "@/lib/settings";
import { cn } from "@/lib/utils";
import { CleanSlateCards } from "./clean-slate";
import { field, hint, SettingCard } from "./common";

const REASON: Record<BackupInfo["reason"], string> = {
  manual: "Manual",
  nightly: "Nightly",
  pre_restore: "Before restore",
  pre_reset: "Before factory reset",
  pre_rebuild: "Before rebuild",
  pre_migrate: "Before an upgrade",
  pre_clear_data: "Before clearing data",
  pre_reset_all: "Before reset everything",
  cli: "Command line",
};

export const fmtBytes = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1024 ** 2
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1024 ** 2).toFixed(1)} MB`;

const refreshAll = async () => {
  await queryClient.invalidateQueries();
  await invalidateData();
};

type Pending =
  | { kind: "restore"; backup: BackupInfo }
  | { kind: "upload"; file: File }
  | { kind: "rebuild" }
  | { kind: "reset" }
  | null;

function NightlySettings() {
  const on = useSetting("backup.nightly");
  const hour = useSetting("backup.hour");
  const keep = useSetting("backup.keep");
  const [d, setD] = useState<{ hour: string; keep: string } | null>(null);
  if (on.value === undefined || hour.value === undefined || keep.value === undefined)
    return <Loading />;
  const cur = d ?? { hour: String(hour.value), keep: String(keep.value) };
  return (
    <SettingCard
      title="Nightly backups"
      description="Daily, at or after this hour (Toronto)"
      isDefault={on.isDefault && hour.isDefault && keep.isDefault}
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex h-9 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={on.value}
            onChange={(e) => void on.save(e.target.checked)}
          />
          Enabled
        </label>
        <div className={field}>
          <Label htmlFor="bk-hour">Hour</Label>
          <Input
            id="bk-hour"
            type="number"
            min={0}
            max={23}
            className="w-24"
            value={cur.hour}
            onChange={(e) => setD({ ...cur, hour: e.target.value })}
          />
        </div>
        <div className={field}>
          <Label htmlFor="bk-keep">Keep (nightly)</Label>
          <Input
            id="bk-keep"
            type="number"
            min={1}
            max={365}
            className="w-24"
            value={cur.keep}
            onChange={(e) => setD({ ...cur, keep: e.target.value })}
          />
        </div>
        <Button
          disabled={d === null}
          onClick={() =>
            void Promise.all([hour.save(Number(cur.hour)), keep.save(Number(cur.keep))]).then(() =>
              setD(null),
            )
          }
        >
          Save
        </Button>
      </div>
      <p className={`${hint} mt-2`}>
        Only nightly backups are pruned; manual and safety backups stay until you delete the file.
      </p>
    </SettingCard>
  );
}

/** LOG-1 retention: files older than N days go, then the oldest until the total fits. */
function LogRetentionSettings() {
  const days = useSetting("logs.retentionDays");
  const mb = useSetting("logs.maxMb");
  const [d, setD] = useState<{ days: string; mb: string } | null>(null);
  if (days.value === undefined || mb.value === undefined) return <Loading />;
  const cur = d ?? { days: String(days.value), mb: String(mb.value) };
  return (
    <SettingCard
      title="Log retention"
      description="Server and browser logs · the audit log is permanent"
      isDefault={days.isDefault && mb.isDefault}
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className={field}>
          <Label htmlFor="log-days">Keep (days)</Label>
          <Input
            id="log-days"
            type="number"
            min={1}
            max={365}
            className="w-24"
            value={cur.days}
            onChange={(e) => setD({ ...cur, days: e.target.value })}
          />
        </div>
        <div className={field}>
          <Label htmlFor="log-mb">At most (MB)</Label>
          <Input
            id="log-mb"
            type="number"
            min={5}
            max={2000}
            className="w-28"
            value={cur.mb}
            onChange={(e) => setD({ ...cur, mb: e.target.value })}
          />
        </div>
        <Button
          aria-label="Save log retention"
          disabled={d === null}
          onClick={() =>
            void Promise.all([
              Number(cur.days) !== days.value ? days.save(Number(cur.days)) : null,
              Number(cur.mb) !== mb.value ? mb.save(Number(cur.mb)) : null,
            ]).then(() => setD(null))
          }
        >
          Save
        </Button>
      </div>
    </SettingCard>
  );
}

/**
 * The database as a .sqlite file for other tools. Without credentials by default; a full copy
 * (password hashes, sessions) only when asked, with a warning. Audited by the server.
 */
function DatabaseDownload() {
  const [open, setOpen] = useState(false);
  const [copy, setCopy] = useState<"without-credentials" | "full">("without-credentials");
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <Database /> Download database (.sqlite)
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Download the database"
        description="A consistent copy of the live database as one .sqlite file, for DB Browser for SQLite, Datasette or your own scripts. docs/DATA-MODEL.md describes every table."
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button asChild>
              <a
                href={`/api/maintenance/database?copy=${copy}`}
                download
                onClick={() => setTimeout(() => setOpen(false), 0)}
              >
                <Download /> Download
              </a>
            </Button>
          </>
        }
      >
        <fieldset className="grid gap-3 text-sm">
          <legend className="sr-only">What to include</legend>
          <label className="flex items-start gap-2">
            <input
              type="radio"
              name="db-copy"
              className="mt-1"
              checked={copy === "without-credentials"}
              onChange={() => setCopy("without-credentials")}
            />
            <span>
              <b>Without credentials</b> (recommended)
              <span className={`${hint} block`}>
                Password hashes, sessions, invite and reset links and their security tokens are
                blanked. Everything else is there.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input
              type="radio"
              name="db-copy"
              className="mt-1"
              checked={copy === "full"}
              onChange={() => setCopy("full")}
            />
            <span>
              <b>Full copy</b>
              <span className={`${hint} block`}>Exactly as stored, credentials included.</span>
            </span>
          </label>
          {copy === "full" ? (
            <Alert variant="warning" data-testid="db-full-warning">
              <AlertTitle>Keep this file private</AlertTitle>
              <AlertDescription>
                It holds every user's password hash and the session tokens of everyone signed in
                now: anyone with the file could try to crack the passwords or use a session until it
                expires. To restore Coach Potato, use a backup instead.
              </AlertDescription>
            </Alert>
          ) : null}
        </fieldset>
      </Dialog>
    </>
  );
}

/** Where backups go, whether a second copy is set up, and how the last nightly run went. */
/** A warning in text ink with the status colour on its icon (never colour alone). */
function Warning({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex items-start gap-1.5", className)}>
      <TriangleAlert className="text-status-warning mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </span>
  );
}

function BackupStatus({ info }: { info: MaintenanceResponse["info"] }) {
  const run = info.nightly.lastRun;
  return (
    <dl
      className="mb-4 grid gap-1.5 text-sm sm:grid-cols-[max-content_1fr] sm:gap-x-4"
      data-testid="backup-status"
    >
      <dt className="text-muted-foreground">Backups go to</dt>
      <dd>
        <code className="break-all">{info.backupsDir}</code>
      </dd>
      <dt className="text-muted-foreground">Second copy</dt>
      <dd data-testid="backup-copy">
        {info.backupCopyDir ? (
          <>
            <code className="break-all">{info.backupCopyDir}</code>: every new backup is also copied
            there
          </>
        ) : (
          <Warning>
            Not set — backups live only in appdata; map /backup-copy to another share
          </Warning>
        )}
      </dd>
      <dt className="text-muted-foreground">Last nightly</dt>
      <dd data-testid="backup-nightly">
        {!run ? (
          info.nightly.enabled ? (
            `None yet; the first runs at ${String(info.nightly.hour).padStart(2, "0")}:00`
          ) : (
            "Nightly backups are off"
          )
        ) : run.ok ? (
          <>
            {fmtWhen(run.at)} · <Badge variant="good">OK</Badge> {run.filename}
            {run.copyError ? (
              <Warning className="flex">The second copy failed: {run.copyError}</Warning>
            ) : null}
          </>
        ) : (
          <>
            {fmtWhen(run.at)} · <Badge variant="critical">Failed</Badge>{" "}
            <span className="break-words">{run.error}</span>
            <span className="text-muted-foreground block">
              It's retried every few minutes until it works.
            </span>
          </>
        )}
      </dd>
    </dl>
  );
}

export function MaintenanceSettings() {
  const m = useQuery(q.maintenance());
  const navigate = useNavigate();
  const [pending, setPending] = useState<Pending>(null);
  const [confirmName, setConfirmName] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const [verify, setVerify] = useState<{
    ok: boolean;
    rows: number;
    brokenAt?: { id: number; reason: string };
  } | null>(null);

  const backup = useMutation({
    mutationFn: () => api.post<BackupInfo>("/api/backups"),
    onSuccess: async (b) => {
      toast.success(`Backup written: ${b.filename}`);
      await queryClient.invalidateQueries({ queryKey: ["maintenance"] });
    },
    onError: (e) => toast.error(e.message),
  });
  const run = useMutation({
    mutationFn: async (p: NonNullable<Pending>) => {
      switch (p.kind) {
        case "restore":
          return api.post<{ safetyBackup: string }>(
            `/api/backups/${encodeURIComponent(p.backup.filename)}/restore`,
            { confirm: true },
          );
        case "upload":
          return api.upload<{ safetyBackup: string }>(
            "/api/backups/restore-upload?confirm=true",
            p.file,
          );
        case "rebuild":
          return api.post<{
            safetyBackup: string;
            unchanged: boolean;
            rows: number;
            files: number;
          }>("/api/maintenance/rebuild", { confirm: true });
        case "reset":
          return api.post<{ safetyBackup: string }>("/api/maintenance/factory-reset", {
            confirm: confirmName,
          });
      }
    },
    onSuccess: async (r, p) => {
      setPending(null);
      setConfirmName("");
      if (p.kind === "reset") {
        setCsrf(null);
        queryClient.clear();
        toast.success(`Factory reset done. Safety backup: ${r.safetyBackup}`);
        await navigate({ to: "/setup" });
        return;
      }
      if (p.kind === "rebuild") {
        const x = r as { unchanged: boolean; rows: number; files: number; safetyBackup: string };
        toast.success(
          `Rebuilt ${x.rows.toLocaleString()} rows from ${x.files} files: ${x.unchanged ? "identical to before" : "the data changed"}. Safety backup: ${x.safetyBackup}`,
        );
      } else {
        toast.success(`Restored. Your previous state is in ${r.safetyBackup}`);
      }
      await refreshAll();
    },
    onError: (e) => toast.error(e.message),
  });

  if (m.isPending) return <Loading />;
  if (m.isError) return <LoadError error={m.error} />;
  const { info, backups } = m.data;

  const cols: Col<BackupInfo>[] = [
    { id: "when", header: "Made", value: (b) => b.createdAt, cell: (b) => fmtWhen(b.createdAt) },
    {
      id: "reason",
      header: "Why",
      value: (b) => REASON[b.reason],
      cell: (b) => <Badge variant="outline">{REASON[b.reason]}</Badge>,
    },
    { id: "by", header: "By", value: (b) => b.createdBy },
    {
      id: "size",
      header: "Size",
      numeric: true,
      value: (b) => b.zip.size,
      cell: (b) => fmtBytes(b.zip.size),
    },
    { id: "version", header: "Version", value: (b) => b.appVersion },
    {
      id: "actions",
      header: "",
      value: (b) => b.filename,
      cell: (b) => (
        <span className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" asChild>
            <a
              href={`/api/backups/${encodeURIComponent(b.filename)}/download`}
              download
              aria-label={`Download ${b.filename}`}
            >
              <Download />
            </a>
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setPending({ kind: "restore", backup: b })}
          >
            <RotateCcw /> Restore
          </Button>
        </span>
      ),
    },
  ];

  const dialog = (() => {
    if (!pending) return null;
    const auto = (
      <p className="text-sm">
        First, a <b>safety backup</b> of everything as it is now is written to the backups folder,
        so this can be undone by restoring it.
      </p>
    );
    const common = {
      open: true,
      onOpenChange: (o: boolean) => !o && setPending(null),
    };
    const cancel = (
      <Button variant="outline" onClick={() => setPending(null)}>
        Cancel
      </Button>
    );
    if (pending.kind === "restore" || pending.kind === "upload") {
      const name =
        pending.kind === "restore"
          ? `the backup from ${fmtWhen(pending.backup.createdAt)}`
          : pending.file.name;
      return (
        <Dialog
          {...common}
          title="Restore a backup?"
          description={`Replaces all data, settings, overrides, users and the audit log with ${name}.`}
          footer={
            <>
              {cancel}
              <Button
                variant="destructive"
                onClick={() => run.mutate(pending)}
                disabled={run.isPending}
              >
                {run.isPending ? "Restoring…" : "Restore"}
              </Button>
            </>
          }
        >
          {auto}
          <p className="text-muted-foreground text-sm">
            Users come from the backup too: you may need to sign in again with the password you had
            then.
          </p>
        </Dialog>
      );
    }
    if (pending.kind === "rebuild")
      return (
        <Dialog
          {...common}
          title="Rebuild from raw files?"
          description="Throws away every derived reading and data-quality finding, re-reads each archived file in import order (checking its SHA-256), and derives everything again. Overrides, settings and users stay."
          footer={
            <>
              {cancel}
              <Button onClick={() => run.mutate(pending)} disabled={run.isPending}>
                {run.isPending ? "Rebuilding…" : "Rebuild"}
              </Button>
            </>
          }
        >
          {auto}
        </Dialog>
      );
    return (
      <Dialog
        {...common}
        title="Factory reset?"
        description="Deletes all data, archived files, settings, overrides, users and the audit log. Coach Potato starts over at the setup wizard."
        footer={
          <>
            {cancel}
            <Button
              variant="destructive"
              disabled={confirmName.trim() !== info.instanceName || run.isPending}
              onClick={() => run.mutate(pending)}
            >
              {run.isPending ? "Resetting…" : "Erase everything"}
            </Button>
          </>
        }
      >
        {auto}
        <div className={field}>
          <Label htmlFor="reset-confirm">
            Type the instance name, <b>{info.instanceName}</b>, to confirm
          </Label>
          <Input
            id="reset-confirm"
            value={confirmName}
            autoComplete="off"
            onChange={(e) => setConfirmName(e.target.value)}
          />
        </div>
      </Dialog>
    );
  })();

  return (
    <div className="grid gap-4">
      <SettingCard
        title="Backups"
        description={
          <>
            Database {fmtBytes(info.databaseBytes)} · {info.rawFiles} raw files (
            {fmtBytes(info.rawBytes)})
          </>
        }
      >
        <BackupStatus info={info} />
        <div className="mb-3 flex flex-wrap gap-2">
          <Button onClick={() => backup.mutate()} disabled={backup.isPending}>
            <Archive /> {backup.isPending ? "Backing up…" : "Back up now"}
          </Button>
          <Button variant="outline" onClick={() => fileRef.current?.click()}>
            <Upload /> Restore from a file…
          </Button>
          <DatabaseDownload />
          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            aria-label="Backup file to restore"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) setPending({ kind: "upload", file: f });
              e.target.value = "";
            }}
          />
        </div>
        {backups.length ? (
          <DataTable rows={backups} cols={cols} label="Backups" />
        ) : (
          <p className="text-muted-foreground text-sm">No backups yet.</p>
        )}
      </SettingCard>

      <NightlySettings />
      <LogRetentionSettings />

      <SettingCard title="Audit log" description="A hash chain: any edit breaks it">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            onClick={async () => setVerify(await api.get("/api/audit/verify"))}
          >
            <ShieldCheck /> Verify the chain
          </Button>
          <Button variant="outline" asChild>
            <a href="/api/audit/export.csv" download>
              <Download /> Export CSV
            </a>
          </Button>
          {verify ? (
            verify.ok ? (
              <Badge variant="good">Intact: {verify.rows.toLocaleString()} rows</Badge>
            ) : (
              <Badge variant="critical">
                Broken at row {verify.brokenAt?.id} ({verify.brokenAt?.reason})
              </Badge>
            )
          ) : null}
        </div>
      </SettingCard>

      <SettingCard
        title="Repair and start over"
        description="Rarely needed. Each takes a safety backup first."
      >
        <div className="grid gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-medium">Rebuild from raw files</p>
              <p className={hint}>
                Re-derives all readings and findings from the archived originals.
              </p>
            </div>
            <Button variant="outline" onClick={() => setPending({ kind: "rebuild" })}>
              <Wrench /> Rebuild…
            </Button>
          </div>
          <CleanSlateCards instanceName={info.instanceName} />
          <Alert variant="destructive">
            <AlertTitle>Factory reset</AlertTitle>
            <AlertDescription>
              <span>
                Erases everything, users and the audit log too, and returns to the setup wizard.
              </span>
              <Button
                className="mt-2 w-fit"
                variant="destructive"
                size="sm"
                onClick={() => setPending({ kind: "reset" })}
              >
                Factory reset…
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      </SettingCard>
      <p className={hint}>
        Command line (inside the container): <code>coachpotato backup</code>,{" "}
        <code>coachpotato restore &lt;file&gt;</code>, <code>coachpotato rebuild</code>,{" "}
        <code>coachpotato reset-admin-password</code>,{" "}
        <code>coachpotato factory-reset --confirm &lt;name&gt;</code>. App {info.appVersion}, schema{" "}
        {info.migrations}.
      </p>
      {dialog}
    </div>
  );
}

/** For editors: rebuild only (backups, restore, factory reset and the audit log are admin-only). */
export function RebuildCard() {
  const [open, setOpen] = useState(false);
  const run = useMutation({
    mutationFn: () =>
      api.post<{ safetyBackup: string; unchanged: boolean; rows: number; files: number }>(
        "/api/maintenance/rebuild",
        { confirm: true },
      ),
    onSuccess: async (x) => {
      setOpen(false);
      toast.success(
        `Rebuilt ${x.rows.toLocaleString()} rows from ${x.files} files: ${x.unchanged ? "identical to before" : "the data changed"}.`,
      );
      await refreshAll();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <SettingCard title="Repair" description="Takes a safety backup first">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium">Rebuild from raw files</p>
          <p className={hint}>Re-derives all readings and findings from the archived originals.</p>
        </div>
        <Button variant="outline" onClick={() => setOpen(true)}>
          <Wrench /> Rebuild…
        </Button>
      </div>
      {open ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setOpen(false)}
          title="Rebuild from raw files?"
          description="Throws away every derived reading and data-quality finding, re-reads each archived file in import order (checking its SHA-256), and derives everything again. Overrides, settings and users stay."
          footer={
            <>
              <Button variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button onClick={() => run.mutate()} disabled={run.isPending}>
                {run.isPending ? "Rebuilding…" : "Rebuild"}
              </Button>
            </>
          }
        />
      ) : null}
    </SettingCard>
  );
}
