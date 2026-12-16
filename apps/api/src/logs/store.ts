/**
 * LOG-1: the log store. Every entry (server line or browser event) is redacted (LOG-4), appended to
 * an NDJSON file in CONFIG_DIR/logs (one per UTC day, split by size), kept in an in-memory ring
 * buffer for the live view, and pushed to subscribers (the Logs page's SSE stream).
 *
 * Retention: files older than `retentionDays`, then the oldest files until the total is at most
 * `maxBytes`. Logs are disposable; the audit log (AUD-1) is the permanent record.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import type { LogCategory, LogLevel, LogSource } from "@coachpotato/schema";
import { redactText, redactValue } from "./redact.ts";

export interface LogEntry {
  /** Unique and increasing within a process: `<start time base36>-<seq>`. */
  id: string;
  ts: string;
  source: LogSource;
  category: LogCategory;
  level: LogLevel;
  summary: string;
  user?: string | null;
  role?: string | null;
  requestId?: string | null;
  page?: string | null;
  data?: Record<string, unknown>;
}

export type LogInput = Omit<LogEntry, "id" | "ts"> & { ts?: string };

export interface LogFilter {
  source?: LogSource;
  category?: LogCategory;
  level?: LogLevel;
  user?: string;
  q?: string;
  requestId?: string;
  /** Only entries older than this cursor (`<ts>|<id>`, from a previous page's `next`). */
  before?: string;
}

export interface RetentionLimits {
  retentionDays: number;
  maxBytes: number;
}

export interface LogStoreOptions {
  /** Folder for the NDJSON files; null keeps logs in memory only. */
  dir: string | null;
  limits: () => RetentionLimits;
  ringSize?: number;
  now?: () => Date;
  /** Called once if the folder can't be written (logs then stay in memory). */
  onWriteError?: (e: Error) => void;
}

const LEVEL_RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
const FILE_RE = /^coachpotato-(\d{4}-\d{2}-\d{2})-(\d{3})\.ndjson$/;
const MB = 1024 * 1024;

export function matches(e: LogEntry, f: LogFilter): boolean {
  if (f.source && e.source !== f.source) return false;
  if (f.category && e.category !== f.category) return false;
  if (f.level && LEVEL_RANK[e.level] < LEVEL_RANK[f.level]) return false;
  if (f.user && (e.user ?? "") !== f.user) return false;
  if (f.requestId && e.requestId !== f.requestId) return false;
  if (f.q) {
    const hay =
      `${e.summary} ${e.page ?? ""} ${e.data ? JSON.stringify(e.data) : ""}`.toLowerCase();
    if (!hay.includes(f.q.toLowerCase())) return false;
  }
  return true;
}

/** Newest-first order: by time, then id (ids sort by process start, then sequence). */
const cursorOf = (e: LogEntry) => `${e.ts}|${e.id}`;

export class LogStore {
  private ring: LogEntry[] = [];
  private seq = 0;
  private readonly base: string;
  private readonly subscribers = new Set<(e: LogEntry) => void>();
  private writable: boolean;
  private appendsSincePrune = 0;

  private readonly o: LogStoreOptions;

  constructor(o: LogStoreOptions) {
    this.o = o;
    this.base = (o.now?.() ?? new Date()).getTime().toString(36).padStart(9, "0");
    this.writable = o.dir !== null;
    if (o.dir) {
      try {
        mkdirSync(o.dir, { recursive: true });
      } catch (e) {
        this.fail(e as Error);
      }
    }
    this.prune();
  }

  private now() {
    return this.o.now?.() ?? new Date();
  }

  private fail(e: Error) {
    if (!this.writable) return;
    this.writable = false;
    this.o.onWriteError?.(e);
  }

