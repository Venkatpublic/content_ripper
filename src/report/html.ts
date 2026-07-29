/**
 * Self-contained HTML report answering ONE question: what content is on prod but not on
 * staging?
 *
 * Everything else the matcher computes — `same`, `moved`, `added`, and `changed` findings
 * that turned out to be pure rewording — is redesign churn and is not rendered. It stays
 * in results.json; this file is purely a view over it. A finding earns a place here only
 * by carrying `droppedSentences`, i.e. specific prod sentences not found anywhere in
 * staging.
 *
 * Headings are split into their own collapsed section rather than dropped: prod promotes
 * <b>/<strong> to headings, so `blockType === 'heading'` does NOT reliably mean "title" —
 * "Has five training establishments" is a heading that states a fact and is genuinely
 * absent from staging. Demoting keeps titles out of the way without silently losing that.
 *
 * At 100+ pages a flat list of findings is unnavigable, so pages are grouped, collapsed by
 * default (expanded only when they carry a high-severity finding), and preceded by a
 * table-of-contents with a per-page severity mix — so a developer can triage which pages
 * to fix first before scrolling. A small inline filter narrows the page list by URL or
 * section-path substring; it degrades harmlessly if scripts are stripped since every page
 * section is still a real, fully-populated <details> element underneath.
 */
import type { Finding, ReconcileResult, Severity } from '../match/pipeline.js';
import type { CoverageHealth, HealthPage } from './coverage.js';

const escSafe = (s: string) =>
  (s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const SEV_ORDER: Record<Severity, number> = { high: 0, review: 1, info: 2 };

/** A finding is reportable only if it names prod content absent from staging. */
const isMissingContent = (f: Finding): boolean => Boolean(f.droppedSentences?.length && f.prod);

const pageName = (url: string) => {
  try {
    const u = new URL(url);
    return (u.pathname.split('/').pop() || u.pathname) + (u.search || '');
  } catch {
    return url;
  }
};

const pageAnchorId = (url: string, dedupe: Map<string, number>) => {
  const base = 'p-' + (pageName(url).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'page');
  const n = (dedupe.get(base) ?? 0) + 1;
  dedupe.set(base, n);
  return n > 1 ? `${base}-${n}` : base;
};

interface PageGroup {
  url: string;
  id: string;
  findings: Finding[];
  total: number;
  high: number;
  review: number;
  info: number;
  search: string;
}

/** Group findings under their prod page, worst (most high-severity, then most missing) first. */
function groupByPage(findings: Finding[]): PageGroup[] {
  const byPage = new Map<string, Finding[]>();
  for (const f of findings) {
    const url = f.prod!.url;
    (byPage.get(url) ?? byPage.set(url, []).get(url)!).push(f);
  }
  const dedupe = new Map<string, number>();
  return [...byPage.entries()]
    .map(([url, fs]) => {
      const total = fs.reduce((n, f) => n + (f.droppedSentences?.length ?? 0), 0);
      const high = fs.filter((f) => f.severity === 'high').length;
      const review = fs.filter((f) => f.severity === 'review').length;
      const info = fs.filter((f) => f.severity === 'info').length;
      const search = (url + ' ' + fs.map((f) => (f.prod?.section || []).join(' ')).join(' ')).toLowerCase();
      return { url, id: pageAnchorId(url, dedupe), findings: fs, total, high, review, info, search };
    })
    .sort((a, b) => b.high - a.high || b.total - a.total);
}

function findingHtml(f: Finding): string {
  const section = escSafe((f.prod?.section || []).join(' › ') || '—');
  const missing = f.droppedSentences ?? [];
  const staging = f.staging
    ? `<div class="cand"><span class="tag">nearest staging block${f.score != null ? ` · sim ${f.score.toFixed(2)}` : ''} — unconfirmed</span>${escSafe(f.staging.text.slice(0, 300))}</div>`
    : '';
  return `<div class="finding">
    <div class="head"><span class="count">${missing.length} missing</span><span class="sec">${section}</span></div>
    <div class="missing">${missing.map((s) => `<div class="sent">− ${escSafe(s)}</div>`).join('')}</div>
    <details class="ctx"><summary>context</summary>
      <div class="cand"><span class="tag">full prod block</span>${escSafe(f.prod?.text.slice(0, 600) || '')}</div>
      ${staging}
      <div class="links">
        ${f.prod ? `<a class="src" href="${escSafe(f.prod.url)}" target="_blank" rel="noopener"><b>Prod:</b> ${escSafe(f.prod.url)}</a>` : ''}
        ${f.staging ? `<a class="src" href="${escSafe(f.staging.url)}" target="_blank" rel="noopener"><b>Staging:</b> ${escSafe(f.staging.url)}</a>` : ''}
      </div>
    </details>
  </div>`;
}

/** Top-of-page index: one row per affected page, worst first, with a quick-jump anchor and severity mix. */
function pageIndexHtml(groups: PageGroup[]): string {
  if (!groups.length) return '';
  const rows = groups
    .map((g) => {
      const mix = [
        g.high ? `<span class="mix-high" style="flex:${g.high}" title="${g.high} high"></span>` : '',
        g.review ? `<span class="mix-review" style="flex:${g.review}" title="${g.review} review"></span>` : '',
        g.info ? `<span class="mix-info" style="flex:${g.info}" title="${g.info} info"></span>` : '',
      ].join('');
      return `<div class="toc-row" data-search="${escSafe(g.search)}">
        <a href="#${g.id}"><span class="pill">${g.total}</span>${escSafe(pageName(g.url))}</a>
        <span class="mix">${mix}</span>
      </div>`;
    })
    .join('\n');
  return `<nav class="toc">
    <div class="toc-head">
      <b>${groups.length} page(s) affected</b> — worst first, click to jump
      <input type="search" id="pageFilter" placeholder="Filter by URL or section…">
    </div>
    ${rows}
  </nav>`;
}

/** Render each page as a collapsible section — open by default only when it has a high-severity finding. */
function groupsHtml(groups: PageGroup[]): string {
  return groups
    .map((g) => {
      const inner = [...g.findings]
        .sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity] || (b.score ?? 0) - (a.score ?? 0))
        .map(findingHtml)
        .join('\n');
      return `<details class="page" id="${g.id}" data-search="${escSafe(g.search)}"${g.high ? ' open' : ''}>
        <summary><h2><span class="pill">${g.total}</span> <a href="${escSafe(g.url)}" target="_blank" rel="noopener">${escSafe(pageName(g.url))}</a></h2></summary>
        ${inner}
      </details>`;
    })
    .join('\n');
}

