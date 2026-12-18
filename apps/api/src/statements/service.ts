/**
 * Tenant statement lifecycle (SPEC §4.16 TS-3…TS-6, TS-10): draft, preview, issue, void, re-issue.
 */
import {
  type Adjustment,
  type DateRange,
  type FixedChargeChoice,
  type IssuedFigures,
  nextSequence,
  overlaps,
  type PeriodKind,
  type StatementDoc,
  statementNumber,
} from "@coachpotato/core";
import { CoachFixedCharge } from "@coachpotato/schema";
import { and, desc, eq, ne } from "drizzle-orm";
import { type Actor, writeAudit } from "../audit.ts";
import type { Db } from "../db/index.ts";
import { statements } from "../db/schema.ts";
import { getSetting } from "../settings.ts";
import {
  computeTrueUps,
  gatherStatementDoc,
  parseFixedChargeJson,
  StatementGatherError,
} from "./gather.ts";
import { renderStatementHtml } from "./html.ts";
import { renderStatementPdf, statementFilename } from "./pdf.ts";

export class StatementError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "StatementError";
    this.statusCode = statusCode;
  }
}

export type StatementRow = typeof statements.$inferSelect;

export interface DraftBody {
  kind: PeriodKind;
  from: string;
  to: string;
  fixedCharge?: FixedChargeChoice | null;
}

type AuditCtx = { actor: Actor; ip?: string; requestId?: string };

const who = (a: Actor) => a.name ?? a.type;

function torontoToday(): string {
  return Temporal.Now.plainDateISO("America/Toronto").toString();
}

function torontoYear(isoDate: string): number {
  return Temporal.PlainDate.from(isoDate).year;
}

function dueDate(issueDate: string, dueDays: number): string {
  return Temporal.PlainDate.from(issueDate).add({ days: dueDays }).toString();
}

function listNumbers(db: Db): string[] {
  return db
    .select({ number: statements.number })
    .from(statements)
    .all()
    .map((r) => r.number)
    .filter((n): n is string => !!n);
}

function nextNumber(db: Db, issueDate: string): string {
  const prefix = getSetting(db, "statements.prefix");
  const year = torontoYear(issueDate);
  const seq = nextSequence(listNumbers(db), prefix, year);
  return statementNumber(prefix, year, seq);
}

function previewNumber(db: Db): string {
  return nextNumber(db, torontoToday());
}

function rowFixed(row: StatementRow): FixedChargeChoice | null {
  return parseFixedChargeJson(row.fixedChargeJson);
}

function issuedFiguresOf(doc: StatementDoc): IssuedFigures {
  return {
    number: doc.number,
    lines: doc.figures.lines,
    totalCents: doc.figures.totalCents,
    billedShare: doc.figures.billedShare,
  };
}

function adjustmentsFromDoc(doc: StatementDoc): Adjustment[] {
  // Reconstruct Adjustment records from the stored snapshot for later true-ups.
  return doc.adjustments.map((a) => {
    const exact = {
      off: 0,
      mid: 0,
      on: 0,
      delivery: 0,
      regulatory: 0,
      oer: 0,
      hst: 0,
      fixed: 0,
    };
    const lines = a.lines.map((l) => {
      const key = labelToKey(l.label);
      if (key) exact[key] = l.cents / 100;
      return { key: key ?? ("off" as const), cents: l.cents };
    });
    return {
      number: a.number,
      reason: a.title.includes("estimated → billed")
        ? ("estimated_to_billed" as const)
        : ("changed" as const),
      exact,
      lines: lines.filter((l) => l.key),
      cents: a.cents,
    };
  });
}

function labelToKey(label: string): keyof IssuedFigures["lines"] | null {
  const map: Record<string, keyof IssuedFigures["lines"]> = {
    "Off-peak": "off",
    "Mid-peak": "mid",
    "On-peak": "on",
    Delivery: "delivery",
    Regulatory: "regulatory",
    "Ontario Electricity Rebate": "oer",
    HST: "hst",
    "Fixed charge share": "fixed",
  };
  for (const [k, v] of Object.entries(map)) if (label.startsWith(k)) return v;
  return null;
}

