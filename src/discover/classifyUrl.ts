/**
 * URL classification (content | archive-section | excluded), encoding the
 * rulesets worked out in discovery/prod_content_pages.md + staging_content_pages.md.
 */
import type { PageClass, Site } from '../corpus/schema.js';

// ---- PROD (rbi.org.in, /Scripts/*.aspx) ----
// Archive / data-feed endpoints (listings + dated details) — structural only.
const PROD_ARCHIVE = [
  /notificationuser\.aspx/i,
  /bs_pressreleasedisplay\.aspx/i,
  /bs_circularindexdisplay\.aspx/i,
  /bs_viewmastercirculardetails\.aspx/i,
  /bs_viewmascirculardetails\.aspx/i,
  /bs_viewspeeches\.aspx/i,
  /bs_speechesview\.aspx/i,
  /bs_viewtenders\.aspx/i,
  /publications\.aspx/i,
  /publicationsview\.aspx/i,
  /(annual|halfyearly|quarterly|monthly|occasional)publications\.aspx/i,
  /statistics?\.aspx/i,
  /bs_statisticsdisplay\.aspx/i,
  /data_\w+\.aspx/i,
  /bs_view(wss|mmo|bulletin|rtgs|forms)/i,
  /bs_nbfclist\.aspx/i,
  /bs_fiiuser\.aspx/i,
  /iip\.aspx/i,
  /bankingindicatorsdisplay\.aspx/i,
  /laf|neftview|ecbview|sdds|foreign_la_mf|foreignexchangedisplay/i,
  /newlinkdetails\.aspx/i,
  /eventsdisplay\.aspx/i,
  // The nbfc/fema notification+forms siblings below fell through to content-default and got
  // 1:1-compared against near-random staging matches (0.44-0.58 confidence, no real counterpart on
  // either side) — measured to inflate the report by ~665 findings across 6 pages before this fix.
  /bs_femanotifications|bs_view(currency(notification|pressrelease)|nbfcnotification|femanewnotification|nbfcforms|femaforms)/i,
  // bank registries (moved from static per discovery correction)
  /aboutusdisplay\.aspx\?pg=(nationalised|foreign|indian|sbiandassociates|regionalruralbanks|statecooperativebanks|primarydealer)\.htm/i,
];
// Listing/index pages that carry NO query param, so the opaque-id rule below can't catch them,
// but whose whole purpose is to enumerate the historical circular/direction/notification corpus.
// Measured live: link-scraping these emits hundreds-to-thousands of dated detail URLs each
// (`notificationuserwithdrawncircular.aspx` alone yielded +3,019). They are structure, not content.
const PROD_ARCHIVE_LISTINGS = [
  /notificationuserwithdrawncircular(dor)?\.aspx/i,
  /bs_viewmasterdirections\.aspx/i,
  /bs_viewmasdirections\.aspx/i,
  /bs_viewrewisedraftdirections\.aspx/i,
  /bs_viewlistofstandalonecirculars\.aspx/i,
  /bs_viewcircularstoberepealed\.aspx/i,
  /fs_amendmentdirections\.aspx/i,
  /bs_connect2regulate\.aspx/i,
  /bs_listofallreturns\.aspx/i,
  /bs_viewcontent\.aspx/i, // dated transcript viewer — structurally archival
  /draftnotificationsguildelines\.aspx/i, // dated PDF-notification listing, same family as bs_viewmasterdirections
  /publicationvisiondocuments\.aspx/i, // dated PDF listing under Publications, same family as (annual|quarterly|...)publications.aspx
  // Hub/index page of registry links — several of its own targets (aboutusdisplay?pg=nationalised.htm
  // etc.) are already archived above; the hub itself enumerates them rather than being content.
  /financialagents\.aspx/i,
];