/**
 * "Coverage & health" — pages the crawl could NOT read, so their silence isn't mistaken for
 * "no changes here." Rendered ahead of the findings because it qualifies everything below it.
 */
function healthHtml(h: CoverageHealth | undefined): string {
  if (!h || (!h.total && !h.lanes.some((l) => l.archivedByRule.length))) return '';
  const list = (title: string, hint: string, pages: HealthPage[]) =>
    pages.length
      ? `<div class="hgroup"><div class="htitle">${escSafe(title)} <span class="hcount">${pages.length}</span></div>
         <div class="hhint">${escSafe(hint)}</div>
         ${pages.slice(0, 50).map((p) => `<div class="hrow"><a href="${escSafe(p.url)}" target="_blank" rel="noopener">${escSafe(p.url)}</a> <span class="hdetail">${escSafe(p.detail)}</span></div>`).join('')}
         ${pages.length > 50 ? `<div class="hrow hdetail">…and ${pages.length - 50} more</div>` : ''}</div>`
      : '';
  const lanes = h.lanes
    .map((l) => {
      const twins = l.twins.length
        ? `<div class="hgroup"><div class="htitle">Duplicate sections <span class="hcount">${l.twins.length}</span></div>
           <div class="hhint">Two near-identical top-level paths both serving pages — content is duplicated in the corpus, and a prod block can match the wrong twin. Usually a site-authoring defect.</div>
           ${l.twins.map((t) => `<div class="hrow"><code>/${escSafe(t.a)}</code> (${t.aPages} pages) &nbsp;vs&nbsp; <code>/${escSafe(t.b)}</code> (${t.bPages} pages)</div>`).join('')}</div>`
        : '';
      const archived = l.archivedByRule.length
        ? `<div class="hgroup"><div class="htitle">Auto-archived, not compared <span class="hcount">${l.archivedByRule.reduce((n, r) => n + r.count, 0)}</span></div>
           <div class="hhint">Pages a classification rule excluded from the comparison. Listed so a wrong rule is visible rather than silent — if a family here looks like real content, the rule needs fixing.</div>
           ${l.archivedByRule.map((r) => `<div class="hrow"><code>${escSafe(r.rule)}${r.detail ? `=${escSafe(r.detail)}` : ''}</code> <span class="hcount">${r.count}</span> <span class="hdetail">e.g. ${escSafe(r.samples[0] ?? '')}</span></div>`).join('')}</div>`
        : '';
      const body =
        list('Failed to load', 'Discovered but could not be fetched — often a dead link in the site\'s own navigation. Not a content change.', l.navFailed) +
        list('Extracted nothing', 'Fetched successfully but produced zero content blocks. These cannot report findings, so their silence means nothing.', l.emptyExtraction) +
        list('Suspiciously thin', 'Captured only a handful of blocks — may indicate content that did not render in time.', l.thinPages) +
        twins +
        archived;
      if (!body) return '';
      return `<div class="hlane"><h3>${escSafe(l.site)} — ${l.crawled} of ${l.discovered} discovered pages captured</h3>${body}</div>`;
    })
    .join('');
  if (!lanes) return '';
  return `<details class="health" open>
    <summary>Coverage &amp; health (${h.total})</summary>
    <div class="why">Pages the crawl could not read. A page listed here produces no findings for
    reasons that have nothing to do with content parity — without this, it is indistinguishable
    from a page that genuinely matched.</div>
    ${lanes}
  </details>`;
}

