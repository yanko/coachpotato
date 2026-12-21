/** HTML preview of a StatementDoc — same figures and sentences as the PDF (TS-3, TS-7). */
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

/** Address lines, escaped, kept on their own lines. */
const lines_ = (ls: readonly string[]) => ls.map(esc).join("<br>");

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

interface Bar {
  label: string;
  value: number | null;
  estimated?: boolean;
  current?: boolean;
  partial?: boolean;
  /** Tooltip label when `label` is shortened. */
  tip?: string;
}

/** The same bars as the PDF: top of scale, hatched gaps, aligned labels, a key. */
function bars(series: Bar[], showLabel: (i: number) => boolean): string {
  const max = Math.max(0, ...series.map((s) => s.value ?? 0));
  const top = max > 0 ? max : 1;
  const cols = series
    .map((s) => {
      const tip = s.tip ?? s.label;
      if (s.value === null) return `<span class="bar hatch" title="${esc(tip)}: no data"></span>`;
      const h = Math.max(1, Math.round((s.value / top) * 100));
      const cls = `bar${s.current ? " cur" : s.estimated ? " est" : ""}${s.partial ? " part" : ""}`;
      return `<span class="${cls}" style="height:${h}%" title="${esc(tip)}: ${esc(fmtKwh(s.value))} kWh${s.partial ? " (partial month)" : ""}"></span>`;
    })
    .join("");
  const labels = series.map((s, i) => `<span>${showLabel(i) ? esc(s.label) : ""}</span>`).join("");
  const key = [
    series.some((s) => s.current) ? `<span><i class="cur"></i>This statement</span>` : "",
    `<span><i></i>Measured</span>`,
    series.some((s) => s.estimated && s.value !== null)
      ? `<span><i class="est"></i>Includes estimated hours</span>`
      : "",
    series.some((s) => s.partial)
      ? `<span><i class="part"></i>Partial month (not every day has data)</span>`
      : "",
    series.some((s) => s.value === null) ? `<span><i class="hatch"></i>No data</span>` : "",
  ].join("");
  return `<div class="chart"><div class="scale">${esc(fmtKwh(max))} kWh</div><div class="bars">${cols}</div><div class="labels">${labels}</div><div class="key">${key}</div></div>`;
}

