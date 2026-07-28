/**
 * In-browser DOM walker for the staging SPA (runs via page.evaluate → must be
 * self-contained, no imports). Emits the same node shape the cheerio prod walker
 * produces, so both feed the shared block-builder. Tables come out as grids and
 * are turned into TableExtract on the Node side via extractFromGrid().
 */
import type { IRNode } from './ir.js';
import { extractFromGrid, type Grid } from './tables.js';

export interface RawNode {
  t: 'heading' | 'para' | 'listitem' | 'table';
  level?: number;
  text?: string;
  caption?: string;
  grid?: Array<Array<{ text: string; isHeader: boolean }>>;
}

export interface WalkOpts {
  contentRoots: string[];
  dropSelectors: string[];
}

/** The function evaluated inside the page. Kept dependency-free on purpose. */
export function browserWalk(opts: WalkOpts): RawNode[] {
  const HEADING = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'NAV', 'HEADER', 'FOOTER', 'ASIDE', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SVG', 'IFRAME', 'FORM']);
  const BLOCK = new Set(['DIV', 'P', 'TABLE', 'UL', 'OL', 'TR', 'TD', 'TH', 'BLOCKQUOTE', 'SECTION', 'ARTICLE', 'LI', 'DL', 'DD', 'DT', 'MAIN', 'FIGURE', 'TBODY', 'THEAD']);

  const out: RawNode[] = [];
  const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();

  // `el.textContent` concatenates sibling text nodes with NO separator, so a heading sitting
  // next to its body with no shared wrapper fuses into one token ("Manager of Foreign
  // ExchangeManages...", "...Executive DirectorsDownload Organisation Chart PDF"). That glued
  // token can never match the correctly-spaced needle from prod, silently defeating the
  // verbatim-presence safety net downstream for ~22% of staging blocks. Fix: walk the node
  // tree and insert a space at every ELEMENT boundary, then let norm() collapse the doubles.
  // Numeric nodeType literals (3 = text, 1 = element) keep this self-contained for
  // page.evaluate (no Node.* constants guaranteed in every context).
  const textOf = (el: Element | null | undefined): string => {
    if (!el) return '';
    let s = '';
    const collect = (node: Node) => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === 3) s += (child as Text).nodeValue || '';
        else if (child.nodeType === 1) {
          s += ' ';
          collect(child);
          s += ' ';
        }
      }
    };
    collect(el);
    return s;
  };

  const visible = (el: Element): boolean => {
    const anyEl = el as any;
    if (typeof anyEl.checkVisibility === 'function') {
      if (!anyEl.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false;
    }
    const r = el.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) return false;
    if (el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('hidden')) return false;
    return true;
  };

  const drop = new Set<Element>();
  for (const sel of opts.dropSelectors) document.querySelectorAll(sel).forEach((e) => drop.add(e));

  const isPseudoHeading = (el: Element): boolean => {
    const cls = (el.getAttribute('class') || '').toLowerCase();
    const t = norm(textOf(el));
    if (!t || t.length > 140) return false;
    const tag = el.tagName;
    if ((tag === 'B' || tag === 'STRONG') && el.children.length === 0) return true;
    if (/(^|\s|-)(bold|head|title|subhead|heading|eyebrow)/.test(cls) && el.children.length === 0) return true;
    return false;
  };

  const gridOf = (table: HTMLTableElement): RawNode => {
    const grid: Array<Array<{ text: string; isHeader: boolean }>> = [];
    const occupied: boolean[][] = [];
    const rows = Array.from(table.querySelectorAll('tr'));
    rows.forEach((tr, r) => {
      if (!grid[r]) grid[r] = [];
      if (!occupied[r]) occupied[r] = [];
      let c = 0;
      Array.from(tr.children).forEach((cell) => {
        if (cell.tagName !== 'TD' && cell.tagName !== 'TH') return;
        while (occupied[r]![c]) c++;
        const isHeader = cell.tagName === 'TH';
        const text = norm(textOf(cell));
        const colspan = Math.max(1, parseInt(cell.getAttribute('colspan') || '1', 10) || 1);
        const rowspan = Math.max(1, parseInt(cell.getAttribute('rowspan') || '1', 10) || 1);
        for (let dr = 0; dr < rowspan; dr++)
          for (let dc = 0; dc < colspan; dc++) {
            const rr = r + dr, cc = c + dc;
            if (!grid[rr]) grid[rr] = [];
            if (!occupied[rr]) occupied[rr] = [];
            grid[rr]![cc] = { text, isHeader };
            occupied[rr]![cc] = true;
          }
        c += colspan;
      });
    });
    const width = grid.reduce((m, row) => Math.max(m, row.length), 0);
    for (const row of grid) for (let i = 0; i < width; i++) if (!row[i]) row[i] = { text: '', isHeader: false };
    const cap = table.querySelector('caption');
    return { t: 'table', grid, caption: cap ? norm(textOf(cap)) : undefined };
  };

  const hasBlockChildren = (el: Element) => Array.from(el.children).some((c) => BLOCK.has(c.tagName) || HEADING.has(c.tagName));

  // Extract a <ul>/<ol>'s own <li> items, recursing into NESTED lists through this SAME
  // function — not through the generic walk(). A nested list's <li> children match none
  // of walk()'s special cases, so routing them through walk() silently falls them into
  // the generic paragraph fallback, misclassifying every item of a nested list as prose
  // (mirrors the identical fix in src/extract/ir.ts for the prod/cheerio lane).
  const walkList = (listEl: Element) => {
    Array.from(listEl.children).forEach((li) => {
      if (li.tagName !== 'LI') return;
      const clone = li.cloneNode(true) as Element;
      clone.querySelectorAll('ul,ol').forEach((n) => n.remove());
      const t = norm(textOf(clone));
      if (t) out.push({ t: 'listitem', text: t });
      li.querySelectorAll(':scope > ul, :scope > ol').forEach((n) => walkList(n as Element));
    });
  };

  const walk = (node: Element) => {
    for (const child of Array.from(node.children)) {
      const tag = child.tagName;
      if (SKIP.has(tag) || drop.has(child)) continue;
      if (!visible(child)) continue;
      if (tag === 'TABLE') {
        // data table if it has no nested tables and >1 row
        if (!child.querySelector('table') && child.querySelectorAll('tr').length > 1) out.push(gridOf(child as HTMLTableElement));
        else walk(child);
        continue;
      }
      if (HEADING.has(tag)) {
        const t = norm(textOf(child));
        if (t) out.push({ t: 'heading', level: parseInt(tag[1]!, 10), text: t });
        continue;
      }
      if (isPseudoHeading(child)) {
        out.push({ t: 'heading', level: 3, text: norm(textOf(child)) });
        continue;
      }
      if (tag === 'UL' || tag === 'OL') {
        walkList(child);
        continue;
      }
      if (tag === 'P') {
        const t = norm(textOf(child));
        if (t) out.push({ t: 'para', text: t });
        continue;
      }
      if (hasBlockChildren(child)) {
        walk(child);
        continue;
      }
      const t = norm(textOf(child));
      if (t) out.push({ t: 'para', text: t });
    }
  };

  let root: Element | null = null;
  for (const sel of opts.contentRoots) {
    const el = document.querySelector(sel);
    if (el) {
      root = el;
      break;
    }
  }
  if (!root) root = document.body;
  walk(root);
  return out;
}

/** Node-side: turn raw browser nodes into IRNode[] (tables via shared extractFromGrid). */
export function rawNodesToIR(raw: RawNode[]): IRNode[] {
  const ir: IRNode[] = [];
  for (const n of raw) {
    if (n.t === 'table' && n.grid) {
      const ex = extractFromGrid(n.grid as Grid, n.caption);
      if (ex.wholeText) ir.push({ t: 'table', extract: ex });
    } else if (n.t === 'heading') {
      ir.push({ t: 'heading', level: n.level ?? 3, text: n.text ?? '' });
    } else if (n.t === 'para') {
      ir.push({ t: 'para', text: n.text ?? '' });
    } else if (n.t === 'listitem') {
      ir.push({ t: 'listitem', text: n.text ?? '' });
    }
  }
  return ir;
}
