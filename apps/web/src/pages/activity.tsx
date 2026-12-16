/**
 * Activity (admin): Audit (AUD-2), the permanent record of who changed what, and Logs (LOG-3),
 * the disposable server and browser logs, live. A request ID links the two.
 */

import { LOG_CATEGORIES, LOG_LEVELS, LOG_SOURCES } from "@coachpotato/schema";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Download, Pause, Play, ScrollText, ShieldAlert, ShieldCheck } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState, LoadError, Loading } from "@/components/empty";
import { InfoTip } from "@/components/info-tip";
import { PageHeader } from "@/components/layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import {
  AUDIT_CATEGORIES,
  type AuditPage,
  type AuditView,
  fieldDiff,
  LOG_CATEGORY_INFO,
  type LogPage,
  type LogView,
  showValue,
} from "@/lib/activity";
import { api } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import { useCan } from "@/lib/role";
import { cn } from "@/lib/utils";

const TZ = "America/Toronto";
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });
const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-CA", {
    timeZone: TZ,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
const qs = (o: Record<string, string | number | undefined | null>) =>
  new URLSearchParams(
    Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "") as [
      string,
      string,
    ][],
  ).toString();
const field = "flex flex-col gap-1";

export function ActivityPage({ tab, requestId }: { tab: "audit" | "logs"; requestId?: string }) {
  const isAdmin = useCan("admin");
  if (!isAdmin)
    return (
      <>
        <PageHeader title="Activity" />
        <Card>
          <CardContent className="flex items-center gap-3 py-6" data-testid="activity-forbidden">
            <ShieldAlert className="text-status-warning size-5" aria-hidden />
            <p>
              <b>403 · Admins only.</b> The audit log and the logs are only shown to admins.
            </p>
          </CardContent>
        </Card>
      </>
    );
  return (
    <>
      <PageHeader
        title="Activity"
        description="Audit: who changed what · Logs: what the server and browsers did"
      />
      <nav
        aria-label="Activity"
        className="bg-muted text-muted-foreground mb-4 inline-flex h-9 items-center rounded-lg p-[3px]"
      >
        {(
          [
            ["audit", "Audit", "/activity/audit"],
            ["logs", "Logs", "/activity/logs"],
          ] as const
        ).map(([id, label, to]) => (
          <Link
            key={id}
            to={to}
            aria-current={tab === id ? "page" : undefined}
            className={cn(
              "inline-flex h-full items-center rounded-md px-3 text-sm font-medium",
              tab === id
                ? "bg-background text-foreground shadow-sm dark:bg-input/30"
                : "hover:text-foreground",
            )}
          >
            {label}
          </Link>
        ))}
      </nav>
      {tab === "audit" ? <AuditTab /> : <LogsTab requestId={requestId} />}
    </>
  );
}

// ---- Audit ------------------------------------------------------------------------------------

type AuditFilters = {
  user: string;
  category: string;
  outcome: string;
  from: string;
  to: string;
  q: string;
};

function ChainBadge() {
  const v = useQuery({
    queryKey: ["audit", "verify"],
    queryFn: () =>
      api.get<{ ok: boolean; rows: number; brokenAt?: { id: number; reason: string } }>(
        "/api/audit/verify",
      ),
  });
  if (!v.data) return null;
  return (
    <span className="flex items-center gap-1" data-testid="audit-chain">
      {v.data.ok ? (
        <Badge variant="good">
          <ShieldCheck aria-hidden /> Chain intact · {v.data.rows.toLocaleString("en-CA")} entries
        </Badge>
      ) : (
        <Badge variant="critical">
          <ShieldAlert aria-hidden /> Chain broken at #{v.data.brokenAt?.id}:{" "}
          {v.data.brokenAt?.reason}
        </Badge>
      )}
      <InfoTip term="auditChain" />
    </span>
  );
}

