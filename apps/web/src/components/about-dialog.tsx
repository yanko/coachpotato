/**
 * The version label (sidebar footer) and the "About Coach Potato" dialog it opens: the build,
 * licence and credit for everyone; runtime and environment for admins (the API leaves that
 * block out for other roles); every open-source component shipped. Nothing is fetched from
 * outside: no update check.
 */
import type { AboutComponent, AboutResponse } from "@coachpotato/schema";
import { useQuery } from "@tanstack/react-query";
import { Copy, ExternalLink, Info } from "lucide-react";
import { type ReactNode, type RefObject, useRef, useState } from "react";
import { toast } from "sonner";
import { type Col, DataTable } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { copyText, diagnosticsText, fmtBytes, fmtUptime, versionLabel } from "@/lib/about";
import { q } from "@/lib/queries";
import { useCan } from "@/lib/role";

/** Sidebar footer: "v0.8.0 · f169f29"; opens the About dialog. */
export function VersionLabel() {
  const about = useQuery(q.about());
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const a = about.data?.app;
  return (
    <>
      <button
        ref={button}
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`About Coach Potato${a ? `, version ${a.version}` : ""}`}
        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring flex items-center gap-1.5 rounded-sm px-2 py-1 text-left text-xs focus-visible:ring-2 focus-visible:outline-none"
      >
        <Info className="size-3.5 shrink-0" />
        <span className="truncate font-mono group-data-[collapsible=icon]:hidden">
          {a ? versionLabel(a) : "About"}
        </span>
      </button>
      <AboutDialog open={open} onOpenChange={setOpen} returnFocus={button} />
    </>
  );
}

