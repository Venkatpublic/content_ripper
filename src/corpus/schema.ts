/**
 * The corpus contract: the on-disk shapes every layer agrees on.
 *
 * Design note — block identity is LOCATION-FREE. `hash` is derived from
 * blockType + normalized text (+ canonical structured value) only. sourceUrl,
 * sectionHeadingPath, order, and provenance travel as CONTEXT, never as identity,
 * because content is relocated across pages between prod and staging and must
 * still match. See normalize/hash.ts.
 */

export type Site = 'prod' | 'staging';

export type BlockType =
  | 'heading'
  | 'paragraph'
  | 'listitem'
  | 'table'
  | 'table-row'
  | 'kv-pair'
  | 'card'
  | 'faq-qa'
  | 'definition'
  | 'caption';

/** How the block was presented in the source DOM (diagnostic + reveal provenance). */
export type Presentation =
  | 'inline-text'
  | 'inline-table'
  | 'card'
  | 'carousel-slide'
  | 'tab-panel'
  | 'accordion'
  | 'details'
  | 'list'
  | 'load-more-item';

export interface TableRowValue {
  kind: 'table-row';
  columns: Record<string, string>;
  rowHeader?: string;
  tableCaption?: string;
  tableId: string;
}
export interface KvValue {
  kind: 'kv';
  key: string;
  value: string;
}
export interface FaqValue {
  kind: 'faq';
  question: string;
  answer: string;
}
export interface CardValue {
  kind: 'card';
  title?: string;
  body?: string;
  href?: string;
}
export type StructuredValue = TableRowValue | KvValue | FaqValue | CardValue;

export interface BlockProvenance {
  presentation: Presentation;
  /** e.g. ["tab:Western","carousel:slide#3"] — how reveal-all surfaced it. */
  expandedBy?: string[];
  /** >1 when merged from hub + detail pages. */
  sourcePageUrls?: string[];
  /** debug selector / dom hint. */
  domHint?: string;
}

export interface ContentBlock {
  id: string; // `${site}:${pageId}:${order}` — stable within a run
  site: Site;
  sourceUrl: string;
  pageId: string;
  sectionHeadingPath: string[]; // CONTEXT, not identity
  blockType: BlockType;
  text: string; // normalized, comparison-ready
  rawStructuredValue?: StructuredValue;
  order: number; // document order within page, post reveal-all
  provenance: BlockProvenance;
  hash: string; // identity: blockType + normalizedText (+ canonical structured)
  softHash: string; // order-insensitive token-set hash (dedupe + matcher prefilter)
  /** for blocks > ~120 tokens, sentence sub-block ids (see match/pipeline.ts). */
  sentenceIds?: string[];
  parentId?: string;
}

export type PageClass = 'content' | 'archive-section' | 'excluded';
export type CaptureStatus =
  | 'ok'
  | 'ok-with-warnings'
  | 'nav-failed'
  | 'empty-extraction'
  | 'skipped';

export interface PageInventoryItem {
  pageId: string;
  site: Site;
  url: string; // canonical
  rawUrl: string; // as discovered
  title: string;
  klass: PageClass;
  /** Which classification rule decided `klass`, and any detail (e.g. the param name that fired).
   *  Recorded so an archive decision is auditable: archived pages are never crawled, so without
   *  this a misclassification is invisible. Surfaced per-rule in the report's coverage panel. */
  classifyReason?: string;
  classifyDetail?: string;
  discoveredVia: 'sitemap' | 'toc' | 'nav' | 'hub-link' | 'seed';
  sectionPath: string[];
  groupHint?: string; // consolidation hint, e.g. "museum" / "banks-in-india"
  hubParent?: string; // hub→detail linkage
  status: CaptureStatus;
  blockCount: number;
  needsHumanReview?: boolean;
  warnings: string[];
  capturedAt?: string;
}

export interface ArchiveRecord {
  site: Site;
  sectionId: string;
  sectionUrl: string;
  present: boolean;
  title: string;
  totalCountShown?: number;
  itemCountOnFirstPage?: number;
  latestItems: Array<{ title: string; date?: string; href?: string }>;
  paginationKind?: 'load-more' | 'numbered' | 'infinite' | 'none';
  capturedAt: string;
}

export interface LaneStats {
  pages: number;
  blocks: number;
  ms: number;
  reattaches?: number;
  vpnPauses?: number;
}

export interface RunManifest {
  runId: string;
  startedAt: string;
  finishedAt?: string;
  prodBase: string;
  stagingBase: string;
  tool: { version: string; schemaVersion: number; normalizeVersion: number };
  lanes: { prod?: LaneStats; staging?: LaneStats };
  coverage?: {
    prodSitemap?: number;
    prodNavExtra?: number;
    stagingToc?: number;
    stagingNavExtra?: number;
  };
  warnings: string[];
}

/** Bump when the ContentBlock shape or hashing changes — forces downstream re-hash. */
export const SCHEMA_VERSION = 1;
export const NORMALIZE_VERSION = 1;
