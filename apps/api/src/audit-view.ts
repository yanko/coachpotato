/**
 * AUD-2: the audit log for people. Each row gets a category, an outcome and one plain-English
 * sentence (actor, action, target, key numbers). Filters run in SQL with keyset pagination, so
 * the page stays fast with 100k rows.
 */
import type { Db } from "./db/index.ts";

export const AUDIT_CATEGORIES = [
  "sign-in",
  "imports",
  "settings",
  "users",
  "backups",
  "maintenance",
  "system",
] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];
export type AuditOutcome = "success" | "refused";

/** SQL condition for each category (on `action`); `system` is everything else. */
const CATEGORY_SQL: Record<Exclude<AuditCategory, "system">, string> = {
  "sign-in": "action LIKE 'auth.%'",
  imports: "(action LIKE 'import.%' OR action = 'sensor.create')",
  settings:
    "(action LIKE 'setting.%' OR action LIKE 'tariff.%' OR action LIKE 'rates.%' OR action LIKE 'override.%' OR action IN ('sensor.update', 'sensor.clock.apply'))",
  users: "action LIKE 'user.%'",
  backups: "(action LIKE 'backup.%' OR action = 'database.download')",
  maintenance:
    "(action LIKE 'data.rebuild%' OR action LIKE 'system.factory_reset%' OR action LIKE 'system.clear_data%' OR action LIKE 'system.reset_all%')",
};
const SYSTEM_SQL = `NOT (${Object.values(CATEGORY_SQL).join(" OR ")})`;

const REFUSED_SQL =
  "(status_code >= 400 OR action LIKE '%\\_failed' ESCAPE '\\' OR action LIKE '%\\_refused' ESCAPE '\\' OR action LIKE '%\\_rejected' ESCAPE '\\' OR action LIKE '%.reject' OR action LIKE '%.refuse' OR action IN ('auth.lockout', 'auth.login_while_locked', 'request.rejected', 'import.error'))";

export function auditCategory(action: string): AuditCategory {
  if (action.startsWith("auth.")) return "sign-in";
  if (action.startsWith("import.") || action === "sensor.create") return "imports";
  if (
    /^(setting|tariff|rates|override)\./.test(action) ||
    action === "sensor.update" ||
    action === "sensor.clock.apply"
  )
    return "settings";
  if (action.startsWith("user.")) return "users";
  if (action.startsWith("backup.") || action === "database.download") return "backups";
  if (
    action.startsWith("data.rebuild") ||
    action.startsWith("system.factory_reset") ||
    action.startsWith("system.clear_data") ||
    action.startsWith("system.reset_all")
  )
    return "maintenance";
  return "system";
}

export function auditOutcome(action: string, statusCode: number | null): AuditOutcome {
  if ((statusCode ?? 0) >= 400) return "refused";
  if (/(_failed|_refused|_rejected|\.reject|\.refuse)$/.test(action)) return "refused";
  if (
    ["auth.lockout", "auth.login_while_locked", "request.rejected", "import.error"].includes(action)
  )
    return "refused";
  return "success";
}

export interface AuditRowLike {
  id: number;
  ts: string;
  actorType: string;
  actorName: string | null;
  actorRole: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  beforeJson: string | null;
  afterJson: string | null;
  statusCode: number | null;
}

type Obj = Record<string, unknown>;
const parse = (s: string | null): Obj | null => {
  if (!s) return null;
  try {
    const v = JSON.parse(s) as unknown;
    return v && typeof v === "object" ? (v as Obj) : { value: v };
  } catch {
    return null;
  }
};
const str = (v: unknown) =>
  v === null || v === undefined ? "—" : typeof v === "string" ? v : JSON.stringify(v);
const q = (v: unknown) => `“${str(v)}”`;