export function renderReport(
  result: ReconcileResult,
  meta: { prodBase: string; stagingBase: string; generatedAt: string; health?: CoverageHealth },
): string {
  const reportable = result.findings.filter(isMissingContent);
  const content = reportable.filter((f) => f.prod!.type !== 'heading');
  const headings = reportable.filter((f) => f.prod!.type === 'heading');
  const sentences = content.reduce((n, f) => n + (f.droppedSentences?.length ?? 0), 0);
  const contentGroups = groupByPage(content);
  const headingGroups = groupByPage(headings);
  const pages = contentGroups.length;
  const urgentPages = contentGroups.filter((g) => g.high > 0).length;
  const suppressed = result.findings.length - reportable.length;

  const stat = (n: number | string, label: string, hint = '') =>
    `<div class="stat" title="${escSafe(hint)}"><b>${n}</b>${label}</div>`;

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Scrubble — content missing from staging</title>
<style>
:root{color-scheme:light dark}
body{font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;margin:0;background:#0d1117;color:#c9d1d9}
@media(prefers-color-scheme:light){body{background:#f6f8fa;color:#1f2328}}
header{padding:20px 24px;border-bottom:1px solid #30363d}
h1{margin:0 0 4px;font-size:18px}.sub{opacity:.6;font-size:13px}
.stats{display:flex;gap:10px;flex-wrap:wrap;padding:16px 24px}
.stat{border:1px solid #30363d;border-left:4px solid #f85149;border-radius:8px;padding:8px 14px}
.stat b{display:block;font-size:20px}
.wrap{padding:0 24px 60px;max-width:1000px}
.toc{border:1px solid #30363d;border-radius:8px;margin:0 0 20px;overflow:hidden}
.toc-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;font-size:13px;border-bottom:1px solid #30363d;background:rgba(255,255,255,.03)}
#pageFilter{margin-left:auto;font:inherit;padding:5px 9px;border-radius:6px;border:1px solid #30363d;background:#0d1117;color:inherit;min-width:220px}
@media(prefers-color-scheme:light){#pageFilter{background:#fff}.toc-head{background:rgba(0,0,0,.02)}}
.toc-row{display:flex;align-items:center;gap:10px;padding:7px 12px;font-size:13px;border-bottom:1px solid #30363d}
.toc-row:last-child{border-bottom:none}
.toc-row a{color:inherit;text-decoration:none;display:flex;align-items:center;gap:8px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.toc-row a:hover{text-decoration:underline}
.toc-row .mix{display:flex;width:70px;height:8px;border-radius:4px;overflow:hidden;background:#30363d;flex-shrink:0}
.mix-high{background:#f85149}.mix-review{background:#d29922}.mix-info{background:#8b949e}
.page{margin:14px 0;border:1px solid #30363d;border-radius:8px;padding:0 0 4px}
.page summary{cursor:pointer;list-style:none;padding:10px 14px}
.page summary::-webkit-details-marker{display:none}
.page summary::before{content:'▸ ';opacity:.5}
.page[open] summary::before{content:'▾ '}
.page h2{font-size:14px;font-weight:600;margin:0;display:inline}
.page h2 a{color:inherit;text-decoration:none}.page h2 a:hover{text-decoration:underline}
.page .finding{margin:8px 14px}
.pill{display:inline-block;background:#f85149;color:#0d1117;font-weight:700;border-radius:20px;padding:1px 9px;margin-right:6px;font-size:12px}
.finding{border:1px solid #30363d;border-radius:8px;padding:10px 12px;margin:8px 0;background:#161b22}
@media(prefers-color-scheme:light){.finding{background:#fff}}
.head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px}
.count{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#f85149;border:1px solid #f85149;border-radius:20px;padding:1px 8px}
.sec{opacity:.7;font-size:12px}
.missing{background:rgba(248,81,73,.1);border-left:3px solid #f85149;padding:6px 10px;border-radius:4px}
.sent{color:#f85149;margin:2px 0}
.ctx{margin-top:8px}
.ctx summary{cursor:pointer;font-size:12px;opacity:.6;padding:0}
.ctx summary::before{content:none}
.cand{margin-top:6px;padding:6px 10px;background:#0d1117;border-radius:6px;font-size:13px;opacity:.75}
@media(prefers-color-scheme:light){.cand{background:#f6f8fa}}
.tag{display:block;font-size:10px;opacity:.6;margin-bottom:3px;text-transform:uppercase}
.links{margin-top:8px;display:flex;flex-direction:column;gap:3px}
.src{font-size:11px;opacity:.6;word-break:break-all;color:inherit;text-decoration:none}
.src:hover{opacity:1;text-decoration:underline}
.health{border:1px solid #d29922;border-radius:8px;padding:10px 14px;margin:0 0 20px}
.health>summary{cursor:pointer;font-size:14px;font-weight:600;color:#d29922}
.health .why{font-size:12px;opacity:.7;margin:6px 0 12px}
.hlane h3{font-size:13px;margin:14px 0 6px;text-transform:uppercase;letter-spacing:.04em;opacity:.75}
.hgroup{margin:10px 0}
.htitle{font-size:13px;font-weight:600}
.hcount{display:inline-block;background:#d29922;color:#0d1117;font-weight:700;border-radius:20px;padding:0 7px;font-size:11px}
.hhint{font-size:12px;opacity:.6;margin:2px 0 6px}
.hrow{font-size:12px;padding:2px 0;word-break:break-all}
.hrow a{color:inherit;opacity:.85}
.hdetail{opacity:.55}
.demoted{margin-top:40px;border-top:1px solid #30363d;padding-top:16px}
.demoted summary{cursor:pointer;font-size:14px;font-weight:600}
.demoted .why{font-size:12px;opacity:.6;margin:6px 0 12px}
.none{opacity:.6;padding:20px 0}
</style></head><body>
<header><h1>Content on prod that is missing from staging</h1>
<div class="sub">${escSafe(meta.prodBase)} → ${escSafe(meta.stagingBase)} · ${escSafe(meta.generatedAt)} · ${result.stats.prodBlocks} prod / ${result.stats.stagingBlocks} staging blocks</div></header>
<div class="stats">
${stat(content.length, 'findings', 'blocks with at least one prod sentence not found in staging')}
${stat(sentences, 'missing sentences', 'individual prod sentences not found anywhere in staging')}
${stat(pages, 'pages affected', 'distinct prod pages with missing content')}
${stat(urgentPages, 'pages need urgent look', 'pages with at least one high-severity finding')}
${stat(headings.length, 'headings', 'shown separately below — usually presentation-only')}
</div>
<div class="wrap">
${healthHtml(meta.health)}
${content.length ? pageIndexHtml(contentGroups) : ''}
${content.length ? groupsHtml(contentGroups) : '<div class="none">No prod content missing from staging.</div>'}

<details class="demoted">
  <summary>Headings &amp; labels (${headings.length})</summary>
  <div class="why">Section titles and labels with no staging counterpart. Usually a rename
  rather than a loss — but prod marks some real statements up as headings, so they are kept
  here rather than discarded.</div>
  ${headings.length ? groupsHtml(headingGroups) : '<div class="none">None.</div>'}
</details>

<div class="sub" style="margin-top:30px">${suppressed} finding(s) not shown — identical, relocated,
staging-only, reworded, or name/address/contact content. All of it remains in results.json.</div>
</div>
<script>
(function(){
  var input = document.getElementById('pageFilter');
  if (!input) return;
  var pages = Array.prototype.slice.call(document.querySelectorAll('details.page'));
  var tocRows = Array.prototype.slice.call(document.querySelectorAll('.toc-row'));
  input.addEventListener('input', function(){
    var q = input.value.trim().toLowerCase();
    pages.forEach(function(p){
      var hay = p.getAttribute('data-search') || '';
      var hit = !q || hay.indexOf(q) !== -1;
      p.style.display = hit ? '' : 'none';
      if (hit && q) p.open = true;
    });
    tocRows.forEach(function(row){
      var hay = row.getAttribute('data-search') || '';
      row.style.display = (!q || hay.indexOf(q) !== -1) ? '' : 'none';
    });
  });
})();
</script>
</body></html>`;
}
