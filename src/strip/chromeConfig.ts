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
  // The last entry used to be `form#Form1` — capital F, which matches NOTHING: prod's actual id is
  // lowercase `form1`, and cheerio's id selectors are case-sensitive even though IIS paths aren't.
  // That made the final fallback dead, so any page not served under `#example-min` or
  // `.content_area` extracted to ZERO blocks and landed in `empty-extraction` (28 prod pages on the
  // last full run). Verified live: `form#form1` matches and recovers ~28k chars on those pages.
  //
  // `.container_12` (the visual content wrapper) was TRIED here and deliberately rejected: it
  // matches 5 times per page and `prodHtmlToIR` takes `.first()`, which is the nav strip
  // ("Skip to main content / Change Language", 60 chars) — the real content is the THIRD match.
  // As a fallback it would silently select chrome instead of content, which is worse than the
  // empty extraction it was meant to fix. The form root wraps nav+content together; the surrounding
  // nav is already handled downstream by the cross-page chrome suppression in match/pipeline.ts.
  contentRoots: ['#example-min', '.content_area', 'form#form1', 'form#form2'],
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
