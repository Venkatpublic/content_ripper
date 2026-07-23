#!/usr/bin/env -S npx tsx
/**
 * scrubble CLI. Commands: crawl | match | report | estimate.
 * This build implements the prod crawl lane end-to-end. Other lanes are wired
 * as they come online (staging = CDP; match/report = embeddings + LLM).
 */
import { parseArgs } from 'node:util';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import pLimit from 'p-limit';
import { discoverProd, pageIdFromUrl } from './discover/prodDiscovery.js';
import { canonicalizeUrl, classifyUrl } from './discover/classifyUrl.js';
import { fetchProdPage } from './acquire/prodHttp.js';
import { prodHtmlToIR } from './extract/ir.js';
import { buildBlocks } from './extract/walker.js';
import { PROD_CHROME } from './strip/chromeConfig.js';
import {
  appendBlocks,
  initBlocksFile,
  writeInventory,
  writeManifest,
} from './corpus/writeArtifacts.js';
import { NORMALIZE_VERSION, SCHEMA_VERSION, type PageInventoryItem, type RunManifest } from './corpus/schema.js';
import type { EmbedProvider } from './embed/provider.js';

function loadEnv() {
  const p = join(process.cwd(), '.env');
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^['"]|['"]$/g, '');
  }
}

const nowStamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