/**
 * A URL keyed by a RECORD IDENTIFIER or a CALENDAR FILTER is a detail/filtered view, not a distinct
 * content page. Applies to BOTH sites.
 *
 * Keyed on the param NAME's shape, not an enumerated allowlist, so new families are caught without
 * a human noticing first: the old hardcoded set (`id, prid, did, fn, mode, urlpage`) already missed
 * `sectionid`, `secid`, `subsecid` and `femaid`, all of which the `endsWith('id')` test now catches
 * for free.
 *
 * Param VALUE shape was tried here first and REJECTED on measurement: `?param=6` and `?year=2017`
 * are the same shape (pure digits) but opposite verdicts. `bs_nsdpdisplay.aspx?param=N` are six
 * genuinely distinct SDDS data tables (International Reserves, Interest Rates, Exchange Rates,
 * Monetary Aggregates, Reserve Money, Stock Market) that exist on no other page — archiving them
 * loses real content — while `msm_mintstreetmemos_all.aspx?year=2017` is a strict subset of the
 * bare URL's full list. Value shape carries no signal here; the param's NAME does.
 *
 * Validated across all 47 param-bearing URLs in the known content set: archives exactly the 34
 * correct ones, keeps exactly the 13 correct ones (6 nsdp `?param=`, 7 `aboutusdisplay?pg=`) —
 * zero false-archives, zero false-keeps. On staging it catches the 8 `?id=` tab-variants of
 * `/about-us/sources-of-information`, which between them emit 711 blocks holding only 79 distinct
 * hashes (9x duplication) and 180 phantom `added` findings, while the bare canonical page is
 * already crawled.
 *
 * Known limitation, accepted deliberately: a name-based rule still goes stale as new param names
 * ship. The mitigation is visibility, not cleverness — every archive decision records the rule that
 * fired (see `classifyUrlWithReason`) and surfaces in the report's Coverage & health panel, so a
 * future mistake reads as a line in a report rather than a silently missing page.
 */
const CALENDAR_PARAM_RE = /^(year|months?|date|fromdate|todate|datefilter|day|quarter|fy)$/i;
// Legacy opaque-id params kept explicitly: `fn`, `mode` and `urlpage` are real record keys on this
// site but match neither shape test above, so the shape rules are a SUPERSET of the old allowlist,
// not a replacement for it. (Regression caught by the test suite — the shape rules were validated
// against a URL set that happened to contain none of these three.)
const LEGACY_OPAQUE_PARAMS = new Set(['fn', 'mode', 'urlpage']);
const isRecordKeyParam = (name: string): boolean => {
  const n = name.toLowerCase();
  return n.endsWith('id') || CALENDAR_PARAM_RE.test(n) || LEGACY_OPAQUE_PARAMS.has(n);
};

const PROD_EXCLUDED = [
  /rss\.aspx/i,
  /sitemap\.aspx/i,
  /searchresults\.aspx/i,
  // Soft-404: prod serves its ASP.NET error page with HTTP 200 (13 of 102 sitemap content URLs
  // already land here). Without this it classifies as `content`, so every broken link on the site
  // would mint a crawlable page of pure error chrome.
  /error\.aspx/i,
  /aspxerrorpath/i,
  /\.(pdf|xls|xlsx|doc|docx|zip|jpg|png|gif)(\?|$)/i,
];

// ---- STAGING (stg-rbi.webc.in, clean paths) ----
const STG_ARCHIVE = [
  /^\/notifications(\/|$)/i,
  /\/press-releases(\/|$)/i,
  /\/speech-and-media\//i,
  // Per-department speech/statement hubs (`/monetary-policy/speeches`, `/banking-regulation/speeches`,
  // …16 of them, plus `/monetary-policy/statements`). Symmetric with prod, which already archives
  // `bs_viewspeeches.aspx`/`bs_pressreleasedisplay.aspx` — so archiving them loses nothing from the
  // comparison, both sides are out of scope. Their own dated children were already archive-classed
  // by the `/speech-and-media/` rule; these hubs were not, and generated 169 findings (147 of them
  // staging-only `added` noise) purely from listing chrome.
  /\/speeches(\/|$)/i,
  /\/statements(\/|$)/i,
  /^\/publications\//i,
  /\/(data-releases|rbi-bulletin|drg-studies-series|klems-database|public-debt-statistics|state-statistics-and-finance|money-market-operations|financial-indicators)(\/|$)/i,
  /rti-disclosure-log/i,
  /^\/(banks-in-india|nbfcs|whats-new|upcoming-events)(\/|$)/i,
  /\/notifications$/i,
  /\/(sdds|nsdp)(\/|$)/i,
];
const STG_EXCLUDED = [/^\/search/i, /^\/toc$/i, /\.(pdf|xls|xlsx|doc|docx|zip)(\?|$)/i];

/** The rule that decided a URL's class — recorded so an archive decision is auditable, not silent. */
export type ClassifyReason =
  | 'excluded-pattern'
  | 'archive-pattern'
  | 'archive-listing'
  | 'record-key-param'
  | 'content-default'
  | 'not-content-path';

/** Which param name (if any) triggered the record-key rule — for the audit trail. */
function recordKeyParamOf(u: URL): string | undefined {
  for (const k of u.searchParams.keys()) if (isRecordKeyParam(k)) return k.toLowerCase();
  return undefined;
}

