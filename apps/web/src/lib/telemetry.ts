/**
 * LOG-2: what happens in the browser, for the admin's Logs page. Every event has a category and a
 * one-line summary. Never recorded: typed values, input contents, request or response bodies,
 * query values or URL fragments (invite and reset tokens live there). The server redacts again
 * (LOG-4) and tags each event with the signed-in user from the session cookie.
 *
 * Events are batched: sent every 5 s or at 20 events (errors at once), and with sendBeacon when
 * the page is hidden.
 * At most 100 events a minute per page; the rest are counted and reported once.
 */
import type { ClientLogCategory, ClientLogEvent, LogLevel } from "@coachpotato/schema";

export const FLUSH_MS = 5_000;
export const BATCH_SIZE = 20;
export const PER_MINUTE = 100;
export const SLOW_MS = 2_000;
const ENDPOINT = "/api/logs/client";

/**
 * Random per-page-load ID. Not crypto.randomUUID(): browsers only offer it in secure contexts
 * (HTTPS or localhost), and the app is usually opened over plain http on a LAN address.
 */
const sessionId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
  b.toString(16).padStart(2, "0"),
).join("");
let queue: ClientLogEvent[] = [];
let windowStart = Date.now();
let inWindow = 0;
let dropped = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let installed = false;
let sending = false;

/** The page path without query values or fragment. */
export function pagePath(href = location.href): string {
  try {
    return new URL(href, location.origin).pathname;
  } catch {
    return "";
  }
}

/** A URL's path, without query or fragment (for network events). */
export function routePath(url: string): string {
  return pagePath(url);
}

export function track(
  category: ClientLogCategory,
  level: LogLevel,
  summary: string,
  extra: { requestId?: string | null; data?: Record<string, unknown> } = {},
): void {
  const now = Date.now();
  if (now - windowStart >= 60_000) {
    if (dropped > 0) {
      const n = dropped;
      dropped = 0;
      windowStart = now;
      inWindow = 0;
      track(
        "app",
        "warn",
        `${n} log event${n === 1 ? "" : "s"} dropped (over ${PER_MINUTE} a minute)`,
      );
    }
    windowStart = now;
    inWindow = 0;
  }
  if (inWindow >= PER_MINUTE) {
    dropped++;
    return;
  }
  inWindow++;
  queue.push({
    ts: new Date(now).toISOString(),
    category,
    level,
    summary: summary.replace(/\s+/g, " ").trim().slice(0, 500) || "(empty)",
    page: pagePath(),
    ...(extra.requestId ? { requestId: extra.requestId } : {}),
    ...(extra.data ? { data: extra.data } : {}),
  });
  // Errors go out at once (a crash may follow); the rest waits for the batch.
  if (queue.length >= BATCH_SIZE || level === "error") void flush();
  else if (!timer) timer = setTimeout(() => void flush(), FLUSH_MS);
}

/** Send the queue now (fetch with keepalive; sendBeacon when the page is going away). */
export async function flush(beacon = false): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (!queue.length || (sending && !beacon)) return;
  const events = queue.splice(0, 50);
  const body = JSON.stringify({ sessionId, events });
  if (beacon && navigator.sendBeacon?.(ENDPOINT, new Blob([body], { type: "application/json" })))
    return;
  sending = true;
  try {
    await realFetch(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      credentials: "same-origin",
      keepalive: true,
    });
  } catch {
    // Logging must never break the app; a lost batch is acceptable.
  } finally {
    sending = false;
    if (queue.length) timer ??= setTimeout(() => void flush(), FLUSH_MS);
  }
}

// The original fetch, so the logger's own requests aren't logged as network events.
const realFetch: typeof fetch = (...a) => window.fetch.call(window, ...a);

/** Record one API call (called by the API client). Slow calls also get a performance event. */
export function trackRequest(
  method: string,
  url: string,
  status: number,
  ms: number,
  requestId: string | null,
): void {
  const path = routePath(url);
  if (path === ENDPOINT) return;
  const level: LogLevel = status === 0 || status >= 500 ? "error" : status >= 400 ? "warn" : "info";
  const result = status === 0 ? "no answer" : String(status);
  track("network", level, `${method} ${path} → ${result} in ${Math.round(ms)} ms`, {
    requestId,
    data: { method, path, status, ms: Math.round(ms) },
  });
  if (ms > SLOW_MS)
    track(
      "performance",
      "warn",
      `Slow API call: ${method} ${path} took ${(ms / 1000).toFixed(1)} s`,
      {
        requestId,
        data: { method, path, ms: Math.round(ms) },
      },
    );
}

