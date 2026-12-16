/** Overrides (SPEC §4.9): add, list, revert, and "What changed?" across the layers. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { Undo2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { type Col, DataTable } from "@/components/data-table";
import { LoadError, Loading, NoData } from "@/components/empty";
import { PageHeader } from "@/components/layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { api, type ChangesResponse, type OverrideOp, type OverrideRow } from "@/lib/api";
import { fmtKwh, fmtMonth, fmtShort } from "@/lib/format";
import { LAYER_INFO, LAYERS } from "@/lib/layer";
import { invalidateData, q } from "@/lib/queries";
import { useCan } from "@/lib/role";

export const OP_INFO: Record<
  OverrideOp,
  { label: string; help: string; value: { label: string; unit: string; step: string } | null }
> = {
  real_zero: {
    label: "Missing hours were a real zero",
    help: "Power was off or nothing was running: gap and dropout hours count as 0 kWh.",
    value: null,
  },
  known_total: {
    label: "Fill missing hours from a known total",
    help: "You know the range's total (from a bill or the meter): the difference is spread evenly over its gap and dropout hours.",
    value: { label: "Total for the range", unit: "kWh", step: "0.01" },
  },
  scale: {
    label: "Scale by a percentage",
    help: "Multiply every counted hour, e.g. 110 % when the clamp read 10 % low for a while.",
    value: { label: "Percentage", unit: "%", step: "0.1" },
  },
  set: {
    label: "Set every hour to a value",
    help: "Replace every hour in the range, missing or not, with the same kWh.",
    value: { label: "Each hour", unit: "kWh", step: "0.001" },
  },
  exclude: {
    label: "Leave these hours out",
    help: "Readings you don't trust: they stop counting in every total.",
    value: null,
  },
};

/** "2026-10-01 00:00" ↔ <input type="datetime-local"> value. */
const toInput = (t: string | undefined) => (t ? t.replace(" ", "T").slice(0, 16) : "");
const fromInput = (v: string) => `${v.slice(0, 10)} ${v.slice(11, 13)}:00`;

function effectText(o: OverrideRow): string {
  const e = o.effect;
  if (o.revertedAt) return "Reverted";
  if (!e) return "—";
  if (e.warning) return e.warning;
  const d = e.kwhAfter - e.kwhBefore;
  return `${e.hours} h · ${fmtKwh(e.kwhBefore)} → ${fmtKwh(e.kwhAfter)} (${d >= 0 ? "+" : ""}${d.toFixed(2)} kWh)`;
}

function OverrideForm({ from, to }: { from?: string; to?: string }) {
  const [form, setForm] = useState({
    from: toInput(from),
    to: toInput(to),
    op: "real_zero" as OverrideOp,
    value: "",
    reason: "",
  });
  const info = OP_INFO[form.op];
  const add = useMutation({
    mutationFn: () =>
      api.post<OverrideRow>("/api/overrides", {
        from: fromInput(form.from),
        to: fromInput(form.to),
        op: form.op,
        value: info.value ? Number(form.value) : null,
        reason: form.reason,
      }),
    onSuccess: async (r) => {
      if (r.effect?.warning) toast.warning(`Saved, but it changes nothing: ${r.effect.warning}`);
      else toast.success(`Override saved: ${effectText(r)}`);
      setForm((f) => ({ ...f, value: "", reason: "" }));
      await invalidateData();
    },
    onError: (e) => toast.error(e.message),
  });
  const ready =
    form.from && form.to && form.reason.trim().length >= 3 && (!info.value || form.value !== "");
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Add an override</CardTitle>
          <CardDescription className="mt-1">
            The raw readings never change: an override is a separate row, applied on top in the
            Adjusted and Calibrated layers, and you can revert it.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="ov-from">From (hour starting)</Label>
            <Input
              id="ov-from"
              type="datetime-local"
              step={3600}
              value={form.from}
              onChange={(e) => setForm({ ...form, from: e.target.value })}
              required
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ov-to">To (hour starting, included)</Label>
            <Input
              id="ov-to"
              type="datetime-local"
              step={3600}
              value={form.to}
              onChange={(e) => setForm({ ...form, to: e.target.value })}
              required
            />
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="ov-op">What to do</Label>
            <Select
              id="ov-op"
              value={form.op}
              onChange={(e) => setForm({ ...form, op: e.target.value as OverrideOp })}
            >
              {(Object.keys(OP_INFO) as OverrideOp[]).map((op) => (
                <option key={op} value={op}>
                  {OP_INFO[op].label}
                </option>
              ))}
            </Select>
            <p className="text-muted-foreground text-xs">{info.help}</p>
          </div>
          {info.value ? (
            <div className="grid gap-1.5">
              <Label htmlFor="ov-value">
                {info.value.label} ({info.value.unit})
              </Label>
              <Input
                id="ov-value"
                type="number"
                min={0}
                step={info.value.step}
                value={form.value}
                onChange={(e) => setForm({ ...form, value: e.target.value })}
                required
              />
            </div>
          ) : null}
          <div className={info.value ? "grid gap-1.5" : "grid gap-1.5 sm:col-span-2"}>
            <Label htmlFor="ov-reason">Reason</Label>
            <Input
              id="ov-reason"
              value={form.reason}
              placeholder="e.g. Away, breaker off"
              onChange={(e) => setForm({ ...form, reason: e.target.value })}
              required
              minLength={3}
            />
          </div>
          <div className="sm:col-span-2">
            <Button type="submit" disabled={!ready || add.isPending}>
              {add.isPending ? "Saving…" : "Save override"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function OverrideList() {
  const r = useQuery(q.overrides());
  const canEdit = useCan("editor");
  const [confirm, setConfirm] = useState<OverrideRow | null>(null);
  const revert = useMutation({
    mutationFn: (id: number) => api.post(`/api/overrides/${id}/revert`),
    onSuccess: async () => {
      toast.success("Override reverted");
      setConfirm(null);
      await invalidateData();
    },
    onError: (e) => toast.error(e.message),
  });
  if (r.isPending) return <Loading />;
  if (r.isError) return <LoadError error={r.error} />;
  const rows = r.data.overrides;
  const cols: Col<OverrideRow>[] = [
    { id: "from", header: "From", value: (o) => o.from, cell: (o) => fmtShort(o.from) },
    { id: "to", header: "To", value: (o) => o.to, cell: (o) => fmtShort(o.to) },
    { id: "op", header: "Change", value: (o) => OP_INFO[o.op].label },
    {
      id: "value",
      header: "Value",
      numeric: true,
      value: (o) => o.value,
      cell: (o) => (o.value === null ? "—" : `${o.value} ${OP_INFO[o.op].value?.unit ?? ""}`),
    },
    { id: "reason", header: "Reason", value: (o) => o.reason },
    { id: "effect", header: "Effect now", value: (o) => effectText(o) },
    {
      id: "by",
      header: "Added",
      value: (o) => o.createdAt,
      cell: (o) => `${o.createdBy}, ${fmtShort(o.createdAt.slice(0, 16).replace("T", " "))}`,
    },
    {
      id: "actions",
      header: "",
      value: (o) => (o.revertedAt ? 1 : 0),
      cell: (o) =>
        o.revertedAt ? (
          <Badge variant="outline">Reverted</Badge>
        ) : !canEdit ? null : (
          <Button size="sm" variant="outline" onClick={() => setConfirm(o)}>
            <Undo2 /> Revert
          </Button>
        ),
    },
  ];
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Overrides ({rows.filter((o) => !o.revertedAt).length} active)</CardTitle>
          <CardDescription className="mt-1">
            Applied in the order they were added. Reverted ones stay listed: nothing is deleted.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        {rows.length ? (
          <DataTable rows={rows} cols={cols} label="Overrides" />
        ) : (
          <p className="text-muted-foreground text-sm">No overrides yet.</p>
        )}
      </CardContent>
      <Dialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Revert this override?"
        description={
          confirm
            ? `${OP_INFO[confirm.op].label}, ${fmtShort(confirm.from)} – ${fmtShort(confirm.to)}. It stops applying at once; the row stays in the list and the audit log.`
            : undefined
        }
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => confirm && revert.mutate(confirm.id)}
              disabled={revert.isPending}
            >
              Revert
            </Button>
          </>
        }
      />
    </Card>
  );
}

