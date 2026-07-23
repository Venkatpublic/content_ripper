/** Self-contained HTML report for human triage of a ReconcileResult. */
import type { Finding, ReconcileResult, Relation, Severity } from '../match/pipeline.js';
import type { WordDiffSpan } from '../match/text.js';

const esc = (s: string) =>
  (s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const RELCOLOR: Record<Relation, string> = {
  same: '#3fb950',
  moved: '#58a6ff',
  changed: '#d29922',
  dropped: '#f85149',
  added: '#a371f7',
};
const SEV_ORDER: Record<Severity, number> = { high: 0, review: 1, info: 2 };

function diffHtml(spans: WordDiffSpan[]): string {
  return spans
    .map((s) =>
      s.op === 'equal'
        ? esc(s.text)
        : s.op === 'del'
          ? `<del>${esc(s.text)}</del>`
          : `<ins>${esc(s.text)}</ins>`,
    )
    .join('');
}

function findingHtml(f: Finding): string {
  const section = esc((f.prod?.section || f.staging?.section || []).join(' › ') || '—');
  const stagingLabel = f.relation === 'dropped' ? 'Staging (nearest candidate, unconfirmed)' : 'Staging';
  const links = [
    f.prod ? `<a class="src" href="${esc(f.prod.url)}" target="_blank" rel="noopener"><b>Prod:</b> ${esc(f.prod.url)}</a>` : '',
    f.staging ? `<a class="src" href="${esc(f.staging.url)}" target="_blank" rel="noopener"><b>${stagingLabel}:</b> ${esc(f.staging.url)}</a>` : '',
  ].filter(Boolean).join('');
  const scoreBadge = f.score != null ? `<span class="score">sim ${f.score.toFixed(2)}</span>` : '';
  let body = '';
  if (f.droppedSentences?.length) {
    body += `<div class="dropped"><div class="lbl">Dropped from staging:</div>${f.droppedSentences.map((s) => `<div class="sent">− ${esc(s)}</div>`).join('')}</div>`;
  }
  if (f.relation === 'changed' && f.wordDiff && !f.droppedSentences?.length) {
    body += `<div class="wd">${diffHtml(f.wordDiff)}</div>`;
  }
  if (f.relation === 'dropped') {
    body += `<div class="pair"><div class="col"><span class="tag">PROD</span>${esc(f.prod?.text || '')}</div>`;
    if (f.staging) body += `<div class="col dim"><span class="tag">nearest staging (${f.score?.toFixed(2)})</span>${esc(f.staging.text)}</div>`;
    body += `</div>`;
  }
  if (f.relation === 'added') {
    body += `<div class="pair"><div class="col"><span class="tag">STAGING only</span>${esc(f.staging?.text || '')}</div></div>`;
  }
  if ((f.relation === 'same' || f.relation === 'moved') && f.prod) {
    body += `<div class="pair"><div class="col dim">${esc(f.prod.text.slice(0, 240))}</div></div>`;
  }
  return `<div class="finding" data-rel="${f.relation}" data-sev="${f.severity}">
    <div class="head">
      <span class="badge" style="background:${RELCOLOR[f.relation]}">${f.relation}</span>
      <span class="sev sev-${f.severity}">${f.severity}</span>
      ${scoreBadge}
      <span class="sec">${section}</span>
    </div>
    <div class="note">${esc(f.note)}</div>
    ${body}
    <div class="links">${links}</div>
  </div>`;
}

export function renderReport(result: ReconcileResult, meta: { prodBase: string; stagingBase: string; generatedAt: string }): string {
  const c = result.counts;
  const findings = [...result.findings].sort(
    (a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity] || (b.score ?? 0) - (a.score ?? 0),
  );
  const card = (rel: Relation, label: string) =>
    `<button class="stat" data-filter="${rel}" style="border-color:${RELCOLOR[rel]}"><b>${c[rel]}</b>${label}</button>`;

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Scrubble — content parity report</title>
<style>
:root{color-scheme:light dark}
body{font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;margin:0;background:#0d1117;color:#c9d1d9}
@media(prefers-color-scheme:light){body{background:#f6f8fa;color:#1f2328}}
header{padding:20px 24px;border-bottom:1px solid #30363d}
h1{margin:0 0 4px;font-size:18px}.sub{opacity:.6;font-size:13px}
.stats{display:flex;gap:10px;flex-wrap:wrap;padding:16px 24px}
.stat{background:transparent;border:1px solid #30363d;border-left-width:4px;border-radius:8px;padding:8px 14px;color:inherit;cursor:pointer;font:inherit;text-align:left}
.stat b{display:block;font-size:20px}.stat.off{opacity:.35}
.list{padding:0 24px 60px;max-width:1000px}
.finding{border:1px solid #30363d;border-radius:8px;padding:12px 14px;margin:10px 0;background:#161b22}
@media(prefers-color-scheme:light){.finding{background:#fff}}
.head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.badge{color:#0d1117;font-weight:700;font-size:11px;text-transform:uppercase;padding:2px 8px;border-radius:20px}
.sev{font-size:11px;padding:1px 7px;border-radius:20px;border:1px solid}
.sev-high{color:#f85149;border-color:#f85149}.sev-review{color:#d29922;border-color:#d29922}.sev-info{color:#8b949e;border-color:#30363d}
.score{font-size:11px;opacity:.6;font-variant-numeric:tabular-nums}
.sec{opacity:.75;font-size:12px}
.note{margin:6px 0;font-size:13px}
.wd{background:#0d1117;padding:8px 10px;border-radius:6px;font-size:13px}
@media(prefers-color-scheme:light){.wd{background:#f6f8fa}}
del{background:rgba(248,81,73,.25);text-decoration:line-through}
ins{background:rgba(63,185,80,.25);text-decoration:none}
.dropped{background:rgba(248,81,73,.1);border-left:3px solid #f85149;padding:6px 10px;border-radius:4px;margin-top:6px}
.dropped .lbl{font-size:11px;text-transform:uppercase;opacity:.7;margin-bottom:2px}
.sent{color:#f85149}
.pair{display:grid;gap:8px;margin-top:6px}.col{padding:6px 10px;background:#0d1117;border-radius:6px;font-size:13px}
@media(prefers-color-scheme:light){.col{background:#f6f8fa}}
.col.dim{opacity:.6}.tag{display:inline-block;font-size:10px;opacity:.6;margin-right:8px;text-transform:uppercase}
.links{margin-top:8px;display:flex;flex-direction:column;gap:3px}
.src{font-size:11px;opacity:.6;word-break:break-all;color:inherit;text-decoration:none}
.src:hover{opacity:1;text-decoration:underline}
.src b{opacity:.8;margin-right:4px}
</style></head><body>
<header><h1>Scrubble — content parity report</h1>
<div class="sub">${esc(meta.prodBase)} → ${esc(meta.stagingBase)} · ${esc(meta.generatedAt)} · ${result.stats.prodBlocks} prod / ${result.stats.stagingBlocks} staging blocks</div></header>
<div class="stats">
${card('dropped', 'dropped')}${card('changed', 'changed')}${card('added', 'added')}${card('moved', 'moved')}${card('same', 'same')}
</div>
<div class="list" id="list">
${findings.map(findingHtml).join('\n')}
</div>
<script>
const active=new Set(['dropped','changed','added','moved','same']);
// default: hide the low-signal buckets
for(const r of ['same','moved']) active.delete(r);
function apply(){
  document.querySelectorAll('.stat').forEach(b=>b.classList.toggle('off',!active.has(b.dataset.filter)));
  document.querySelectorAll('.finding').forEach(f=>f.style.display=active.has(f.dataset.rel)?'':'none');
}
document.querySelectorAll('.stat').forEach(b=>b.onclick=()=>{const r=b.dataset.filter;active.has(r)?active.delete(r):active.add(r);apply();});
apply();
</script>
</body></html>`;
}
