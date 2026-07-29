/**
 * Staging crawl driver over the CDP-attached Chrome. Per page: navigate, wait for
 * hydration, reveal-all (details/accordions/tabs + autoscroll), walk the DOM to
 * IR, dedupe across tab passes, build blocks. Serial (one browser, one VPN pipe).
 */
import type { BrowserContext, Page } from 'playwright-core';
import { browserWalk, rawNodesToIR, type RawNode, type WalkOpts } from '../extract/domWalker.js';
import { buildBlocks } from '../extract/walker.js';
import type { ContentBlock } from '../corpus/schema.js';

const STAGING_WALK: WalkOpts = {
  contentRoots: ['main', '[role="main"]', 'article', '#root main', 'body'],
  dropSelectors: [
    'nav', 'header', 'footer', 'aside',
    '[role="navigation"]', '[role="banner"]', '[role="contentinfo"]',
    '.breadcrumb', '[aria-label="Breadcrumb"]',
    '[class*="cookie"]', '[class*="consent"]',
    '[class*="skip"]', '[class*="social"]', '[class*="follow"]',
  ],
};

async function autoScroll(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      let last = -1;
      let stable = 0;
      const timer = setInterval(() => {
        const h = document.body.scrollHeight;
        window.scrollBy(0, window.innerHeight);
        if (h === last && ++stable > 2) {
          clearInterval(timer);
          window.scrollTo(0, 0);
          resolve();
        }
        last = h;
      }, 250);
      setTimeout(() => {
        clearInterval(timer);
        window.scrollTo(0, 0);
        resolve();
      }, 12000);
    });
  });
}

/** Poll until the (normalized) main text stops changing — SPA "settled", network-independent.
 *  Exported so discovery reuses the same settle logic as capture instead of a fixed sleep. */
export async function waitStable(page: Page, quietMs = 600, timeout = 15000): Promise<void> {
  const start = Date.now();
  let prev = '';
  let stableSince = Date.now();
  while (Date.now() - start < timeout) {
    const len = await page.evaluate(() => (document.querySelector('main')?.textContent || document.body.textContent || '').replace(/\s+/g, ' ').length).catch(() => 0);
    const cur = String(len);
    if (cur === prev) {
      if (Date.now() - stableSince >= quietMs) return;
    } else {
      prev = cur;
      stableSince = Date.now();
    }
    await page.waitForTimeout(150);
  }
}

async function revealAll(page: Page): Promise<void> {
  // open <details>
  await page.evaluate(() => document.querySelectorAll('details:not([open])').forEach((d) => ((d as HTMLDetailsElement).open = true))).catch(() => {});
  // click accordion toggles (not tabs), guarded, bounded
  try {
    const toggles = page.locator('[aria-expanded="false"]:not([role="tab"])');
    const n = Math.min(await toggles.count(), 40);
    for (let i = 0; i < n; i++) {
      const t = toggles.nth(i);
      if (await t.isVisible().catch(() => false)) await t.click({ timeout: 1500, trial: false }).catch(() => {});
    }
  } catch {
    /* ignore */
  }
  // "load more" buttons
  try {
    for (let i = 0; i < 10; i++) {
      const more = page.getByRole('button', { name: /load more|show more|view more/i }).first();
      if (!(await more.isVisible().catch(() => false))) break;
      await more.click({ timeout: 1500 }).catch(() => {});
      await page.waitForTimeout(400);
    }
  } catch {
    /* ignore */
  }
}

async function walkAll(page: Page): Promise<RawNode[]> {
  const dedupe = new Map<string, RawNode>();
  const collect = (nodes: RawNode[]) => {
    for (const n of nodes) {
      const key = n.t === 'table' ? 't:' + JSON.stringify(n.grid).slice(0, 200) : `${n.t}:${n.text}`;
      if (!dedupe.has(key)) dedupe.set(key, n);
    }
  };
  collect(await page.evaluate(browserWalk, STAGING_WALK));

  // tabs: activate each tab, re-walk, dedupe (single-select tabs hide siblings)
  try {
    const tabs = page.locator('[role="tab"]');
    const n = Math.min(await tabs.count(), 12);
    for (let i = 0; i < n; i++) {
      const tab = tabs.nth(i);
      if (!(await tab.isVisible().catch(() => false))) continue;
      await tab.click({ timeout: 1500 }).catch(() => {});
      await page.waitForTimeout(300);
      collect(await page.evaluate(browserWalk, STAGING_WALK));
    }
  } catch {
    /* ignore */
  }
  return [...dedupe.values()];
}

export interface StagingCaptureResult {
  status: 'ok' | 'empty-extraction' | 'nav-failed';
  finalUrl: string;
  httpStatus: number;
  title: string;
  blocks: ContentBlock[];
  warnings: string[];
}

export async function captureStagingPage(
  context: BrowserContext,
  url: string,
  pageId: string,
): Promise<StagingCaptureResult> {
  const warnings: string[] = [];
  const page = await context.newPage();
  // esbuild's name-preservation transform wraps nested `const fn = () => {}` declarations
  // inside browserWalk with a `__name(fn, "fn")` helper call. Playwright's page.evaluate(fn)
  // ships only that function's own source text into the page, so the helper (normally
  // defined once at the top of the compiled module) is missing in the isolated browser
  // context. Polyfill it as a no-op before anything runs there.
  await page.addInitScript(() => {
    // @ts-ignore
    if (typeof (globalThis as any).__name !== 'function') (globalThis as any).__name = (fn: any) => fn;
  });
  try {
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 40000 });
    const httpStatus = res?.status() ?? 0;
    if (httpStatus >= 400) {
      warnings.push(`http-${httpStatus}`);
      return { status: 'nav-failed', finalUrl: page.url(), httpStatus, title: '', blocks: [], warnings };
    }
    await page.waitForLoadState('load', { timeout: 15000 }).catch(() => warnings.push('load-timeout'));
    await waitStable(page).catch(() => warnings.push('never-stable'));
    await autoScroll(page).catch(() => {});
    await revealAll(page).catch(() => {});
    await waitStable(page, 400, 6000).catch(() => {});

    const raw = await walkAll(page);
    const ir = rawNodesToIR(raw);
    const blocks = buildBlocks(ir, { site: 'staging', sourceUrl: url, pageId });
    const title = await page.title().catch(() => '');
    return {
      status: blocks.length ? 'ok' : 'empty-extraction',
      finalUrl: page.url(),
      httpStatus,
      title,
      blocks,
      warnings,
    };
  } catch (e) {
    warnings.push(`error:${(e as Error).message}`);
    return { status: 'nav-failed', finalUrl: url, httpStatus: 0, title: '', blocks: [], warnings };
  } finally {
    await page.close().catch(() => {});
  }
}