export function trackNavigation(from: string | undefined, to: string): void {
  track(
    "navigation",
    "info",
    from ? `${pagePath(from)} → ${pagePath(to)}` : `Opened ${pagePath(to)}`,
  );
}

const CLICKABLE =
  'button, a[href], [role="tab"], [role="menuitem"], [role="option"], [role="radio"], [role="switch"], [role="checkbox"], summary';

/**
 * Visible text, word-separated: text in elements that aren't displayed (a label shown only on
 * wide screens, its screen-reader twin on narrow ones) is skipped, so "Activity" isn't logged as
 * "ActivityActivity".
 */
function visibleText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (!(node instanceof Element)) return "";
  if (node.checkVisibility && !node.checkVisibility()) return "";
  return Array.from(node.childNodes, visibleText).join(" ");
}

/**
 * The name of a clicked control: never a value the user typed. `data-track-name` overrides it
 * where the visible text is a whole row of content (audit and log rows).
 */
export function accessibleName(el: Element): string {
  const track = el.getAttribute("data-track-name");
  if (track) return track;
  const label = el.getAttribute("aria-label");
  if (label) return label;
  const by = el.getAttribute("aria-labelledby");
  if (by) {
    const t = by
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ")
      .trim();
    if (t) return t;
  }
  return visibleText(el).replace(/\s+/g, " ").trim() || el.getAttribute("title") || "";
}

function kindOf(el: Element): string {
  const role = el.getAttribute("role");
  if (role) return role;
  if (el.tagName === "A") return "link";
  if (el.tagName === "SUMMARY") return "disclosure";
  return "button";
}

function onClick(ev: MouseEvent) {
  const target = ev.target instanceof Element ? ev.target : null;
  if (!target) return;
  // Clicks inside text fields are never recorded (their contents could be anything).
  if (target.closest("input, textarea, select, [contenteditable]")) return;
  const el = target.closest(CLICKABLE);
  if (!el) return;
  const name = accessibleName(el).slice(0, 80);
  if (!name) return;
  const kind = kindOf(el);
  track("interaction", "info", `Clicked "${name}" (${kind}) on ${pagePath()}`, {
    data: { name, kind },
  });
}

function describeError(e: unknown): { message: string; stack?: string } {
  if (e instanceof Error)
    return { message: `${e.name}: ${e.message}`, stack: e.stack?.slice(0, 4000) };
  return { message: String(e) };
}

/** Install the handlers once (main.tsx). */
export function installTelemetry(version: () => Promise<string | null>): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  window.addEventListener("error", (ev) => {
    const { message, stack } = describeError(ev.error ?? ev.message);
    track("error", "error", message, {
      data: { stack, source: ev.filename ? routePath(ev.filename) : undefined, line: ev.lineno },
    });
  });
  window.addEventListener("unhandledrejection", (ev) => {
    const { message, stack } = describeError(ev.reason);
    track("unhandled_rejection", "error", `Unhandled promise rejection: ${message}`, {
      data: { stack },
    });
  });
  for (const level of ["error", "warn"] as const) {
    const orig = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      orig(...args);
      const text = args
        .map((a) =>
          a instanceof Error ? describeError(a).message : typeof a === "string" ? a : safeJson(a),
        )
        .join(" ");
      track("console", level, `console.${level}: ${text}`);
    };
  }
  document.addEventListener("click", onClick, { capture: true });
  document.addEventListener("visibilitychange", () => {
    track("app", "debug", `Page ${document.visibilityState}`);
    if (document.visibilityState === "hidden") void flush(true);
  });
  window.addEventListener("pagehide", () => void flush(true));

  void version().then((v) =>
    track("app", "info", `Session started${v ? ` (Coach Potato ${v})` : ""}`, {
      data: {
        version: v,
        userAgent: navigator.userAgent,
        viewport: `${innerWidth}×${innerHeight}`,
      },
    }),
  );
  const reportLoad = () => {
    const nav = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    if (!nav) return;
    const ms = Math.round(nav.loadEventEnd || nav.domContentLoadedEventEnd);
    track("performance", ms > SLOW_MS ? "warn" : "info", `Page load ${ms} ms`, {
      data: { ms, domContentLoaded: Math.round(nav.domContentLoadedEventEnd) },
    });
  };
  if (document.readyState === "complete") setTimeout(reportLoad, 0);
  else window.addEventListener("load", () => setTimeout(reportLoad, 0), { once: true });
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v)?.slice(0, 300) ?? String(v);
  } catch {
    return String(v);
  }
}

/** Test hook: drop queued events. */
export function _resetTelemetry() {
  queue = [];
  dropped = 0;
  inWindow = 0;
}
