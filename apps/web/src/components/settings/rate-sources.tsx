/**
 * SPEC §4.15: rate sources (RS-1), templates with Test / Save / import / export (RS-2, RS-3) and
 * "Check for rate updates" with a diff to approve (RS-4). Admin only. The app fetches the web
 * only from the Test and Check buttons here.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Download,
  ExternalLink,
  FlaskConical,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { InfoTip } from "@/components/info-tip";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import {
  api,
  type RateChange,
  type RateCheck,
  type RateRun,
  type RateSourceView,
  type ValueCheck,
} from "@/lib/api";
import { invalidateData, q, queryClient } from "@/lib/queries";
import { field, hint, SettingCard } from "./common";

const KEY_LABEL: Record<string, string> = {
  tou: "TOU",
  ulo: "ULO",
  tiered: "Tiered",
  UR: "UR",
  R1: "R1",
  R2: "R2",
};

/** Field names as the Tariffs and Delivery rates tabs show them. */
const FIELD_LABEL: Record<string, string> = {
  off: "off-peak",
  mid: "mid-peak",
  on: "on-peak",
  ultra_low: "ultra-low",
  tier1: "tier 1",
  tier2: "tier 2",
  serviceChargeMonthly: "service charge $/mo",
  distributionCentsPerKwh: "distribution ¢/kWh",
  transmissionNetworkCentsPerKwh: "transmission network ¢/kWh",
  transmissionConnectionCentsPerKwh: "transmission connection ¢/kWh",
  lossFactor: "loss factor",
  wmsCentsPerKwh: "WMS ¢/kWh",
  rrrpCentsPerKwh: "RRRP ¢/kWh",
  smeMonthly: "smart meter entity $/mo",
  sssAdminMonthly: "standard supply admin $/mo",
  drpCapMonthly: "DRP cap $/mo",
};

const KIND: Record<
  RateChange["kind"],
  { label: string; variant: "good" | "warning" | "outline" | "secondary" }
> = {
  new: { label: "New", variant: "good" },
  changed: { label: "Changed", variant: "warning" },
  "end-dated": { label: "End-dated", variant: "secondary" },
  unchanged: { label: "Unchanged", variant: "outline" },
};

const span = (from: string, to: string | null) => `${from} → ${to ?? "open"}`;
const num = (v: number | null | undefined) => (v === null || v === undefined ? "—" : String(v));
const refresh = async () => {
  await queryClient.invalidateQueries({ queryKey: ["rate-sources"] });
  await queryClient.invalidateQueries({ queryKey: ["settings"] });
  await invalidateData();
};

/** What a change does, in one line: changed values, or every value of a new row. */
function changeDetail(c: RateChange): string {
  if (c.kind === "end-dated") return `ends ${c.effectiveTo} (was ${c.beforeEffectiveTo ?? "open"})`;
  if (c.kind === "changed") {
    const moved = c.fields.filter((f) => f.before !== f.after);
    const parts = moved.map(
      (f) => `${FIELD_LABEL[f.name] ?? f.name} ${num(f.before)} → ${num(f.after)}`,
    );
    if (c.beforeEffectiveTo !== c.effectiveTo)
      parts.push(`end ${c.beforeEffectiveTo ?? "open"} → ${c.effectiveTo ?? "open"}`);
    return parts.join(" · ");
  }
  if (c.kind === "unchanged") return "same as stored";
  return c.fields
    .map((f) => `${FIELD_LABEL[f.name] ?? f.name} ${num(f.after)}${f.kept ? " (kept)" : ""}`)
    .join(" · ");
}