  /** Redact, store, buffer and publish one entry. */
  append(input: LogInput): LogEntry {
    const entry: LogEntry = {
      id: `${this.base}-${String(++this.seq).padStart(9, "0")}`,
      ts: input.ts ?? this.now().toISOString(),
      source: input.source,
      category: input.category,
      level: input.level,
      summary: redactText(input.summary).slice(0, 1000),
      ...(input.user !== undefined ? { user: input.user } : {}),
      ...(input.role !== undefined ? { role: input.role } : {}),
      ...(input.requestId ? { requestId: input.requestId } : {}),
      ...(input.page ? { page: redactText(input.page).slice(0, 300) } : {}),
      ...(input.data ? { data: redactValue(input.data) as Record<string, unknown> } : {}),
    };
    this.ring.push(entry);
    if (this.ring.length > (this.o.ringSize ?? 5000)) this.ring.shift();
    if (this.writable && this.o.dir) {
      try {
        appendFileSync(join(this.o.dir, this.currentFile()), `${JSON.stringify(entry)}\n`);
      } catch (e) {
        this.fail(e as Error);
      }
      if (++this.appendsSincePrune >= 200) this.prune();
    }
    for (const s of this.subscribers) {
      try {
        s(entry);
      } catch {
        // A broken subscriber (closed stream) must not stop logging.
      }
    }
    return entry;
  }

  subscribe(fn: (e: LogEntry) => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  /** Files, oldest first. */
  files(): { name: string; date: string; part: number; bytes: number }[] {
    if (!this.o.dir || !existsSync(this.o.dir)) return [];
    const dir = this.o.dir;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return [];
    }
    return names
      .flatMap((name) => {
        const m = FILE_RE.exec(name);
        if (!m) return [];
        return [
          { name, date: m[1] as string, part: Number(m[2]), bytes: statSync(join(dir, name)).size },
        ];
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The file the next entry goes to: today's, split once it reaches the part size. */
  private currentFile(): string {
    const date = this.now().toISOString().slice(0, 10);
    const today = this.files().filter((f) => f.date === date);
    const last = today.at(-1);
    const partBytes = Math.max(MB / 4, Math.min(10 * MB, this.o.limits().maxBytes / 5));
    const part = !last ? 1 : last.bytes >= partBytes ? last.part + 1 : last.part;
    return `coachpotato-${date}-${String(part).padStart(3, "0")}.ndjson`;
  }

  /** Apply retention: by age, then by total size (never the file being written). */
  prune(): string[] {
    this.appendsSincePrune = 0;
    if (!this.o.dir) return [];
    const { retentionDays, maxBytes } = this.o.limits();
    const cutoff = new Date(this.now().getTime() - retentionDays * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const removed: string[] = [];
    const rm = (name: string) => {
      try {
        unlinkSync(join(this.o.dir as string, name));
        removed.push(name);
      } catch {
        // Already gone.
      }
    };
    let files = this.files();
    for (const f of files) if (f.date < cutoff) rm(f.name);
    files = this.files();
    let total = files.reduce((s, f) => s + f.bytes, 0);
    for (const f of files.slice(0, -1)) {
      if (total <= maxBytes) break;
      rm(f.name);
      total -= f.bytes;
    }
    return removed;
  }

  /** Newest first, filtered, `limit` entries, with the cursor for the next page. */
  query(f: LogFilter, limit = 200): { entries: LogEntry[]; next: string | null } {
    const out: LogEntry[] = [];
    for (const e of this.newestFirst(f.before)) {
      if (!matches(e, f)) continue;
      out.push(e);
      if (out.length > limit) break;
    }
    const more = out.length > limit;
    const entries = out.slice(0, limit);
    const last = entries.at(-1);
    return { entries, next: more && last ? cursorOf(last) : null };
  }

  /** Every stored entry, newest first (files when there are any, else the ring buffer). */
  *newestFirst(before?: string): Generator<LogEntry> {
    const older = (e: LogEntry) => !before || cursorOf(e) < before;
    const files = this.writable ? this.files() : [];
    if (!files.length) {
      for (let i = this.ring.length - 1; i >= 0; i--) {
        const e = this.ring[i] as LogEntry;
        if (older(e)) yield e;
      }
      return;
    }
    for (let i = files.length - 1; i >= 0; i--) {
      const name = (files[i] as { name: string }).name;
      let text: string;
      try {
        text = readFileSync(join(this.o.dir as string, name), "utf8");
      } catch {
        continue;
      }
      const lines = text.split("\n");
      for (let j = lines.length - 1; j >= 0; j--) {
        const line = lines[j];
        if (!line) continue;
        try {
          const e = JSON.parse(line) as LogEntry;
          if (older(e)) yield e;
        } catch {
          // A torn last line (crash mid-write) is skipped.
        }
      }
    }
  }

  /** The ring buffer, oldest first (the live view's backlog). */
  recent(): readonly LogEntry[] {
    return this.ring;
  }
}
