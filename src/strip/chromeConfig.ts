/**
 * Per-site content-root + chrome selectors (fast path). Template detection
 * (strip/templateDetect.ts) is the safety net for whatever these miss.
 */
export interface SiteChromeConfig {
  contentRoots: string[]; // try in order; first match wins
  stripSelectors: string[]; // REMOVED entirely (script/style/genuine chrome — no content value)
  unwrapSelectors?: string[]; // wrapper removed but TEXT KEPT — for elements that are USUALLY
  // pure chrome by convention (in-page anchors) but occasionally wrap real content. Found live:
  // RTI Act's Section 4(1)(b) item (xv) has its ENTIRE description inside <a href="#make">...</a>
  // (an in-page cross-reference, not a nav jump-link) — stripping it with .remove() silently
  // deleted the description text, which then made the table-row heuristics misclassify the
  // now-lopsided row as a spanning footnote and drop it entirely. Unwrapping is strictly safer
  // for hash-anchors: we never need the href for text comparison, only the text is at risk.
}

export const PROD_CHROME: SiteChromeConfig = {
  contentRoots: ['#example-min', '.content_area', 'form#Form1'],
  stripSelectors: [
    'script',
    'style',
    'noscript',
    '.breadcrumb',
    '#breadcrumb',
    '.back',
    '.gototop',
    '.pagetop',
  ],
  unwrapSelectors: ['a[href^="#"]'],
};

/** Text fragments that, if a block equals them, are chrome regardless of selector. */
export const PROD_CHROME_TEXT = new Set(
  [
    'Top',
    'Back to previous page',
    'Skip to main content',
    'Server 214',
  ].map((s) => s.toLowerCase()),
);
