/**
 * Shared block-builder: IRNode[] -> ContentBlock[].
 * Maintains a heading stack for sectionHeadingPath (context, not identity),
 * normalizes + hashes each block. Used by BOTH lanes.
 */
import type { IRNode } from './ir.js';
import type { BlockType, ContentBlock, Presentation, Site, StructuredValue } from '../corpus/schema.js';
import { blockHash, normalizeText, softHash } from '../normalize/hash.js';

export interface BuildCtx {
  site: Site;
  sourceUrl: string;
  pageId: string;
}

const isMeaningfulHeaders = (headers: string[]) =>
  headers.length > 0 && headers.some((h) => h && !/^col\d+$/.test(h));

// Card-style UI (e.g. director bio cards: Name / Role / "View Bio" link) is often
// several SIBLING DOM elements rather than one text node, so both walkers emit them
// as separate plain paragraphs — losing the "these belong together" grouping. A prod
// fact like "Name: Shri Sanjay Malhotra Governor" then has no single staging
// counterpart to match against (just a bare name, with the role stripped of context),
// which manifests as a false "dropped" finding even though the content is present.
// Fix once, here, in the SHARED builder, so both lanes get identical treatment:
// merge runs of consecutive short (label-like) paragraphs into one block.
//
// Boundary problem: nothing in the IR stream marks "a new card started" (the <img>
// that usually precedes each card carries no text, so the walker never sees it) — a
// naive run-merge would blend adjacent cards ("Malhotra — Governor — Swaminathan —
// Deputy Governor" as ONE block). The one reliable signal actually available: cards
// are almost always terminated by a short CTA link ("View Bio", "Read More", ...).
// Treat those as pure noise that FLUSHES the run (ending the card) and is itself
// discarded — never merged in, never emitted standalone.
const SHORT_RUN_MAX_CHARS = 80;
const SHORT_RUN_MAX_ITEMS = 3; // Name/Role[/Dept] — kept small since we can't see real card boundaries
const CTA_PHRASES = new Set(
  ['view bio', 'view more', 'view more details', 'view full structure', 'read more', 'learn more', 'show more', 'load more', 'know more', 'details', 'view details'],
);
const isCtaPhrase = (t: string) => CTA_PHRASES.has(t.trim().toLowerCase().replace(/[.…]+$/, ''));

function mergeShortRuns(ir: IRNode[]): IRNode[] {
  const out: IRNode[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length >= 2) out.push({ t: 'para', text: run.join(' — ') });
    else if (run.length === 1) out.push({ t: 'para', text: run[0]! });
    run = [];
  };
  for (const node of ir) {
    if (node.t === 'para' && isCtaPhrase(node.text)) {
      flush(); // CTA label ends the current card; discard the label itself — pure UI noise
      continue;
    }
    const isShortPlainPara =
      node.t === 'para' && node.text.length <= SHORT_RUN_MAX_CHARS && (!node.presentation || node.presentation === 'inline-text');
    if (isShortPlainPara) {
      run.push(node.text);
      if (run.length >= SHORT_RUN_MAX_ITEMS) flush();
    } else {
      flush();
      out.push(node);
    }
  }
  flush();
  return out;
}

export function buildBlocks(rawIr: IRNode[], ctx: BuildCtx): ContentBlock[] {
  const ir = mergeShortRuns(rawIr);
  const headingStack: Array<{ level: number; text: string }> = [];
  const blocks: ContentBlock[] = [];
  let order = 0;

  const push = (
    blockType: BlockType,
    rawText: string,
    structured: StructuredValue | undefined,
    presentation: Presentation,
    softSource?: string,
  ) => {
    const text = normalizeText(rawText);
    if (!text) return;
    const sectionHeadingPath = headingStack.map((h) => h.text);
    blocks.push({
      id: `${ctx.site}:${ctx.pageId}:${order}`,
      site: ctx.site,
      sourceUrl: ctx.sourceUrl,
      pageId: ctx.pageId,
      sectionHeadingPath,
      blockType,
      text,
      rawStructuredValue: structured,
      order,
      provenance: { presentation },
      hash: blockHash(blockType, text, structured),
      softHash: softHash(normalizeText(softSource ?? rawText)),
    });
    order++;
  };

  let tableSeq = 0;
  for (const node of ir) {
    switch (node.t) {
      case 'heading': {
        while (headingStack.length && headingStack[headingStack.length - 1]!.level >= node.level) headingStack.pop();
        headingStack.push({ level: node.level, text: normalizeText(node.text) });
        push('heading', node.text, undefined, 'inline-text');
        break;
      }
      case 'para':
        push('paragraph', node.text, undefined, node.presentation ?? 'inline-text');
        break;
      case 'listitem':
        push('listitem', node.text, undefined, 'list');
        break;
      case 'table': {
        const ex = node.extract;
        const tableId = `${ctx.pageId}#tbl${tableSeq++}`;
        // When rows were extracted individually, they ALSO get pushed as their own
        // 'table-row' blocks below — so a table-level block carrying the full wholeText
        // (caption + header + every row line + notes, all over again) duplicates that row
        // content verbatim. Both representations independently entered the matcher, so a
        // genuinely-missing table was reported as one finding per row PLUS one more for
        // the table-level blob restating the same rows — confirmed live (mc_republic.aspx:
        // 32 of its 96 findings were table-row content already counted once as part of a
        // sibling table-level finding). Once rows exist, the table-level block carries
        // ONLY what the rows don't: the caption and any footnote/sub-title ("notes") rows.
        // Falls back to the full wholeText when there are no rows at all (a table the row
        // extractor couldn't parse) — that's still the only representation of it.
        const tableLevelText = ex.rows.length ? [ex.caption, ...ex.notes].filter(Boolean).join('\n') : ex.wholeText;
        if (tableLevelText) push('table', tableLevelText, undefined, 'inline-table');
        const useHeaders = isMeaningfulHeaders(ex.headers);
        for (const row of ex.rows) {
          const rowText = useHeaders
            ? Object.entries(row.columns)
                .filter(([, v]) => v)
                .map(([k, v]) => (/^col\d+$/.test(k) ? v : `${k}: ${v}`))
                .join('; ')
            : row.cells.filter(Boolean).join(' | ');
          if (!rowText) continue;
          const structured: StructuredValue = {
            kind: 'table-row',
            columns: row.columns,
            rowHeader: row.rowHeader,
            tableCaption: ex.caption,
            tableId,
          };
          push('table-row', rowText, structured, 'inline-table', rowText);
        }
        break;
      }
      case 'card': {
        const body = [node.title, node.body].filter(Boolean).join(' — ');
        push('card', body, { kind: 'card', title: node.title, body: node.body, href: node.href }, 'card');
        break;
      }
      case 'faq': {
        const t = `${node.question} ${node.answer}`;
        push('faq-qa', t, { kind: 'faq', question: node.question, answer: node.answer }, 'inline-text');
        break;
      }
    }
  }
  return blocks;
}