/** Build an inventory from an explicit URL list (bypasses discovery). */
function buildExplicitInventory(site: 'prod' | 'staging', urls: string[], base: string): PageInventoryItem[] {
  const seen = new Set<string>();
  const items: PageInventoryItem[] = [];
  for (const raw of urls) {
    const url = canonicalizeUrl(site, raw, base);
    if (seen.has(url)) continue;
    seen.add(url);
    const pageId =
      site === 'prod'
        ? pageIdFromUrl('prod', url)
        : 'staging-' + (new URL(url).pathname.replace(/^\/|\/$/g, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'home').slice(0, 90);
    items.push({
      pageId,
      site,
      url,
      rawUrl: raw,
      title: '',
      klass: classifyUrl(site, url),
      discoveredVia: 'seed',
      sectionPath: [],
      status: 'skipped',
      blockCount: 0,
      warnings: [],
    });
  }
  return items;
}

async function crawlProd(runDir: string, limit: number, concurrency: number, onlyTag?: string, explicitUrls?: string[], includeArchive = false): Promise<PageInventoryItem[]> {
  const base = process.env.PROD_BASE || 'https://rbi.org.in';
  let inv: PageInventoryItem[];
  let targets: PageInventoryItem[];
  if (explicitUrls?.length) {
    inv = buildExplicitInventory('prod', explicitUrls, base);
    targets = includeArchive ? inv : inv.filter((i) => i.klass === 'content');
    const skipped = inv.length - targets.length;
    process.stderr.write(`[prod] using ${targets.length} explicit url(s)${skipped ? ` (${skipped} archive/excluded skipped — pass --include-archive to crawl them anyway)` : ''}\n`);
  } else {
    process.stderr.write(`[prod] discovering from ${base}/sitemap.xml …\n`);
    inv = await discoverProd(base);
    const contentPages = inv.filter((i) => i.klass === 'content');
    process.stderr.write(`[prod] ${inv.length} urls, ${contentPages.length} content pages (${inv.filter(i=>i.klass==='archive-section').length} archive, ${inv.filter(i=>i.klass==='excluded').length} excluded)\n`);
    targets = contentPages;
    if (onlyTag) targets = targets.filter((i) => i.url.toLowerCase().includes(onlyTag.toLowerCase()));
    if (limit > 0) targets = targets.slice(0, limit);
  }
  process.stderr.write(`[prod] crawling ${targets.length} pages (concurrency ${concurrency})…\n`);

  const blocksFile = initBlocksFile(runDir, 'prod');
  const lim = pLimit(concurrency);
  let done = 0;
  await Promise.all(
    targets.map((item) =>
      lim(async () => {
        const res = await fetchProdPage(item.url);
        if (!res.ok) {
          item.status = 'nav-failed';
          item.warnings.push(...res.warnings);
          return;
        }
        const { ir, title } = prodHtmlToIR(res.html, PROD_CHROME);
        const blocks = buildBlocks(ir, { site: 'prod', sourceUrl: item.url, pageId: item.pageId });
        appendBlocks(blocksFile, blocks);
        item.title = title;
        item.blockCount = blocks.length;
        item.status = blocks.length ? 'ok' : 'empty-extraction';
        item.warnings.push(...res.warnings.filter((w) => !w.startsWith('include:')));
        item.capturedAt = new Date().toISOString();
        done++;
        if (done % 10 === 0) process.stderr.write(`[prod]   ${done}/${targets.length}\n`);
      }),
    ),
  );
  writeInventory(runDir, 'prod', inv);
  const totalBlocks = inv.reduce((s, i) => s + i.blockCount, 0);
  process.stderr.write(`[prod] done: ${done} pages, ${totalBlocks} blocks -> ${blocksFile}\n`);
  return inv;
}

async function crawlStaging(runDir: string, limit: number, onlyTag?: string, explicitUrls?: string[], includeArchive = false): Promise<PageInventoryItem[]> {
  const base = process.env.STAGING_BASE || 'https://stg-rbi.webc.in';
  const endpoint = process.env.CDP_ENDPOINT || 'http://127.0.0.1:9222';
  const { connectCdp, stagingReachable } = await import('./acquire/cdpSession.js');
  const { discoverStaging } = await import('./discover/stagingDiscovery.js');
  const { captureStagingPage } = await import('./acquire/stagingCdp.js');
  const { initBlocksFile, appendBlocks } = await import('./corpus/writeArtifacts.js');

  process.stderr.write(`[staging] connecting to Chrome over CDP at ${endpoint} …\n`);
  let session;
  try {
    session = await connectCdp({
      endpoint,
      stagingOrigin: new URL(base).origin,
      basicUser: process.env.STAGING_BASIC_USER,
      basicPass: process.env.STAGING_BASIC_PASS,
    });
  } catch (e) {
    process.stderr.write(`[staging] CDP connect failed: ${(e as Error).message}\n`);
    process.stderr.write('[staging] Start Chrome with --remote-debugging-port=9222 (VPN on, kept open). See src/acquire/cdpSession.ts runbook.\n');
    return [];
  }
  const health = await stagingReachable(session.context, base);
  process.stderr.write(`[staging] reachability: ${health.ok ? 'OK' : 'FAIL'} (${health.detail})\n`);
  if (!health.ok) {
    process.stderr.write('[staging] staging not reachable — is the VPN on in that Chrome? Aborting staging lane.\n');
    await session.disconnect().catch(() => {});
    return [];
  }

  let inv: PageInventoryItem[];
  let targets: PageInventoryItem[];
  if (explicitUrls?.length) {
    inv = buildExplicitInventory('staging', explicitUrls, base);
    targets = includeArchive ? inv : inv.filter((i) => i.klass === 'content');
    const skipped = inv.length - targets.length;
    process.stderr.write(`[staging] using ${targets.length} explicit url(s)${skipped ? ` (${skipped} archive/excluded skipped — pass --include-archive to crawl them anyway)` : ''}\n`);
  } else {
    inv = await discoverStaging(session.context, base);
    const content = inv.filter((i) => i.klass === 'content');
    process.stderr.write(`[staging] /toc: ${inv.length} urls, ${content.length} content pages\n`);
    targets = content;
    if (onlyTag) targets = targets.filter((i) => i.url.toLowerCase().includes(onlyTag.toLowerCase()));
    if (limit > 0) targets = targets.slice(0, limit);
  }
  process.stderr.write(`[staging] crawling ${targets.length} pages (serial)…\n`);

  const blocksFile = initBlocksFile(runDir, 'staging');
  let done = 0;
  for (const item of targets) {
    const res = await captureStagingPage(session.context, item.url, item.pageId);
    appendBlocks(blocksFile, res.blocks);
    item.title = res.title;
    item.blockCount = res.blocks.length;
    item.status = res.status;
    item.warnings.push(...res.warnings);
    item.capturedAt = new Date().toISOString();
    done++;
    const errNote = res.status !== 'ok' && res.warnings.length ? `  (${res.warnings[0]!.slice(0, 120)})` : '';
    process.stderr.write(`[staging]   ${done}/${targets.length}  ${item.status}  ${res.blocks.length} blocks  ${item.url}${errNote}\n`);
  }
  writeInventory(runDir, 'staging', inv);
  await session.disconnect().catch(() => {});
  const total = inv.reduce((s, i) => s + i.blockCount, 0);
  process.stderr.write(`[staging] done: ${done} pages, ${total} blocks -> ${blocksFile}\n`);
  return inv;
}

async function cmdCrawl(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      lane: { type: 'string', default: 'both' },
      out: { type: 'string' },
      limit: { type: 'string', default: '0' },
      concurrency: { type: 'string', default: '6' },
      only: { type: 'string' },
      urls: { type: 'string' },
      'include-archive': { type: 'boolean', default: false },
    },
  });
  const runDir = values.out || join('output', nowStamp());
  const limit = parseInt(values.limit!, 10) || 0;
  const concurrency = parseInt(values.concurrency!, 10) || 6;
  const includeArchive = Boolean(values['include-archive']);
  const explicitUrls = values.urls
    ? readFileSync(values.urls, 'utf8').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'))
    : undefined;
  const manifest: RunManifest = {
    runId: nowStamp(),
    startedAt: new Date().toISOString(),
    prodBase: process.env.PROD_BASE || 'https://rbi.org.in',
    stagingBase: process.env.STAGING_BASE || 'https://stg-rbi.webc.in',
    tool: { version: '0.1.0', schemaVersion: SCHEMA_VERSION, normalizeVersion: NORMALIZE_VERSION },
    lanes: {},
    warnings: [],
  };

  if (values.lane === 'prod' || values.lane === 'both') {
    const t0 = Date.now();
    const inv = await crawlProd(runDir, limit, concurrency, values.only, explicitUrls, includeArchive);
    manifest.lanes.prod = {
      pages: inv.filter((i) => i.status === 'ok').length,
      blocks: inv.reduce((s, i) => s + i.blockCount, 0),
      ms: Date.now() - t0,
    };
  }
  if (values.lane === 'staging' || values.lane === 'both') {
    const t0 = Date.now();
    const inv = await crawlStaging(runDir, limit, values.only, explicitUrls, includeArchive);
    manifest.lanes.staging = {
      pages: inv.filter((i) => i.status === 'ok').length,
      blocks: inv.reduce((s, i) => s + i.blockCount, 0),
      ms: Date.now() - t0,
    };
  }
  manifest.finishedAt = new Date().toISOString();
  writeManifest(runDir, manifest);
  process.stdout.write(`\nRun written to ${runDir}\n`);
}

