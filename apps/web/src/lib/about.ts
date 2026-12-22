/**
 * About dialog helpers: formatting, the diagnostics text for bug reports, and a copy that works
 * on plain http (a LAN address isn't a secure context, so navigator.clipboard is missing there).
 */
import type { AboutResponse } from "@coachpotato/schema";

/** "v0.8.0 · f169f29" for a release build, "v0.8.0 · dev" for a local one. */
export const versionLabel = (a: AboutResponse["app"]) =>
  `v${a.version} · ${a.commit ? a.commit.slice(0, 7) : "dev"}`;

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

export function fmtUptime(s: number): string {
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  return `${m} min`;
}

const yes = (b: boolean) => (b ? "yes" : "no");

/**
 * A plain-text block for bug reports: the same allow-listed fields the dialog shows, nothing
 * else (no env dump, no user names, no tokens). Admins only: needs the runtime block.
 */
export function diagnosticsText(a: AboutResponse): string {
  const lines = [
    `Coach Potato ${a.app.version}${a.app.dev ? " (dev build)" : ""}`,
    `Commit: ${a.app.commit ?? "unknown"}`,
    `Build date: ${a.app.buildDate ?? "unknown"}`,
  ];
  const r = a.runtime;
  if (r) {
    const d = r.database;
    const c = r.container;
    const copy = d.backupCopy;
    lines.push(
      "",
      "Runtime",
      `Node.js: ${r.node}`,
      `Platform: ${r.platform}`,
      `OS: ${r.os}`,
      `Uptime: ${fmtUptime(r.uptimeSeconds)}`,
      `Time zone: ${r.timeZone}`,
      `Server time: ${r.serverTime}`,
      "",
      "Database",
      `SQLite: ${d.sqlite}`,
      `Migrations: ${d.migrations}${d.latestMigration ? ` (${d.latestMigration})` : ""}`,
      `Database size: ${fmtBytes(d.sizeBytes)}`,
      `Config: ${d.configDir}`,
      `Inbox: ${d.inboxDir ?? "off"}${d.inboxDir ? ` (writable: ${yes(d.inboxWritable)})` : ""}`,
      `Backup copy: ${
        copy
          ? `${copy.dir} (writable: ${yes(copy.writable)}; last copy: ${
              copy.last ? `${copy.last.at} ${copy.last.ok ? "ok" : "failed"}` : "none yet"
            })`
          : "off"
      }`,
      "",
      "Container",
      `Host: ${c.kind}${c.hostOs && c.kind !== "Unraid" ? ` (${c.hostOs})` : ""}`,
      ...(c.containerName ? [`Container name: ${c.containerName}`] : []),
      `PUID/PGID: ${c.puid ?? "—"}/${c.pgid ?? "—"} (running as ${c.runningAs ?? "—"})`,
      `UMASK: ${c.umask ?? "—"}`,
      `UPLOAD_MAX_MB: ${c.uploadMaxMb}`,
      `LOG_LEVEL: ${c.logLevel}`,
      `TRUST_PROXY: ${c.trustProxy}`,
      `Port: ${c.port}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Copy text: the async clipboard where it exists (secure contexts), else a hidden textarea and
 * execCommand("copy"), placed inside `host` (an open dialog traps focus outside itself).
 */
export async function copyText(text: string, host: HTMLElement = document.body): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard?.writeText(text);
      return true;
    } catch {
      // permission refused: try the fallback
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  host.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } finally {
    ta.remove();
  }
  return ok;
}
