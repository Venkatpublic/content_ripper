/**
 * Staging discovery: parse the rendered /toc site map (SPA) via the CDP page ->
 * classified, deduped inventory, then follow links found on each discovered CONTENT
 * page one hop deeper (hub -> detail). /toc lists the great majority of top-level
 * routes, but several real content pages sit BELOW a hub /toc only links to once —
 * confirmed live: /rbi-museum's own "ON THIS PAGE" nav names sub-pages (coinage eras,
 * British India issues, individual princely-state histories) that /toc never mentions,
 * and /monetary-policy/statements + /monetary-policy/speeches are hub pages whose
 * individual dated transcript/statement pages are reachable only from links ON those
 * hub pages. Without this hop, a large slice of prod's historical/archival content
 * reads as "missing" simply because staging's real equivalent was never crawled —
 * not because it doesn't exist. `maxHops` is deliberately small (default 1): each hop
 * revisits every content page found so far, so cost grows fast, and a single hop
 * already covers the hub->detail pattern this was built for.
 */
import type { BrowserContext } from 'playwright-core';
import type { PageInventoryItem } from '../corpus/schema.js';
import { canonicalizeUrl, classifyUrl } from './classifyUrl.js';

function stagingPageId(canonicalUrl: string): string {
  const slug = new URL(canonicalUrl).pathname
    .replace(/^\/|\/$/g, '')
    .replace(/[^a-z0-9]+/gi, '-')
    .toLowerCase()
    .slice(0, 80) || 'home';
  return `staging-${slug}`;
}

export interface StagingDiscoveryOpts {
  /** How many extra hops past /toc to follow links on discovered content pages. Default 1. */
  maxHops?: number;
}

export async function discoverStaging(
  context: BrowserContext,
  base: string,
  opts: StagingDiscoveryOpts = {},
): Promise<PageInventoryItem[]> {
  const maxHops = opts.maxHops ?? 1;
  const page = await context.newPage();
  const items: PageInventoryItem[] = [];
  const seen = new Set<string>();

  const linksOn = async (url: string): Promise<Array<{ href: string; text: string }>> => {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 40000 });
    await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(2500); // let the SPA render the list
    return page.$$eval('a[href]', (as) =>
      as
        .map((a) => ({ href: a.getAttribute('href') || '', text: (a.textContent || '').replace(/\s+/g, ' ').trim() }))
        .filter((l) => l.href.startsWith('/') && !l.href.startsWith('//')),
    );
  };

  const addItem = (l: { href: string; text: string }, discoveredVia: PageInventoryItem['discoveredVia']): PageInventoryItem | null => {
    const url = canonicalizeUrl('staging', l.href, base);
    if (seen.has(url)) return null;
    seen.add(url);
    const item: PageInventoryItem = {
      pageId: stagingPageId(url),
      site: 'staging',
      url,
      rawUrl: l.href,
      title: l.text,
      klass: classifyUrl('staging', url),
      discoveredVia,
      sectionPath: [],
      status: 'skipped',
      blockCount: 0,
      warnings: [],
    };
    items.push(item);
    return item;
  };

  try {
    const tocLinks = await linksOn(new URL('/toc', base).toString());
    let frontier: PageInventoryItem[] = [];
    for (const l of tocLinks) {
      const it = addItem(l, 'toc');
      if (it) frontier.push(it);
    }

    for (let hop = 0; hop < maxHops && frontier.length; hop++) {
      const nextFrontier: PageInventoryItem[] = [];
      for (const hub of frontier) {
        if (hub.klass !== 'content') continue; // don't crawl into archive/excluded sections
        const links = await linksOn(hub.url).catch(() => []);
        for (const l of links) {
          const it = addItem(l, 'hub-link');
          if (it) nextFrontier.push(it);
        }
      }
      frontier = nextFrontier;
    }
  } finally {
    await page.close().catch(() => {});
  }
  return items;
}
