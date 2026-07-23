/**
 * Staging discovery: parse the rendered /toc site map (SPA) via the CDP page ->
 * classified, deduped inventory. Hub→detail link-following is a v1 enhancement;
 * /toc already lists the great majority of content routes.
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

export async function discoverStaging(context: BrowserContext, base: string): Promise<PageInventoryItem[]> {
  const page = await context.newPage();
  const items: PageInventoryItem[] = [];
  try {
    await page.goto(new URL('/toc', base).toString(), { waitUntil: 'domcontentloaded', timeout: 40000 });
    await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(2500); // let the SPA render the list
    const links = await page.$$eval('a[href]', (as) =>
      as
        .map((a) => ({ href: a.getAttribute('href') || '', text: (a.textContent || '').replace(/\s+/g, ' ').trim() }))
        .filter((l) => l.href.startsWith('/') && !l.href.startsWith('//')),
    );
    const seen = new Set<string>();
    for (const l of links) {
      const url = canonicalizeUrl('staging', l.href, base);
      if (seen.has(url)) continue;
      seen.add(url);
      items.push({
        pageId: stagingPageId(url),
        site: 'staging',
        url,
        rawUrl: l.href,
        title: l.text,
        klass: classifyUrl('staging', url),
        discoveredVia: 'toc',
        sectionPath: [],
        status: 'skipped',
        blockCount: 0,
        warnings: [],
      });
    }
  } finally {
    await page.close().catch(() => {});
  }
  return items;
}
