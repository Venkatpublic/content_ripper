/**
 * Prod discovery: sitemap.xml PLUS a one-hop link scrape of the homepage and the site's own
 * HTML site map -> classified, deduped page inventory.
 *
 * The sitemap alone is incomplete: measured against the live site, one hop off those two pages
 * surfaces ~97 content pages the sitemap never lists (mani.aspx, financialagents.aspx, rbsc.aspx,
 * klems.aspx, act.aspx, rules.aspx, ...), i.e. roughly half of prod's content surface.
 *
 * Deliberately ONE hop, not a recursive crawl. Measured: expanding those same pages a second hop
 * yields 3,131 content-class URLs, 2,901 of them opaque-id detail pages — a 39:1 fan-out — for
 * about ten additional real pages. All the value is at depth 1 and all the cost is past it, so
 * there is no queue, no page cap, and no traversal engine here.
 */
import * as cheerio from 'cheerio';
import { readFileSync } from 'node:fs';
import type { PageInventoryItem, Site } from '../corpus/schema.js';
import { canonicalizeUrl, classifyUrlWithReason } from './classifyUrl.js';

const UA = 'Mozilla/5.0 (compatible; ScrubbleQA/1.0)';

/**
 * Stable per-page id.
 *
 * Uses the FULL path, not just the trailing script name: prod serves `/home.aspx` and
 * `/commonperson/english/scripts/home.aspx` as different pages, and `/`, `/rekyc/`,
 * `/financialeducation/` would all collapse to `prod-index`. Because ContentBlock.id is
 * `${site}:${pageId}:${order}`, a pageId collision makes two distinct pages emit identical block
 * ids. The sitemap happened never to contain such a pair; link discovery surfaces them immediately.
 */
export function pageIdFromUrl(site: Site, canonicalUrl: string): string {
  const u = new URL(canonicalUrl);
  const path = u.pathname.replace(/\.aspx$/i, '').replace(/^\/+|\/+$/g, '') || 'index';
  const params = [...u.searchParams.entries()].map(([k, v]) => `${k}-${v}`).join('_');
  const slug = `${path}${params ? '_' + params : ''}`
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 80);
  return `${site}-${slug}`;
}

function newItem(url: string, rawUrl: string, title: string, discoveredVia: PageInventoryItem['discoveredVia']): PageInventoryItem {
  const c = classifyUrlWithReason('prod', url);
  return {
    pageId: pageIdFromUrl('prod', url),
    site: 'prod',
    url,
    rawUrl,
    title,
    klass: c.klass,
    classifyReason: c.reason,
    classifyDetail: c.detail,
    discoveredVia,
    sectionPath: [],
    status: 'skipped',
    blockCount: 0,
    warnings: [],
  };
}

export interface ProdLinks {
  links: Array<{ href: string; text: string }>;
  finalUrl: string;
  ok: boolean;
}

/**
 * Fetch one page and return its anchors plus the URL it actually resolved to.
 *
 * Intentionally NOT `fetchProdPage`: that splices prod's jQuery `$('#id').load(...)` fragments in
 * for extraction fidelity, costing extra round-trips per page. Only 6 of 104 prod pages use those
 * includes and between them they hide a single otherwise-unreachable content page, so paying the
 * cost on every discovery fetch isn't worth it.
 *
 * `finalUrl` matters: 13 of 102 sitemap content URLs redirect, and relative hrefs must resolve
 * against where the page actually landed.
 */
export async function getLinksHttp(url: string): Promise<ProdLinks> {
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'follow' });
    const finalUrl = res.url || url;
    if (!res.ok) return { links: [], finalUrl, ok: false };
    const $ = cheerio.load(await res.text());
    const links = $('a[href]')
      .toArray()
      .map((el) => ({ href: $(el).attr('href') || '', text: $(el).text().replace(/\s+/g, ' ').trim() }))
      .filter((l) => l.href && !l.href.startsWith('#') && !/^(mailto|tel|javascript):/i.test(l.href));
    return { links, finalUrl, ok: true };
  } catch {
    return { links: [], finalUrl: url, ok: false };
  }
}

export interface ProdDiscoveryOpts {
  /** Injected in tests so the traversal can run without network. */
  getLinks?: (url: string) => Promise<ProdLinks>;
  /** Path to the external-crawl baseline URL list. `null` disables the merge (used in tests). */
  baselineFile?: string | null;
}

