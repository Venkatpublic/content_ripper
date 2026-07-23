/**
 * No-LLM reconciliation. Aligns prod<->staging content blocks GLOBALLY (across
 * pages) and buckets each into same / changed / moved / dropped / added, with a
 * sentence-coverage pass that catches sub-block drops (e.g. one sentence removed
 * from a paragraph). Human triages the `review`/`high` findings.
 */
import type { ContentBlock } from '../corpus/schema.js';
import { cosine, hashOf, type Float32ArrayLike } from '../embed/provider.js';
import { diffSummary, jaccard, sentences, tokenSet, wordDiff, type WordDiffSpan } from './text.js';
import { isContactAddressNoise, isRosterOrContactNoise } from './noise.js';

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
  const coverage = (text: string, sectionPath: string[] = []): { uncovered: string[]; ratios: number[] } => {
    const uncovered: string[] = [];
    const ratios: number[] = [];
    for (const s of sentences(text)) {
      const sv = V(s);
      let best = 0;
      if (sv) for (const cv of stagingSentVecs) best = Math.max(best, cosine(sv, cv));
      ratios.push(best);
      if (best < cfg.sentCov && tokenSet(s).size >= 3 && !isContactAddressNoise(s)) uncovered.push(s);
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
    const wd = wordDiff(pr.p.text, pr.s.text);
    const ds = diffSummary(wd);
    const cov = coverage(pr.p.text, pr.p.sectionHeadingPath);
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
    const cov = coverage(p.text, p.sectionHeadingPath);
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
    findings.push({ relation: 'added', severity: 'review', staging: brief(s), note: 'present in staging, no prod source found' });
  }

  // Single authoritative noise filter, uniform across ALL relations (the previous
  // scattered per-loop checks left gaps — notably `same` had none). Judge each finding
  // on its SUBJECT block: for `added` that's the staging block; for every other relation
  // it's the prod block. We deliberately do NOT judge on the staging side of a `dropped`
  // finding, because there `staging` is only the unconfirmed "nearest candidate" — a real
  // dropped narrative must not be hidden just because its closest lookalike is a roster.
  const noiseSubject = (f: Finding): boolean => {
    const b = f.relation === 'added' ? f.staging : f.prod;
    return b ? isRosterOrContactNoise(b.text, b.type) : false;
  };
  const kept = findings.filter((f) => !noiseSubject(f));

  const counts = { same: 0, changed: 0, moved: 0, dropped: 0, added: 0, total: kept.length } as ReconcileResult['counts'];
  for (const f of kept) counts[f.relation]++;
  return { findings: kept, counts, stats: { prodBlocks: prod.length, stagingBlocks: staging.length, embedded: allTexts.length } };
}
