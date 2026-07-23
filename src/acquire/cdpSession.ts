/**
 * Attaches to the user's already-running, VPN-extension'd Chrome over CDP.
 * We MUST reuse the existing default context (that's where the VPN extension
 * routes traffic) — a fresh context would egress off-VPN. Basic Auth is injected
 * as an origin-scoped header because httpCredentials is only a newContext() option.
 *
 * Runbook (user, once per staging session):
 *   1. Quit Chrome completely.
 *   2. Relaunch the VPN-extension profile with remote debugging:
 *      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --remote-debugging-port=9222
 *   3. Turn the VPN extension ON and confirm connected.
 *   4. Keep Chrome open + foreground; keep the machine awake (caffeinate -dimsu).
 */
import { chromium, type Browser, type BrowserContext } from 'playwright-core';

export interface CdpSession {
  browser: Browser;
  context: BrowserContext;
  disconnect: () => Promise<void>;
}

export async function connectCdp(opts: {
  endpoint: string; // e.g. http://127.0.0.1:9222
  stagingOrigin: string; // e.g. https://stg-rbi.webc.in
  basicUser?: string;
  basicPass?: string;
}): Promise<CdpSession> {
  const browser = await chromium.connectOverCDP(opts.endpoint, { timeout: 20000 });
  const contexts = browser.contexts();
  const context = contexts[0];
  if (!context) throw new Error('No browser context found over CDP — is Chrome running with --remote-debugging-port and a real profile?');

  if (opts.basicUser && opts.basicPass) {
    const auth = 'Basic ' + Buffer.from(`${opts.basicUser}:${opts.basicPass}`).toString('base64');
    await context.route('**/*', (route) => {
      const req = route.request();
      if (req.url().startsWith(opts.stagingOrigin)) {
        route.continue({ headers: { ...req.headers(), authorization: auth } }).catch(() => route.continue());
      } else {
        route.continue();
      }
    });
  }
  return { browser, context, disconnect: () => browser.close() };
}

/** VPN/reachability heartbeat: confirm we actually get staging HTML, not a captive/off-VPN page. */
export async function stagingReachable(context: BrowserContext, url: string): Promise<{ ok: boolean; detail: string }> {
  const page = await context.newPage();
  try {
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const status = res?.status() ?? 0;
    const title = await page.title().catch(() => '');
    const ok = status >= 200 && status < 400;
    return { ok, detail: `status=${status} title=${JSON.stringify(title).slice(0, 60)}` };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  } finally {
    await page.close().catch(() => {});
  }
}
