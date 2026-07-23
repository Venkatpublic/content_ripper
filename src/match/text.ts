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

/** Split into sentences; keeps it simple and deterministic. */
export function sentences(s: string): string[] {
  const parts = s.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g);
  return (parts || [s]).map((x) => x.trim()).filter((x) => x.length > 0);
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
