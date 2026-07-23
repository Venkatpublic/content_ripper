/**
 * Prod discovery: sitemap.xml (incomplete — a nav/footer supplement is a TODO
 * flagged in the plan) -> classified, deduped page inventory.
 */
import * as cheerio from 'cheerio';
import type { PageInventoryItem, Site } from '../corpus/schema.js';
import { canonicalizeUrl, classifyUrl } from './classifyUrl.js';

const UA = 'Mozilla/5.0 (compatible; ScrubbleQA/1.0)';

export function pageIdFromUrl(site: Site, canonicalUrl: string): string {
  const u = new URL(canonicalUrl);
  const script = (u.pathname.split('/').pop() || 'index').replace(/\.aspx$/i, '');
  const params = [...u.searchParams.entries()].map(([k, v]) => `${k}-${v}`).join('_');
  const slug = `${script}${params ? '_' + params : ''}`
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 80);
  return `${site}-${slug}`;
}

export async function discoverProd(base: string): Promise<PageInventoryItem[]> {
  const sitemapUrl = new URL('/sitemap.xml', base).toString();
  const res = await fetch(sitemapUrl, { headers: { 'user-agent': UA } });
  const xml = await res.text();
  const $ = cheerio.load(xml, { xmlMode: true });
  const seen = new Set<string>();
  const items: PageInventoryItem[] = [];
  $('loc').each((_, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    const url = canonicalizeUrl('prod', raw, base);
    if (seen.has(url)) return;
    seen.add(url);
    const klass = classifyUrl('prod', url);
    items.push({
      pageId: pageIdFromUrl('prod', url),
      site: 'prod',
      url,
      rawUrl: raw,
      title: '',
      klass,
      discoveredVia: 'sitemap',
      sectionPath: [],
      status: 'skipped',
      blockCount: 0,
      warnings: [],
    });
  });
  return items;
}