/** Issued non-void statements whose adjustments settle earlier ones. */
function carriedFor(db: Db, targetNumber: string, beforeId: number | null): Adjustment[] {
  const rows = db
    .select()
    .from(statements)
    .where(and(eq(statements.status, "issued"), ne(statements.number, targetNumber)))
    .all()
    .filter((r) => (beforeId === null ? true : r.id < beforeId));
  const out: Adjustment[] = [];
  for (const r of rows) {
    if (!r.snapshotJson) continue;
    const doc = JSON.parse(r.snapshotJson) as StatementDoc;
    for (const a of adjustmentsFromDoc(doc)) {
      if (a.number === targetNumber) out.push(a);
    }
  }
  return out;
}

function requireNames(db: Db) {
  const issuer = getSetting(db, "statements.issuerName").trim();
  const tenant = getSetting(db, "statements.tenantName").trim();
  if (!issuer || !tenant) {
    throw new StatementError(
      "Set the issuer name and tenant name in Settings → Statements before issuing.",
      400,
    );
  }
}

function assertNoOverlap(db: Db, period: DateRange, exceptId?: number) {
  const issued = db
    .select()
    .from(statements)
    .where(eq(statements.status, "issued"))
    .all()
    .filter((r) => r.id !== exceptId);
  for (const r of issued) {
    if (overlaps(period, { from: r.periodFrom, to: r.periodTo })) {
      throw new StatementError(
        `Period overlaps issued statement ${r.number} (${r.periodFrom} – ${r.periodTo}).`,
        409,
      );
    }
  }
}

function publicView(row: StatementRow, doc?: StatementDoc | null) {
  return {
    id: row.id,
    status: row.status,
    kind: row.kind,
    period: { from: row.periodFrom, to: row.periodTo },
    fixedCharge: rowFixed(row),
    number: row.number,
    issueDate: row.issueDate,
    dueDate: row.dueDate,
    voidReason: row.voidReason,
    voidedAt: row.voidedAt,
    reissueOfId: row.reissueOfId,
    pdfSha256: row.pdfSha256,
    filename: row.number ? statementFilename(row.number) : null,
    totalCents:
      doc?.totalCents ??
      (row.snapshotJson ? (JSON.parse(row.snapshotJson) as StatementDoc).totalCents : null),
    createdAt: row.createdAt,
    createdBy: row.createdBy,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
  };
}

export function listStatements(db: Db) {
  return db
    .select()
    .from(statements)
    .orderBy(desc(statements.id))
    .all()
    .map((r) => publicView(r));
}

export function getStatement(db: Db, id: number) {
  const row = db.select().from(statements).where(eq(statements.id, id)).get();
  if (!row) throw new StatementError("Statement not found", 404);
  return row;
}

export function createDraft(db: Db, body: DraftBody, audit: AuditCtx) {
  if (body.from > body.to) throw new StatementError("Period start must be on or before the end.");
  const fixed =
    body.fixedCharge === undefined
      ? null
      : body.fixedCharge === null
        ? null
        : CoachFixedCharge.parse(body.fixedCharge);
  const now = new Date().toISOString();
  const w = who(audit.actor);
  const row = db
    .insert(statements)
    .values({
      status: "draft",
      kind: body.kind,
      periodFrom: body.from,
      periodTo: body.to,
      fixedChargeJson: fixed ? JSON.stringify(fixed) : null,
      createdAt: now,
      createdBy: w,
      updatedAt: now,
      updatedBy: w,
    })
    .returning()
    .get();
  writeAudit(db, {
    ...audit,
    action: "statement.create",
    entityType: "statement",
    entityId: String(row.id),
    after: { id: row.id, kind: row.kind, from: row.periodFrom, to: row.periodTo },
  });
  return publicView(row);
}

