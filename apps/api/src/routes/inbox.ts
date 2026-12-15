/** Inbox status for the Imports page: pending files and the latest processed/failed logs. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { requireAdmin } from "../app.ts";
import { inboxProblem } from "../inbox.ts";

interface LogEntry {
  file: string;
  storedAs: string;
  ok: boolean;
  at: string;
  error?: string;
  status?: string;
}

function readLogs(dir: string, ok: boolean): LogEntry[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith(".log"))
    .map((n) => {
      const path = join(dir, n);
      try {
        const j = JSON.parse(readFileSync(path, "utf8")) as {
          file: string;
          at: string;
          error?: string;
          result?: { status?: string };
        };
        return {
          file: j.file,
          storedAs: n.slice(0, -4),
          ok,
          at: j.at,
          error: j.error,
          status: j.result?.status,
        };
      } catch {
        return {
          file: n.slice(0, -4),
          storedAs: n.slice(0, -4),
          ok,
          at: statSync(path).mtime.toISOString(),
          error: "Unreadable log",
        };
      }
    });
}

export const inboxRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get("/api/inbox", { preHandler: requireAdmin }, async () => {
    const dir = app.config.inboxDir;
    if (!dir) return { enabled: false, pollMs: app.config.inboxPollMs, pending: [], recent: [] };
    const problem = inboxProblem(dir);
    if (problem)
      return { enabled: true, problem, pollMs: app.config.inboxPollMs, pending: [], recent: [] };
    const pending = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith("."))
      .map((e) => e.name)
      .sort();
    const recent = [
      ...readLogs(join(dir, "processed"), true),
      ...readLogs(join(dir, "failed"), false),
    ]
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 20);
    return { enabled: true, pollMs: app.config.inboxPollMs, pending, recent };
  });
};
