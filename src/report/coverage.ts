/**
 * Coverage & health: what the crawl COULDN'T see, derived entirely from inventory.json.
 *
 * The parity report answers "what content is missing from staging." It cannot answer "did we
 * actually look at everything," and without that a page the crawler failed on is indistinguishable
 * from a page with no changes — both simply produce no findings. Real cases in the current run:
 * 33 staging pages that are genuine http-404s in staging's own navigation, and 17 prod pages that
 * extracted to zero blocks. Silence on those reads as "clean."
 *
 * Pure functions over already-collected data — no crawling, no network.
 */
import type { PageInventoryItem } from '../corpus/schema.js';

export interface HealthPage {
  url: string;
  detail: string;
}

export interface TwinPair {
  a: string;
  b: string;
  aPages: number;
  bPages: number;
}

export interface ArchiveRule {
  rule: string;
  detail?: string;
  count: number;
  samples: string[];
}

export interface LaneHealth {
  site: 'prod' | 'staging';
  discovered: number;
  crawled: number;
  navFailed: HealthPage[];
  emptyExtraction: HealthPage[];
  thinPages: HealthPage[];
  twins: TwinPair[];
  archivedByRule: ArchiveRule[];
}

export interface CoverageHealth {
  lanes: LaneHealth[];
  total: number;
}

/** A page that captured OK but produced almost nothing is a near-miss of empty-extraction. */
const THIN_BLOCK_MAX = 3;

/**
 * Sections whose paths differ only by a trivial variation (a plural, an "and"/"&" spelling, a typo)
 * yet BOTH serve pages. Confirmed live on staging: `/banker-to-government` and
 * `/banker-to-governments` are both live with mirrored children, as are
 * `/financial-inclusion-and-development` / `/financial-inclusion-development`, and
 * `/foreign-exchange-mangement` (a misspelling shipped in staging's own /toc) alongside
 * `/foreign-exchange-management`. This duplicates content in the corpus and lets a prod block match
 * the wrong twin, so it directly threatens pinpoint accuracy — worth surfacing even though the fix
 * belongs to the site's authors, not this tool.
 */
function findTwinSections(items: PageInventoryItem[]): TwinPair[] {
  const topLevel = new Map<string, number>();
  for (const i of items) {
    if (i.status !== 'ok') continue;
    let seg: string;
    try {
      seg = new URL(i.url).pathname.split('/').filter(Boolean)[0] ?? '';
    } catch {
      continue;
    }
    if (!seg) continue;
    topLevel.set(seg, (topLevel.get(seg) ?? 0) + 1);
  }
  // Normalize away the variations that make two slugs "the same section" to a human: hyphens,
  // plurals, and "and" (`/banker-to-government` vs `/banker-to-governments`,
  // `/financial-inclusion-and-development` vs `/financial-inclusion-development`).
  const key = (s: string) => s.replace(/-/g, '').replace(/s\b/g, '').replace(/and/g, '');
  const segs = [...topLevel.keys()];
  const pairs = new Set<string>();
  const out: TwinPair[] = [];
  const push = (a: string, b: string) => {
    const id = [a, b].sort().join('|');
    if (pairs.has(id)) return;
    pairs.add(id);
    const [x, y] = [a, b].sort() as [string, string];
    out.push({ a: x, b: y, aPages: topLevel.get(x) ?? 0, bPages: topLevel.get(y) ?? 0 });
  };
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const a = segs[i]!;
      const b = segs[j]!;
      if (key(a) === key(b)) {
        push(a, b);
        continue;
      }
      // Typos won't normalize away — staging ships `/foreign-exchange-mangement` in its own /toc
      // alongside the correctly-spelled `/foreign-exchange-management`, both live. Catch those with
      // a bounded edit distance, gated on similar length so genuinely different sections
      // (`/act` vs `/faq`) never pair up.
      if (Math.abs(a.length - b.length) <= 2 && Math.min(a.length, b.length) >= 8 && editDistanceAtMost(a, b, 2)) push(a, b);
    }
  }
  return out;
}

/** Bounded Levenshtein: true when `a` and `b` are within `max` edits. */
function editDistanceAtMost(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      best = Math.min(best, cur[j]!);
    }
    if (best > max) return false; // whole row already exceeds the budget
    prev = cur;
  }
  return prev[b.length]! <= max;
}

function laneHealth(site: 'prod' | 'staging', items: PageInventoryItem[]): LaneHealth {
  const navFailed = items
    .filter((i) => i.status === 'nav-failed')
    .map((i) => ({ url: i.url, detail: i.warnings[0] ?? 'nav-failed' }));
  const emptyExtraction = items
    .filter((i) => i.status === 'empty-extraction')
    .map((i) => ({ url: i.url, detail: i.warnings[0] ?? 'captured, but produced 0 blocks' }));
  const thinPages = items
    .filter((i) => i.status === 'ok' && i.blockCount > 0 && i.blockCount <= THIN_BLOCK_MAX)
    .map((i) => ({ url: i.url, detail: `${i.blockCount} block(s)` }));
  // Pages the classifier decided not to crawl, grouped by the rule that decided it. An
  // archive-classed page is never fetched, so a bad rule is otherwise completely invisible —
  // this is what makes a classification mistake merely noisy instead of silent.
  const byRule = new Map<string, ArchiveRule>();
  for (const i of items) {
    if (i.klass !== 'archive-section') continue;
    const rule = i.classifyReason ?? 'unspecified';
    const key = i.classifyDetail ? `${rule}:${i.classifyDetail}` : rule;
    const entry = byRule.get(key) ?? { rule, detail: i.classifyDetail, count: 0, samples: [] };
    entry.count++;
    if (entry.samples.length < 3) entry.samples.push(i.url);
    byRule.set(key, entry);
  }

  return {
    site,
    discovered: items.length,
    crawled: items.filter((i) => i.status === 'ok').length,
    navFailed,
    emptyExtraction,
    thinPages,
    twins: findTwinSections(items),
    archivedByRule: [...byRule.values()].sort((a, b) => b.count - a.count),
  };
}

export function buildCoverageHealth(inv: { prod: PageInventoryItem[]; staging: PageInventoryItem[] }): CoverageHealth | undefined {
  const lanes: LaneHealth[] = [];
  if (inv.prod.length) lanes.push(laneHealth('prod', inv.prod));
  if (inv.staging.length) lanes.push(laneHealth('staging', inv.staging));
  if (!lanes.length) return undefined;
  // `total` counts things that need ATTENTION. Auto-archived pages are deliberately excluded —
  // they're an audit trail, not a problem — so the badge stays a meaningful "look at these" number.
  const total = lanes.reduce((n, l) => n + l.navFailed.length + l.emptyExtraction.length + l.thinPages.length + l.twins.length, 0);
  return { lanes, total };
}