function AuditTab() {
  const [f, setF] = useState<AuditFilters>({
    user: "",
    category: "",
    outcome: "",
    from: "",
    to: "",
    q: "",
  });
  const q = useDeferredValue(f.q);
  const filters = { ...f, q };
  const list = useInfiniteQuery({
    queryKey: ["audit", "list", filters],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) =>
      api.get<AuditPage>(`/api/audit?${qs({ ...filters, limit: 100, before: pageParam })}`),
    getNextPageParam: (p) => p.next ?? undefined,
  });
  const [actors, setActors] = useState<string[]>([]);
  useEffect(() => {
    const a = list.data?.pages[0]?.actors;
    if (a) setActors((prev) => [...new Set([...prev, ...a])].sort());
  }, [list.data]);
  const entries = list.data?.pages.flatMap((p) => p.entries) ?? [];
  const days = useMemo(() => {
    const m = new Map<string, AuditView[]>();
    for (const e of entries) {
      const d = dayOf(e.ts);
      m.set(d, [...(m.get(d) ?? []), e]);
    }
    return [...m];
  }, [entries]);
  const set = (k: keyof AuditFilters) => (v: string) => setF((x) => ({ ...x, [k]: v }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChainBadge />
        <Button asChild variant="outline" size="sm">
          <a href="/api/audit/export.csv" download>
            <Download /> Export CSV
          </a>
        </Button>
      </div>
      <fieldset className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6" aria-label="Audit filters">
        <div className={field}>
          <Label htmlFor="af-user">User</Label>
          <Select id="af-user" value={f.user} onChange={(e) => set("user")(e.target.value)}>
            <option value="">Everyone</option>
            {actors.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Select>
        </div>
        <div className={field}>
          <Label htmlFor="af-cat">Category</Label>
          <Select id="af-cat" value={f.category} onChange={(e) => set("category")(e.target.value)}>
            <option value="">All</option>
            {AUDIT_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c[0]?.toUpperCase()}
                {c.slice(1)}
              </option>
            ))}
          </Select>
        </div>
        <div className={field}>
          <Label htmlFor="af-out">Outcome</Label>
          <Select id="af-out" value={f.outcome} onChange={(e) => set("outcome")(e.target.value)}>
            <option value="">Any</option>
            <option value="success">Success</option>
            <option value="refused">Refused</option>
          </Select>
        </div>
        <div className={field}>
          <Label htmlFor="af-from">From</Label>
          <Input
            id="af-from"
            type="date"
            value={f.from}
            onChange={(e) => set("from")(e.target.value)}
          />
        </div>
        <div className={field}>
          <Label htmlFor="af-to">To</Label>
          <Input id="af-to" type="date" value={f.to} onChange={(e) => set("to")(e.target.value)} />
        </div>
        <div className={field}>
          <Label htmlFor="af-q">Search</Label>
          <Input
            id="af-q"
            type="search"
            placeholder="File, setting, IP…"
            value={f.q}
            onChange={(e) => set("q")(e.target.value)}
          />
        </div>
      </fieldset>

      {list.isPending ? (
        <Loading />
      ) : list.error ? (
        <LoadError error={list.error} />
      ) : entries.length === 0 ? (
        <EmptyState icon={ScrollText} title="No audit entries match these filters" />
      ) : (
        <ol aria-label="Audit timeline" className="space-y-5">
          {days.map(([day, rows]) => (
            <li key={day}>
              <h2 className="text-muted-foreground mb-2 text-sm font-semibold">{fmtDate(day)}</h2>
              <ul className="divide-y rounded-lg border">
                {rows.map((e) => (
                  <AuditRow key={e.id} e={e} />
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
      {list.hasNextPage ? (
        <Button
          variant="outline"
          onClick={() => void list.fetchNextPage()}
          disabled={list.isFetchingNextPage}
        >
          Load older entries
        </Button>
      ) : null}
    </div>
  );
}

function AuditRow({ e }: { e: AuditView }) {
  const [open, setOpen] = useState(false);
  return (
    <li data-testid="audit-entry">
      <button
        type="button"
        aria-expanded={open}
        data-track-name={`Audit entry #${e.id}`}
        onClick={() => setOpen(!open)}
        className="hover:bg-muted/50 flex w-full items-start gap-3 px-3 py-2 text-left text-sm"
      >
        <span className="text-muted-foreground w-16 shrink-0 tabular-nums">{timeOf(e.ts)}</span>
        <span className="flex-1">{e.sentence}</span>
        {e.outcome === "refused" ? <Badge variant="warning">Refused</Badge> : null}
        <Badge variant="outline" className="hidden sm:inline-flex">
          {e.category}
        </Badge>
      </button>
      {open ? <AuditDetail e={e} /> : null}
    </li>
  );
}

function AuditDetail({ e }: { e: AuditView }) {
  const [raw, setRaw] = useState(false);
  const diff = fieldDiff(e.before, e.after);
  return (
    <div className="bg-muted/30 space-y-3 border-t px-3 py-3 text-sm" data-testid="audit-detail">
      {diff.length ? (
        <table aria-label="Changes" className="w-full text-left text-xs">
          <thead>
            <tr className="text-muted-foreground">
              <th className="py-1 pr-3 font-medium">Field</th>
              <th className="py-1 pr-3 font-medium">Before</th>
              <th className="py-1 font-medium">After</th>
            </tr>
          </thead>
          <tbody>
            {diff.map((d) => (
              <tr key={d.field} className={cn(d.changed && "font-medium")}>
                <td className="py-0.5 pr-3 font-mono">{d.field}</td>
                <td className={cn("py-0.5 pr-3 break-all", d.changed && "text-status-critical")}>
                  {showValue(d.before)}
                </td>
                <td className={cn("py-0.5 break-all", d.changed && "text-status-good")}>
                  {showValue(d.after)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-muted-foreground">No field changes recorded.</p>
      )}
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Action</dt>
        <dd className="font-mono">{e.action}</dd>
        <dt className="text-muted-foreground">Role at the time</dt>
        <dd>{e.actorRole ?? "—"}</dd>
        <dt className="text-muted-foreground">IP</dt>
        <dd>{e.ip ?? "—"}</dd>
        <dt className="text-muted-foreground">Status</dt>
        <dd>{e.statusCode ?? "—"}</dd>
        <dt className="text-muted-foreground">Request ID</dt>
        <dd>
          {e.requestId ? (
            <Link
              to="/activity/logs"
              search={{ requestId: e.requestId }}
              className="text-primary font-mono underline-offset-2 hover:underline"
            >
              {e.requestId}
            </Link>
          ) : (
            "—"
          )}
        </dd>
        <dt className="text-muted-foreground">Entry</dt>
        <dd className="font-mono">
          #{e.id} · {e.ts}
        </dd>
      </dl>
      <Button variant="ghost" size="sm" onClick={() => setRaw(!raw)} aria-expanded={raw}>
        {raw ? "Hide raw JSON" : "Show raw JSON"}
      </Button>
      {raw ? (
        <pre className="bg-card max-h-80 overflow-auto rounded border p-2 text-xs">
          {JSON.stringify(e, null, 2)}
        </pre>
      ) : null}
    </div>
  );
}

// ---- Logs -------------------------------------------------------------------------------------

type LogFilters = { source: string; category: string; level: string; user: string; q: string };

const LEVEL_BADGE = {
  debug: "outline",
  info: "secondary",
  warn: "warning",
  error: "critical",
} as const;

function LogsTab({ requestId }: { requestId?: string }) {
  const [f, setF] = useState<LogFilters>({ source: "", category: "", level: "", user: "", q: "" });
  const q = useDeferredValue(f.q);
  const filters = { ...f, q, requestId };
  const key = qs(filters);
  const list = useInfiniteQuery({
    queryKey: ["logs", key],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<LogPage>(`/api/logs?${qs({ ...filters, limit: 200, before: pageParam })}`),
    getNextPageParam: (p) => p.next ?? undefined,
  });
  const [live, setLive] = useState<LogView[]>([]);
  const [pending, setPending] = useState<LogView[]>([]);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  // LOG-3 live stream (SSE). New entries go on top; while paused they're counted and held.
  useEffect(() => {
    setLive([]);
    setPending([]);
    if (requestId) return;
    const es = new EventSource(`/api/logs/stream?${key}`);
    es.onmessage = (ev) => {
      const e = JSON.parse(ev.data as string) as LogView;
      if (pausedRef.current) setPending((p) => [e, ...p]);
      else setLive((l) => [e, ...l].slice(0, 2000));
    };
    return () => es.close();
  }, [key, requestId]);

  function resume() {
    setLive((l) => [...pending, ...l].slice(0, 2000));
    setPending([]);
    setPaused(false);
  }

  const loaded = list.data?.pages.flatMap((p) => p.entries) ?? [];
  const seen = new Set(live.map((e) => e.id));
  const rows = [...live, ...loaded.filter((e) => !seen.has(e.id))];
  const set = (k: keyof LogFilters) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const navigate = useNavigate();

  return (
    <div className="space-y-4">
      {requestId ? <RequestPanel requestId={requestId} /> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {requestId ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void navigate({ to: "/activity/logs", search: {} })}
            >
              Show all logs
            </Button>
          ) : paused ? (
            <Button size="sm" onClick={resume} aria-pressed={true}>
              <Play /> Resume
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPaused(true)}
              aria-pressed={false}
            >
              <Pause /> Pause
            </Button>
          )}
          {paused && !requestId ? (
            <Badge variant="secondary" data-testid="logs-new-count">
              {pending.length} new
            </Badge>
          ) : !requestId ? (
            <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
              <span className="bg-status-good size-2 animate-pulse rounded-full" aria-hidden /> Live
            </span>
          ) : null}
        </div>
        <Button asChild variant="outline" size="sm">
          <a href={`/api/logs/export?${key}`} download>
            <Download /> Export NDJSON
          </a>
        </Button>
      </div>
      <fieldset className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5" aria-label="Log filters">
        <div className={field}>
          <Label htmlFor="lf-source">Source</Label>
          <Select id="lf-source" value={f.source} onChange={(e) => set("source")(e.target.value)}>
            <option value="">Both</option>
            {LOG_SOURCES.map((s) => (
              <option key={s} value={s}>
                {s === "server" ? "Server" : "Browser"}
              </option>
            ))}
          </Select>
        </div>
        <div className={field}>
          <Label htmlFor="lf-cat">Category</Label>
          <Select id="lf-cat" value={f.category} onChange={(e) => set("category")(e.target.value)}>
            <option value="">All</option>
            {LOG_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {LOG_CATEGORY_INFO[c].label}
              </option>
            ))}
          </Select>
        </div>
        <div className={field}>
          <Label htmlFor="lf-level">Level</Label>
          <Select id="lf-level" value={f.level} onChange={(e) => set("level")(e.target.value)}>
            <option value="">Any</option>
            {LOG_LEVELS.map((l) => (
              <option key={l} value={l}>
                {l} and above
              </option>
            ))}
          </Select>
        </div>
        <div className={field}>
          <Label htmlFor="lf-user">User</Label>
          <Input id="lf-user" value={f.user} onChange={(e) => set("user")(e.target.value)} />
        </div>
        <div className={field}>
          <Label htmlFor="lf-q">Search</Label>
          <Input id="lf-q" type="search" value={f.q} onChange={(e) => set("q")(e.target.value)} />
        </div>
      </fieldset>
      <details className="text-sm">
        <summary className="cursor-pointer font-medium">What the categories mean</summary>
        <dl
          aria-label="Log categories"
          className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-[max-content_1fr]"
        >
          {LOG_CATEGORIES.map((c) => (
            <div key={c} className="contents">
              <dt className="font-medium">{LOG_CATEGORY_INFO[c].label}</dt>
              <dd className="text-muted-foreground">{LOG_CATEGORY_INFO[c].text}</dd>
            </div>
          ))}
        </dl>
      </details>

      {list.isPending ? (
        <Loading />
      ) : list.error ? (
        <LoadError error={list.error} />
      ) : (
        <div className="max-h-[70vh] overflow-auto rounded-lg border">
          <table aria-label="Logs" className="w-full text-left text-sm">
            <thead className="bg-muted text-muted-foreground sticky top-0 z-10 text-xs">
              <tr>
                <th className="px-3 py-2 font-medium">Time</th>
                <th className="px-3 py-2 font-medium">Source</th>
                <th className="px-3 py-2 font-medium">Category</th>
                <th className="px-3 py-2 font-medium">Level</th>
                <th className="px-3 py-2 font-medium">User</th>
                <th className="px-3 py-2 font-medium">Summary</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="text-muted-foreground px-3 py-4">
                    No log entries match these filters.
                  </td>
                </tr>
              ) : (
                rows.map((e) => <LogRow key={e.id} e={e} />)
              )}
            </tbody>
          </table>
        </div>
      )}
      {list.hasNextPage ? (
        <Button
          variant="outline"
          onClick={() => void list.fetchNextPage()}
          disabled={list.isFetchingNextPage}
        >
          Load older entries
        </Button>
      ) : null}
    </div>
  );
}

function LogRow({ e }: { e: LogView }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr
        data-testid="log-row"
        data-category={e.category}
        className="hover:bg-muted/40 cursor-pointer border-t align-top"
        onClick={() => setOpen(!open)}
      >
        <td className="text-muted-foreground px-3 py-1.5 whitespace-nowrap tabular-nums">
          <button
            type="button"
            aria-expanded={open}
            className="text-left"
            onClick={(ev) => {
              ev.stopPropagation();
              setOpen(!open);
            }}
          >
            {dayOf(e.ts).slice(5)} {timeOf(e.ts)}
          </button>
        </td>
        <td className="px-3 py-1.5">{e.source === "server" ? "Server" : "Browser"}</td>
        <td className="px-3 py-1.5">
          <Badge variant="outline">{LOG_CATEGORY_INFO[e.category]?.label ?? e.category}</Badge>
        </td>
        <td className="px-3 py-1.5">
          <Badge variant={LEVEL_BADGE[e.level]}>{e.level}</Badge>
        </td>
        <td className="px-3 py-1.5">
          {e.user ?? <span className="text-muted-foreground">—</span>}
        </td>
        <td className="px-3 py-1.5 break-words">{e.summary}</td>
      </tr>
      {open ? (
        <tr className="bg-muted/30">
          <td colSpan={6} className="px-3 py-2 text-xs">
            <dl className="mb-2 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
              <dt className="text-muted-foreground">Time</dt>
              <dd className="font-mono">{e.ts}</dd>
              {e.role ? (
                <>
                  <dt className="text-muted-foreground">Role</dt>
                  <dd>{e.role}</dd>
                </>
              ) : null}
              {e.page ? (
                <>
                  <dt className="text-muted-foreground">Page</dt>
                  <dd className="font-mono">{e.page}</dd>
                </>
              ) : null}
              <dt className="text-muted-foreground">Request ID</dt>
              <dd>
                {e.requestId ? (
                  <Link
                    to="/activity/logs"
                    search={{ requestId: e.requestId }}
                    className="text-primary font-mono underline-offset-2 hover:underline"
                  >
                    {e.requestId}
                  </Link>
                ) : (
                  "—"
                )}
              </dd>
            </dl>
            {e.data ? (
              <pre className="bg-card max-h-72 overflow-auto rounded border p-2">
                {JSON.stringify(e.data, null, 2)}
              </pre>
            ) : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** Everything recorded for one request: server lines, browser events and audit rows. */
function RequestPanel({ requestId }: { requestId: string }) {
  const r = useQuery({
    queryKey: ["logs", "request", requestId],
    queryFn: () =>
      api.get<{
        logs: LogView[];
        audit: {
          id: number;
          ts: string;
          action: string;
          actorName: string | null;
          statusCode: number | null;
        }[];
      }>(`/api/logs/request/${requestId}`),
  });
  return (
    <Card>
      <CardContent className="space-y-2 py-4 text-sm" data-testid="request-panel">
        <p>
          Everything recorded for request <code className="font-mono">{requestId}</code>:
        </p>
        {r.isPending ? (
          <Loading />
        ) : r.error ? (
          <LoadError error={r.error} />
        ) : (
          <ul className="space-y-1">
            {r.data.logs.map((e) => (
              <li key={e.id}>
                <Badge variant="outline">{e.source === "server" ? "Server" : "Browser"}</Badge>{" "}
                <span className="text-muted-foreground tabular-nums">{timeOf(e.ts)}</span>{" "}
                {e.summary}
              </li>
            ))}
            {r.data.audit.map((a) => (
              <li key={`a${a.id}`}>
                <Badge variant="secondary">Audit</Badge>{" "}
                <span className="text-muted-foreground tabular-nums">{timeOf(a.ts)}</span>{" "}
                <span className="font-mono">{a.action}</span> by {a.actorName ?? "—"}
                {a.statusCode ? ` (${a.statusCode})` : ""}
              </li>
            ))}
            {r.data.logs.length + r.data.audit.length === 0 ? (
              <li className="text-muted-foreground">
                Nothing recorded (logs may have rotated away).
              </li>
            ) : null}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
