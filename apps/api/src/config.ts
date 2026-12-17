import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

export interface Config {
  host: string;
  port: number;
  /** SQLite file, raw-file archive and (later) backups live here. */
  configDir: string;
  /** Watched inbox; null disables the watcher. */
  inboxDir: string | null;
  inboxPollMs: number;
  /** Fastify `trustProxy`: false, true, a hop count, or a comma-separated address list. */
  trustProxy: boolean | number | string;
  uploadMaxBytes: number;
  sessionTtlHours: number;
  loginMaxFailed: number;
  loginLockMinutes: number;
  /** Requests a minute per IP on sign-in, setup, password change and invite/reset links. */
  authRatePerMinute: number;
  /** Browser log batches a minute per signed-in user (anonymous pages get a sixth of it). */
  clientLogRatePerMinute: number;
  logLevel: string;
  /** Built web app (apps/web/dist) served on the same port; null when it isn't built. */
  webDist: string | null;
  /** Second folder every new backup is copied to (another share or a NAS mount); null = off. */
  backupCopyDir: string | null;
  /**
   * Test-only (the e2e server): answer rate-source fetches from files in this folder instead of
   * the network (COACHPOTATO_RATE_FIXTURES). Never set in production.
   */
  rateFixturesDir: string | null;
}

function trustProxyFrom(v: string | undefined): Config["trustProxy"] {
  if (v === undefined || v === "" || v === "false") return false;
  if (v === "true") return true;
  if (/^\d+$/.test(v)) return Number(v);
  return v;
}

const int = (v: string | undefined, d: number) => (v && /^\d+$/.test(v) ? Number(v) : d);

function webDistFrom(v: string | undefined): string | null {
  if (v === "") return null;
  const dir = resolve(v ?? join(import.meta.dirname, "../../web/dist"));
  return existsSync(join(dir, "index.html")) ? dir : null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const configDir = resolve(env.CONFIG_DIR ?? ".data/config");
  const inbox = env.INBOX_DIR ?? ".data/inbox";
  return {
    host: env.HOST ?? "0.0.0.0",
    port: int(env.PORT, 8080),
    configDir,
    inboxDir: inbox === "" ? null : resolve(inbox),
    inboxPollMs: int(env.INBOX_POLL_MS, 5000),
    trustProxy: trustProxyFrom(env.TRUST_PROXY),
    uploadMaxBytes: int(env.UPLOAD_MAX_MB, 50) * 1024 * 1024,
    sessionTtlHours: int(env.SESSION_TTL_HOURS, 24 * 14),
    loginMaxFailed: int(env.LOGIN_MAX_FAILED, 5),
    loginLockMinutes: int(env.LOGIN_LOCK_MINUTES, 15),
    authRatePerMinute: Math.max(1, int(env.AUTH_RATE_PER_MIN, 10)),
    clientLogRatePerMinute: Math.max(6, int(env.CLIENT_LOG_RATE_PER_MIN, 60)),
    logLevel: env.LOG_LEVEL ?? "info",
    webDist: webDistFrom(env.WEB_DIST),
    backupCopyDir: env.BACKUP_COPY_DIR ? resolve(env.BACKUP_COPY_DIR) : null,
    rateFixturesDir: env.COACHPOTATO_RATE_FIXTURES ? resolve(env.COACHPOTATO_RATE_FIXTURES) : null,
  };
}
