/**
 * Prod acquisition: plain HTTP + cheerio (public, fast, no VPN).
 * Resolves prod's jQuery client-side includes — `$('#includeN').load('../Content/X.html')` —
 * by fetching the fragment and splicing it into the DOM, otherwise that content is invisible
 * to a static fetch.
 */
import * as cheerio from 'cheerio';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 ScrubbleQA/1.0';

export interface FetchResult {
  url: string;
  finalUrl: string;
  status: number;
  html: string;
  warnings: string[];
  ok: boolean;
}

async function get(url: string, timeoutMs = 25000): Promise<{ status: number; finalUrl: string; text: string }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: ac.signal,
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml' },
    });
    const text = await res.text();
    return { status: res.status, finalUrl: res.url || url, text };
  } finally {
    clearTimeout(timer);
  }
}

const INCLUDE_RE = /\$\(\s*['"]#([\w-]+)['"]\s*\)\s*\.load\(\s*['"]([^'"?]+)(?:\?[^'"]*)?['"]/g;

/**
 * Prod serves its ASP.NET error page with HTTP **200** after a redirect, so status alone can't
 * detect a dead URL — 13 of 102 sitemap content URLs land here (the `ic_banknotes_*`/`ic_coins*`
 * family, `bs_rbiscorepurpose`, `timlines`, `draftnotificationsguildelines20`). Left undetected the
 * crawler stores the error page's nav/footer chrome as if it were that URL's content, which then
 * diffs against staging as ~20 phantom "missing" findings per dead page.
 */
const isSoft404 = (finalUrl: string): boolean => /error\.aspx|aspxerrorpath/i.test(finalUrl);

export async function fetchProdPage(url: string): Promise<FetchResult> {
  const warnings: string[] = [];
  let status = 0;
  let finalUrl = url;
  try {
    const r = await get(url);
    status = r.status;
    finalUrl = r.finalUrl;
    let html = r.text;

    if (status >= 400) return { url, finalUrl, status, html, warnings, ok: false };
    if (isSoft404(finalUrl)) {
      warnings.push(`soft-404:${finalUrl}`);
      return { url, finalUrl, status, html: '', warnings, ok: false };
    }
    if (new URL(finalUrl).pathname.toLowerCase().includes('/mobile')) warnings.push('redirected-to-mobile');

    // resolve jQuery `.load()` client-side includes
    const includes = [...html.matchAll(INCLUDE_RE)];
    if (includes.length) {
      const $ = cheerio.load(html);
      for (const m of includes) {
        const id = m[1]!;
        const path = m[2]!;
        if (!$(`#${id}`).length) continue;
        try {
          const fragUrl = new URL(path, finalUrl).toString();
          const frag = await get(fragUrl, 20000);
          if (frag.status < 400 && frag.text.trim()) {
            $(`#${id}`).html(frag.text);
            warnings.push(`include:${path}`);
          }
        } catch {
          warnings.push(`include-failed:${path}`);
        }
      }
      html = $.html();
    }
    return { url, finalUrl, status, html, warnings, ok: true };
  } catch (e) {
    warnings.push(`fetch-error:${(e as Error).message}`);
    return { url, finalUrl, status, html: '', warnings, ok: false };
  }
}