function WhatChanged() {
  const r = useQuery(q.changes());
  if (r.isPending) return <Loading />;
  if (r.isError) return <LoadError error={r.error} />;
  const c = r.data as Required<ChangesResponse>;
  if (!c.totals) return null;
  const changed = c.months.filter(
    (m) =>
      Math.abs(m.adjusted.measuredKwh - m.cleaned.measuredKwh) > 0.005 ||
      Math.abs(m.calibrated.measuredKwh - m.adjusted.measuredKwh) > 0.005 ||
      m.adjusted.countedHours !== m.cleaned.countedHours,
  );
  const cell = (t: { measuredKwh: number; countedHours: number }) => (
    <>
      {fmtKwh(t.measuredKwh)}
      <span className="text-muted-foreground block text-xs">{t.countedHours} h</span>
    </>
  );
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>What changed?</CardTitle>
          <CardDescription className="mt-1">
            Counted kWh and hours in each layer, whole series. Calibration factor{" "}
            {c.calibrationFactor.toFixed(3)} (set per sensor under Settings).
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full text-sm" aria-label="Totals per layer">
          <thead>
            <tr className="text-muted-foreground text-left text-xs">
              <th className="py-1.5 pr-3 font-medium">Month</th>
              {LAYERS.map((l) => (
                <th
                  key={l}
                  className="py-1.5 pr-3 text-right font-medium"
                  title={LAYER_INFO[l].help}
                >
                  {LAYER_INFO[l].label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {changed.map((m) => (
              <tr key={m.month} className="border-t">
                <td className="py-1.5 pr-3">{fmtMonth(m.month)}</td>
                {LAYERS.map((l) => (
                  <td key={l} className="py-1.5 pr-3 text-right">
                    {cell(m[l])}
                  </td>
                ))}
              </tr>
            ))}
            <tr className="border-t font-semibold">
              <td className="py-1.5 pr-3">All months</td>
              {LAYERS.map((l) => (
                <td key={l} className="py-1.5 pr-3 text-right">
                  {cell(c.totals[l])}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
        {changed.length === 0 ? (
          <p className="text-muted-foreground mt-2 text-sm">
            No month differs between Cleaned, Adjusted and Calibrated.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function AdjustmentsPage() {
  const search = useSearch({ from: "/app/adjustments" });
  const canEdit = useCan("editor");
  const o = useQuery(q.overrides());
  if (o.isPending) return <Loading />;
  if (o.isError) return <LoadError error={o.error} />;
  if (!o.data.sensor) return <NoData />;
  return (
    <>
      <PageHeader
        title="Adjustments"
        description={
          <>
            Correct what the sensor got wrong without touching the raw data. Pick the range on{" "}
            <Link to="/usage" className="underline">
              Usage
            </Link>{" "}
            (zoom in, then “Adjust this range”) or type it here.
          </>
        }
      />
      <div className="grid gap-6">
        {canEdit ? (
          <OverrideForm
            key={`${search.from ?? ""}${search.to ?? ""}`}
            from={search.from}
            to={search.to}
          />
        ) : null}
        <OverrideList />
        <WhatChanged />
      </div>
    </>
  );
}