export function updateDraft(db: Db, id: number, body: Partial<DraftBody>, audit: AuditCtx) {
  const row = getStatement(db, id);
  if (row.status !== "draft") throw new StatementError("Only drafts can be edited.", 409);
  const kind = body.kind ?? (row.kind as PeriodKind);
  const from = body.from ?? row.periodFrom;
  const to = body.to ?? row.periodTo;
  if (from > to) throw new StatementError("Period start must be on or before the end.");
  let fixedJson = row.fixedChargeJson;
  if (body.fixedCharge !== undefined) {
    fixedJson =
      body.fixedCharge === null ? null : JSON.stringify(CoachFixedCharge.parse(body.fixedCharge));
  }
  const now = new Date().toISOString();
  const updated = db
    .update(statements)
    .set({
      kind,
      periodFrom: from,
      periodTo: to,
      fixedChargeJson: fixedJson,
      updatedAt: now,
      updatedBy: who(audit.actor),
    })
    .where(eq(statements.id, id))
    .returning()
    .get();
  writeAudit(db, {
    ...audit,
    action: "statement.update",
    entityType: "statement",
    entityId: String(id),
    before: { kind: row.kind, from: row.periodFrom, to: row.periodTo },
    after: { kind, from, to },
  });
  return publicView(updated);
}

export function deleteDraft(db: Db, id: number, audit: AuditCtx) {
  const row = getStatement(db, id);
  if (row.status !== "draft") throw new StatementError("Only drafts can be deleted.", 409);
  db.delete(statements).where(eq(statements.id, id)).run();
  writeAudit(db, {
    ...audit,
    action: "statement.delete",
    entityType: "statement",
    entityId: String(id),
    before: { id, kind: row.kind, from: row.periodFrom, to: row.periodTo },
  });
  return { ok: true };
}

function buildLiveDoc(db: Db, row: StatementRow, opts?: { number?: string; issueDate?: string }) {
  const issueDate = opts?.issueDate ?? torontoToday();
  const number = opts?.number ?? row.number ?? previewNumber(db);
  const due = dueDate(issueDate, getSetting(db, "statements.dueDays"));
  const fixed = rowFixed(row);
  const earlier = db
    .select()
    .from(statements)
    .where(eq(statements.status, "issued"))
    .all()
    .map((r) => {
      const snap = r.snapshotJson ? (JSON.parse(r.snapshotJson) as StatementDoc) : null;
      if (!snap || !r.number) return null;
      return {
        number: r.number,
        kind: r.kind as PeriodKind,
        period: { from: r.periodFrom, to: r.periodTo },
        fixedCharge: rowFixed(r),
        figures: issuedFiguresOf(snap),
        carried: carriedFor(db, r.number, row.status === "draft" ? null : r.id),
      };
    })
    .filter((x): x is NonNullable<typeof x> => !!x);

  const adjustments = computeTrueUps(db, earlier);
  try {
    return gatherStatementDoc(db, {
      kind: row.kind as PeriodKind,
      period: { from: row.periodFrom, to: row.periodTo },
      fixedCharge: fixed,
      status: row.status === "draft" ? "draft" : (row.status as "issued" | "void"),
      number,
      issueDate,
      dueDate: due,
      adjustments,
    });
  } catch (e) {
    if (e instanceof StatementGatherError) throw new StatementError(e.message, e.statusCode);
    throw e;
  }
}

export function previewStatement(db: Db, id: number) {
  const row = getStatement(db, id);
  if (row.status === "issued" || row.status === "void") {
    if (!row.snapshotJson) throw new StatementError("Issued statement has no snapshot.", 500);
    const doc = JSON.parse(row.snapshotJson) as StatementDoc;
    return {
      ...publicView(row, doc),
      doc,
      html: renderStatementHtml(doc),
      live: false,
    };
  }
  const { doc, coachTotalCad } = buildLiveDoc(db, row);
  return {
    ...publicView(row, doc),
    doc,
    html: renderStatementHtml(doc),
    live: true,
    coachTotalCad,
  };
}

