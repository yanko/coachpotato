/**
 * Locating a template's blocks in a fetched page (SPEC §4.15 RS-2): HTML tables by CSS selector,
 * "text before" and index; PDF text sections by start/end patterns. The result goes to
 * `parseWithTemplate` in @coachpotato/core. Nothing from the page is executed.
 */
import { type LocatedDocument, type RateTemplate, regex } from "@coachpotato/core";
import { type HTMLElement, parse, TextNode } from "node-html-parser";
import { extractText } from "unpdf";

/** How much text above a table counts as its heading (RS-2 "text before"). */
export const TEXT_BEFORE = 1500;

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** A cell's text with every text node separated, so "$42.20<a>1</a>" reads "$42.20 1". */
function cellText(el: HTMLElement): string {
  const parts: string[] = [];
  const walk = (n: HTMLElement | TextNode) => {
    if (n instanceof TextNode) parts.push(n.text);
    else for (const c of n.childNodes) walk(c as HTMLElement | TextNode);
  };
  walk(el);
  return squash(parts.join(" "));
}

function textOf(html: string): string {
  const clean = html.replace(/<!--[\s\S]*?-->|<!doctype[^>]*>/gi, " ");
  return squash(
    parse(`<div>${clean}</div>`, { blockTextElements: { script: false, style: false } }).text,
  );
}

export function locateHtml(t: RateTemplate, html: string): LocatedDocument {
  const root = parse(html, { blockTextElements: { script: false, style: false, noscript: false } });
  const tables = root.querySelectorAll("table");
  const pageText = squash(root.text);
  // Text between each table and the table before it (capped), in document order.
  const before = new Map<HTMLElement, string>();
  let prevEnd = 0;
  for (const tb of tables) {
    const [start, end] = tb.range;
    if (start < prevEnd) continue; // nested table
    before.set(tb, textOf(html.slice(prevEnd, start)).slice(-TEXT_BEFORE));
    prevEnd = end;
  }
  return {
    pageText,
    blocks: t.blocks.map((b) => {
      let found: HTMLElement[];
      try {
        found = root.querySelectorAll(b.locator.selector ?? "table");
      } catch {
        return { text: "", error: `“${b.locator.selector}” isn't a valid CSS selector` };
      }
      if (b.locator.after) {
        const re = regex(b.locator.after);
        found = found.filter((el) => re.test(before.get(el) ?? ""));
      }
      const el = found[b.locator.index ?? 0];
      if (!el)
        return {
          text: "",
          error: `no table matches ${b.locator.selector ?? "table"}${b.locator.after ? ` after /${b.locator.after}/` : ""}${b.locator.index ? ` at index ${b.locator.index}` : ""} (found ${found.length})`,
        };
      const cells = el
        .querySelectorAll("tr")
        .map((tr) => tr.querySelectorAll("th, td").map(cellText))
        .filter((r) => r.length);
      return { cells, text: before.get(el) ?? "" };
    }),
  };
}

export async function locatePdf(t: RateTemplate, bytes: Uint8Array): Promise<LocatedDocument> {
  const { text } = await extractText(new Uint8Array(bytes), { mergePages: true });
  const pageText = squash(text);
  return {
    pageText,
    blocks: t.blocks.map((b) => {
      const start = regex(b.locator.start ?? "^").exec(pageText);
      if (!start) return { text: "", error: `no text matches /${b.locator.start}/` };
      const rest = pageText.slice(start.index);
      const end = b.locator.end ? regex(b.locator.end).exec(rest.slice(start[0].length)) : null;
      return { text: end ? rest.slice(0, start[0].length + end.index) : rest };
    }),
  };
}

/** Locates by the template's source type; a page of the wrong kind is reported, not guessed. */
export async function locate(
  t: RateTemplate,
  contentType: string,
  body: Buffer,
): Promise<LocatedDocument | { error: string }> {
  const isPdf = /pdf/i.test(contentType) || body.subarray(0, 5).toString("latin1") === "%PDF-";
  if (t.sourceType === "pdf-text") {
    if (!isPdf)
      return { error: `the template reads a PDF, but the page is ${contentType || "not a PDF"}` };
    try {
      return await locatePdf(t, body);
    } catch (e) {
      return { error: `the PDF couldn't be read: ${(e as Error).message}` };
    }
  }
  if (isPdf) return { error: "the template reads HTML tables, but the page is a PDF" };
  return locateHtml(t, body.toString("utf8"));
}
