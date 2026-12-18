/** HTML preview of a StatementDoc — same figures and sentences as the PDF (TS-3, TS-7). */
import { fmtCents, fmtDate, fmtSignedCents, type StatementDoc } from "@coachpotato/core";

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function bars(
  series: { label: string; value: number | null; estimated?: boolean }[],
  hatchNull: boolean,
): string {
  const max = Math.max(1, ...series.map((s) => s.value ?? 0));
  return `<div class="bars">${series
    .map((s) => {
      if (s.value === null) {
        return hatchNull
          ? `<span class="bar hatch" title="${esc(s.label)}: no data"></span>`
          : `<span class="bar empty" title="${esc(s.label)}"></span>`;
      }
      const h = Math.max(2, Math.round((s.value / max) * 100));
      const cls = s.estimated ? "bar est" : "bar";
      return `<span class="${cls}" style="height:${h}%" title="${esc(s.label)}: ${s.value.toFixed(1)} kWh"></span>`;
    })
    .join("")}</div>`;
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

  const bills = doc.bills.length
    ? `<table><thead><tr><th>Period</th><th class="num">Account</th><th class="num">Share charged</th><th class="num">Share</th></tr></thead><tbody>${doc.bills
        .map(
          (b) =>
            `<tr><td>${esc(b.period)}</td><td class="num">${b.accountTotalCents === null ? "—" : esc(fmtCents(b.accountTotalCents))}</td><td class="num">${esc(fmtCents(b.chargedCents))}</td><td class="num">${b.sharePct === null ? "—" : `${b.sharePct.toFixed(1)} %`}</td></tr>`,
        )
        .join("")}</tbody></table>`
    : `<p class="muted">No Hydro One bills cover this period yet.</p>`;

  const compare = (c: StatementDoc["glance"]["previous"]) => {
    if (c.kwh === null) return `${esc(c.label)}: —`;
    const pct =
      c.changePct === null ? "" : ` (${c.changePct > 0 ? "+" : ""}${c.changePct.toFixed(0)} %)`;
    return `${esc(c.label)}: ${c.kwh.toFixed(1)} kWh${pct}`;
  };

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/><title>${esc(doc.number)}</title>
<style>
  body{font:14px/1.4 system-ui,sans-serif;color:#111;max-width:720px;margin:1.5rem auto;padding:0 1rem}
  h1{font-size:1.25rem;margin:0 0 .25rem} h2{font-size:1rem;margin:1.25rem 0 .4rem}
  .muted{color:#555}.grid{display:grid;grid-template-columns:1fr 1fr 1fr;gap:1rem}
  .due{background:#f1f5f9;padding:1rem;border-radius:6px;margin:1rem 0}
  .due .amt{font-size:1.75rem;font-weight:700}
  table{width:100%;border-collapse:collapse;font-size:.9rem}
  th,td{padding:.35rem .25rem;border-bottom:1px solid #e2e8f0;vertical-align:top}
  th{text-align:left}.num{text-align:right;white-space:nowrap}
  tr.adj td{font-style:italic} tr.sub td{color:#555;font-size:.8rem}
  .bars{display:flex;align-items:flex-end;gap:2px;height:80px;margin:.5rem 0}
  .bar{flex:1;background:#2563eb;min-width:2px}.bar.est{background:#93c5fd}
  .bar.hatch{flex:1;background:repeating-linear-gradient(-45deg,#cbd5e1,#cbd5e1 1px,transparent 1px,transparent 3px);height:100%}
  .bar.empty{flex:1;height:2px;background:#e2e8f0}
  footer{margin-top:2rem;padding-top:.75rem;border-top:1px solid #e2e8f0;font-size:.75rem;color:#555}
  ul{padding-left:1.1rem} li{margin:.25rem 0}
</style></head><body>
<header class="grid">
  <div><div class="muted">From</div><strong>${esc(doc.issuer.name)}</strong><div>${esc(doc.issuer.address)}</div><div>${esc(doc.issuer.contact)}</div></div>
  <div><div class="muted">To</div><strong>${esc(doc.tenant.name)}</strong><div>${esc([doc.tenant.unit, doc.tenant.address].filter(Boolean).join(" · "))}</div></div>
  <div><div class="muted">Statement</div><h1>${esc(doc.number)}</h1>
    <div>Issued ${esc(fmtDate(doc.issueDate))}</div>
    <div>Due ${esc(fmtDate(doc.dueDate))}</div>
    <div>${esc(doc.period.label)}</div>
  </div>
</header>
<div class="due"><div class="muted">Amount due</div><div class="amt">${esc(fmtCents(doc.totalCents))}</div></div>
<h2>At a glance</h2>
<ul>
  <li>Use: ${doc.glance.kwh.toFixed(1)} kWh</li>
  <li>Average: ${doc.glance.avgPerDay.toFixed(2)} kWh/day</li>
  <li>${compare(doc.glance.previous)}</li>
  <li>${compare(doc.glance.lastYear)}</li>
</ul>
<h2>13-month use</h2>
${bars(
  doc.monthly.map((m) => ({ label: m.label, value: m.kwh, estimated: m.estimated })),
  false,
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
  doc.daily.map((d) => ({ label: d.date, value: d.kwh, estimated: d.estimated })),
  true,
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