async function cmdMatch(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { run: { type: 'string' }, out: { type: 'string' }, provider: { type: 'string' } },
  });
  const runDir = values.run;
  if (!runDir) {
    process.stderr.write('usage: scrubble match --run <output/DIR> [--provider local|voyage]\n');
    process.exit(1);
  }
  const { readBlocks } = await import('./corpus/writeArtifacts.js');
  const { EmbeddingCache, embedTexts } = await import('./embed/provider.js');
  const { reconcile, DEFAULT_CONFIG } = await import('./match/pipeline.js');
  const { writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');

  const prod = readBlocks(runDir, 'prod');
  const staging = readBlocks(runDir, 'staging');
  if (!prod.length || !staging.length) {
    process.stderr.write(`need both corpora: prod=${prod.length} staging=${staging.length} blocks\n`);
    process.exit(1);
  }

  // Default: local (no rate limits, no billing). Voyage available via --provider voyage
  // once a payment method removes its no-billing-tier 3-items/3-RPM restriction.
  const providerName = values.provider || process.env.EMBED_PROVIDER || 'local';
  let prov: EmbedProvider;
  if (providerName === 'voyage') {
    const { VoyageProvider } = await import('./embed/provider.js');
    const key = process.env.VOYAGE_API_KEY;
    if (!key) {
      process.stderr.write('VOYAGE_API_KEY not set (.env)\n');
      process.exit(1);
    }
    prov = new VoyageProvider(key);
  } else {
    const { LocalEmbedProvider } = await import('./embed/localProvider.js');
    prov = new LocalEmbedProvider();
  }
  const cache = new EmbeddingCache('.scrubble-cache', prov.model, 'document');
  const embed = async (texts: string[]) => (await embedTexts(texts, prov, cache)).byHash;

  process.stderr.write(`[match] prod=${prod.length} staging=${staging.length} blocks; embedding + reconciling…\n`);
  const t0 = Date.now();
  const result = await reconcile(prod, staging, embed, DEFAULT_CONFIG);
  const outFile = join(values.out || runDir, 'results.json');
  writeFileSync(outFile, JSON.stringify(result, null, 2));

  const c = result.counts;
  process.stderr.write(
    `[match] done in ${Date.now() - t0}ms  same=${c.same} moved=${c.moved} changed=${c.changed} dropped=${c.dropped} added=${c.added}\n`,
  );
  // print the high-severity findings (the ones a human must look at)
  const high = result.findings.filter((f) => f.severity === 'high');
  process.stdout.write(`\n${high.length} HIGH-severity findings (content changed/dropped):\n`);
  for (const f of high.slice(0, 40)) {
    const where = (f.prod?.section || f.staging?.section || []).join(' > ');
    process.stdout.write(`\n• [${f.relation}] ${where}\n  ${f.note}\n`);
    if (f.droppedSentences?.length) for (const s of f.droppedSentences) process.stdout.write(`    DROPPED: ${s}\n`);
    else if (f.prod && f.staging) {
      process.stdout.write(`    prod:    ${f.prod.text.slice(0, 140)}\n    staging: ${f.staging.text.slice(0, 140)}\n`);
    } else if (f.prod) process.stdout.write(`    prod:    ${f.prod.text.slice(0, 140)}\n`);
    if (f.prod) process.stdout.write(`    prod url:    ${f.prod.url}\n`);
    if (f.staging) process.stdout.write(`    staging url: ${f.staging.url}${f.relation === 'dropped' ? ' (nearest candidate, unconfirmed)' : ''}\n`);
  }
  process.stdout.write(`\nFull results -> ${outFile}\n`);
}

