/**
 * Render a StatementDoc to PDF bytes with pdfmake (SPEC §4.16 TS-7, TS-8).
 * Fonts are embedded from the package; URL and non-font local I/O are refused.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fmtCents, fmtDate, fmtSignedCents, type StatementDoc } from "@coachpotato/core";
import pdfmake from "pdfmake";
import Roboto from "pdfmake/fonts/Roboto.js";

/** pdfmake has no shipped .d.ts; keep content loosely typed. */
type Content = Record<string, unknown> | string | Content[];
type DocDefinition = Record<string, unknown>;

const require = createRequire(import.meta.url);
const fontsDir = dirname(require.resolve("pdfmake/fonts/Roboto.js"));

let fontsReady = false;
function ensureFonts() {
  if (fontsReady) return;
  (pdfmake as { addFonts: (f: unknown) => void }).addFonts(Roboto);
  // Offline: nothing from the network; fonts only from the bundled Roboto folder.
  (pdfmake as { urlAccessPolicy: (u: string) => boolean }).urlAccessPolicy = () => false;
  (pdfmake as { localAccessPolicy: (p: string) => boolean }).localAccessPolicy = (path: string) =>
    !!path.startsWith(fontsDir);
  fontsReady = true;
}

const BAR = "#2563eb";
const BAR_EST = "#93c5fd";
const HATCH = "#cbd5e1";

function barChart(
  series: { label: string; value: number | null; estimated?: boolean }[],
  opts: { width: number; height: number; hatchNull?: boolean },
): Content {
  const max = Math.max(1, ...series.map((s) => s.value ?? 0));
  const gap = 2;
  const n = series.length;
  const barW = Math.max(2, (opts.width - gap * (n - 1)) / n);
  const canvas: object[] = [];
  series.forEach((s, i) => {
    const x = i * (barW + gap);
    if (s.value === null) {
      if (opts.hatchNull) {
        for (let y = 0; y < opts.height; y += 3) {
          canvas.push({
            type: "line",
            x1: x,
            y1: y,
            x2: x + barW,
            y2: y,
            lineWidth: 0.5,
            lineColor: HATCH,
          });
        }
      }
      return;
    }
    const h = Math.max(1, (s.value / max) * opts.height);
    canvas.push({
      type: "rect",
      x,
      y: opts.height - h,
      w: barW,
      h,
      color: s.estimated ? BAR_EST : BAR,
    });
  });
  return { canvas, width: opts.width, height: opts.height };
}

function moneyCell(cents: number): Content {
  return { text: fmtCents(cents), alignment: "right" };
}

