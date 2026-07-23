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
  /bs_femanotifications|bs_viewcurrency(notification|pressrelease)/i,
  // bank registries (moved from static per discovery correction)
  /aboutusdisplay\.aspx\?pg=(nationalised|foreign|indian|sbiandassociates|regionalruralbanks|statecooperativebanks|primarydealer)\.htm/i,
];
const PROD_EXCLUDED = [/rss\.aspx/i, /sitemap\.aspx/i, /searchresults\.aspx/i, /\.(pdf|xls|xlsx|doc|docx|zip|jpg|png|gif)(\?|$)/i];

// ---- STAGING (stg-rbi.webc.in, clean paths) ----
const STG_ARCHIVE = [
  /^\/notifications(\/|$)/i,
  /\/press-releases(\/|$)/i,
  /\/speech-and-media\//i,
  /^\/publications\//i,
  /\/(data-releases|rbi-bulletin|drg-studies-series|klems-database|public-debt-statistics|state-statistics-and-finance|money-market-operations|financial-indicators)(\/|$)/i,
  /rti-disclosure-log/i,
  /^\/(banks-in-india|nbfcs|whats-new|upcoming-events)(\/|$)/i,
  /\/notifications$/i,
  /\/(sdds|nsdp)(\/|$)/i,
];
const STG_EXCLUDED = [/^\/search/i, /^\/toc$/i, /\.(pdf|xls|xlsx|doc|docx|zip)(\?|$)/i];

export function classifyUrl(site: Site, url: string): PageClass {
  const u = new URL(url);
  if (site === 'prod') {
    const s = u.pathname + u.search;
    if (PROD_EXCLUDED.some((r) => r.test(s))) return 'excluded';
    if (PROD_ARCHIVE.some((r) => r.test(s))) return 'archive-section';
    if (/\/scripts\/.+\.aspx/i.test(u.pathname)) return 'content';
    return 'excluded';
  } else {
    const p = u.pathname;
    if (STG_EXCLUDED.some((r) => r.test(p))) return 'excluded';
    if (STG_ARCHIVE.some((r) => r.test(p))) return 'archive-section';
    return 'content';
  }
}

/** Canonicalize a URL for dedup: lowercase host + IIS-case-insensitive script path,
 *  drop tracking params, keep identity params (pg/head/id/prid/did), sort them. */
export function canonicalizeUrl(site: Site, raw: string, base: string): string {
  let u: URL;
  try {
    u = new URL(raw, base);
  } catch {
    return raw;
  }
  u.hash = '';
  u.hostname = u.hostname.toLowerCase();
  if (site === 'prod') u.pathname = u.pathname.toLowerCase(); // IIS is case-insensitive
  const drop = new Set(['utm_source', 'utm_medium', 'utm_campaign', 'fbclid', 'gclid']);
  const params = [...u.searchParams.entries()].filter(([k]) => !drop.has(k.toLowerCase()));
  params.sort(([a], [b]) => a.localeCompare(b));
  u.search = new URLSearchParams(params).toString();
  return u.toString();
}
