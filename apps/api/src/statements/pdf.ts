/**
 * Render a StatementDoc to PDF bytes with pdfmake (SPEC §4.16 TS-7, TS-8).
 * Fonts are embedded from the package; URL and non-font local I/O are refused.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import {
  addressLines,
  BILL_COLUMNS,
  billRows,
  fmtCents,
  fmtDate,
  fmtKwh,
  fmtSignedCents,
  glanceLines,
  type StatementDoc,
} from "@coachpotato/core";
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

// Neutral inks: nothing that reads as a utility's brand colours.
const BAR = "#64748b";
const BAR_CURRENT = "#1e293b";
const BAR_EST = "#cbd5e1";
const HATCH = "#94a3b8";
const MUTED = "#555555";
const WIDTH = 532; // LETTER minus the 40 pt margins

interface Bar {
  label: string;
  value: number | null;
  estimated?: boolean;
  current?: boolean;
  partial?: boolean;
}

/** Diagonal hatching inside a rectangle (missing data is hatched, never zero). */
function hatch(x: number, y: number, w: number, h: number): object[] {
  const out: object[] = [];
  for (let k = -h; k < w; k += 3) {
    const t0 = Math.max(0, -k);
    const t1 = Math.min(h, w - k);
    if (t1 > t0)
      out.push({
        type: "line",
        x1: x + k + t0,
        y1: y + h - t0,
        x2: x + k + t1,
        y2: y + h - t1,
        lineWidth: 0.4,
        lineColor: HATCH,
      });
  }
  return out;
}

