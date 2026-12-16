/**
 * LOG-4: nothing secret reaches a log. Applied to every entry before it is stored, buffered or
 * served, whatever its source (server lines, browser events).
 *
 * - A key that names a secret (password, token, cookie, authorization, csrf, session …) has its
 *   value replaced, however deeply nested.
 * - In text: URL fragments are dropped (invite and reset tokens live there), query values are
 *   replaced, `Bearer …`, `name=value` pairs for secret names and long token-shaped strings are
 *   masked. Request IDs (UUIDs) are kept: they link logs to the audit log.
 */
export const REDACTED = "[redacted]";

const SECRET_KEY =
  /pass(word|phrase|wd)?$|^pwd$|secret|token|cookie|authorization|csrf|session(?!Id$)|api[-_]?key|credential|^set-cookie$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Path and query of a URL with every query value replaced and no fragment. */
export function cleanUrl(url: string): string {
  const noFrag = url.split("#")[0] ?? "";
  const [path, query] = noFrag.split("?", 2) as [string, string | undefined];
  if (query === undefined) return path;
  const keys = query
    .split("&")
    .filter(Boolean)
    .map((kv) => `${kv.split("=")[0]}=…`);
  return keys.length ? `${path}?${keys.join("&")}` : path;
}

const TEXT_RULES: [RegExp, string | ((m: string, ...g: string[]) => string)][] = [
  // URL fragments (…/invite#<token>): drop them.
  [/((?:https?:\/\/|\/)[^\s#"'<>]*)#[^\s"'<>]*/g, "$1"],
  // Query values in URLs and paths.
  [/([?&][A-Za-z0-9_.[\]-]+)=([^&\s#"'<>]*)/g, (_m: string, k: string) => `${k}=…`],
  // Authorization schemes.
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{6,}/gi, `$1 ${REDACTED}`],
  // name=value / name: value for secret names (cookies, form-ish text, JSON-ish text).
  [
    /\b([\w-]*(?:pass(?:word|phrase)?|pwd|secret|token|csrf|session|cookie|api[-_]?key)[\w-]*)("?\s*[:=]\s*"?)([^\s;,&"'}]+)/gi,
    (_m: string, k: string, sep: string) => `${k}${sep}${REDACTED}`,
  ],
  // Long token-shaped strings (base64url, hex), except UUIDs (request IDs).
  [/[A-Za-z0-9_-]{32,}/g, (m: string) => (UUID.test(m) ? m : REDACTED)],
];

export function redactText(s: string): string {
  let out = s;
  for (const [re, to] of TEXT_RULES) out = out.replace(re, to as string);
  return out;
}

/** Deep copy of `v` with secrets removed (see the module comment). */
export function redactValue(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return redactText(v);
  if (v === null || typeof v !== "object") return v;
  if (depth > 8) return "[…]";
  if (Array.isArray(v)) return v.slice(0, 100).map((x) => redactValue(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    out[k] =
      SECRET_KEY.test(k) && x !== null && x !== undefined && x !== ""
        ? REDACTED
        : redactValue(x, depth + 1);
  }
  return out;
}
