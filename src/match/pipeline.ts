/**
 * No-LLM reconciliation. Aligns prod<->staging content blocks GLOBALLY (across
 * pages) and buckets each into same / changed / moved / dropped / added, with a
 * sentence-coverage pass that catches sub-block drops (e.g. one sentence removed
 * from a paragraph). Human triages the `review`/`high` findings.
 */
import type { ContentBlock } from '../corpus/schema.js';
import { cosine, hashOf, type Float32ArrayLike } from '../embed/provider.js';
import {
  buildPresenceIndex,
  canonicalRowValues,
  diffSummary,
  isVerbatimPresent,
  jaccard,
  sentences,
  setsEqual,
  stripLabelPrefix,
  tokenSet,
  wordDiff,
  type WordDiffSpan,
} from './text.js';
import {
  hasPersonName,
  isEmptyStatePlaceholder,
  isInstitutionalHistorySentence,
  isLeadInColonLabel,
  isPersonDirectoryLocation,
  isPersonOrContactSentence,
  isRosterOrContactNoise,
} from './noise.js';

export type Relation = 'same' | 'changed' | 'moved' | 'dropped' | 'added';
export type Severity = 'info' | 'review' | 'high';

export interface Finding {
  relation: Relation;
  severity: Severity;
  prod?: { id: string; url: string; section: string[]; type: string; text: string };
  staging?: { id: string; url: string; section: string[]; type: string; text: string };
  score?: number;
  sem?: number;
  lex?: number;
  wordDiff?: WordDiffSpan[];
  droppedSentences?: string[];
  addedSentences?: string[];
  note: string;
}

export interface ReconcileConfig {
  tauHigh: number; // >= => same/moved (near-identical)
  tauLow: number; // < => unmatched (candidate dropped/added)
  reuseThreshold: number; // >= => a staging block may satisfy MORE THAN ONE prod block
  sentCov: number; // per-sentence "present in staging" cosine threshold
  wSem: number;
  wLex: number;
  annK: number;
  minTextLen: number; // ignore ultra-short blocks (labels) as primary findings
}

export const DEFAULT_CONFIG: ReconcileConfig = {
  tauHigh: 0.93,
  // Calibrated against the local MiniLM model's real observed score distribution
  // (not Voyage's): a verified-genuine match (bureaucratic prod row "Section of RBI
  // Act: 8(1)(a); ...; Name: Shri Sanjay Malhotra Governor" vs staging's terse card
  // "Shri Sanjay Malhotra - Governor") scores sem=0.77, lex=0.29 — weighted toward
  // semantic since cross-presentation rewordings legitimately share few exact words.
  tauLow: 0.65,
  reuseThreshold: 0.80,
  sentCov: 0.9, // calibrated on the BFS case (dropped=0.86, present>=0.99)
  wSem: 0.82,
  wLex: 0.18,
  annK: 10,
  minTextLen: 3,
};

/** Injected embedder: returns hash(normText) -> unit vector for the given texts. */
export type EmbedFn = (texts: string[]) => Promise<Map<string, Float32ArrayLike>>;

const brief = (b: ContentBlock) => ({
  id: b.id,
  url: b.sourceUrl,
  section: b.sectionHeadingPath,
  type: b.blockType,
  text: b.text,
});
const sameLoc = (a: ContentBlock, b: ContentBlock) =>
  a.sourceUrl === b.sourceUrl && a.sectionHeadingPath.join('>') === b.sectionHeadingPath.join('>');

/** Block types where a leading "Label : " is decoration. For kv-pair/table-row it is the
 *  payload (the key), so those are never label-stripped. */
const PROSE_BLOCK_TYPES = new Set(['paragraph', 'listitem', 'heading', 'caption']);

export interface ReconcileResult {
  findings: Finding[];
  counts: Record<Relation, number> & { total: number };
  stats: { prodBlocks: number; stagingBlocks: number; embedded: number };
}