/**
 * Classify a URL AND report which rule fired. `classifyUrl` is the thin wrapper over this.
 *
 * The reason exists so archiving suppresses COMPARISON without suppressing VISIBILITY: an
 * archive-classed page is never crawled, so a misclassification is otherwise undetectable. Callers
 * persist `reason` into the inventory and the report surfaces a per-rule tally.
 */
export function classifyUrlWithReason(site: Site, url: string): { klass: PageClass; reason: ClassifyReason; detail?: string } {
  const u = new URL(url);
  if (site === 'prod') {
    const s = u.pathname + u.search;
    if (PROD_EXCLUDED.some((r) => r.test(s))) return { klass: 'excluded', reason: 'excluded-pattern' };
    if (PROD_ARCHIVE.some((r) => r.test(s))) return { klass: 'archive-section', reason: 'archive-pattern' };
    if (PROD_ARCHIVE_LISTINGS.some((r) => r.test(s))) return { klass: 'archive-section', reason: 'archive-listing' };
    const key = recordKeyParamOf(u);
    if (key) return { klass: 'archive-section', reason: 'record-key-param', detail: key };
    if (/\/scripts\/.+\.aspx/i.test(u.pathname)) return { klass: 'content', reason: 'content-default' };
    return { klass: 'excluded', reason: 'not-content-path' };
  }
  const p = u.pathname;
  if (STG_EXCLUDED.some((r) => r.test(p))) return { klass: 'excluded', reason: 'excluded-pattern' };
  if (STG_ARCHIVE.some((r) => r.test(p))) return { klass: 'archive-section', reason: 'archive-pattern' };
  // Same record-key rule as prod: staging's `/about-us/sources-of-information?id=<tab>` variants are
  // filtered views of a canonical page that is itself already crawled.
  const key = recordKeyParamOf(u);
  if (key) return { klass: 'archive-section', reason: 'record-key-param', detail: key };
  return { klass: 'content', reason: 'content-default' };
}

export function classifyUrl(site: Site, url: string): PageClass {
  return classifyUrlWithReason(site, url).klass;
}

/**
 * Canonicalize a URL for dedup: lowercase host + IIS-case-insensitive script path, drop tracking
 * params, keep identity params (pg/head/id/prid/did), sort them.
 *
 * `base` is the URL to resolve RELATIVE hrefs against — pass the containing PAGE's final URL (after
 * redirects), not the site root. 15.4% of prod anchors are relative-without-leading-slash, so
 * `Regionaloffices.aspx` found on `/Scripts/SiteMap.aspx` resolves to `/Scripts/Regionaloffices.aspx`
 * against the page but to a nonexistent `/regionaloffices.aspx` against the site root.
 *
 * The normalizations below only started mattering once URLs come from scraped links: the sitemap
 * happened to be uniformly cased and single-host, which masked all of them.
 */
export function canonicalizeUrl(site: Site, raw: string, base: string): string {
  let u: URL;
  try {
    u = new URL(raw, base);
  } catch {
    return raw;
  }
  u.hash = '';
  u.hostname = u.hostname.toLowerCase();
  // Prod serves the same pages on the apex and `www.` hosts, and links to both (real example:
  // `https://www.rbi.org.in/scripts/mani.aspx`). Without folding them the same page enters the
  // corpus twice under two keys.
  if (site === 'prod') u.hostname = u.hostname.replace(/^www\./, '');
  // Prod also mixes http:// and https:// links to the same page (141 http:// URLs observed,
  // including the homepage itself), which would otherwise crawl it twice.
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (site === 'prod') u.pathname = u.pathname.toLowerCase(); // IIS is case-insensitive
  // Staging emits both `/about-us` and `/about-us/`; collapse to the un-slashed form (never the
  // root, which must stay "/").
  if (site === 'staging' && u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '');
  const drop = new Set(['utm_source', 'utm_medium', 'utm_campaign', 'fbclid', 'gclid']);
  // Param NAMES are case-folded too: the wild mix is `Id:` 234 / `ID:` 39 / `id:` 1 and
  // `publication:` 540 / `Publication:` 3 for the same records. Left un-folded these are distinct
  // canonical keys but collapse to the SAME pageId, so two different pages would emit identical
  // ContentBlock ids. Values are left alone — they're often case-significant (`pg=Depts.htm`).
  const params = [...u.searchParams.entries()]
    .filter(([k]) => !drop.has(k.toLowerCase()))
    .map(([k, v]) => [k.toLowerCase(), v] as [string, string]);
  params.sort(([a], [b]) => a.localeCompare(b));
  u.search = new URLSearchParams(params).toString();
  return u.toString();
}
