/** Types and legend text for Activity → Audit (AUD-2) and Logs (LOG-3). */
import type { LogCategory, LogLevel, LogSource } from "@coachpotato/schema";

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

export interface AuditView {
  id: number;
  ts: string;
  actorType: string;
  actorId: number | null;
  actorName: string | null;
  actorRole: string | null;
  ip: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  requestId: string | null;
  statusCode: number | null;
  hash: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  category: AuditCategory;
  outcome: "success" | "refused";
  sentence: string;
}
export interface AuditPage {
  entries: AuditView[];
  next: number | null;
  actors?: string[];
}

export interface LogView {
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
export interface LogPage {
  entries: LogView[];
  next: string | null;
}

/** LOG-3 legend: what each category means. */
export const LOG_CATEGORY_INFO: Record<LogCategory, { label: string; text: string }> = {
  http: { label: "HTTP", text: "Server: one line per API request (method, path, status, time)." },
  import: { label: "Import", text: "Server: inbox and import messages." },
  system: { label: "System", text: "Server: start-up, backups, migrations and other messages." },
  error: {
    label: "Error",
    text: "A failure: a server error, or a JavaScript exception in the browser (with its stack).",
  },
  unhandled_rejection: {
    label: "Unhandled rejection",
    text: "Browser: a promise failed and nothing handled it.",
  },
  console: { label: "Console", text: "Browser: console errors and warnings." },
  network: {
    label: "Network",
    text: "Browser: an API call as the page saw it (path, status, time, request ID; never bodies or query values).",
  },
  navigation: { label: "Navigation", text: "Browser: moving from one page to another." },
  interaction: {
    label: "Interaction",
    text: "Browser: a click on a button, link or tab, by its name. Typed text is never recorded.",
  },
  performance: { label: "Performance", text: "Browser: page load time, and API calls over 2 s." },
  app: { label: "App", text: "Browser: session start (with the version), tab shown or hidden." },
};

/** A before/after pair flattened into one row per changed field ("a.b": 1 → 2). */
export function fieldDiff(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): { field: string; before: unknown; after: unknown; changed: boolean }[] {
  const flat = (o: unknown, prefix = "", out = new Map<string, unknown>()) => {
    if (o && typeof o === "object" && !Array.isArray(o)) {
      const entries = Object.entries(o as Record<string, unknown>);
      if (!entries.length && prefix) out.set(prefix, {});
      for (const [k, v] of entries) flat(v, prefix ? `${prefix}.${k}` : k, out);
    } else if (prefix) out.set(prefix, o);
    return out;
  };
  const b = flat(before);
  const a = flat(after);
  const keys = [...new Set([...b.keys(), ...a.keys()])].sort();
  return keys.map((field) => {
    const x = b.get(field);
    const y = a.get(field);
    return { field, before: x, after: y, changed: JSON.stringify(x) !== JSON.stringify(y) };
  });
}

export const showValue = (v: unknown) =>
  v === undefined ? "—" : typeof v === "string" ? v : JSON.stringify(v);