function ChangeTable({ changes, testid }: { changes: RateChange[]; testid?: string }) {
  if (!changes.length) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm" data-testid={testid}>
        <thead className="text-muted-foreground text-left text-xs">
          <tr>
            <th className="py-1 pr-3 font-medium">Change</th>
            <th className="py-1 pr-3 font-medium">Row</th>
            <th className="py-1 pr-3 font-medium whitespace-nowrap">Effective</th>
            <th className="py-1 font-medium">Values</th>
          </tr>
        </thead>
        <tbody>
          {changes.map((c) => (
            <tr key={`${c.kind}-${c.key}-${c.effectiveFrom}`} className="border-t align-top">
              <td className="py-1.5 pr-3">
                <Badge variant={KIND[c.kind].variant}>{KIND[c.kind].label}</Badge>
              </td>
              <td className="py-1.5 pr-3 font-medium">{KEY_LABEL[c.key] ?? c.key}</td>
              <td className="py-1.5 pr-3 whitespace-nowrap tabular-nums">
                {span(c.effectiveFrom, c.effectiveTo)}
              </td>
              <td className="py-1.5 tabular-nums">{changeDetail(c)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ChecksTable({ checks }: { checks: ValueCheck[] }) {
  return (
    <div className="max-h-72 overflow-auto">
      <table className="w-full text-sm" data-testid="rate-test-checks">
        <thead className="text-muted-foreground bg-card sticky top-0 text-left text-xs">
          <tr>
            <th className="py-1 pr-3 font-medium">Row</th>
            <th className="py-1 pr-3 font-medium">Field</th>
            <th className="py-1 pr-3 font-medium">On the page</th>
            <th className="py-1 pr-3 font-medium">Value</th>
            <th className="py-1 pr-3 font-medium">Range</th>
            <th className="py-1 font-medium">Check</th>
          </tr>
        </thead>
        <tbody>
          {checks.map((c) => (
            <tr key={`${c.key}-${c.field}`} className="border-t align-top">
              <td className="py-1 pr-3">{KEY_LABEL[c.key] ?? c.key}</td>
              <td className="py-1 pr-3">{FIELD_LABEL[c.field] ?? c.field}</td>
              <td className="text-muted-foreground py-1 pr-3">{c.raw || "—"}</td>
              <td className="py-1 pr-3 tabular-nums">{num(c.value)}</td>
              <td className="py-1 pr-3 whitespace-nowrap tabular-nums">
                {c.range[0]}–{c.range[1]}
              </td>
              <td className="py-1">
                {c.ok ? (
                  <Badge variant="good">OK</Badge>
                ) : (
                  <span className="text-status-critical">{c.problem}</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Plain-words failure for a source; never a stack trace. */
function RunError({ run }: { run: RateRun }) {
  return (
    <Alert variant="destructive" data-testid="rate-error">
      <AlertTitle>{run.name}: not read, nothing will change</AlertTitle>
      <AlertDescription className="break-words">{run.error}</AlertDescription>
    </Alert>
  );
}

function CheckCard() {
  const [result, setResult] = useState<RateCheck | null>(null);
  const [chosen, setChosen] = useState<number[]>([]);
  const check = useMutation({
    mutationFn: () => api.post<RateCheck>("/api/rates/check"),
    onSuccess: (r) => {
      setResult(r);
      setChosen(r.sources.filter((s) => s.ok && s.hasChanges).map((s) => s.sourceId as number));
    },
    onError: (e) => toast.error(e.message),
  });
  const apply = useMutation({
    mutationFn: () =>
      api.post<{ applied: RateChange[] }>("/api/rates/apply", {
        checkId: result?.checkId,
        sourceIds: chosen,
      }),
    onSuccess: async (r) => {
      toast.success(`Applied ${r.applied.length} change${r.applied.length === 1 ? "" : "s"}`);
      setResult(null);
      await refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const pending = result?.sources.filter((s) => chosen.includes(s.sourceId as number)) ?? [];
  const count = pending.reduce(
    (n, s) => n + s.changes.filter((c) => c.kind !== "unchanged").length,
    0,
  );
  return (
    <SettingCard
      title="Check for rate updates"
      description={
        <>
          Reads the enabled sources below and compares them with the stored prices and delivery
          rates. This button and Test are the only times Coach Potato goes online.{" "}
          <InfoTip term="rateCheck" />
        </>
      }
    >
      <div className="grid gap-4">
        <div>
          <Button
            onClick={() => check.mutate()}
            disabled={check.isPending}
            data-testid="rate-check"
          >
            <RefreshCw className={check.isPending ? "animate-spin" : undefined} />
            {check.isPending ? "Checking…" : "Check for rate updates"}
          </Button>
        </div>
        {result ? (
          <div className="grid gap-4" data-testid="rate-check-result">
            <p className={hint}>Checked {result.checkedOn}. Nothing has changed yet.</p>
            {result.sources.map((s) => (
              <div
                key={s.sourceId ?? s.url}
                className="grid gap-2 rounded-md border p-3"
                data-testid="rate-check-source"
              >
                <div className="flex flex-wrap items-center gap-2">
                  {s.ok && s.hasChanges ? (
                    <input
                      type="checkbox"
                      aria-label={`Apply ${s.name}`}
                      checked={chosen.includes(s.sourceId as number)}
                      onChange={(e) =>
                        setChosen((c) =>
                          e.target.checked
                            ? [...c, s.sourceId as number]
                            : c.filter((x) => x !== s.sourceId),
                        )
                      }
                    />
                  ) : null}
                  <span className="font-medium">{s.name}</span>
                  {!s.ok ? (
                    <Badge variant="critical">Failed</Badge>
                  ) : s.hasChanges ? (
                    <Badge variant="warning">Changes</Badge>
                  ) : (
                    <Badge variant="good">Up to date</Badge>
                  )}
                  <a
                    href={s.fetchedUrl ?? s.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="text-muted-foreground inline-flex items-center gap-1 text-xs break-all underline-offset-2 hover:underline"
                  >
                    {s.fetchedUrl ?? s.url} <ExternalLink className="size-3" />
                  </a>
                </div>
                {s.ok ? (
                  <ChangeTable changes={s.changes} testid="rate-changes" />
                ) : (
                  <RunError run={s} />
                )}
              </div>
            ))}
            {result.sources.length === 0 ? <p className={hint}>No source is enabled.</p> : null}
            {result.sources.some((s) => s.ok && s.hasChanges) ? (
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  onClick={() => apply.mutate()}
                  disabled={!count || apply.isPending}
                  data-testid="rate-apply"
                >
                  Apply {count} change{count === 1 ? "" : "s"}
                </Button>
                <span className={hint}>
                  Applied rows are marked verified and name the page and today's date.
                </span>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </SettingCard>
  );
}

const pretty = (t: unknown) => JSON.stringify(t, null, 2);
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "source";

function TemplateDialog({ source, onClose }: { source: RateSourceView; onClose: () => void }) {
  const [details, setDetails] = useState({
    name: source.name,
    url: source.url,
    enabled: source.enabled,
  });
  const [text, setText] = useState(pretty(source.template));
  const [note, setNote] = useState("");
  const [run, setRun] = useState<RateRun | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const parsed = (() => {
    try {
      return { ok: true as const, value: JSON.parse(text) as unknown };
    } catch (e) {
      return { ok: false as const, error: (e as Error).message };
    }
  })();
  const test = useMutation({
    mutationFn: () =>
      api.post<RateRun>(`/api/rates/sources/${source.id}/test`, {
        template: parsed.ok ? parsed.value : null,
      }),
    onSuccess: setRun,
    onError: (e) => toast.error(e.message),
  });
  const save = useMutation({
    mutationFn: () =>
      api.post<RateSourceView>(`/api/rates/sources/${source.id}/template`, {
        template: parsed.ok ? parsed.value : null,
        note: note || null,
      }),
    onSuccess: async (s) => {
      toast.success(`Saved as version ${s.version}`);
      setNote("");
      await refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const saveDetails = useMutation({
    mutationFn: () => api.put<RateSourceView>(`/api/rates/sources/${source.id}`, details),
    onSuccess: async () => {
      toast.success("Saved");
      await refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const exportFile = () => {
    const blob = new Blob([`${text.trim()}\n`], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${slug(details.name)}.rate-template.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const importFile = async (f: File | undefined) => {
    if (!f) return;
    const body = await f.text();
    try {
      setText(pretty(JSON.parse(body)));
      setRun(null);
      toast.success(`Loaded ${f.name}; Test it, then Save`);
    } catch {
      toast.error(`${f.name} isn't JSON`);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Rate source: ${source.name}`}
      className="max-w-4xl"
      description="Edit the template, paste one, or import a file. Test reads the page and shows what it finds without saving anything."
    >
      <div className="grid gap-4">
        <div className="grid gap-3 sm:grid-cols-[1fr_2fr_auto_auto] sm:items-end">
          <div className={field}>
            <Label htmlFor="rs-name">Name</Label>
            <Input
              id="rs-name"
              value={details.name}
              onChange={(e) => setDetails({ ...details, name: e.target.value })}
            />
          </div>
          <div className={field}>
            <Label htmlFor="rs-url">Address (https only)</Label>
            <Input
              id="rs-url"
              value={details.url}
              onChange={(e) => setDetails({ ...details, url: e.target.value })}
            />
          </div>
          <label className="flex items-center gap-2 pb-2 text-sm">
            <input
              type="checkbox"
              checked={details.enabled}
              onChange={(e) => setDetails({ ...details, enabled: e.target.checked })}
            />
            Enabled
          </label>
          <Button
            variant="outline"
            onClick={() => saveDetails.mutate()}
            disabled={saveDetails.isPending}
          >
            Save details
          </Button>
        </div>
        <div className={field}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor="rs-template">
              Template <InfoTip term="rateTemplate" />
            </Label>
            <div className="flex flex-wrap items-center gap-2">
              <Select
                aria-label="Load a saved version"
                value=""
                onChange={(e) => {
                  const v = source.versions.find((x) => x.version === Number(e.target.value));
                  if (!v) return;
                  setText(pretty(v.template));
                  setRun(null);
                  toast.info(`Loaded v${v.version}; Save it to make it the one in use`);
                }}
              >
                <option value="">Load a version (v{source.version} in use)</option>
                {source.versions.map((v) => (
                  <option key={v.version} value={v.version}>
                    v{v.version} · {v.savedAt.slice(0, 10)} · {v.savedBy}
                    {v.note ? ` · ${v.note}` : ""}
                  </option>
                ))}
              </Select>
              <Button size="sm" variant="outline" onClick={() => file.current?.click()}>
                <Upload /> Import
              </Button>
              <input
                ref={file}
                type="file"
                accept="application/json,.json"
                className="hidden"
                data-testid="rate-template-file"
                onChange={(e) => void importFile(e.target.files?.[0])}
              />
              <Button size="sm" variant="outline" onClick={exportFile}>
                <Download /> Export
              </Button>
            </div>
          </div>
          <textarea
            id="rs-template"
            spellCheck={false}
            className="border-input bg-background min-h-72 w-full rounded-md border p-2 font-mono text-xs"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setRun(null);
            }}
          />
          {parsed.ok ? null : (
            <p className="text-status-critical text-xs">Not valid JSON: {parsed.error}</p>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Button
            onClick={() => test.mutate()}
            disabled={!parsed.ok || test.isPending}
            data-testid="rate-test"
          >
            <FlaskConical /> {test.isPending ? "Testing…" : "Test"}
          </Button>
          <div className={`${field} min-w-56 flex-1`}>
            <Label htmlFor="rs-note">Note for this version (optional)</Label>
            <Input
              id="rs-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={200}
            />
          </div>
          <Button
            variant="outline"
            onClick={() => save.mutate()}
            disabled={!parsed.ok || save.isPending}
            data-testid="rate-save"
          >
            Save as v{(source.versions[0]?.version ?? 0) + 1}
          </Button>
        </div>
        {run ? (
          <div className="grid gap-3" data-testid="rate-test-result">
            {run.ok ? (
              <Alert>
                <AlertTitle>Parsed completely. Nothing was saved.</AlertTitle>
                <AlertDescription>
                  {run.parse?.checks.length} values passed validation
                  {run.fetchedUrl && run.fetchedUrl !== run.url
                    ? ` (read from ${run.fetchedUrl})`
                    : ""}
                  .
                </AlertDescription>
              </Alert>
            ) : (
              <RunError run={run} />
            )}
            {run.parse?.checks.length ? <ChecksTable checks={run.parse.checks} /> : null}
            <ChangeTable changes={run.changes} testid="rate-test-changes" />
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

const NEW_TEMPLATE = {
  schema: 1,
  target: "rpp",
  sourceType: "html-table",
  effectiveFrom: { pattern: "effective ([A-Za-z]+ \\d{1,2}, \\d{4})", format: "MMMM d, yyyy" },
  effectiveTo: { rule: "open" },
  blocks: [
    {
      locator: { selector: "table", index: 0 },
      records: [
        {
          key: "tiered",
          fields: {
            tier1: {
              value: { row: "^Tier 1", column: "Price", unit: "cents_per_kwh" },
              range: [3, 40],
            },
            tier2: {
              value: { row: "^Tier 2", column: "Price", unit: "cents_per_kwh" },
              range: [3, 40],
            },
          },
        },
      ],
    },
  ],
};

function AddDialog({ onClose }: { onClose: () => void }) {
  const [d, setD] = useState({ name: "", url: "https://", enabled: false });
  const [text, setText] = useState(pretty(NEW_TEMPLATE));
  const add = useMutation({
    mutationFn: () =>
      api.post<RateSourceView>("/api/rates/sources", { ...d, template: JSON.parse(text) }),
    onSuccess: async () => {
      toast.success("Added; open it to Test the template");
      await refresh();
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Add a rate source"
      className="max-w-2xl"
      description="Paste a template (or start from the example). It starts disabled; Test it before enabling."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => add.mutate()} disabled={add.isPending || !d.name.trim()}>
            Add
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <div className={field}>
          <Label htmlFor="rs-new-name">Name</Label>
          <Input
            id="rs-new-name"
            value={d.name}
            onChange={(e) => setD({ ...d, name: e.target.value })}
          />
        </div>
        <div className={field}>
          <Label htmlFor="rs-new-url">Address (https only)</Label>
          <Input
            id="rs-new-url"
            value={d.url}
            onChange={(e) => setD({ ...d, url: e.target.value })}
          />
        </div>
        <div className={field}>
          <Label htmlFor="rs-new-template">Template</Label>
          <textarea
            id="rs-new-template"
            spellCheck={false}
            className="border-input bg-background min-h-56 w-full rounded-md border p-2 font-mono text-xs"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
      </div>
    </Dialog>
  );
}

function SourcesCard() {
  const r = useQuery(q.rateSources());
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const remove = useMutation({
    mutationFn: (id: number) => api.del(`/api/rates/sources/${id}`),
    onSuccess: async () => {
      toast.success("Removed");
      await refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const toggle = useMutation({
    mutationFn: (s: RateSourceView) =>
      api.put(`/api/rates/sources/${s.id}`, { name: s.name, url: s.url, enabled: !s.enabled }),
    onSuccess: refresh,
    onError: (e) => toast.error(e.message),
  });
  const sources = r.data?.sources ?? [];
  const current = sources.find((s) => s.id === open);
  return (
    <SettingCard
      title="Rate sources"
      description={
        <>
          The pages a check reads, each with a template that says where the rates are.{" "}
          <InfoTip term="rateSources" />
        </>
      }
    >
      <div className="grid gap-3">
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="rate-sources">
            <thead className="text-muted-foreground text-left text-xs">
              <tr>
                <th className="py-1 pr-3 font-medium">Enabled</th>
                <th className="py-1 pr-3 font-medium">Source</th>
                <th className="hidden py-1 pr-3 font-medium sm:table-cell">Fills</th>
                <th className="py-1 pr-3 font-medium">Template</th>
                <th className="py-1 font-medium" />
              </tr>
            </thead>
            <tbody>
              {sources.map((s) => (
                <tr key={s.id} className="border-t align-top">
                  <td className="py-2 pr-3">
                    <input
                      type="checkbox"
                      aria-label={`Enable ${s.name}`}
                      checked={s.enabled}
                      onChange={() => toggle.mutate(s)}
                    />
                  </td>
                  <td className="min-w-48 py-2 pr-3">
                    <div className="font-medium">{s.name}</div>
                    <a
                      href={s.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="text-muted-foreground text-xs break-all underline-offset-2 hover:underline"
                    >
                      {s.url}
                    </a>
                  </td>
                  <td className="hidden py-2 pr-3 whitespace-nowrap sm:table-cell">
                    {s.template.target === "rpp" ? "Tariffs (RPP prices)" : "Delivery rates"}
                  </td>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    v{s.version}{" "}
                    <span className={hint}>
                      {s.updatedBy === "seed"
                        ? "built-in"
                        : `${s.updatedBy}, ${s.updatedAt.slice(0, 10)}`}
                    </span>
                  </td>
                  <td className="py-2 text-right whitespace-nowrap">
                    <Button size="sm" variant="outline" onClick={() => setOpen(s.id)}>
                      Edit &amp; test
                    </Button>{" "}
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove ${s.name}`}
                      onClick={() => {
                        if (window.confirm(`Remove “${s.name}” and its template versions?`))
                          remove.mutate(s.id);
                      }}
                    >
                      <Trash2 />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Plus /> Add source
          </Button>
        </div>
      </div>
      {current ? (
        <TemplateDialog
          key={`${current.id}-${current.version}`}
          source={current}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {adding ? <AddDialog onClose={() => setAdding(false)} /> : null}
    </SettingCard>
  );
}

export function RateSourceSettings() {
  return (
    <div className="grid gap-5">
      <CheckCard />
      <SourcesCard />
    </div>
  );
}