export async function reconcile(
  prodBlocks: ContentBlock[],
  stagingBlocks: ContentBlock[],
  embed: EmbedFn,
  cfg: ReconcileConfig = DEFAULT_CONFIG,
): Promise<ReconcileResult> {
  const prod = prodBlocks.filter((b) => b.text.length >= cfg.minTextLen);
  const staging = stagingBlocks.filter((b) => b.text.length >= cfg.minTextLen);

  // ---- dead/soft-404 legacy pages: crawled successfully (HTTP 200) but the URL
  // actually redirects to the site's generic ASP.NET error template. Confirmed against a
  // full-site run: 13 prod pages carry ONLY nav/footer chrome plus this exact sentinel —
  // there was never any real content on the page to lose, so diffing that chrome against
  // staging produced 260 zero-signal "missing" findings sitewide (one page alone had 20).
  // Detection is unconditional and covers the WHOLE page: one sentinel block marks every
  // block on that page (either site — the same template exists on both) as noise, the
  // same way a confirmed table-of-contents is suppressed wholesale below.
  const DEAD_PAGE_SENTINEL = 'Sorry for your inconvenience. The file you are looking for is not available or misspelled.';
  const deadPageIds = new Set<string>();
  for (const blocks of [prod, staging]) {
    const deadPages = new Set(blocks.filter((b) => b.text.includes(DEAD_PAGE_SENTINEL)).map((b) => b.pageId));
    if (!deadPages.size) continue;
    for (const b of blocks) if (deadPages.has(b.pageId)) deadPageIds.add(b.id);
  }

  // ---- site-wide chrome: the SAME prod text repeated across many distinct pages ----
  // Every prod page carries its own copy of the sidebar mega-menu, footer links, and utility
  // strip ("Skip to main content", the browser-support notice, "Website last updated date:
  // ...", social-media links) — sitewide navigation, not page content. Confirmed live: with
  // headings excluded (already demoted separately), the exact-text-by-page-count histogram
  // has a wide, clean gap on this corpus — 4 texts top out at 3-4 pages (legitimate small
  // repeats, e.g. a department name mentioned on a couple of related pages), then NOTHING
  // until every one of the next 116 texts appears on 13-15 pages, and every single one of
  // those 116 is chrome (menu items, "Home", social links, the copyright line, accessibility
  // footer) — zero real content in that bucket. Diffing this chrome against staging's
  // differently-worded nav was flagging it as "missing content" on every page that carries
  // it (confirmed: ~16 near-identical findings per page across 11 of 15 newly-discovered
  // pages). The threshold (8) sits with margin on both sides of that gap rather than at the
  // observed minimum (13), so it stays safe if page counts shift slightly on a re-crawl.
  // Prod-only: staging text repeated across pages is a different, already-handled situation
  // (a fact prod repeats that staging also repeats — see `reuseThreshold` below), not chrome
  // inflating one side's finding count.
  const CROSS_PAGE_CHROME_MIN_PAGES = 8;
  const crossPageChromeIds = new Set<string>();
  {
    const pagesByText = new Map<string, Set<string>>();
    for (const b of prod) {
      if (b.blockType === 'heading' || b.blockType === 'table' || b.blockType === 'table-row') continue;
      (pagesByText.get(b.text) ?? pagesByText.set(b.text, new Set()).get(b.text)!).add(b.pageId);
    }
    const chromeTexts = new Set([...pagesByText.entries()].filter(([, pages]) => pages.size >= CROSS_PAGE_CHROME_MIN_PAGES).map(([t]) => t));
    for (const b of prod) if (chromeTexts.has(b.text) && b.blockType !== 'heading' && b.blockType !== 'table' && b.blockType !== 'table-row') crossPageChromeIds.add(b.id);
  }

  // ---- table structure is never content: row/column/value only ----
  // Sibling rows are identified by pure order-adjacency, not a shared tableId: buildBlocks
  // (src/extract/walker.ts) pushes a table's wholeText block immediately followed by all
  // of its own rows, with nothing else interleaved, so "the run of table-row blocks right
  // after this table block, same page" is exactly the table's own rows. Built once, for
  // BOTH corpora independently — prod and staging are unrelated sites with their own
  // unrelated tables.
  const buildSiblingRowIndex = (blocks: ContentBlock[]): ((table: ContentBlock) => ContentBlock[]) => {
    const byPage = new Map<string, ContentBlock[]>();
    for (const b of blocks) (byPage.get(b.pageId) ?? byPage.set(b.pageId, []).get(b.pageId)!).push(b);
    for (const arr of byPage.values()) arr.sort((a, b) => a.order - b.order);
    return (table: ContentBlock) => {
      const arr = byPage.get(table.pageId) ?? [];
      const i = arr.findIndex((b) => b.id === table.id);
      const rows: ContentBlock[] = [];
      for (let j = i + 1; j < arr.length && arr[j]!.blockType === 'table-row'; j++) rows.push(arr[j]!);
      return rows;
    };
  };
  const prodSiblingRowsOf = buildSiblingRowIndex(prod);
  const stagingSiblingRowsOf = buildSiblingRowIndex(staging);

  // A column is ORDINAL (a serial number, not content) if its values form a run of
  // consecutive integers across the table's rows — checked by VALUE PATTERN, not column
  // name, since real data shows both "1.", "2.", "3." (under "Sr. No.") and bare "1", "2",
  // "3" (under "Sl.No.") for the same concept. A name denylist would miss variants and
  // reintroduce exactly the per-table special-casing this rule exists to eliminate.
  //
  // Deliberately NOT anchored to "starts at 1, at row index 0": a single legal-source table
  // is routinely rendered as several HTML <table> elements (one per department, its own
  // caption), each its own sibling-row group here, but the serial column keeps counting
  // from the PREVIOUS table — confirmed live on citichart.aspx: table 0 numbers 1-9, table 1
  // continues 10-20, table 2 continues 21-28, etc., while staging renders the identical data
  // as ONE combined table numbered 1-213 straight through. Requiring row i's value to equal
  // i+1 only recognizes table 0's serial column as ordinal; tables 1+ keep theirs as a real
  // fingerprint value, so it can never equal staging's (correctly ordinal-excluded) row and
  // 202 of 213 genuinely-identical rows across 10 sub-tables were reported "missing".
  // Consecutive-run-from-any-start subsumes the old start-at-1 case (a strict subset of it)
  // while also catching this one, so nothing that passed before stops passing.
  const ordinalKeysOf = (rows: ContentBlock[]): Set<string> => {
    const keys = new Set<string>();
    if (!rows.length) return keys;
    const allKeys = new Set<string>();
    for (const r of rows) {
      const sv = r.rawStructuredValue;
      if (sv?.kind === 'table-row') for (const k of Object.keys(sv.columns)) allKeys.add(k);
    }
    for (const k of allKeys) {
      let prev: number | null = null;
      const isOrdinal = rows.every((r) => {
        const sv = r.rawStructuredValue;
        if (sv?.kind !== 'table-row') return false;
        const raw = (sv.columns[k] ?? '').replace(/[.\s]/g, '');
        if (!/^\d+$/.test(raw)) return false;
        const n = Number(raw);
        // A single row can't prove a "run" — require it to at least look like a starting
        // point (1) rather than accepting any arbitrary lone number as ordinal.
        if (prev === null) {
          prev = n;
          return rows.length > 1 || n === 1;
        }
        const ok = n === prev + 1;
        prev = n;
        return ok;
      });
      if (isOrdinal) keys.add(k);
    }
    return keys;
  };
  // rowId -> its table's ordinal-key set, computed once per table, for both corpora
  const rowOrdinalKeys = new Map<string, Set<string>>();
  for (const [blocks, siblingFn] of [
    [prod, prodSiblingRowsOf],
    [staging, stagingSiblingRowsOf],
  ] as const) {
    for (const b of blocks) {
      if (b.blockType !== 'table') continue;
      const rows = siblingFn(b);
      if (!rows.length) continue;
      const keys = ordinalKeysOf(rows);
      for (const r of rows) rowOrdinalKeys.set(r.id, keys);
    }
  }
  /** A row's content fingerprint — see canonicalRowValues() in text.ts for why keys are
   *  dropped (real column headers vary in wording between prod/staging) while values stay
   *  grouped per row (never pooled across the whole table). */
  const rowFingerprint = (r: ContentBlock): Set<string> | undefined => {
    const sv = r.rawStructuredValue;
    if (sv?.kind !== 'table-row') return undefined;
    return canonicalRowValues(sv.columns, rowOrdinalKeys.get(r.id) ?? new Set());
  };

  /**
   * Row-fingerprint equality, tolerant of exactly one stray bare-digit token on either side —
   * the signature of a serial-number column `ordinalKeysOf` couldn't prove ordinal on its own.
   * Confirmed live on citichart.aspx: some department sections render as a lone 1-row
   * sub-table (e.g. a table containing only row "146"), and a single row can never prove "this
   * is a consecutive run" (see the single-row guard above) — so that row's own serial number
   * survives into its fingerprint as a real value, while the SAME row on staging (one
   * continuous 213-row table) correctly excludes its "Sl.No" as ordinal. The two fingerprints
   * then differ by exactly that one digit token even though the service/timeline/mode data is
   * byte-identical. Bounded tightly — same SIZE plus one, and the sole extra token must be
   * pure digits — because a real content difference practically never manifests as "add one
   * bare number, nothing else changes."
   */
  const rowFingerprintsMatch = (a: Set<string>, b: Set<string>): boolean => {
    if (setsEqual(a, b)) return true;
    const [big, small] = a.size > b.size ? [a, b] : [b, a];
    if (big.size !== small.size + 1) return false;
    const extra = [...big].filter((x) => !small.has(x));
    return extra.length === 1 && /^\d+$/.test(extra[0]!);
  };

  /**
   * Full-corpus row-fingerprint sweep for table-row blocks, independent of any embedding
   * score. The candidate-pairing step above proposes pairs by cosine similarity over a row's
   * own TEXT, but a row whose true staging counterpart interleaves field labels into that text
   * ("Sl.No: 146.; Service: ...; Timeline (days) i: ...; Submission Mode: ..." vs prod's "146 |
   * ... | 180 | PRAVAAH") can score below `tauLow` and never become a candidate pair at all —
   * so it never reaches `rowFingerprintsMatch` above, which only reclassifies pairs the scorer
   * already proposed. This runs the same values-only comparison against EVERY staging
   * table-row on the whole site instead of just the one (or zero) candidates scoring proposed.
   * Confirmed live: 4 of citichart.aspx's remaining false "dropped" rows were exactly this —
   * genuinely present, byte-identical row values on staging's citizens-charter page, just never
   * proposed as a candidate pair because the label text diluted the embedding.
   */
  const stagingRowFingerprints: { block: ContentBlock; fp: Set<string> }[] = [];
  for (const s of staging) {
    if (s.blockType !== 'table-row') continue;
    const fp = rowFingerprint(s);
    if (fp && fp.size) stagingRowFingerprints.push({ block: s, fp });
  }
  const findRowElsewhereInStaging = (p: ContentBlock): ContentBlock | undefined => {
    if (p.blockType !== 'table-row') return undefined;
    const pFp = rowFingerprint(p);
    if (!pFp || !pFp.size) return undefined;
    return stagingRowFingerprints.find(({ fp }) => rowFingerprintsMatch(pFp, fp))?.block;
  };

  // ---- table-of-contents / in-page navigation tables are chrome, never content ----
  // Legacy prod pages open with a jump-link index — a table of <a href="#anchor"> entries
  // naming the sections further down the SAME page (verified live: a role="presentation"
  // table of <li><a href="#FEES">Sitting Fees...</a></li> links). The redesign may drop
  // this table of contents entirely — that's a valid design choice, not a content
  // regression, so it must never read as "missing."
  //
  // Detection: a table-of-contents row's text is, structurally, a DUPLICATE of a real
  // heading found elsewhere on the same page — naming the section it jumps to is the
  // entire point of a jump-link. Verified across the whole corpus, not just one table:
  // the one real table-of-contents scores 0.80 (8 of 10 rows exactly match a heading
  // elsewhere on the page); every genuine data table on every other page scores exactly
  // 0.00. That is a wide margin, not a fragile coincidence — 0.5 sits safely between them.
  // `minRows` stops a 1-row table from triggering off a single coincidental duplicate.
  const TOC_RATIO = 0.5;
  const TOC_MIN_ROWS = 3;
  const pageHeadingsOf = (blocks: ContentBlock[]): Map<string, Set<string>> => {
    const out = new Map<string, Set<string>>();
    for (const b of blocks) {
      if (b.blockType !== 'heading') continue;
      (out.get(b.pageId) ?? out.set(b.pageId, new Set()).get(b.pageId)!).add(b.text);
    }
    return out;
  };
  const prodHeadings = pageHeadingsOf(prod);
  const stagingHeadings = pageHeadingsOf(staging);
  // Suppressed entirely (table id + every one of its rows), not merely cleared like the
  // structural-noise fixes above: a confirmed table of contents carries no content at all,
  // so it must never surface under any relation (same/changed/moved/dropped/added).
  const tocNoiseIds = new Set<string>();
  for (const [blocks, siblingFn, headings] of [
    [prod, prodSiblingRowsOf, prodHeadings],
    [staging, stagingSiblingRowsOf, stagingHeadings],
  ] as const) {
    for (const b of blocks) {
      if (b.blockType !== 'table') continue;
      const rows = siblingFn(b);
      if (rows.length < TOC_MIN_ROWS) continue;
      const pageHeadingSet = headings.get(b.pageId);
      if (!pageHeadingSet?.size) continue;
      const matches = rows.filter((r) => pageHeadingSet.has(r.text)).length;
      if (matches / rows.length >= TOC_RATIO) {
        tocNoiseIds.add(b.id);
        for (const r of rows) tocNoiseIds.add(r.id);
      }
    }
  }

  // ---- embed all block texts + all sentences (for coverage) ----
  const blockTexts = [...prod, ...staging].map((b) => b.text);
  const prodSents = new Map<string, string[]>();
  const stagingSentSet = new Set<string>();
  for (const b of prod) {
    const ss = sentences(b.text);
    prodSents.set(b.id, ss);
  }
  for (const b of staging) for (const s of sentences(b.text)) stagingSentSet.add(s);
  const allTexts = [...new Set([...blockTexts, ...[...prodSents.values()].flat(), ...stagingSentSet])];
  const vec = await embed(allTexts);
  const V = (t: string) => vec.get(hashOf(t));

  // staging block vectors + exact-hash index + token sets
  const stagingVecs = staging.map((b) => ({ b, v: V(b.text) })).filter((x) => x.v) as Array<{ b: ContentBlock; v: Float32ArrayLike }>;
  const exactByHash = new Map<string, ContentBlock[]>();
  for (const b of staging) (exactByHash.get(b.hash) ?? exactByHash.set(b.hash, []).get(b.hash)!).push(b);
  const stagingTok = new Map<string, Set<string>>(staging.map((b) => [b.id, tokenSet(b.text)]));
  // staging sentence vectors (for coverage)
  const stagingSentVecs = [...stagingSentSet].map((s) => V(s)).filter(Boolean) as Float32ArrayLike[];
  // literal-text fallback for coverage — see the `covered()` note below
  const stagingPresence = buildPresenceIndex(staging.map((b) => b.text));

  // ---- candidate generation + scoring ----
  interface Pair { p: ContentBlock; s: ContentBlock; score: number; sem: number; lex: number; }
  const pairs: Pair[] = [];
  for (const p of prod) {
    const pv = V(p.text);
    const ptok = tokenSet(p.text);
    const cand = new Map<string, ContentBlock>();
    for (const s of exactByHash.get(p.hash) ?? []) cand.set(s.id, s);
    if (pv) {
      const scored = stagingVecs.map((sv) => ({ sv, c: cosine(pv, sv.v) }));
      scored.sort((a, b) => b.c - a.c);
      for (const { sv } of scored.slice(0, cfg.annK)) cand.set(sv.b.id, sv.b);
    }
    for (const s of cand.values()) {
      const sv = V(s.text);
      const sem = pv && sv ? cosine(pv, sv) : 0;
      const lex = jaccard(ptok, stagingTok.get(s.id)!);
      pairs.push({ p, s, score: cfg.wSem * sem + cfg.wLex * lex, sem, lex });
    }
  }
  pairs.sort((a, b) => b.score - a.score);

  // ---- non-table nav chrome: a compound title/label block is TOC noise too ----
  // The table-of-contents rule above only examines `blockType === 'table'`, but the same
  // phenomenon shows up without a table. Real case: prod's RTI Act page has a rail of
  // `<div class="menuButton"><a href="#anchor">Label</a></div>` in-page jump-links
  // (confirmed live via curl on righttoinfoact.aspx). Two of those section labels each
  // live in their own one-line, link-only `<P>` in the body (`<a id="discpolicy"></a>
  // <b><a>Disclosure Policy</a></b>`, `<a id="disc"></a><a>Disclosure Log</a>` —
  // confirmed live too), and the walker's short-run merge glues the adjacent pair into
  // one paragraph block, "Disclosure Policy - Disclosure Log" (prod:prod-righttoinfoact:86).
  // Neither fragment is typed `heading` on the PROD page itself (this page's title-style
  // sections are plain paragraphs, not promoted), but staging's redesign genuinely has a
  // real `heading` block reading exactly "Disclosure Policy" on its paired page — proof
  // this compound block is a label pair, not a fact. Reusing prodHeadings same-page as
  // the table rule does would find nothing here, so this check ALSO looks at the heading
  // set of the specific staging page this prod block best matches (via `pairs`, already
  // computed above) — the natural place a redesign's real heading for the same topic
  // would land.
  //
  // "Disclosure Log" itself has no heading anywhere in staging (it appears to be a
  // genuine, separate content gap) — but that gap is NOT hidden by suppressing this
  // block: the actual disclosure-log prose lives in a DIFFERENT, adjacent prod block
  // (`prod:prod-righttoinfoact:87`) that keeps surfacing as its own independent finding.
  // This block carries no payload beyond naming its two subsections — same as a
  // table-of-contents row, whose only job is naming the section it jumps to — so
  // suppressing it loses nothing. Reuses the exact same 0.5 ratio floor as the table
  // rule (`TOC_RATIO`) for the same reason: proven wide margin between a real compound
  // label (this case, 1 of 2 segments confirmed) and ordinary prose.
  //
  // Conservative by construction, deliberately narrower than the table rule:
  // - Only `paragraph`/`listitem` blocks (never `heading` — already real content there,
  //   and never `table`, handled above).
  // - Requires >= 2 segments after splitting on " - " or "/" (reusing B4's separator) —
  //   a single fragment can't be "almost entirely" anything, so it's refused outright.
  // - Each segment must itself be SHORT (<= 6 tokens) — this is a shape check for "looks
  //   like a section label", not a length-unbounded split; ordinary prose with an
  //   incidental dash won't produce short label-shaped segments on both sides.
  // - Compares case/whitespace-normalized text, not cosine score, so it can't be fooled
  //   by a coincidentally-similar but different heading.
  const bestStagingPageOf = new Map<string, string>();
  for (const pr of pairs) if (!bestStagingPageOf.has(pr.p.id)) bestStagingPageOf.set(pr.p.id, pr.s.pageId);
  const normHeadingsOf = (blocks: ContentBlock[]): Map<string, Set<string>> => {
    const out = new Map<string, Set<string>>();
    for (const b of blocks) {
      if (b.blockType !== 'heading') continue;
      const key = b.text.trim().toLowerCase();
      (out.get(b.pageId) ?? out.set(b.pageId, new Set()).get(b.pageId)!).add(key);
    }
    return out;
  };
  const prodHeadingsNorm = normHeadingsOf(prod);
  const stagingHeadingsNorm = normHeadingsOf(staging);
  const COMPOUND_SEGMENT_RE = /\s+-\s+|\//g;
  const COMPOUND_MAX_SEGMENT_TOKENS = 6;
  for (const b of prod) {
    if (b.blockType !== 'paragraph' && b.blockType !== 'listitem') continue;
    const segments = b.text
      .split(COMPOUND_SEGMENT_RE)
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length < 2 || !segments.every((s) => tokenSet(s).size <= COMPOUND_MAX_SEGMENT_TOKENS)) continue;
    // Defer to the existing person/contact noise rule whenever a segment reads as a name
    // — confirmed live on this exact corpus: "Executive Directors - Departments - Shri
    // Vivek Deep" also has 2 of its 3 segments matching real page headings (66%, over the
    // ratio floor), but the third segment is a PERSON'S NAME, not a label. That block is
    // already fully suppressed today via isRosterOrContactNoise (whole-block, honorific
    // match), so refusing here changes nothing observed on this corpus — but it keeps this
    // new mechanism scoped strictly to nav/label chrome, not personnel, so the two
    // suppression paths can't silently diverge if a future crawl's name format ever slips
    // past the honorific/initials patterns.
    if (segments.some((s) => isPersonOrContactSentence(s, b.sourceUrl, b.sectionHeadingPath))) continue;
    const ownHeadings = prodHeadingsNorm.get(b.pageId);
    const pairedPageId = bestStagingPageOf.get(b.id);
    const pairedHeadings = pairedPageId ? stagingHeadingsNorm.get(pairedPageId) : undefined;
    if (!ownHeadings?.size && !pairedHeadings?.size) continue;
    const matches = segments.filter((s) => {
      const key = s.toLowerCase();
      return ownHeadings?.has(key) || pairedHeadings?.has(key);
    }).length;
    if (matches / segments.length >= TOC_RATIO) tocNoiseIds.add(b.id);
  }

  // ---- greedy mutual assignment ----
  // Each prod block is assigned to at most one staging block (its best match).
  // A staging block, however, may satisfy MULTIPLE prod blocks when the match is
  // high-confidence (>= reuseThreshold) — prod repeats facts (e.g. the Governor's
  // name+role) across separate pages/tables far more often than staging restates
  // them, so strict 1:1 exclusivity would falsely "use up" a staging block on the
  // first prod repetition and starve every later, equally-valid repetition.
  const usedProd = new Set<string>();
  const stagingLocked = new Set<string>(); // blocks further reuse (low-confidence matches only)
  const stagingMatched = new Set<string>(); // "was matched at least once" — independent of lock state
  const assigned: Pair[] = [];
  for (const pr of pairs) {
    if (pr.score < cfg.tauLow) break;
    if (usedProd.has(pr.p.id)) continue;
    if (stagingLocked.has(pr.s.id) && pr.score < cfg.reuseThreshold) continue;
    usedProd.add(pr.p.id);
    stagingMatched.add(pr.s.id);
    if (pr.score < cfg.reuseThreshold) stagingLocked.add(pr.s.id);
    assigned.push(pr);
  }

  const findings: Finding[] = [];
  /**
   * Is this prod sentence's content present ANYWHERE in staging, literally?
   *
   * Runs only after the embedding check has already failed, so it costs nothing on the
   * common path. It exists because cosine alone cannot separate the two classes here:
   * sentCov was calibrated with a confirmed drop at 0.86 against confirmed-present
   * sentences at 0.99+, but a verbatim-present sentence carrying a label prefix scores
   * 0.899 — inside the old "dropped" band. No threshold splits those, so we fall back to
   * a signal that isn't a similarity score at all: does the exact wording appear in
   * staging? The label-stripped retry catches prod's "Functions : <body>" against
   * staging's bare <body>.
   */
  const literallyPresent = (s: string, minTokens?: number): boolean =>
    isVerbatimPresent(s, stagingPresence, minTokens) || isVerbatimPresent(stripLabelPrefix(s), stagingPresence, minTokens);

  // A table's newline-split lines (see splitForCoverage below) are a narrower, safer
  // corpus than free prose — the default 4-token floor exists to guard against prose
  // collisions, which doesn't apply here. Real case: prod's Organisation Structure table
  // wholeText splits into "Download Organisation Chart" / "PDF (231 kb)", each only 3
  // tokens, refused outright by the default floor even though staging genuinely has
  // "Download Organisation Chart PDF (231 KB)" verbatim. Lowered, not removed — 2 still
  // refuses single-token noise, and table lines are a much narrower corpus than prose so
  // false positives from short-fragment collisions are far less likely here.
  const TABLE_LINE_MIN_TOKENS = 2;

  // A whole SENTENCE of exactly 3 tokens ("RBI Monetary Museum", "Citizen's Charter",
  // "External Research Schemes") is refused by the default 4-token floor even when it's
  // a genuine verbatim nav-label/heading match — same root cause as the table-line fix
  // above, just for prose. Measured against a full-site run (1566 findings): lowering the
  // floor to 3 for these flips 81 findings from wrongly "dropped" to correctly "covered",
  // ALL confirmed genuine (title-case labels present verbatim on some other staging page,
  // e.g. a sidebar nav item that migrated into staging's mega-menu). Two guards keep it
  // from over-firing: no digit (numbers repeat all over an unrelated corpus by pure
  // coincidence — "4 per cent." spuriously matched an unrelated monetary-policy mention of
  // the same figure) and no slash (slash-joined phrases like "Branches/Regional Offices"
  // already get a correct per-half verdict from slashSplitCovered below — "Regional
  // Offices" alone is covered but "Branches" alone is genuinely missing; the naive
  // whole-string check at a lower floor would silently overturn that correct split result
  // whenever the concatenated 3-gram happens to collide in some unrelated staging block).
  const SHORT_LABEL_MIN_TOKENS = 3;
  const isShortLabelSafe = (s: string): boolean => !/\d/.test(s) && !s.includes('/');

  // A `table` block's wholeText is rows joined by NEWLINE (extractFromGrid in
  // src/extract/tables.ts: `[caption, headerLine, ...rowLines, ...notes].join('\n')`) —
  // that's its real structural boundary, one complete row/note per line. Prose
  // `sentences()` (period-based) is the wrong tool here: it fragments on ANY period,
  // including abbreviations INSIDE a single row ("Dr." / "Sr. No." / "Mr."), cutting an
  // honorific away from the name it introduces. A row like "Dr. Poonam Gupta Deputy
  // Governor..., Contact No: ..." reliably trips the noise check as ONE line, but
  // splits into "Dr." (nothing after it, so no name-pattern match) + "Poonam Gupta
  // Deputy Governor..." (no honorific left, so no match either) as two sentence
  // fragments — a name that plainly should be suppressed, isn't. Newline-splitting
  // keeps the row whole and closes that gap. Non-table blocks keep `sentences()`: they
  // ARE one coherent unit (a paragraph, a single roster row's own text), and splitting
  // them into more pieces than that doesn't correspond to any real structural boundary.
  const splitForCoverage = (text: string, blockType: string): string[] =>
    blockType === 'table' ? text.split('\n').map((l) => l.trim()).filter(Boolean) : sentences(text);

  // Slash-joined dual-facts don't decompose for coverage matching. `sentences()`
  // deliberately never splits on '/' (real prose legitimately uses it — dates,
  // "and/or" — a global split would mangle those), so a prod string like "Public Debt
  // Act, 1944/Government Securities Act, 2006" stays one unit even though staging
  // genuinely carries it as two SEPARATE listitems ("Public Debt Act, 1944 (opens in a
  // new tab)" / "Government Securities Act, 2006 (opens in a new tab)"), each
  // individually present. Fixed as a fallback TIER here — same spirit as the
  // label-stripped retry above — not by changing sentences() itself.
  //
  // A half only counts if it "looks like a real fragment" (>= 2 tokens) — this is what
  // keeps a genuine partial-gap from being hidden: the other confirmed example,
  // "Branches/Regional Offices", has "Regional Offices" present in staging but
  // "Branches" nowhere at all. "Branches" alone is 1 token, fails the real-fragment
  // check, so the split is refused outright and the line correctly stays uncovered —
  // never let a partial slash-match hide a fact that's actually missing.
  const isRealFragment = (s: string): boolean => tokenSet(s).size >= 2;
  const halfCovered = (half: string): boolean => {
    const hv = V(half);
    let best = 0;
    if (hv) for (const cv of stagingSentVecs) best = Math.max(best, cosine(hv, cv));
    return best >= cfg.sentCov || literallyPresent(half);
  };
  const slashSplitCovered = (s: string): boolean => {
    if (!s.includes('/')) return false;
    const halves = s.split('/').map((h) => h.trim()).filter(Boolean);
    return halves.length >= 2 && halves.every(isRealFragment) && halves.every(halfCovered);
  };

  const coverage = (
    text: string,
    sectionPath: string[] = [],
    url?: string,
    blockType = 'paragraph',
  ): { uncovered: string[]; ratios: number[] } => {
    const uncovered: string[] = [];
    const ratios: number[] = [];
    for (const s of splitForCoverage(text, blockType)) {
      const sv = V(s);
      let best = 0;
      if (sv) for (const cv of stagingSentVecs) best = Math.max(best, cosine(sv, cv));
      ratios.push(best);
      // isPersonOrContactSentence, not the contact-only check that used to be here: a
      // sentence naming a person carries no policy content worth diffing, and the
      // initials-and-surname governors were slipping through on the contact-only test.
      // url/sectionPath forwarded so pronoun-led bios (no name IN the sentence) still get
      // caught via location, exactly like the block-level check does.
      if (
        best < cfg.sentCov &&
        tokenSet(s).size >= 3 &&
        !isPersonOrContactSentence(s, url, sectionPath) &&
        !isEmptyStatePlaceholder(s) &&
        // A colon-terminated lead-in/label ("The Preamble … as:", "Issuer of currency:") is
        // scaffolding, not content — its payload is a separate block that reports on its own.
        !isLeadInColonLabel(s) &&
        !literallyPresent(
          s,
          blockType === 'table' ? TABLE_LINE_MIN_TOKENS : isShortLabelSafe(s) ? SHORT_LABEL_MIN_TOKENS : undefined,
        ) &&
        !slashSplitCovered(s)
      )
        uncovered.push(s);
    }
    return { uncovered, ratios };
  };

  // assigned -> same / changed.
  // NOTE: prod and staging URLs are structurally unrelated (two different sites),
  // so URL/section difference is NOT a "moved" signal — content present on both is `same`.
  // `moved` is reserved for the unassigned-but-sentence-covered case below (re-chunked).
  for (const pr of assigned) {
    const exact = pr.p.hash === pr.s.hash;
    if (exact) {
      findings.push({
        relation: 'same',
        severity: 'info',
        prod: brief(pr.p),
        staging: brief(pr.s),
        score: pr.score,
        sem: pr.sem,
        lex: pr.lex,
        note: 'identical content',
      });
      continue;
    }
    // Table-row content equivalence: same VALUES, regardless of column order, extra
    // structural columns (a serial number), or header wording. Real data shows prod and
    // staging using different key names for the identical column ("Type of the Meetings"
    // vs "Type of the Meeting", "Halting allowance" vs "Halting Allowance"), so canonical
    // equality is deliberately VALUE-set based, not key-based — see canonicalRowValues()
    // in text.ts. `fp.size` guards against two all-ordinal/blank rows vacuously matching.
    // This is an equality test on pairs the embedding/lex scorer ALREADY proposed, so it
    // can only reclassify an existing candidate pair to `same` — it cannot manufacture one.
    if (pr.p.blockType === 'table-row' && pr.s.blockType === 'table-row') {
      const pFp = rowFingerprint(pr.p);
      const sFp = rowFingerprint(pr.s);
      if (pFp && sFp && pFp.size && rowFingerprintsMatch(pFp, sFp)) {
        findings.push({
          relation: 'same',
          severity: 'info',
          prod: brief(pr.p),
          staging: brief(pr.s),
          score: pr.score,
          sem: pr.sem,
          lex: pr.lex,
          note: 'equivalent (row values match — only column naming/order/serial-numbering differs)',
        });
        continue;
      }
    }
    // Presentation-only difference: byte-identical once a leading "Label : " comes off
    // either side (prod's inline "Functions : X" vs staging's heading + bare "X"). Decided
    // by exact string equality rather than a score, so it cannot mask a real edit — and it
    // has to sit ahead of the tauHigh gate, which this class of change misses by ~0.01.
    if (
      PROSE_BLOCK_TYPES.has(pr.p.blockType) &&
      PROSE_BLOCK_TYPES.has(pr.s.blockType) &&
      stripLabelPrefix(pr.p.text) === stripLabelPrefix(pr.s.text)
    ) {
      findings.push({
        relation: 'same',
        severity: 'info',
        prod: brief(pr.p),
        staging: brief(pr.s),
        score: pr.score,
        sem: pr.sem,
        lex: pr.lex,
        note: 'equivalent (label/prefix presentation only)',
      });
      continue;
    }
    const wd = wordDiff(pr.p.text, pr.s.text);
    const ds = diffSummary(wd);
    const cov = coverage(pr.p.text, pr.p.sectionHeadingPath, pr.p.sourceUrl, pr.p.blockType);
    if (pr.score >= cfg.tauHigh && ds.changedRatio < 0.04 && cov.uncovered.length === 0) {
      findings.push({ relation: 'same', severity: 'info', prod: brief(pr.p), staging: brief(pr.s), score: pr.score, sem: pr.sem, lex: pr.lex, note: 'equivalent (trivial/dynamic difference)' });
    } else {
      findings.push({
        relation: 'changed',
        severity: cov.uncovered.length ? 'high' : 'review',
        prod: brief(pr.p),
        staging: brief(pr.s),
        score: pr.score,
        sem: pr.sem,
        lex: pr.lex,
        wordDiff: wd,
        droppedSentences: cov.uncovered.length ? cov.uncovered : undefined,
        note: cov.uncovered.length ? `changed; ${cov.uncovered.length} prod sentence(s) not found in staging` : 'content differs — review',
      });
    }
  }

  // unassigned prod -> dropped (with coverage to catch split-covered vs truly absent)
  for (const p of prod) {
    if (usedProd.has(p.id)) continue;
    const rowElsewhere = findRowElsewhereInStaging(p);
    if (rowElsewhere) {
      // Mark consumed like any other match, so this staging row doesn't ALSO surface as
      // spurious `added` noise in the unassigned-staging loop below.
      stagingMatched.add(rowElsewhere.id);
      findings.push({
        relation: 'moved',
        severity: 'info',
        prod: brief(p),
        staging: brief(rowElsewhere),
        note: 'equivalent (row values match a staging table row elsewhere — only column naming/order/serial-numbering/labeling differs)',
      });
      continue;
    }
    const cov = coverage(p.text, p.sectionHeadingPath, p.sourceUrl, p.blockType);
    const bestPair = pairs.filter((x) => x.p.id === p.id).sort((a, b) => b.score - a.score)[0];
    if (cov.uncovered.length === 0 && sentences(p.text).length > 0) {
      // every sentence found elsewhere in staging => content is present but re-chunked/moved
      findings.push({ relation: 'moved', severity: 'info', prod: brief(p), score: bestPair?.score, note: 'content present in staging under different block/page (split/merge)' });
    } else {
      findings.push({
        relation: 'dropped',
        severity: 'high',
        prod: brief(p),
        staging: bestPair ? brief(bestPair.s) : undefined,
        score: bestPair?.score,
        sem: bestPair?.sem,
        lex: bestPair?.lex,
        droppedSentences: cov.uncovered,
        note: `not found in staging (best match ${bestPair ? bestPair.score.toFixed(2) : 'n/a'}) — verify`,
      });
    }
  }

  // unassigned staging -> added
  for (const s of staging) {
    if (stagingMatched.has(s.id)) continue;
    // Symmetric with the coverage() empty-state screen: a staging "No results found."
    // placeholder is not content staging "added", so it must not surface as an `added`
    // finding either — same anchored predicate, applied to both sides.
    if (isEmptyStatePlaceholder(s.text)) continue;
    findings.push({ relation: 'added', severity: 'review', staging: brief(s), note: 'present in staging, no prod source found' });
  }

  // A `table` block's own wholeText serialization is not sentence-shaped — it's rows
  // joined by newline, sometimes with a numbering column ("Sr. No.") staging drops. A
  // dropped LINE that's really just a header/caption artifact of that serialization (e.g.
  // "Sr. No. | Type | Fee" or a column-header restating the row labels) can fail coverage()
  // even when the actual row DATA is identical — the row itself already matched fine on
  // its own (usually just below tauHigh, because of the extra "Sr. No." key). That's
  // presentation, not a drop.
  //
  // Fix: for each dropped LINE, check whether a MATCHED sibling row's own text already
  // explains most of that line's vocabulary (containment, not symmetric jaccard — a row's
  // own text is usually much longer than a header/caption line, which symmetric jaccard
  // would incorrectly score low). If so, the line is redundant with that row — drop it
  // from droppedSentences. If NOT — verified live: a table's header line scored 0.80
  // containment against its own row and clears correctly, while a genuinely independent
  // footnote glued into the SAME wholeText ("Local Boards not functioning due to lack of
  // quorum...") scored only 0.17 and must survive — keep the line. This is PER-LINE, not
  // "clear everything iff every row matched": a table can have some rows matched and still
  // carry an independent, genuinely-missing footnote at the same time.
  //
  // Uses full ROW TEXT (not the canonical value-only fingerprint above), deliberately: this
  // is comparing a prod table's own line against prod's OWN sibling row — same extraction,
  // same side, no cross-corpus wording mismatch to guard against. In fact some of these
  // rows use the header words AS column keys (e.g. "NORTHERN AREA" is a column name whose
  // value is the member's name), so the header line's vocabulary lives in the row's KEYS,
  // not its values — dropping keys here would break exactly the case this fixes.
  const explainedByRow = (line: string, rowTexts: string[]): boolean => {
    const lt = tokenSet(line);
    if (!lt.size) return true;
    return rowTexts.some((rt) => {
      const rtoks = tokenSet(rt);
      let n = 0;
      for (const t of lt) if (rtoks.has(t)) n++;
      return n / lt.size >= 0.5; // most of this line's own vocabulary comes from a matched row
    });
  };

  // A table's STRUCTURAL vocabulary — the tokens of its own sibling rows' column KEYS. A
  // bare column-header line ("Section of RBI Act | Sr. No. | Name") is, by construction,
  // exactly those keys joined by " | ", so every one of its tokens is a structural token.
  // The VALUE tokens (a row's appointment-basis "8 (1) (a)", the names) live in the ROWS,
  // never the header, so "every token of this line is a column-key token" is a tight,
  // conservative signature for "this line is pure structure." Deliberately does NOT fold in
  // the caption's tokens: a caption carries real words ("appointed", "1934") that would
  // widen the clear past pure structure.
  const structuralVocabOf = (rows: ContentBlock[]): Set<string> => {
    const vocab = new Set<string>();
    for (const r of rows) {
      const sv = r.rawStructuredValue;
      if (sv?.kind !== 'table-row') continue;
      for (const k of Object.keys(sv.columns)) for (const t of tokenSet(k)) vocab.add(t);
    }
    return vocab;
  };
  const isPureStructureLine = (line: string, vocab: Set<string>): boolean => {
    const lt = tokenSet(line);
    if (!lt.size || !vocab.size) return false;
    for (const t of lt) if (!vocab.has(t)) return false; // one value token defeats it
    return true;
  };

  for (const f of findings) {
    if (f.prod?.type !== 'table' || !f.droppedSentences?.length) continue;
    const tableBlock = prod.find((b) => b.id === f.prod!.id);
    if (!tableBlock) continue;
    const siblingRows = prodSiblingRowsOf(tableBlock);
    const matchedRowTexts = siblingRows.filter((r) => usedProd.has(r.id)).map((r) => r.text);
    if (!matchedRowTexts.length) {
      // No sibling row matched — the row-containment reconciliation below can't run. But a
      // table whose data rows are ALL suppressed personnel still leaks its bare
      // column-header line as a phantom dropped finding: the "Central Board of Directors"
      // tables (prod-aboutusdisplay:29/:52, -pg-central-htm:0) are every-row "Shri …/Dr. …",
      // so no row enters usedProd and the "Section of RBI Act | Sr. No. | Name" header is
      // never cleared. Clear a dropped line here ONLY when it is PURE STRUCTURE — every
      // token drawn from the table's own column-key vocabulary, no value token. The
      // Local-Boards quorum footnote carries value tokens ("functioning", "quorum", ...)
      // absent from any column key, so it is (correctly) kept. This only ever REMOVES an
      // already-reported line; it can never manufacture a match or resurrect the suppressed
      // person rows' appointment-basis values.
      const vocab = structuralVocabOf(siblingRows);
      if (!vocab.size) continue;
      const residual = f.droppedSentences.filter((s) => !isPureStructureLine(s, vocab));
      if (residual.length !== f.droppedSentences.length) {
        f.droppedSentences = residual.length ? residual : undefined;
        if (!residual.length)
          f.note = 'table structure only — a bare column-header line differs in serialization, no content missing';
      }
      continue;
    }
    const residual = f.droppedSentences.filter((s) => !explainedByRow(s, matchedRowTexts));
    if (residual.length !== f.droppedSentences.length) {
      f.droppedSentences = residual.length ? residual : undefined;
      f.note = residual.length
        ? `changed; ${residual.length} prod line(s) not accounted for by matched table rows`
        : 'table content verified via its own rows — differs only in serialization (columns/format), not content';
    }
  }

  // Single authoritative noise filter, uniform across ALL relations (the previous
  // scattered per-loop checks left gaps — notably `same` had none). Judge each finding
  // on its SUBJECT block: for `added` that's the staging block; for every other relation
  // it's the prod block. We deliberately do NOT judge on the staging side of a `dropped`
  // finding, because there `staging` is only the unconfirmed "nearest candidate" — a real
  // dropped narrative must not be hidden just because its closest lookalike is a roster.
  //
  // `table` blockType findings are judged LINE-by-line (via droppedSentences, now built
  // from the newline split above) instead of re-testing the whole wholeText string — a
  // table's rollup legitimately mixes independent facts (roster rows, a footnote), and
  // each line is a complete, unfragmented unit, so per-line noise judgment is trustworthy.
  // (A "Local Boards not functioning due to lack of quorum" footnote glued into a
  // member-address roster table was being discarded whole for exactly this reason.)
  //
  // Every OTHER blockType keeps the original whole-block judgment, deliberately —
  // tried per-SENTENCE judgment there first and it was a real regression: prose
  // `sentences()` fragments on ANY period, including abbreviations inside a single
  // roster entry ("Dr." / "Sr. No."), splitting an honorific away from the name it
  // introduces ("Dr. Poonam Gupta..." → "Dr." + "Poonam Gupta...", neither half alone
  // matches the honorific pattern). That leaked ~90 names/phone numbers into the report
  // across table-row and paragraph blocks on this corpus alone. A `paragraph` or
  // `table-row` IS meant to be one atomic entity — splitting it further doesn't
  // correspond to any real structural boundary the way a table's rows do.
  const noiseSubject = (f: Finding): boolean => {
    // Dead/soft-404 page chrome — checked before everything else, unconditionally: a
    // page that never had real content must never surface a finding, regardless of
    // relation, severity, or any other evidence.
    if ((f.prod && deadPageIds.has(f.prod.id)) || (f.staging && deadPageIds.has(f.staging.id))) return true;
    // Site-wide chrome repeated verbatim across many prod pages — same unconditional
    // treatment: sidebar/footer/utility text is never content, on any page carrying it.
    if (f.prod && crossPageChromeIds.has(f.prod.id)) return true;
    // Table-of-contents / navigation chrome — checked first and unconditionally: a
    // confirmed TOC table or row must never surface, regardless of relation or evidence.
    if ((f.prod && tocNoiseIds.has(f.prod.id)) || (f.staging && tocNoiseIds.has(f.staging.id))) return true;
    // Institutional-history recovery (isInstitutionalHistorySentence, noise.ts): a
    // person-directory block (governors.aspx) is normally location-suppressed WHOLE, but
    // coverage() has already narrowed its droppedSentences to institutional-history
    // sentences only — everything else on that page was filtered out as location noise. If
    // EVERY surviving dropped sentence is institutional history (no person named, no
    // nominative-pronoun actor), the finding is genuine content the wholesale suppression
    // was hiding, and must surface. `every` is the fence: one personnel sentence sneaking
    // in fails it and the block stays suppressed. Sits ahead of the person-directory
    // suppression below (line ~735) precisely to override it for this narrow case.
    if (f.droppedSentences?.length && f.droppedSentences.every(isInstitutionalHistorySentence)) return false;
    if (f.prod?.type === 'table' && f.droppedSentences?.length) {
      return f.droppedSentences.every((s) => isPersonOrContactSentence(s, f.prod!.url, f.prod!.section));
    }
    const b = f.relation === 'added' ? f.staging : f.prod;
    if (!b) return false;
    // Prose narrative carrying surviving dropped sentences: the whole-block CONTACT arm
    // must not discard a genuine procedural paragraph just because an incidental postal
    // address / PIN is glued elsewhere inside it (the RTI-Act complaint-escalation and
    // RTI-request-by-post paragraphs, prod:prod-righttoinfoact:92/:108, were vanishing this
    // way: isContactAddressNoise fired on a trailing "...Chandigarh - 160017" and suppressed
    // the entire finding). coverage() has ALREADY screened contact/person sentences out at
    // sentence granularity, so any surviving droppedSentence is real non-contact narrative
    // → keep it.
    //
    // HARD FENCE (RUNBOOK ~90-names leak): the NAME arm stays WHOLE-BLOCK. sentences() cuts
    // an honorific off its name ("Dr. Poonam Gupta..." → "Dr." + "Poonam Gupta Deputy
    // Governor..."), and the second fragment slips hasPersonName — so a name must never be
    // judged per-sentence. The parent block still contains "Dr. Poonam...", so a whole-block
    // hasPersonName / person-directory-location check catches it. Only the contact-address
    // arm becomes content-aware here; the name/roster/directory arms do not.
    if ((b.type === 'paragraph' || b.type === 'listitem') && f.droppedSentences?.length) {
      if (isPersonDirectoryLocation(b.url, b.section) || hasPersonName(b.text)) return true;
      return false;
    }
    return isRosterOrContactNoise(b.text, b.type, b.url, b.section);
  };
  const kept = findings.filter((f) => !noiseSubject(f));

  const counts = { same: 0, changed: 0, moved: 0, dropped: 0, added: 0, total: kept.length } as ReconcileResult['counts'];
  for (const f of kept) counts[f.relation]++;
  return { findings: kept, counts, stats: { prodBlocks: prod.length, stagingBlocks: staging.length, embedded: allTexts.length } };
}