/** Full HTML document for the statement preview pane. */
export function renderStatementHtml(doc: StatementDoc): string {
  const lines = doc.lines
    .map(
      (l) =>
        `<tr><td>${esc(l.label)}${l.marks.map((m) => `<sup>${esc(m)}</sup>`).join("")}</td><td class="muted">${esc(l.detail ?? "")}</td><td class="num">${esc(fmtCents(l.cents))}</td></tr>`,
    )
    .join("");
  const adjs = doc.adjustments
    .map((a) => {
      const sub = a.lines
        .map(
          (l) =>
            `<tr class="sub"><td colspan="2">${esc(l.label)}</td><td class="num">${esc(fmtSignedCents(l.cents))}</td></tr>`,
        )
        .join("");
      return `<tr class="adj"><td colspan="2">${esc(a.title)}</td><td class="num">${esc(fmtSignedCents(a.cents))}</td></tr>${sub}`;
    })
    .join("");

  const rows = billRows(doc);
  const bills = doc.bills.length
    ? `<table><thead><tr>${BILL_COLUMNS.map((c, i) => `<th${i ? ' class="num"' : ""}>${esc(c)}</th>`).join("")}</tr></thead><tbody>${rows
        .map(
          (r) =>
            `<tr>${r.map((c, i) => `<td${i ? ' class="num"' : ""}>${esc(c)}</td>`).join("")}</tr>`,
        )
        .join("")}</tbody></table>`
    : `<p class="muted">No Hydro One bills cover this period yet.</p>`;

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/><meta name="color-scheme" content="light"/><title>${esc(doc.number)}</title>
<style>
  :root{color-scheme:light}
  html{background:#fff}
  body{font:14px/1.4 system-ui,sans-serif;color:#111;background:#fff;max-width:720px;margin:1.5rem auto;padding:0 1rem}
  h1{font-size:1.25rem;margin:0 0 .25rem} h2{font-size:1rem;margin:1.25rem 0 .4rem}
  .muted{color:#555}.grid{display:grid;grid-template-columns:1fr 1fr 1fr;gap:1rem}
  .due{background:#f1f5f9;padding:1rem;border-radius:6px;margin:1rem 0}
  .due .amt{font-size:1.75rem;font-weight:700}
  table{width:100%;border-collapse:collapse;font-size:.9rem}
  th,td{padding:.35rem .25rem;border-bottom:1px solid #e2e8f0;vertical-align:top}
  th{text-align:left}.num{text-align:right;white-space:nowrap}
  tr.adj td{font-style:italic} tr.sub td{color:#555;font-size:.8rem}
  .chart{margin:.5rem 0 1rem}.scale,.labels,.key{font-size:.7rem;color:#555}
  .bars{display:flex;align-items:flex-end;gap:2px;height:80px;border-bottom:1px solid #94a3b8}
  .bar{flex:1;background:#64748b;min-width:2px}.bar.cur{background:#1e293b}.bar.est{background:#cbd5e1}
  .bar.hatch{height:65%;background:repeating-linear-gradient(-45deg,#94a3b8,#94a3b8 1px,transparent 1px,transparent 3px)}
  .labels{display:flex;gap:2px;margin-top:2px}.labels span{flex:1;text-align:center;min-width:0;overflow:hidden;white-space:nowrap}
  .key{display:flex;gap:.75rem;margin-top:.25rem}.key i{display:inline-block;width:.6rem;height:.45rem;margin-right:.25rem;background:#64748b}
  .key i.cur{background:#1e293b}.key i.est{background:#cbd5e1}
  .bar.part{background:#fff;box-shadow:inset 0 0 0 1px #64748b}.bar.cur.part{box-shadow:inset 0 0 0 1px #1e293b}
  .bar.est.part{box-shadow:inset 0 0 0 1px #94a3b8}.key i.part{background:#fff;box-shadow:inset 0 0 0 1px #64748b}
  .key i.hatch{background:repeating-linear-gradient(-45deg,#94a3b8,#94a3b8 1px,transparent 1px,transparent 3px)}
  .due{display:flex;justify-content:space-between;align-items:flex-end}.due .by{text-align:right;font-weight:700}
  footer{margin-top:2rem;padding-top:.75rem;border-top:1px solid #e2e8f0;font-size:.75rem;color:#555}
  ul{padding-left:1.1rem} li{margin:.25rem 0}
</style></head><body>
<header class="grid">
  <div><div class="muted">From</div><strong>${esc(doc.issuer.name)}</strong><div>${lines_(addressLines(doc.issuer.address))}</div><div>${esc(doc.issuer.contact)}</div></div>
  <div><div class="muted">To</div><strong>${esc(doc.tenant.name)}</strong><div>${lines_([doc.tenant.unit, ...addressLines(doc.tenant.address)].filter(Boolean))}</div></div>
  <div><div class="muted">Statement</div><h1>${esc(doc.number)}</h1>
    <div>Issued ${esc(fmtDate(doc.issueDate))}</div>
    <div>Due ${esc(fmtDate(doc.dueDate))}</div>
    <div>Period: ${esc(doc.period.label)} (${doc.period.days} days)</div>
  </div>
</header>
<div class="due"><div><div class="muted">Amount due</div><div class="amt">${esc(fmtCents(doc.totalCents))}</div></div><div class="by"><div class="muted">Due by</div>${esc(fmtDate(doc.dueDate))}</div></div>
<h2>At a glance</h2>
<ul>${glanceLines(doc)
    .map((l) => `<li>${esc(l)}</li>`)
    .join("")}</ul>
<h2>13-month use</h2>
${bars(
  doc.monthly.map((m, i) => ({
    label: m.short,
    tip: m.label,
    value: m.kwh,
    estimated: m.estimated,
    partial: m.partial,
    current: i === doc.monthly.length - 1,
  })),
  () => true,
)}
<h2>Charges</h2>
<table><thead><tr><th>Charge</th><th>Detail</th><th class="num">Amount</th></tr></thead>
<tbody>${lines}${adjs}
<tr><td colspan="2"><strong>Amount due</strong></td><td class="num"><strong>${esc(fmtCents(doc.totalCents))}</strong></td></tr>
</tbody></table>
${doc.hstNote ? `<p class="muted"><em>${esc(doc.hstNote)}</em></p>` : ""}
${doc.footnotes.map((f) => `<p class="muted">${esc(f)}</p>`).join("")}
<h2>Daily use</h2>
${bars(
  doc.daily.map((d) => ({
    label: String(Number(d.date.slice(8))),
    value: d.kwh,
    estimated: d.estimated,
  })),
  (i) => {
    const day = Number(doc.daily[i]?.date.slice(8));
    return doc.daily.length <= 16 || day === 1 || day % 5 === 0;
  },
)}
<h2>How this is calculated</h2>
<ul>${doc.method.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>
<h2>Hydro One bills referenced</h2>
${bills}
<h2>Payment</h2>
<p>${esc(doc.payment || "See your lease for payment instructions.")}</p>
<h2>Contact</h2>
<p>${esc(doc.contact || doc.issuer.contact || "—")}</p>
<footer>${esc(doc.footer)} · ${esc(doc.number)}</footer>
</body></html>`;
}