async function cmdReport(args: string[]) {
  const { values } = parseArgs({ args, options: { run: { type: 'string' } } });
  if (!values.run) {
    process.stderr.write('usage: scrubble report --run <output/DIR>\n');
    process.exit(1);
  }
  const { readFileSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { renderReport } = await import('./report/html.js');
  const result = JSON.parse(readFileSync(join(values.run, 'results.json'), 'utf8'));
  const html = renderReport(result, {
    prodBase: process.env.PROD_BASE || 'https://rbi.org.in',
    stagingBase: process.env.STAGING_BASE || 'https://stg-rbi.webc.in',
    generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  });
  const out = join(values.run, 'report.html');
  writeFileSync(out, html);
  process.stdout.write(`report -> ${out}  (${result.counts.dropped} dropped, ${result.counts.changed} changed, ${result.counts.added} added)\n`);
}

async function main() {
  loadEnv();
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case 'crawl':
      await cmdCrawl(rest);
      break;
    case 'match':
      await cmdMatch(rest);
      break;
    case 'report':
      await cmdReport(rest);
      break;
    case 'estimate':
      process.stderr.write(`'${cmd}' not yet implemented in this build.\n`);
      process.exit(2);
      break;
    default:
      process.stderr.write('usage: scrubble crawl [--lane prod|staging|both] [--out DIR] [--limit N] [--only SUBSTR] [--concurrency N]\n');
      process.exit(1);
  }
}

main().catch((e) => {
  process.stderr.write(`fatal: ${(e as Error).stack || e}\n`);
  process.exit(1);
});
