/** Text helpers for matching: tokenization, Jaccard, sentence split, word-diff. */
import { diffWords } from 'diff';

export function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

export function tokenSet(s: string): Set<string> {
  return new Set(tokens(s));
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

// "Rs." / "Re." (Indian Rupee abbreviations) are everywhere in RBI currency-history prose
// and the naive period-split below has no abbreviation awareness, so "...for Rs. 1000
// denomination..." fractures into "...for Rs." + "1000 denomination...", two non-sentences
// that independently fail coverage checking even when the real, whole sentence is
// genuinely present in staging (mirrors the identical honorific-splitting problem already
// fixed for TABLE ROWS in src/match/pipeline.ts — this closes the same gap for prose,
// scoped to exactly the abbreviation confirmed live in the corpus rather than a broad
// abbreviation list). `\b` before the abbreviation stops it matching inside a longer word
// ("Address." never qualifies as "...ddRs.").
const NO_SPLIT_AFTER_RE = /\b(?:Rs|Re)\.\s*$/;

/** Split into sentences; keeps it simple and deterministic. */
export function sentences(s: string): string[] {
  const parts = s.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) || [s];
  const merged: string[] = [];
  for (const part of parts) {
    if (merged.length && NO_SPLIT_AFTER_RE.test(merged[merged.length - 1]!)) merged[merged.length - 1] += part;
    else merged.push(part);
  }
  return merged.map((x) => x.trim()).filter((x) => x.length > 0);
}

// Legacy prod glues a label onto the sentence it introduces ("Functions : To advise…");
// the redesign promotes that label to its own heading and leaves the body bare. Identical
// content, but the prefix costs just enough similarity to miss every threshold at once
// (observed: block score 0.9173 vs tauHigh 0.93, changedRatio 0.0517 vs 0.04, and sentence
// coverage 0.8992 vs sentCov 0.90 — that last one by 0.0008).
//
// Bounded to at most FOUR words so it strips labels, not prose: "Note that the following
// applies: X" is five words before the colon and is left alone. The lookahead additionally
// requires the body to start like a sentence (capital / quote / paren).
const LABEL_PREFIX_RE = /^[A-Za-z][A-Za-z()/&'-]*(?:\s+[A-Za-z()/&'-]+){0,3}\s*:\s+(?=["'(]|\p{Lu})/u;

/** Drop a leading "Label : " run. Returns the input unchanged when there isn't one. */
export function stripLabelPrefix(s: string): string {
  return s.replace(LABEL_PREFIX_RE, '');
}

/** Token-sequence haystack for "is this text present verbatim anywhere?" queries. */
export interface PresenceIndex {
  streams: string[];
}

/**
 * Build the haystack from whole BLOCK texts, not sentences: staging routinely produces
 * periodless mega-blocks (a roster with no sentence punctuation), so sentence-granular
 * indexing would fragment unpredictably.
 */
export function buildPresenceIndex(texts: string[]): PresenceIndex {
  return { streams: texts.map((t) => ` ${tokens(t).join(' ')} `) };
}

/**
 * True when the token sequence occurs CONTIGUOUSLY in some indexed text.
 *
 * Order-preserving on purpose. The token-SET version of this check was tried and rejected:
 * against those periodless mega-blocks, set-containment hits 1.0 by coincidence and
 * suppressed genuinely-missing content (a forex-policy sentence "matched" a personnel
 * roster). Requiring the exact sequence makes a hit mean the content really is present.
 * Short fragments are refused outright — they collide too easily to prove anything. The
 * `minTokens` floor defaults to 4 for that reason, but callers working from a narrower,
 * safer corpus (e.g. a table's own newline-split lines, never free prose) may pass a
 * lower override — see the table-specific call site in `src/match/pipeline.ts`.
 */
export function isVerbatimPresent(text: string, index: PresenceIndex, minTokens = 4): boolean {
  const t = tokens(text);
  if (t.length < minTokens) return false;
  const needle = ` ${t.join(' ')} `;
  return index.streams.some((s) => s.includes(needle));
}

export interface WordDiffSpan {
  op: 'equal' | 'add' | 'del';
  text: string;
}

/** Word-level diff prod->staging. `add` = present in staging only, `del` = present in prod only. */
export function wordDiff(prod: string, staging: string): WordDiffSpan[] {
  return diffWords(prod, staging).map((p) => ({
    op: p.added ? 'add' : p.removed ? 'del' : 'equal',
    text: p.value,
  }));
}

/** Compact human-readable summary of a word diff. */
export function diffSummary(spans: WordDiffSpan[]): { added: string; removed: string; changedRatio: number } {
  const added = spans.filter((s) => s.op === 'add').map((s) => s.text.trim()).filter(Boolean).join(' … ');
  const removed = spans.filter((s) => s.op === 'del').map((s) => s.text.trim()).filter(Boolean).join(' … ');
  const total = spans.reduce((n, s) => n + s.text.length, 0) || 1;
  const changed = spans.filter((s) => s.op !== 'equal').reduce((n, s) => n + s.text.length, 0);
  return { added, removed, changedRatio: changed / total };
}

/**
 * A table row's content fingerprint, independent of table STRUCTURE.
 *
 * Deliberately drops the column KEYS, keeping only the VALUES — verified against real
 * data that keys are not a safe join point: the same semantic column reads "Type of the
 * Meetings" on prod and "Type of the Meeting" on staging, "Halting allowance" vs "Halting
 * Allowance" — different pluralization/capitalization for the identical field. Values,
 * once the ordinal/serial-number column is excluded, ARE byte-identical on both sides.
 * Values stay scoped to the ONE row they came from (never pooled across the whole
 * table) — that's what keeps "row" a real boundary, even though "column" collapses to
 * "some value in this row" rather than a named slot.
 */
export function canonicalRowValues(columns: Record<string, string>, ordinalKeys: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  for (const [k, v] of Object.entries(columns)) {
    if (ordinalKeys.has(k) || !v) continue;
    const t = tokens(v).join(' ');
    if (t) out.add(t);
  }
  return out;
}

/** Set equality — used to decide whether two rows' canonical fingerprints match exactly. */
export function setsEqual<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}
