/**
 * Tenant statements (SPEC §4.16): create a draft, preview the live figures, issue a numbered
 * PDF, download, void and re-issue. Issuer/tenant names come from Settings → Statements.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { LoadError, Loading, PageSkeleton } from "@/components/empty";
import { InfoTip } from "@/components/info-tip";
import { PageHeader } from "@/components/layout";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { fmtCad } from "@/lib/format";
import { useCan } from "@/lib/role";

interface StatementListItem {
  id: number;
  status: "draft" | "issued" | "void";
  kind: "month" | "bill" | "custom";
  period: { from: string; to: string };
  number: string | null;
  issueDate: string | null;
  dueDate: string | null;
  totalCents: number | null;
  voidReason: string | null;
  filename: string | null;
}

type FixedMode = "not_included" | "kwh_share" | "half" | "fixed_percent";

interface Options {
  defaultMonth: { from: string; to: string };
  bills: { from: string; to: string; label: string }[];
}

interface Preview {
  id: number;
  status: string;
  number: string | null;
  html: string;
  doc: { totalCents: number; number: string; period: { label: string } };
  live: boolean;
  coachTotalCad?: number;
}

/** First and last day of a `YYYY-MM` month (calendar arithmetic only, no time zones). */
const monthDays = (ym: string) => {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, "0")}` };
};

export function StatementsPage() {
  const canEdit = useCan("editor");
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ["statements"],
    queryFn: () =>
      api.get<{ statements: StatementListItem[]; options: Options }>("/api/statements"),
  });
  const [selected, setSelected] = useState<number | null>(null);
  const [kind, setKind] = useState<"month" | "bill" | "custom">("month");
  // Empty until chosen: the server's defaults (last complete month in Toronto, latest bill).
  const [month, setMonth] = useState("");
  const [bill, setBill] = useState("");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [fixedMode, setFixedMode] = useState<FixedMode>("not_included");
  const [fixedPercent, setFixedPercent] = useState("50");
  const [voidReason, setVoidReason] = useState("");

  const preview = useQuery({
    queryKey: ["statements", selected, "preview"],
    queryFn: () => api.get<Preview>(`/api/statements/${selected}/preview`),
    enabled: selected !== null,
  });

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ["statements"] });
  };

  const create = useMutation({
    mutationFn: () => {
      const { from, to } = chosenPeriod();
      return api.post<StatementListItem>("/api/statements", {
        kind,
        from,
        to,
        fixedCharge:
          fixedMode === "not_included"
            ? null
            : {
                mode: fixedMode,
                percent: fixedMode === "fixed_percent" ? Number(fixedPercent) : null,
              },
      });
    },
    onSuccess: (row) => {
      toast.success("Draft created");
      invalidate();
      setSelected(row.id);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const issue = useMutation({
    mutationFn: (id: number) => api.post(`/api/statements/${id}/issue`),
    onSuccess: () => {
      toast.success("Statement issued");
      invalidate();
      void qc.invalidateQueries({ queryKey: ["statements", selected, "preview"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const voidMut = useMutation({
    mutationFn: (id: number) => api.post(`/api/statements/${id}/void`, { reason: voidReason }),
    onSuccess: () => {
      toast.success("Statement voided");
      setVoidReason("");
      invalidate();
      void qc.invalidateQueries({ queryKey: ["statements", selected, "preview"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const reissue = useMutation({
    mutationFn: (id: number) => api.post<StatementListItem>(`/api/statements/${id}/reissue`),
    onSuccess: (row) => {
      toast.success("New draft from voided statement");
      invalidate();
      setSelected(row.id);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const remove = useMutation({
    mutationFn: (id: number) => api.del(`/api/statements/${id}`),
    onSuccess: () => {
      toast.success("Draft deleted");
      setSelected(null);
      invalidate();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (list.isLoading) return <PageSkeleton title="Statements" />;
  if (list.isError) return <LoadError error={list.error} />;

  const rows = list.data?.statements ?? [];
  const options = list.data?.options;
  const monthValue = month || options?.defaultMonth.from.slice(0, 7) || "";
  const billValue = bill || (options?.bills[0] ? options.bills[0].from : "");
  function chosenPeriod() {
    if (kind === "month") return monthDays(monthValue);
    if (kind === "bill") {
      const b = options?.bills.find((x) => x.from === billValue);
      return { from: b?.from ?? "", to: b?.to ?? "" };
    }
    return {
      from: customFrom || options?.defaultMonth.from || "",
      to: customTo || options?.defaultMonth.to || "",
    };
  }
  const current = rows.find((r) => r.id === selected) ?? null;

  return (
    <>
      <PageHeader title="Statements" description="Numbered coach-house statements for the tenant">
        <InfoTip term="tenantStatement" />
      </PageHeader>

      {canEdit ? (
        <section className="mb-6 grid gap-3 rounded-lg border p-4" aria-label="New draft">
          <h2 className="text-sm font-medium">New draft</h2>
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor="stmt-kind">Period</Label>
              <Select
                id="stmt-kind"
                value={kind}
                onChange={(e) => setKind(e.target.value as typeof kind)}
              >
                <option value="month">Calendar month</option>
                <option value="bill">Bill period</option>
                <option value="custom">Custom range</option>
              </Select>
            </div>
            {kind === "month" ? (
              <div className="space-y-1">
                <Label htmlFor="stmt-month">Month</Label>
                <Input
                  id="stmt-month"
                  type="month"
                  value={monthValue}
                  onChange={(e) => setMonth(e.target.value)}
                />
              </div>
            ) : kind === "bill" ? (
              <div className="space-y-1">
                <Label htmlFor="stmt-bill">Bill period</Label>
                <Select id="stmt-bill" value={billValue} onChange={(e) => setBill(e.target.value)}>
                  {options?.bills.length ? (
                    options.bills.map((b) => (
                      <option key={b.from} value={b.from}>
                        {b.label}
                      </option>
                    ))
                  ) : (
                    <option value="">No bills imported</option>
                  )}
                </Select>
              </div>
            ) : (
              <>
                <div className="space-y-1">
                  <Label htmlFor="stmt-from">From</Label>
                  <Input
                    id="stmt-from"
                    type="date"
                    value={customFrom || options?.defaultMonth.from || ""}
                    onChange={(e) => setCustomFrom(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="stmt-to">To</Label>
                  <Input
                    id="stmt-to"
                    type="date"
                    value={customTo || options?.defaultMonth.to || ""}
                    onChange={(e) => setCustomTo(e.target.value)}
                  />
                </div>
              </>
            )}
            <div className="space-y-1">
              <div className="flex items-center gap-1">
                <Label htmlFor="stmt-fixed">Fixed charge</Label>
                <InfoTip term="tenantFixedShare" />
              </div>
              <Select
                id="stmt-fixed"
                value={fixedMode}
                onChange={(e) => setFixedMode(e.target.value as FixedMode)}
              >
                <option value="not_included">Not charged</option>
                <option value="kwh_share">Share by kWh</option>
                <option value="half">Half</option>
                <option value="fixed_percent">Fixed percentage</option>
              </Select>
            </div>
            {fixedMode === "fixed_percent" ? (
              <div className="space-y-1">
                <Label htmlFor="stmt-fixed-percent">Percent</Label>
                <Input
                  id="stmt-fixed-percent"
                  type="number"
                  min={0}
                  max={100}
                  className="w-24"
                  value={fixedPercent}
                  onChange={(e) => setFixedPercent(e.target.value)}
                />
              </div>
            ) : null}
            <Button
              type="button"
              onClick={() => create.mutate()}
              disabled={create.isPending || (kind === "bill" && !options?.bills.length)}
              data-testid="statement-create"
            >
              Create draft
            </Button>
          </div>
          <p className="text-muted-foreground text-sm">
            Issuer and tenant details are set in Settings → Statements. A draft always shows the
            current figures; issuing freezes them under the next number.
          </p>
        </section>
      ) : (
        <Alert className="mb-4">
          <AlertDescription>Viewers can preview and download issued statements.</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <section aria-label="Statement list">
          <h2 className="mb-2 text-sm font-medium">All statements</h2>
          {rows.length === 0 ? (
            <p className="text-muted-foreground text-sm">No statements yet.</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {rows.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    className={`hover:bg-muted/50 flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm ${selected === r.id ? "bg-muted" : ""}`}
                    onClick={() => setSelected(r.id)}
                    data-testid={`statement-row-${r.id}`}
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="font-medium">{r.number ?? `Draft #${r.id}`}</span>
                      <span className="text-muted-foreground whitespace-nowrap text-xs">
                        {r.period.from} – {r.period.to}
                      </span>
                    </span>
                    <span className="flex items-center gap-2">
                      {r.totalCents !== null ? <span>{fmtCad(r.totalCents / 100)}</span> : null}
                      <Badge variant={r.status === "issued" ? "default" : "secondary"}>
                        {r.status}
                      </Badge>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="Preview" data-testid="statement-preview">
          {!selected ? (
            <p className="text-muted-foreground text-sm">Select a statement to preview.</p>
          ) : preview.isLoading ? (
            <Loading />
          ) : preview.isError ? (
            <LoadError error={preview.error} />
          ) : preview.data ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-medium">
                  {preview.data.doc.number} · {preview.data.doc.period.label}
                </h2>
                <span className="text-muted-foreground text-sm">
                  {fmtCad(preview.data.doc.totalCents / 100)}
                  {preview.data.live && preview.data.coachTotalCad !== undefined
                    ? ` (coach ${fmtCad(preview.data.coachTotalCad)})`
                    : ""}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {canEdit && current?.status === "draft" ? (
                  <>
                    <Button
                      type="button"
                      data-testid="statement-issue"
                      disabled={issue.isPending}
                      onClick={() => issue.mutate(current.id)}
                    >
                      Issue
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      data-testid="statement-regenerate"
                      disabled={preview.isFetching}
                      onClick={() => void preview.refetch()}
                    >
                      Regenerate
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => remove.mutate(current.id)}
                    >
                      Delete draft
                    </Button>
                  </>
                ) : null}
                {current && current.status !== "draft" ? (
                  <Button
                    type="button"
                    variant="outline"
                    data-testid="statement-download"
                    onClick={() => {
                      void downloadPdf(current.id, current.filename ?? "statement.pdf").catch(
                        (e: Error) => toast.error(e.message),
                      );
                    }}
                  >
                    Download PDF
                  </Button>
                ) : null}
                {canEdit && current?.status === "issued" ? (
                  <form
                    className="flex flex-wrap items-end gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      voidMut.mutate(current.id);
                    }}
                  >
                    <div className="space-y-1">
                      <Label htmlFor="void-reason">Void reason</Label>
                      <Input
                        id="void-reason"
                        value={voidReason}
                        onChange={(e) => setVoidReason(e.target.value)}
                        minLength={3}
                        required
                      />
                    </div>
                    <Button type="submit" variant="destructive" data-testid="statement-void">
                      Void
                    </Button>
                  </form>
                ) : null}
                {canEdit && current?.status === "void" ? (
                  <Button
                    type="button"
                    data-testid="statement-reissue"
                    onClick={() => reissue.mutate(current.id)}
                  >
                    Re-issue
                  </Button>
                ) : null}
              </div>
              <iframe
                title="Statement preview"
                className="bg-background h-[70vh] w-full rounded-lg border"
                sandbox=""
                srcDoc={preview.data.html}
                data-testid="statement-preview-frame"
              />
            </div>
          ) : null}
        </section>
      </div>
    </>
  );
}

async function downloadPdf(id: number, filename: string) {
  const res = await fetch(`/api/statements/${id}/download`, { credentials: "same-origin" });
  if (!res.ok) {
    let msg = `Download failed (${res.status})`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) msg = j.error;
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, msg);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