/** Build the pdfmake document definition from a StatementDoc. */
export function statementPdfDefinition(doc: StatementDoc, creationDate: Date): DocDefinition {
  const chargesBody: Content[][] = [
    [
      { text: "Charge", bold: true },
      { text: "Detail", bold: true },
      { text: "Amount", bold: true, alignment: "right" },
    ],
  ];
  for (const line of doc.lines) {
    const mark = line.marks.length ? ` ${line.marks.join("")}` : "";
    chargesBody.push([
      { text: `${line.label}${mark}` },
      { text: line.detail ?? "", color: "#555555", fontSize: 8 },
      moneyCell(line.cents),
    ]);
  }
  for (const adj of doc.adjustments) {
    chargesBody.push([
      { text: adj.title, colSpan: 2, italics: true },
      {},
      { text: fmtSignedCents(adj.cents), alignment: "right", italics: true },
    ]);
    for (const l of adj.lines) {
      chargesBody.push([
        { text: `  ${l.label}`, color: "#555555", fontSize: 8 },
        "",
        { text: fmtSignedCents(l.cents), alignment: "right", color: "#555555", fontSize: 8 },
      ]);
    }
  }
  chargesBody.push([
    { text: "Amount due", bold: true, colSpan: 2 },
    {},
    { text: fmtCents(doc.totalCents), bold: true, alignment: "right" },
  ]);

  const glance = [
    `Use: ${doc.glance.kwh.toLocaleString("en-CA", { maximumFractionDigits: 1 })} kWh`,
    `Average: ${doc.glance.avgPerDay.toLocaleString("en-CA", { maximumFractionDigits: 2 })} kWh/day`,
    compareLine(doc.glance.previous),
    compareLine(doc.glance.lastYear),
  ].join("\n");

  const page1: Content[] = [
    {
      columns: [
        {
          width: "*",
          stack: [
            { text: "From", style: "muted", fontSize: 8 },
            { text: doc.issuer.name, bold: true },
            { text: doc.issuer.address || " ", fontSize: 9 },
            { text: doc.issuer.contact || " ", fontSize: 9 },
          ],
        },
        {
          width: "*",
          stack: [
            { text: "To", style: "muted", fontSize: 8 },
            { text: doc.tenant.name, bold: true },
            {
              text: [doc.tenant.unit, doc.tenant.address].filter(Boolean).join(" · ") || " ",
              fontSize: 9,
            },
          ],
        },
        {
          width: 140,
          stack: [
            { text: "Statement", style: "muted", fontSize: 8 },
            { text: doc.number, bold: true, fontSize: 12 },
            { text: `Issued ${fmtDate(doc.issueDate)}`, fontSize: 9 },
            { text: `Due ${fmtDate(doc.dueDate)}`, fontSize: 9 },
            { text: doc.period.label, fontSize: 9 },
          ],
        },
      ],
      columnGap: 12,
      margin: [0, 0, 0, 12],
    },
    {
      table: {
        widths: ["*"],
        body: [
          [
            {
              stack: [
                { text: "Amount due", style: "muted", fontSize: 9 },
                { text: fmtCents(doc.totalCents), fontSize: 22, bold: true },
              ],
              fillColor: "#f1f5f9",
              margin: [8, 8, 8, 8],
            },
          ],
        ],
      },
      layout: "noBorders",
      margin: [0, 0, 0, 12],
    },
    { text: "At a glance", style: "h2" },
    { text: glance, margin: [0, 0, 0, 8], fontSize: 9 },
    { text: "13-month use", style: "h2" },
    barChart(
      doc.monthly.map((m) => ({
        label: m.label,
        value: m.kwh,
        estimated: m.estimated,
      })),
      { width: 500, height: 70 },
    ),
    {
      text: doc.monthly.map((m) => m.label.slice(0, 3)).join("  "),
      fontSize: 7,
      color: "#666666",
      margin: [0, 2, 0, 10],
    },
    { text: "Charges", style: "h2" },
    {
      table: { widths: ["*", "*", 70], body: chargesBody },
      layout: "lightHorizontalLines",
      fontSize: 9,
      margin: [0, 0, 0, 8],
    },
    ...(doc.hstNote
      ? [
          {
            text: doc.hstNote,
            fontSize: 8,
            italics: true,
            margin: [0, 0, 0, 4] as [number, number, number, number],
          },
        ]
      : []),
    ...doc.footnotes.map(
      (f): Content => ({ text: f, fontSize: 8, color: "#555555", margin: [0, 0, 0, 2] }),
    ),
    { text: "", pageBreak: "after" },
  ];

  const page2: Content[] = [
    { text: "Daily use", style: "h2" },
    barChart(
      doc.daily.map((d) => ({
        label: d.date.slice(8),
        value: d.kwh,
        estimated: d.estimated,
      })),
      { width: 500, height: 80, hatchNull: true },
    ),
    { text: "How this is calculated", style: "h2", margin: [0, 12, 0, 4] },
    ...doc.method.map((m): Content => ({ text: `• ${m}`, fontSize: 9, margin: [0, 0, 0, 3] })),
    { text: "Hydro One bills referenced", style: "h2", margin: [0, 10, 0, 4] },
    doc.bills.length
      ? {
          table: {
            widths: ["*", 80, 80, 60],
            body: [
              [
                { text: "Period", bold: true },
                { text: "Account", bold: true, alignment: "right" },
                { text: "Share charged", bold: true, alignment: "right" },
                { text: "Share", bold: true, alignment: "right" },
              ],
              ...doc.bills.map((b) => [
                b.period,
                b.accountTotalCents === null ? "—" : fmtCents(b.accountTotalCents),
                fmtCents(b.chargedCents),
                b.sharePct === null
                  ? "—"
                  : `${b.sharePct.toLocaleString("en-CA", { maximumFractionDigits: 1 })} %`,
              ]),
            ],
          },
          layout: "lightHorizontalLines",
          fontSize: 8,
        }
      : { text: "No Hydro One bills cover this period yet.", fontSize: 9, italics: true },
    { text: "Payment", style: "h2", margin: [0, 12, 0, 4] },
    { text: doc.payment || "See your lease for payment instructions.", fontSize: 9 },
    { text: "Contact", style: "h2", margin: [0, 10, 0, 4] },
    { text: doc.contact || doc.issuer.contact || "—", fontSize: 9 },
  ];

  return {
    info: {
      title: `Coach house statement ${doc.number}`,
      author: doc.issuer.name,
      creator: "Coach Potato",
      creationDate,
      modDate: creationDate,
    },
    pageSize: "LETTER",
    pageMargins: [40, 40, 40, 50],
    defaultStyle: { font: "Roboto", fontSize: 10 },
    styles: {
      h2: { fontSize: 11, bold: true, margin: [0, 0, 0, 4] },
      muted: { color: "#666666" },
    },
    footer: (currentPage: number, pageCount: number) => ({
      columns: [
        { text: doc.footer, fontSize: 7, color: "#555555", width: "*" },
        {
          text: `${doc.number} · Page ${currentPage}/${pageCount}`,
          fontSize: 7,
          color: "#555555",
          alignment: "right",
          width: 140,
        },
      ],
      margin: [40, 0, 40, 20],
    }),
    content: [...page1, ...page2],
  };
}

function compareLine(c: StatementDoc["glance"]["previous"]): string {
  if (c.kwh === null) return `${c.label}: —`;
  const pct =
    c.changePct === null
      ? ""
      : ` (${c.changePct > 0 ? "+" : ""}${c.changePct.toLocaleString("en-CA", { maximumFractionDigits: 0 })} %)`;
  return `${c.label}: ${c.kwh.toLocaleString("en-CA", { maximumFractionDigits: 1 })} kWh${pct}`;
}

/** Render PDF bytes. `creationDate` is the issue instant so re-renders match stored bytes. */
export async function renderStatementPdf(
  doc: StatementDoc,
  creationDate: Date,
): Promise<{ bytes: Buffer; sha256: string }> {
  ensureFonts();
  const definition = statementPdfDefinition(doc, creationDate);
  const pdf = (
    pdfmake as {
      createPdf: (d: DocDefinition) => { getBuffer: () => Promise<Uint8Array> };
    }
  ).createPdf(definition);
  const bytes = Buffer.from(await pdf.getBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { bytes, sha256 };
}

export const statementFilename = (number: string) => `coach-house-statement-${number}.pdf`;