function AboutDialog({
  open,
  onOpenChange,
  returnFocus,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const about = useQuery({ ...q.about(), enabled: open });
  const admin = useCan("admin");
  const body = useRef<HTMLDivElement>(null);
  const a = about.data;
  async function copy() {
    if (!a) return;
    const ok = await copyText(diagnosticsText(a), body.current ?? undefined);
    if (ok) toast.success("Diagnostics copied");
    else toast.error("Couldn't copy: select the text in the dialog instead");
  }
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="About Coach Potato"
      description="Self-hosted Efergy E-Max energy analytics for Ontario."
      className="max-w-3xl grid-cols-[minmax(0,1fr)]"
      returnFocus={returnFocus}
      footer={
        <>
          {admin && a?.runtime ? (
            <Button variant="outline" onClick={copy}>
              <Copy /> Copy diagnostics
            </Button>
          ) : null}
          <Button onClick={() => onOpenChange(false)}>Close</Button>
        </>
      }
    >
      <div ref={body} className="min-w-0 space-y-6 text-sm">
        {about.isError ? (
          <p className="text-destructive">Couldn't load: {(about.error as Error).message}</p>
        ) : !a ? (
          <p className="text-muted-foreground">Loading…</p>
        ) : (
          <>
            <AppSection a={a} />
            {a.runtime ? <RuntimeSection r={a.runtime} /> : null}
            <ComponentsSection c={a.components} />
          </>
        )}
      </div>
    </Dialog>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = `about-${title.toLowerCase().replace(/\W+/g, "-")}`;
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h3 id={id} className="text-base font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-x-4 gap-y-1 max-sm:grid-cols-[6.5rem_minmax(0,1fr)]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="min-w-0 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Ext({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="text-primary inline-flex items-center gap-1 underline-offset-2 hover:underline"
    >
      {children}
      <ExternalLink className="size-3" aria-hidden />
    </a>
  );
}

const mono = (s: string) => <span className="font-mono text-xs break-all">{s}</span>;

function AppSection({ a }: { a: AboutResponse }) {
  const app = a.app;
  return (
    <Section title="App">
      <Facts
        rows={[
          ["Version", `${app.version}${app.dev ? " (dev build)" : ""}`],
          [
            "Commit",
            app.commit && app.commitUrl ? (
              <Ext key="commit" href={app.commitUrl}>
                {mono(app.commit.slice(0, 7))}
              </Ext>
            ) : (
              "unknown"
            ),
          ],
          ["Build date", app.buildDate ? formatDate(app.buildDate) : "unknown"],
          [
            "Release notes",
            <Ext key="notes" href={app.releaseNotesUrl}>
              {app.dev ? "Releases" : `v${app.version}`}
            </Ext>,
          ],
          ["Licence", `${app.licence}. ${app.copyright}`],
          [
            "Source",
            <Ext key="repo" href={app.repoUrl}>
              {app.repoUrl.replace(/^https:\/\//, "")}
            </Ext>,
          ],
          ["Credit", app.credit],
        ]}
      />
    </Section>
  );
}

const formatDate = (iso: string) =>
  `${new Date(iso).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC`;

const yesNo = (b: boolean) => (b ? "yes" : "no");

function RuntimeSection({ r }: { r: NonNullable<AboutResponse["runtime"]> }) {
  const d = r.database;
  const c = r.container;
  const copy = d.backupCopy;
  return (
    <Section title="Runtime and environment">
      <p className="text-muted-foreground text-xs">Admins only.</p>
      <Facts
        rows={[
          ["Node.js", r.node],
          ["Platform", r.platform],
          ["OS", r.os],
          ["Uptime", fmtUptime(r.uptimeSeconds)],
          ["Time zone", r.timeZone],
          [
            "Server time",
            new Date(r.serverTime).toLocaleString("en-CA", {
              dateStyle: "medium",
              timeStyle: "medium",
              timeZone: r.timeZone,
            }),
          ],
        ]}
      />
      <h4 className="pt-2 font-medium">Database</h4>
      <Facts
        rows={[
          ["SQLite", d.sqlite],
          ["Migrations", `${d.migrations}${d.latestMigration ? ` (${d.latestMigration})` : ""}`],
          ["Database size", fmtBytes(d.sizeBytes)],
          ["Config", mono(d.configDir)],
          [
            "Inbox",
            d.inboxDir ? (
              <>
                {mono(d.inboxDir)} · writable: {yesNo(d.inboxWritable)}
              </>
            ) : (
              "off"
            ),
          ],
          [
            "Backup copy",
            copy ? (
              <>
                {mono(copy.dir)} · writable: {yesNo(copy.writable)} · last copy:{" "}
                {copy.last
                  ? `${formatDate(copy.last.at)}, ${copy.last.ok ? "ok" : `failed (${copy.last.error})`}`
                  : "none yet"}
              </>
            ) : (
              "off"
            ),
          ],
        ]}
      />
      <h4 className="pt-2 font-medium">Container</h4>
      <Facts
        rows={[
          ["Host", c.kind],
          ...(c.hostName ? [["Host name", c.hostName] as [string, ReactNode]] : []),
          ...(c.containerName ? [["Container", c.containerName] as [string, ReactNode]] : []),
          ["PUID / PGID", `${c.puid ?? "—"} / ${c.pgid ?? "—"} (running as ${c.runningAs ?? "—"})`],
          ["UMASK", c.umask ?? "—"],
          ["UPLOAD_MAX_MB", String(c.uploadMaxMb)],
          ["LOG_LEVEL", c.logLevel],
          ["TRUST_PROXY", c.trustProxy],
          ["Port", String(c.port)],
        ]}
      />
    </Section>
  );
}

const COLS: Col<AboutComponent>[] = [
  {
    id: "name",
    header: "Component",
    value: (r) => r.name,
    cell: (r) => <Ext href={r.homepage}>{r.name}</Ext>,
  },
  { id: "version", header: "Version", value: (r) => r.version },
  { id: "licence", header: "Licence", value: (r) => r.licence },
];

function ComponentsSection({ c }: { c: AboutResponse["components"] }) {
  return (
    <Section title="Open-source components">
      <p className="text-muted-foreground">
        Everything shipped in the image: the packages, the Node.js runtime, the base image and
        bundled assets.{" "}
        <a
          href={c.noticesUrl}
          target="_blank"
          rel="noreferrer noopener"
          className="text-primary underline-offset-2 hover:underline"
        >
          Full licence texts (THIRD_PARTY_NOTICES)
        </a>
      </p>
      <DataTable
        rows={c.items}
        cols={COLS}
        label="open-source components"
        filter
        countNoun="components"
        pageSize={50}
        rowProps={() => ({ "data-testid": "component-row" })}
      />
    </Section>
  );
}
