/**
 * ING-7: /inbox watcher. Polls instead of using fs.watch, which is unreliable on Docker bind
 * mounts and the network shares Unraid users drop files onto. A file is imported once its size
 * and mtime are unchanged since the previous scan (so half-copied files wait), then moved to
 * processed/ or failed/ with a `<name>.log` JSON sidecar.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { extname, join } from "node:path";
import { writeAudit } from "./audit.ts";
import type { Db } from "./db/index.ts";
import { type ImportResult, importFile } from "./ingest/index.ts";

export interface InboxOptions {
  inboxDir: string;
  configDir: string;
  /** Skip the "unchanged since last scan" check (tests, CLI). */
  requireStable?: boolean;
  log?: { info: (o: object, msg: string) => void; error: (o: object, msg: string) => void };
}

export interface InboxOutcome {
  file: string;
  movedTo: string;
  result?: ImportResult;
  error?: string;
}

const ACCEPTED = /\.(csv|xlsx|xml)$/i;
const SUBDIRS = ["processed", "failed"] as const;

function uniqueTarget(dir: string, name: string, stamp: string): string {
  let target = join(dir, name);
  if (!existsSync(target)) return target;
  const ext = extname(name);
  target = join(dir, `${name.slice(0, name.length - ext.length)}.${stamp}${ext}`);
  let n = 1;
  while (existsSync(target))
    target = join(dir, `${name.slice(0, name.length - ext.length)}.${stamp}-${n++}${ext}`);
  return target;
}

export class InboxWatcher {
  private seen = new Map<string, string>();
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  private readonly db: Db;
  private readonly o: InboxOptions;

  constructor(db: Db, o: InboxOptions) {
    this.db = db;
    this.o = o;
    for (const d of SUBDIRS) mkdirSync(join(o.inboxDir, d), { recursive: true });
  }

  start(intervalMs: number): void {
    this.timer = setInterval(() => void this.scan(), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  async scan(now = new Date()): Promise<InboxOutcome[]> {
    if (this.running) return [];
    this.running = true;
    try {
      return await this.scanInner(now);
    } finally {
      this.running = false;
    }
  }

  private async scanInner(now: Date): Promise<InboxOutcome[]> {
    const out: InboxOutcome[] = [];
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    const present = new Set<string>();
    for (const ent of readdirSync(this.o.inboxDir, { withFileTypes: true })) {
      if (!ent.isFile() || ent.name.startsWith(".")) continue;
      const path = join(this.o.inboxDir, ent.name);
      present.add(ent.name);
      const st = statSync(path);
      const sig = `${st.size}:${st.mtimeMs}`;
      const stable = this.seen.get(ent.name) === sig;
      this.seen.set(ent.name, sig);
      if (this.o.requireStable !== false && !stable) continue;
      this.seen.delete(ent.name);
      out.push(await this.processFile(ent.name, path, stamp));
    }
    for (const k of this.seen.keys()) if (!present.has(k)) this.seen.delete(k);
    return out;
  }

  private async processFile(name: string, path: string, stamp: string): Promise<InboxOutcome> {
    const audit = { actor: { type: "system" as const, name: "inbox" } };
    let result: ImportResult | undefined;
    let error: string | undefined;
    if (!ACCEPTED.test(name)) {
      error = "Unsupported file extension (expected .csv, .xlsx or .xml)";
    } else {
      try {
        result = await importFile(this.db, {
          configDir: this.o.configDir,
          filename: name,
          bytes: readFileSync(path),
          dryRun: false,
          audit,
        });
        if (result.status === "rejected") error = result.message;
      } catch (e) {
        error = (e as Error).message;
        writeAudit(this.db, {
          ...audit,
          action: "import.error",
          entityType: "source_file",
          after: { filename: name, reason: error },
        });
      }
    }
    if (!result && error && ACCEPTED.test(name) === false) {
      writeAudit(this.db, {
        ...audit,
        action: "import.reject",
        entityType: "source_file",
        after: { filename: name, reason: error },
      });
    }
    const ok = error === undefined;
    const target = uniqueTarget(join(this.o.inboxDir, ok ? "processed" : "failed"), name, stamp);
    renameSync(path, target);
    writeFileSync(
      `${target}.log`,
      `${JSON.stringify({ file: name, at: stamp, ok, error, result }, null, 2)}\n`,
    );
    if (ok) this.o.log?.info({ file: name, status: result?.status }, "inbox import");
    else this.o.log?.error({ file: name, error }, "inbox import failed");
    return { file: name, movedTo: target, result, error };
  }
}