/** Vector bars with a baseline, the top of the scale, aligned labels and a key. */
function barChart(
  series: Bar[],
  opts: { height: number; showLabel: (i: number) => boolean },
): Content {
  const max = Math.max(0, ...series.map((s) => s.value ?? 0));
  const top = max > 0 ? max : 1;
  const gap = 2;
  const n = series.length;
  const barW = (WIDTH - gap * (n - 1)) / n;
  const canvas: object[] = [];
  series.forEach((s, i) => {
    const x = i * (barW + gap);
    if (s.value === null) {
      canvas.push(...hatch(x, opts.height * 0.35, barW, opts.height * 0.65));
      return;
    }
    const h = Math.max(0.5, (s.value / top) * opts.height);
    const color = s.current ? BAR_CURRENT : s.estimated ? BAR_EST : BAR;
    // A partial month is drawn as an outline: its bar isn't comparable with full months.
    canvas.push(
      s.partial
        ? {
            type: "rect",
            x: x + 0.5,
            y: opts.height - h + 0.5,
            w: barW - 1,
            h: Math.max(0.5, h - 1),
            color: "#ffffff",
            lineColor: color,
            lineWidth: 1,
          }
        : { type: "rect", x, y: opts.height - h, w: barW, h, color },
    );
  });
  canvas.push({
    type: "line",
    x1: 0,
    y1: opts.height + 0.5,
    x2: WIDTH,
    y2: opts.height + 0.5,
    lineWidth: 0.5,
    lineColor: HATCH,
  });
  const kinds = [
    ...(series.some((s) => s.current) ? [["This statement", BAR_CURRENT]] : []),
    ["Measured", BAR],
    ...(series.some((s) => s.estimated && s.value !== null)
      ? [["Includes estimated hours", BAR_EST]]
      : []),
    ...(series.some((s) => s.partial)
      ? [["Partial month (not every day has data)", "outline"]]
      : []),
    ...(series.some((s) => s.value === null) ? [["No data", null]] : []),
  ] as [string, string | null][];
  return {
    stack: [
      { text: `${fmtKwh(max)} kWh`, fontSize: 6, color: MUTED, margin: [0, 0, 0, 2] },
      { canvas, width: WIDTH, height: opts.height + 1 },
      {
        columns: series.map((s, i) => ({
          width: barW,
          text: opts.showLabel(i) ? s.label : "",
          fontSize: 6,
          color: MUTED,
          alignment: "center",
        })),
        columnGap: gap,
        margin: [0, 2, 0, 0],
      },
      {
        columns: kinds.flatMap(([label, color]) => [
          {
            width: 8,
            canvas:
              color === "outline"
                ? [
                    {
                      type: "rect",
                      x: 0.5,
                      y: 1.5,
                      w: 6,
                      h: 4,
                      color: "#ffffff",
                      lineColor: BAR,
                      lineWidth: 1,
                    },
                  ]
                : color
                  ? [{ type: "rect", x: 0, y: 1, w: 7, h: 5, color }]
                  : [
                      { type: "rect", x: 0, y: 1, w: 7, h: 5, lineColor: HATCH, lineWidth: 0.4 },
                      ...hatch(0, 1, 7, 5),
                    ],
          },
          { width: "auto", text: label, fontSize: 6, color: MUTED, margin: [0, 0, 8, 0] },
        ]),
        columnGap: 2,
        margin: [0, 3, 0, 10],
      },
    ],
  };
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

  const glance = glanceLines(doc).join("\n");

  const page1: Content[] = [
    {
      columns: [
        {
          width: "*",
          stack: [
            { text: "From", style: "muted", fontSize: 8 },
            { text: doc.issuer.name, bold: true },
            ...addressLines(doc.issuer.address).map((l) => ({ text: l, fontSize: 9 })),
            { text: doc.issuer.contact || " ", fontSize: 9 },
          ],
        },
        {
          width: "*",
          stack: [
            { text: "To", style: "muted", fontSize: 8 },
            { text: doc.tenant.name, bold: true },
            {
              text:
                [doc.tenant.unit, ...addressLines(doc.tenant.address)].filter(Boolean).join("\n") ||
                " ",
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
            { text: `Period: ${doc.period.label} (${doc.period.days} days)`, fontSize: 9 },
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
              columns: [
                {
                  width: "*",
                  stack: [
                    { text: "Amount due", style: "muted", fontSize: 9 },
                    { text: fmtCents(doc.totalCents), fontSize: 22, bold: true },
                  ],
                },
                {
                  width: "auto",
                  alignment: "right",
                  stack: [
                    { text: "Due by", style: "muted", fontSize: 9 },
                    { text: fmtDate(doc.dueDate), fontSize: 14, bold: true, margin: [0, 4, 0, 0] },
                  ],
                },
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
      doc.monthly.map((m, i) => ({
        label: m.short,
        value: m.kwh,
        estimated: m.estimated,
        partial: m.partial,
        current: i === doc.monthly.length - 1,
      })),
      { height: 60, showLabel: () => true },
    ),
    { text: "Charges", style: "h2" },
    {
      table: { widths: ["*", 170, 70], body: chargesBody },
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
        label: String(Number(d.date.slice(8))),
        value: d.kwh,
        estimated: d.estimated,
      })),
      {
        height: 80,
        // Every day when there's room, else the 1st and every 5th.
        showLabel: (i) => {
          const day = Number(doc.daily[i]?.date.slice(8));
          return doc.daily.length <= 16 || day === 1 || day % 5 === 0;
        },
      },
    ),
    { text: "How this is calculated", style: "h2", margin: [0, 12, 0, 4] },
    ...doc.method.map((m): Content => ({ text: `• ${m}`, fontSize: 9, margin: [0, 0, 0, 3] })),
    { text: "Hydro One bills referenced", style: "h2", margin: [0, 10, 0, 4] },
    doc.bills.length
      ? {
          table: {
            widths: ["*", 120, 70, 110],
            body: [
              BILL_COLUMNS.map((c, i) => ({
                text: c,
                bold: true,
                alignment: i ? "right" : "left",
              })),
              ...billRows(doc).map((r) =>
                r.map((c, i) => ({ text: c, alignment: i ? "right" : "left" })),
              ),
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