/** "admin", "The inbox", "Someone not signed in" … */
export function actorText(r: Pick<AuditRowLike, "actorType" | "actorName">): string {
  if (r.actorType === "user") return r.actorName ?? "A user";
  if (r.actorType === "system") {
    if (r.actorName === "inbox") return "The inbox";
    if (r.actorName === "nightly") return "The nightly backup";
    if (r.actorName === "cli") return "The command line";
    return r.actorName ? `The system (${r.actorName})` : "The system";
  }
  return "Someone not signed in";
}

/** One sentence for a row. `users` maps user ids to names (for role changes, disables …). */
export function describeAudit(
  r: AuditRowLike,
  users: ReadonlyMap<string, string> = new Map(),
  sensors: ReadonlyMap<string, string> = new Map(),
): string {
  if (r.action === "import.dry_run") {
    let files: string[] = [];
    try {
      const v = JSON.parse(r.afterJson ?? "[]") as { filename?: string }[];
      if (Array.isArray(v)) files = v.map((f) => f.filename ?? "?");
    } catch {}
    return `${actorText(r)} previewed an import of ${files.length ? files.join(", ") : "files"} (nothing stored).`;
  }
  const a = parse(r.afterJson) ?? {};
  const b = parse(r.beforeJson) ?? {};
  const who = actorText(r);
  const userName = (id: string | null) => (id ? (users.get(id) ?? `user #${id}`) : "a user");
  const reason = a.reason ? `: ${str(a.reason)}` : "";
  const http = () => (r.entityId ? ` (${r.entityId})` : "");
  switch (r.action) {
    case "auth.setup_admin":
      return `${who} created the first admin account.`;
    case "auth.login":
      return `${who} signed in.`;
    case "auth.logout":
      return `${who} signed out.`;
    case "auth.login_failed":
      return `Failed sign-in for ${q(a.username ?? r.actorName)}.`;
    case "auth.login_while_locked":
      return `Sign-in refused for ${q(a.username ?? r.actorName)}: the account is locked.`;
    case "auth.lockout":
      return `${q(a.username ?? r.actorName)} was locked after repeated failed sign-ins.`;
    case "auth.invite_preview":
      return `${who} opened an invite link.`;
    case "auth.invite_preview_failed":
      return `${who} opened an invite link that isn't valid.`;
    case "auth.reset_preview":
      return `${who} opened a password-reset link.`;
    case "auth.reset_preview_failed":
      return `${who} opened a password-reset link that isn't valid.`;
    case "auth.password_change":
      return `${who} changed their password.`;
    case "auth.password_reset":
      return `${who} set a new password with a reset link.`;
    case "auth.reset_admin_password":
      return `${who} reset the password of ${q(a.username ?? userName(r.entityId))}${r.actorName === "cli" ? "" : " from the command line"}.`;
    case "import.commit": {
      const what = `${str(a.filename)}${a.granularity ? ` (${str(a.granularity)})` : ""}`;
      return `${who} imported ${what}${a.summary ? `: ${str(a.summary)}` : "."}`;
    }
    case "import.skip_duplicate":
      return `${who} uploaded ${str(a.filename)} again; it was already imported, nothing changed.`;
    case "import.reject":
    case "import.refuse":
    case "import.error":
      return `${who}'s import of ${str(a.filename)} was refused${reason}.`;
    case "sensor.create":
      return `${who} added sensor ${str(a.externalId)} (${str(a.name)}).`;
    case "sensor.update":
      return `${who} changed the settings of sensor ${str(a.name ?? b.name ?? r.entityId)}.`;
    case "sensor.clock.apply":
      return `${who} changed the clock of ${r.entityId ? (sensors.get(r.entityId) ?? `sensor #${r.entityId}`) : "a sensor"}.`;
    case "setting.update":
      return `${who} changed setting ${str(r.entityId)} from ${str(b.value)} to ${str(a.value)}.`;
    case "setting.reset":
      return `${who} reset setting ${str(r.entityId)} to its default.`;
    case "setting.reject":
      return `${who}'s change to setting ${str(r.entityId)} was refused${a.issues ? `: ${str((a.issues as unknown[]).join("; "))}` : ""}.`;
    case "tariff.create":
      return `${who} added ${str(a.plan)} prices from ${str(a.effectiveFrom)}.`;
    case "tariff.update":
      return `${who} edited ${str(a.plan ?? b.plan)} prices from ${str(a.effectiveFrom ?? b.effectiveFrom)}.`;
    case "tariff.seed":
      return `${who} loaded the built-in tariff rows.`;
    case "rates.source.seed":
      return `${who} loaded the built-in rate sources.`;
    case "rates.source.create":
      return `${who} added rate source ${q(a.name)}.`;
    case "rates.source.update":
      return `${who} edited rate source ${q(a.name ?? b.name)}${a.enabled !== b.enabled ? (a.enabled ? " and enabled it" : " and disabled it") : ""}.`;
    case "rates.source.delete":
      return `${who} removed rate source ${q(b.name)}.`;
    case "rates.template.save":
      return `${who} saved version ${str(a.version)} of rate source #${str(r.entityId)}'s template${a.note ? ` (${str(a.note)})` : ""}.`;
    case "rates.test":
      return `${who} tested rate source ${q(a.name)}: ${a.ok ? "parsed" : `failed (${str(a.error)})`}.`;
    case "rates.check": {
      const list =
        (a.sources as { name: string; ok: boolean; changes: number }[] | undefined) ?? [];
      return `${who} checked for rate updates: ${list.map((x) => `${x.name} ${x.ok ? `${x.changes} change${x.changes === 1 ? "" : "s"}` : "failed"}`).join(", ") || "no sources enabled"}.`;
    }
    case "rates.apply":
      return `${who} applied ${(a.changes as unknown[] | undefined)?.length ?? 0} rate change(s) from ${((a.sources as { name: string }[] | undefined) ?? []).map((x) => x.name).join(", ")}.`;
    case "rates.reject":
      return `${who}'s rate-source request was refused: ${str(a.error)}.`;
    case "override.create":
      return `${who} added an adjustment (${str(a.op)}, ${str(a.from)} → ${str(a.to)})${a.reason ? `: ${str(a.reason)}` : ""}.`;
    case "override.revert":
      return `${who} reverted adjustment #${str(r.entityId)}.`;
    case "user.invite_create":
      return `${who} invited ${q(a.username)} as ${str(a.role)}.`;
    case "user.invite_accept":
      return `${q(a.username ?? r.actorName)} accepted an invite.`;
    case "user.invite_revoke":
      return `${who} revoked invite #${str(r.entityId)}.`;
    case "user.role_change":
      return `${who} changed ${userName(r.entityId)}'s role from ${str(b.role)} to ${str(a.role)}.`;
    case "user.disable":
      return `${who} disabled ${userName(r.entityId)}${typeof a.sessionsEnded === "number" ? ` (${a.sessionsEnded} session${a.sessionsEnded === 1 ? "" : "s"} ended)` : ""}.`;
    case "user.enable":
      return `${who} enabled ${userName(r.entityId)}.`;
    case "user.reset_link_create":
      return `${who} created a password-reset link for ${userName(r.entityId)}.`;
    case "backup.create":
      return `${who} wrote backup ${str(r.entityId)}${a.reason ? ` (${str(a.reason)})` : ""}.`;
    case "backup.restore":
      return `${who} restored backup ${str(r.entityId)}.`;
    case "database.download":
      return `${who} downloaded the database (${str(a.copy)}).`;
    case "backup.nightly_failed":
      return `The nightly backup failed: ${str(a.error)}.`;
    case "backup.prune":
      return `${who} removed old nightly backups.`;
    case "data.rebuild":
      return `${who} rebuilt the derived data from the raw imports.`;
    case "system.start":
      return `The server started${a.version ? ` (version ${str(a.version)})` : ""}.`;
    case "system.factory_reset":
      return `${who} ran a factory reset.`;
    case "system.clear_data":
      return `${who} cleared the data and kept the settings${a.safetyBackup ? ` (backup ${str(a.safetyBackup)})` : ""}.`;
    case "system.reset_all":
      return `${who} reset everything to defaults${a.safetyBackup ? ` (backup ${str(a.safetyBackup)})` : ""}.`;
    case "request.rejected":
      return `${who}'s request was refused with ${r.statusCode ?? "an error"}${http()}.`;
    case "request.unaudited":
      return `${who} made a request without a specific audit entry${http()}.`;
  }
  // Fallback for actions without a template: "admin: user invite refused (#12)".
  const words = r.action.replace(/[._]/g, " ");
  const target = r.entityId ? ` (${r.entityType ?? "item"} ${r.entityId})` : "";
  return `${who}: ${words}${target}${reason}.`;
}

