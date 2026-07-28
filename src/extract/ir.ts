/**
 * Semantic IR — a flat, presentation-agnostic node stream.
 * Prod (cheerio) and staging (browser walker) both emit IRNode[], so the
 * block-builder (walker.ts) is written once and both corpora come out comparable.
 */
import * as cheerio from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import type { AnyNode, Element } from 'domhandler';
import { extractTable, isLayoutTable, type TableExtract } from './tables.js';
import type { Presentation } from '../corpus/schema.js';

export type IRNode =
  | { t: 'heading'; level: number; text: string }
  | { t: 'para'; text: string; presentation?: Presentation }
  | { t: 'listitem'; text: string }
  | { t: 'table'; extract: TableExtract; presentation?: Presentation }
  | { t: 'card'; title?: string; body?: string; href?: string }
  | { t: 'faq'; question: string; answer: string };

const HEADING = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const SKIP = new Set(['script', 'style', 'noscript', 'template', 'head', 'button', 'input', 'select', 'textarea', 'svg', 'iframe', 'form']);
const BLOCK = new Set([
  'div', 'p', 'table', 'ul', 'ol', 'tr', 'td', 'th', 'blockquote', 'section',
  'article', 'li', 'dl', 'dd', 'dt', 'main', 'aside', 'header', 'footer', 'nav', 'figure', 'tbody', 'thead',
]);

const txt = ($: CheerioAPI, el: AnyNode) => $(el).text().replace(/\s+/g, ' ').trim();

function hasBlockChildren($: CheerioAPI, el: Element): boolean {
  return $(el)
    .children()
    .toArray()
    .some((c) => BLOCK.has((c as Element).tagName?.toLowerCase?.() ?? '') || HEADING.has((c as Element).tagName?.toLowerCase?.() ?? ''));
}

function isPseudoHeading($: CheerioAPI, el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  const cls = ($(el).attr('class') || '').toLowerCase();
  const t = txt($, el);
  if (!t || t.length > 140) return false;
  if (/(^|\s)(text\d*bold|head|title|subhead|heading)/.test(cls)) return true;
  if ((tag === 'b' || tag === 'strong') && !hasBlockChildren($, el)) return true;
  return false;
}

function liOwnText($: CheerioAPI, li: Element): string {
  return $(li).clone().children('ul,ol').remove().end().text().replace(/\s+/g, ' ').trim();
}

/**
 * Extract a <ul>/<ol>'s own <li> items, recursing into NESTED lists through this SAME
 * function — not through the generic walk(). A nested list's <li> children match none of
 * walk()'s special cases (not a table/heading/<p>, no block children of their own), so
 * routing them through walk() silently falls them into the generic paragraph fallback,
 * misclassifying every item of a nested list as prose. That then makes them eligible for
 * mergeShortRuns() (src/extract/walker.ts) to glue UNRELATED bullets together — found live:
 * two independent list items ("Banking Secrecy Act" and a linked Act name) merged into one
 * paragraph, which then fails to match either item on the redesigned site individually.
 */
function walkList($: CheerioAPI, listEl: AnyNode, out: IRNode[]): void {
  $(listEl)
    .children('li')
    .toArray()
    .forEach((li) => {
      const t = liOwnText($, li as Element);
      if (t) out.push({ t: 'listitem', text: t });
      $(li).children('ul,ol').toArray().forEach((n) => walkList($, n, out));
    });
}

function walk($: CheerioAPI, node: AnyNode, out: IRNode[]): void {
  $(node)
    .contents()
    .toArray()
    .forEach((child) => {
      if ((child as Element).type !== 'tag') return;
      const el = child as Element;
      const tag = el.tagName.toLowerCase();
      if (SKIP.has(tag)) return;
      if ($(el).attr('aria-hidden') === 'true' || $(el).attr('hidden') !== undefined) return;

      if (tag === 'table') {
        if (isLayoutTable($, el)) {
          walk($, el, out); // legacy layout table — descend for real content
        } else {
          const ex = extractTable($, el, `t${out.length}`);
          if (ex.rows.length || ex.wholeText) out.push({ t: 'table', extract: ex });
        }
        return;
      }
      if (HEADING.has(tag)) {
        const t = txt($, el);
        if (t) out.push({ t: 'heading', level: parseInt(tag[1]!, 10), text: t });
        return;
      }
      if (isPseudoHeading($, el)) {
        out.push({ t: 'heading', level: 3, text: txt($, el) });
        return;
      }
      if (tag === 'ul' || tag === 'ol') {
        walkList($, el, out);
        return;
      }
      if (tag === 'p') {
        const t = txt($, el);
        if (t) out.push({ t: 'para', text: t });
        return;
      }
      if (hasBlockChildren($, el)) {
        walk($, el, out);
        return;
      }
      const t = txt($, el);
      if (t) out.push({ t: 'para', text: t });
    });
}

export interface ProdIROptions {
  contentRoots: string[]; // try in order
  stripSelectors: string[]; // chrome inside the root — removed entirely
  unwrapSelectors?: string[]; // wrapper removed, TEXT KEPT (may contain real content)
}

export function prodHtmlToIR(html: string, opts: ProdIROptions): { ir: IRNode[]; title: string; rootUsed: string | null } {
  const $ = cheerio.load(html);
  const title = ($('title').first().text() || '').replace(/\s+/g, ' ').trim();
  let root = null as ReturnType<CheerioAPI> | null;
  let rootUsed: string | null = null;
  for (const sel of opts.contentRoots) {
    const el = $(sel).first();
    if (el.length) {
      root = el as unknown as ReturnType<CheerioAPI>;
      rootUsed = sel;
      break;
    }
  }
  if (!root) return { ir: [], title, rootUsed: null };
  for (const sel of opts.stripSelectors) $(root as any).find(sel).remove();
  for (const sel of opts.unwrapSelectors ?? []) {
    (root as any).find(sel).each((_: number, el: AnyNode) => {
      const $el = $(el);
      $el.replaceWith($el.text());
    });
  }
  const ir: IRNode[] = [];
  walk($, (root as any).get(0), ir);
  return { ir, title, rootUsed };
}