export async function discoverProd(base: string, opts: ProdDiscoveryOpts = {}): Promise<PageInventoryItem[]> {
  const getLinks = opts.getLinks ?? getLinksHttp;
  const host = new URL(base).hostname.replace(/^www\./, '').toLowerCase();
  const seen = new Set<string>();
  const items: PageInventoryItem[] = [];

  const add = (raw: string, resolveAgainst: string, title: string, via: PageInventoryItem['discoveredVia']): boolean => {
    const url = canonicalizeUrl('prod', raw, resolveAgainst);
    if (seen.has(url)) return false;
    // Same-origin only, compared AFTER canonicalization has folded `www.` — otherwise every
    // www-hosted link (142 observed across the content pages) reads as off-site and gets dropped.
    let h: string;
    let path: string;
    try {
      const u = new URL(url);
      h = u.hostname;
      path = decodeURIComponent(u.pathname);
    } catch {
      return false;
    }
    if (h !== host) return false;
    // Reject a path with an absolute URL embedded in it. Real case, live in the external-crawl
    // baseline: `https://rbi.org.in/%20https:/opportunities.rbi.org.in/scripts/resultsnew.aspx`
    // — an href with a stray leading space before an off-host absolute URL. It resolves to a
    // *path* on rbi.org.in, so the same-origin check above happily passes it, and requesting it is
    // what produced the single HTTP 418 seen in a 178-request measured crawl. Whitespace in a path
    // is the same class of malformed input.
    if (/https?:/i.test(path) || /\s/.test(path)) return false;
    seen.add(url);
    items.push(newItem(url, raw, title, via));
    return true;
  };

  // ---- seed 1: sitemap.xml ----
  try {
    const res = await fetch(new URL('/sitemap.xml', base).toString(), { headers: { 'user-agent': UA } });
    const $ = cheerio.load(await res.text(), { xmlMode: true });
    $('loc').each((_, el) => {
      const raw = $(el).text().trim();
      if (raw) add(raw, base, '', 'sitemap');
    });
  } catch {
    // A missing/unreachable sitemap is survivable now — link discovery below still runs.
  }

  // ---- seed 2: the external-crawl baseline, merged as static seeds ----
  // `discovery/external-crawl-prod-content-urls.json` is an independent third-party crawler's
  // content-page list (SiteOne Crawler), already canonicalized and classified. It reached pages
  // 2+ hops deep that link-following from the hubs below does not — measured: 102 of its 226 URLs
  // were absent from a full depth-1 inventory. Merging it costs one file read and closes that gap
  // by construction. It is a point-in-time artifact, not a live source: absence is survivable, and
  // every URL still goes through the same canonicalize + same-origin + malformed guards as any
  // scraped link (the file is known to contain one malformed entry).
  if (opts.baselineFile !== null) {
    const file = opts.baselineFile ?? 'discovery/external-crawl-prod-content-urls.json';
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (Array.isArray(raw)) {
        let merged = 0;
        for (const u of raw) if (typeof u === 'string' && add(u, base, '', 'seed')) merged++;
        process.stderr.write(`[prod] baseline: merged ${merged} of ${raw.length} url(s) from ${file}\n`);
      }
    } catch {
      // no baseline on disk — discovery proceeds on sitemap + hubs alone
    }
  }

  // ---- seed 3: one hop off the homepage, the site's own HTML site map, and section indexes ----
  // SiteMap.aspx classifies `excluded` (it's chrome, not content) but is still worth READING for
  // its 241 anchors: expanding a page and capturing a page are different decisions.
  //
  // The three section indexes below were each verified live to enumerate a whole content family in
  // ONE fetch, replacing what would otherwise be speculative multi-hop link-following:
  //   chronology.aspx              -> all 9 `chro_*.aspx` history articles
  //   msm_mintstreetmemos_all.aspx -> all 20 Mint Street Memo articles, but ONLY with no query
  //                                   string; the `?months=&year=` form is a filtered subset and
  //                                   is what made this URL look like a paginated archive view.
  //   functional.aspx              -> sibling of chronology (history organized by theme)
  const hubs = [
    new URL('/', base).toString(),
    new URL('/Scripts/SiteMap.aspx', base).toString(),
    new URL('/scripts/chronology.aspx', base).toString(),
    new URL('/Scripts/msm_mintstreetmemos_all.aspx', base).toString(),
    new URL('/scripts/functional.aspx', base).toString(),
  ];
  for (const hub of hubs) {
    const { links, finalUrl, ok } = await getLinks(hub);
    if (!ok) continue;
    for (const l of links) add(l.href, finalUrl, l.text, 'nav');
  }

  return items;
}