export interface AuditQuery {
  limit: number;
  before?: number;
  user?: string;
  category?: AuditCategory;
  outcome?: AuditOutcome;
  /** UTC instants (the route converts Toronto dates). */
  fromTs?: string;
  toTs?: string;
  q?: string;
}

/** Filtered rows, newest first, keyset-paginated by id. */
export function queryAudit(db: Db, f: AuditQuery) {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.before) {
    where.push("id < ?");
    args.push(f.before);
  }
  if (f.user) {
    where.push("actor_name = ?");
    args.push(f.user);
  }
  if (f.category) where.push(f.category === "system" ? SYSTEM_SQL : CATEGORY_SQL[f.category]);
  if (f.outcome) where.push(f.outcome === "refused" ? REFUSED_SQL : `NOT ${REFUSED_SQL}`);
  if (f.fromTs) {
    where.push("ts >= ?");
    args.push(f.fromTs);
  }
  if (f.toTs) {
    where.push("ts < ?");
    args.push(f.toTs);
  }
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push(
      "(action LIKE ?1x OR actor_name LIKE ?1x OR entity_id LIKE ?1x OR ip LIKE ?1x OR request_id LIKE ?1x OR after_json LIKE ?1x OR before_json LIKE ?1x)".replaceAll(
        "?1x",
        "? ESCAPE '\\'",
      ),
    );
    for (let i = 0; i < 7; i++) args.push(like);
  }
  const sql = `SELECT id, ts, actor_type AS actorType, actor_id AS actorId, actor_name AS actorName,
      actor_role AS actorRole, ip, action, entity_type AS entityType, entity_id AS entityId,
      before_json AS beforeJson, after_json AS afterJson, request_id AS requestId,
      status_code AS statusCode, hash
    FROM audit_log ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY id DESC LIMIT ?`;
  const rows = db.$client.prepare(sql).all(...args, f.limit + 1) as (AuditRowLike & {
    actorId: number | null;
    ip: string | null;
    requestId: string | null;
    hash: string;
  })[];
  const more = rows.length > f.limit;
  const page = rows.slice(0, f.limit);
  const users = new Map(
    (
      db.$client.prepare("SELECT id, username FROM users").all() as {
        id: number;
        username: string;
      }[]
    ).map((u) => [String(u.id), u.username]),
  );
  const sensors = new Map(
    (
      db.$client.prepare("SELECT id, name FROM sensors").all() as { id: number; name: string }[]
    ).map((s) => [String(s.id), s.name]),
  );
  return {
    entries: page.map((r) => ({
      ...r,
      before: parse(r.beforeJson),
      after: parse(r.afterJson),
      category: auditCategory(r.action),
      outcome: auditOutcome(r.action, r.statusCode),
      sentence: describeAudit(r, users, sensors),
    })),
    next: more ? (page.at(-1)?.id ?? null) : null,
  };
}

/**
 * Accounts and system actors (for the user filter). A failed sign-in records the name that was
 * typed as an anonymous actor; that's not an account, so it isn't offered here.
 */
export function auditActors(db: Db): string[] {
  return (
    db.$client
      .prepare(
        "SELECT DISTINCT actor_name AS n FROM audit_log WHERE actor_name IS NOT NULL AND actor_type <> 'anonymous' ORDER BY n",
      )
      .all() as { n: string }[]
  ).map((r) => r.n);
}