export async function issueStatement(db: Db, id: number, audit: AuditCtx) {
  const row = getStatement(db, id);
  if (row.status !== "draft") throw new StatementError("Only drafts can be issued.", 409);
  requireNames(db);
  assertNoOverlap(db, { from: row.periodFrom, to: row.periodTo });

  const issueDate = torontoToday();
  // Issue time is the PDF creation date so a re-render matches stored bytes (TS-8).
  const issueInstant = new Date();
  const number = nextNumber(db, issueDate);
  const { doc, coachTotalCad } = buildLiveDoc(db, row, { number, issueDate });
  doc.status = "issued";
  const { bytes, sha256 } = await renderStatementPdf(doc, issueInstant);
  const due = dueDate(issueDate, getSetting(db, "statements.dueDays"));
  const now = issueInstant.toISOString();
  const updated = db
    .update(statements)
    .set({
      status: "issued",
      number,
      issueDate,
      dueDate: due,
      snapshotJson: JSON.stringify(doc),
      pdfBlob: bytes,
      pdfSha256: sha256,
      updatedAt: now,
      updatedBy: who(audit.actor),
    })
    .where(eq(statements.id, id))
    .returning()
    .get();

  writeAudit(db, {
    ...audit,
    action: "statement.issue",
    entityType: "statement",
    entityId: String(id),
    after: {
      number,
      issueDate,
      from: row.periodFrom,
      to: row.periodTo,
      totalCents: doc.totalCents,
      sha256,
      coachTotalCad,
    },
  });
  return { ...publicView(updated, doc), doc };
}

export function voidStatement(db: Db, id: number, reason: string, audit: AuditCtx) {
  const row = getStatement(db, id);
  if (row.status !== "issued")
    throw new StatementError("Only issued statements can be voided.", 409);
  const trimmed = reason.trim();
  if (trimmed.length < 3) throw new StatementError("Give a void reason (at least 3 characters).");
  const now = new Date().toISOString();
  const updated = db
    .update(statements)
    .set({
      status: "void",
      voidReason: trimmed,
      voidedAt: now,
      updatedAt: now,
      updatedBy: who(audit.actor),
    })
    .where(eq(statements.id, id))
    .returning()
    .get();
  writeAudit(db, {
    ...audit,
    action: "statement.void",
    entityType: "statement",
    entityId: String(id),
    after: { number: row.number, reason: trimmed },
  });
  return publicView(updated);
}

export function reissueStatement(db: Db, id: number, audit: AuditCtx) {
  const row = getStatement(db, id);
  if (row.status !== "void")
    throw new StatementError("Only voided statements can be re-issued.", 409);
  const now = new Date().toISOString();
  const w = who(audit.actor);
  const draft = db
    .insert(statements)
    .values({
      status: "draft",
      kind: row.kind,
      periodFrom: row.periodFrom,
      periodTo: row.periodTo,
      fixedChargeJson: row.fixedChargeJson,
      reissueOfId: row.id,
      createdAt: now,
      createdBy: w,
      updatedAt: now,
      updatedBy: w,
    })
    .returning()
    .get();
  writeAudit(db, {
    ...audit,
    action: "statement.reissue",
    entityType: "statement",
    entityId: String(draft.id),
    after: { draftId: draft.id, fromVoided: row.number, voidedId: row.id },
  });
  return publicView(draft);
}

export function downloadStatement(db: Db, id: number) {
  const row = getStatement(db, id);
  if (row.status === "draft")
    throw new StatementError("Issue the statement before downloading.", 409);
  if (!row.pdfBlob || !row.number) throw new StatementError("PDF missing for this statement.", 500);
  return {
    bytes: row.pdfBlob as Buffer,
    filename: statementFilename(row.number),
    sha256: row.pdfSha256,
  };
}
