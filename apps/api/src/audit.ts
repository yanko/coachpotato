/**
 * AUD-1: append-only, hash-chained audit log.
 *
 * hash = sha256(prev_hash + "\n" + canonical JSON of the row's fields). The first row chains
 * from GENESIS. Rewriting any row breaks its own hash; deleting or reordering rows breaks the
 * next row's prev_hash. Truncating the newest rows is only detectable against a head hash kept
 * elsewhere (the verify endpoint returns it, and backups record it from Phase 4).
 */
import { createHash } from "node:crypto";
import { asc, desc, gt } from "drizzle-orm";
import type { Db } from "./db/index.ts";
import { auditLog } from "./db/schema.ts";

export const GENESIS = "0".repeat(64);

export interface Actor {
  type: "user" | "system" | "anonymous";
  id?: number | null;
  name?: string | null;
  role?: string | null;
}

export interface AuditEntry {
  actor: Actor;
  action: string;
  ip?: string | null;
  entityType?: string | null;
  entityId?: string | number | null;
  before?: unknown;
  after?: unknown;
  requestId?: string | null;
  statusCode?: number | null;
  /** Fixed timestamp for tests; defaults to now. */
  ts?: string;
}

type AuditRow = typeof auditLog.$inferSelect;
type HashedFields = Omit<AuditRow, "id" | "hash">;

const FIELD_ORDER: (keyof HashedFields)[] = [
  "ts",
  "actorType",
  "actorId",
  "actorName",
  "actorRole",
  "ip",
  "action",
  "entityType",
  "entityId",
  "beforeJson",
  "afterJson",
  "requestId",
  "statusCode",
  "prevHash",
];

export function rowHash(f: HashedFields): string {
  const canonical = JSON.stringify(FIELD_ORDER.map((k) => f[k] ?? null));
  return createHash("sha256").update(`${f.prevHash}\n${canonical}`).digest("hex");
}

const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v));

/** Append one row. Synchronous, so the read of the previous hash and the insert are atomic. */
export function writeAudit(db: Db, e: AuditEntry): AuditRow {
  return db.transaction((tx) => {
    const last = tx
      .select({ hash: auditLog.hash })
      .from(auditLog)
      .orderBy(desc(auditLog.id))
      .limit(1)
      .get();
    const fields: HashedFields = {
      ts: e.ts ?? new Date().toISOString(),
      actorType: e.actor.type,
      actorId: e.actor.id ?? null,
      actorName: e.actor.name ?? null,
      actorRole: e.actor.role ?? null,
      ip: e.ip ?? null,
      action: e.action,
      entityType: e.entityType ?? null,
      entityId: e.entityId === undefined || e.entityId === null ? null : String(e.entityId),
      beforeJson: json(e.before),
      afterJson: json(e.after),
      requestId: e.requestId ?? null,
      statusCode: e.statusCode ?? null,
      prevHash: last?.hash ?? GENESIS,
    };
    return tx
      .insert(auditLog)
      .values({ ...fields, hash: rowHash(fields) })
      .returning()
      .get();
  });
}

/** All rows in id order, read in pages so a long log isn't loaded at once. */
function* allRows(db: Db, pageSize = 1000): Generator<AuditRow> {
  let after = 0;
  for (;;) {
    const page = db
      .select()
      .from(auditLog)
      .where(gt(auditLog.id, after))
      .orderBy(asc(auditLog.id))
      .limit(pageSize)
      .all();
    yield* page;
    const last = page.at(-1);
    if (!last || page.length < pageSize) return;
    after = last.id;
  }
}

export interface VerifyResult {
  ok: boolean;
  rows: number;
  headHash: string;
  /** First row whose hash or link doesn't verify. */
  brokenAt?: { id: number; reason: "hash_mismatch" | "chain_break" };
}

export function verifyAudit(db: Db): VerifyResult {
  let prev = GENESIS;
  let rows = 0;
  for (const r of allRows(db)) {
    rows++;
    if (r.prevHash !== prev)
      return { ok: false, rows, headHash: prev, brokenAt: { id: r.id, reason: "chain_break" } };
    if (rowHash(r) !== r.hash) {
      return { ok: false, rows, headHash: prev, brokenAt: { id: r.id, reason: "hash_mismatch" } };
    }
    prev = r.hash;
  }
  return { ok: true, rows, headHash: prev };
}

const CSV_COLUMNS: (keyof AuditRow)[] = ["id", ...FIELD_ORDER, "hash"];

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function* auditCsv(db: Db): Generator<string> {
  yield `${CSV_COLUMNS.join(",")}\r\n`;
  for (const r of allRows(db)) {
    yield `${CSV_COLUMNS.map((c) => csvCell(r[c])).join(",")}\r\n`;
  }
}
