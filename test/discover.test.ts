/**
 * Discovery-layer tests: URL classification, canonical identity, depth-1 link expansion,
 * inventory diffing, and coverage health. None of this had coverage before.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalizeUrl, classifyUrl, classifyUrlWithReason } from '../src/discover/classifyUrl.js';
import { discoverProd, pageIdFromUrl, type ProdLinks } from '../src/discover/prodDiscovery.js';
import { diffInventories } from '../src/discover/inventoryDiff.js';
import { buildCoverageHealth } from '../src/report/coverage.js';
import type { PageInventoryItem } from '../src/corpus/schema.js';

const PB = 'https://rbi.org.in';
const SB = 'https://stg-rbi.webc.in';

// ------------------------------------------------------------------ classifyUrl

test('classifyUrl: a plain /scripts page is content, including NAMED-param pages', () => {
  assert.equal(classifyUrl('prod', `${PB}/scripts/mani.aspx`), 'content');
  // The opaque-id rule must not eat pages selected by name — this is the guard that keeps
  // aboutusdisplay's real content pages reportable.
  assert.equal(classifyUrl('prod', `${PB}/scripts/aboutusdisplay.aspx?pg=Depts.htm`), 'content');
});

test('classifyUrl: an opaque record id makes a page archive, whatever the script', () => {
  for (const u of [
    `${PB}/scripts/bs_viewcontent.aspx?Id=2991`,
    `${PB}/scripts/faqdisplay.aspx?id=99`,
    `${PB}/scripts/bs_pressreleasedisplay.aspx?prid=123`,
    `${PB}/scripts/bs_viewmasterdirections.aspx?did=24`,
    `${PB}/scripts/fs_something.aspx?fn=7`,
    `${PB}/scripts/notificationuser.aspx?mode=0`,
  ])
    assert.equal(classifyUrl('prod', u), 'archive-section', u);
});

test('classifyUrl: param-less enumeration listings are archive', () => {
  for (const u of [
    `${PB}/scripts/notificationuserwithdrawncircular.aspx`,
    `${PB}/scripts/bs_viewmasterdirections.aspx`,
    `${PB}/scripts/bs_viewrewisedraftdirections.aspx`,
    `${PB}/scripts/fs_amendmentdirections.aspx`,
    `${PB}/scripts/bs_listofallreturns.aspx`,
  ])
    assert.equal(classifyUrl('prod', u), 'archive-section', u);
});

test('classifyUrl: nbfc/fema notification+forms listings and their siblings are archive, not content', () => {
  // Same family as bs_viewcurrency(notification|pressrelease), already archived above — these
  // six fell through the old regex and got 1:1-compared against near-random staging matches
  // (measured: ~670 findings across 6 pages, all noise, before this fix).
  for (const u of [
    `${PB}/scripts/bs_viewnbfcnotification.aspx`,
    `${PB}/scripts/bs_viewfemanewnotification.aspx`,
    `${PB}/scripts/bs_viewfemaforms.aspx`,
    `${PB}/scripts/bs_viewnbfcforms.aspx`,
    `${PB}/scripts/draftnotificationsguildelines.aspx`,
    `${PB}/scripts/publicationvisiondocuments.aspx`,
    `${PB}/scripts/financialagents.aspx`,
  ])
    assert.equal(classifyUrl('prod', u), 'archive-section', u);
  // The existing bs_viewcurrency* family must still classify correctly (regex extended, not replaced).
  assert.equal(classifyUrl('prod', `${PB}/scripts/bs_viewcurrencynotification.aspx`), 'archive-section');
  assert.equal(classifyUrl('prod', `${PB}/scripts/bs_viewcurrencypressrelease.aspx`), 'archive-section');
});

test('classifyUrl: the record-key rule generalizes beyond the old hardcoded param names', () => {
  // The old rule was a 6-name allowlist and already missed these four, which are structurally
  // identical record keys. `endsWith("id")` catches them without anyone adding a rule.
  for (const u of [
    `${PB}/scripts/pr_datarelease.aspx?sectionid=359`,
    `${PB}/scripts/publicationreportdetails.aspx?secid=21`,
    `${PB}/scripts/publicationreportdetails.aspx?subsecid=0`,
    `${PB}/scripts/femaview.aspx?femaid=66`,
  ])
    assert.equal(classifyUrl('prod', u), 'archive-section', u);
  // Calendar filters are views of a list, not distinct pages.
  for (const u of [
    `${PB}/scripts/msm_mintstreetmemos_all.aspx?year=2017`,
    `${PB}/scripts/msm_mintstreetmemos_all.aspx?months=8&year=2017`,
  ])
    assert.equal(classifyUrl('prod', u), 'archive-section', u);
});

test('classifyUrl: bs_nsdpdisplay?param=N stays CONTENT — six distinct SDDS data tables', () => {
  // The rejected value-shape rule would have archived all six: `?param=6` is pure digits, exactly
  // like `?year=2017`. Verified live that each renders a different data table (International
  // Reserves, Interest Rates, Exchange Rates, Monetary Aggregates, Reserve Money, Stock Market)
  // that exists on no other page — archiving them is silent content loss, which is why this rule
  // keys on the param NAME, not the value shape.
  for (const n of [2, 4, 6, 7, 8, 16])
    assert.equal(classifyUrl('prod', `${PB}/scripts/bs_nsdpdisplay.aspx?param=${n}`), 'content', `param=${n}`);
});

test('classifyUrl: the record-key rule applies to STAGING too, sparing the canonical page', () => {
  // 8 tab-variants of one page: together 711 blocks holding only 79 distinct hashes, and 180
  // phantom `added` findings. The bare page is already crawled, so archiving the variants is free.
  assert.equal(classifyUrl('staging', `${SB}/about-us/sources-of-information`), 'content');
  for (const tab of ['annual-publications', 'weekly-publications', 'general-information'])
    assert.equal(classifyUrl('staging', `${SB}/about-us/sources-of-information?id=${tab}`), 'archive-section', tab);
});

test('classifyUrlWithReason: every archive decision names the rule that made it', () => {
  // Archived pages are never crawled, so without an audit trail a bad rule is undetectable.
  const byParam = classifyUrlWithReason('prod', `${PB}/scripts/pr_datarelease.aspx?sectionid=359`);
  assert.equal(byParam.klass, 'archive-section');
  assert.equal(byParam.reason, 'record-key-param');
  assert.equal(byParam.detail, 'sectionid', 'the offending param name is recorded');

  assert.equal(classifyUrlWithReason('prod', `${PB}/scripts/bs_viewmasterdirections.aspx`).reason, 'archive-listing');
  assert.equal(classifyUrlWithReason('prod', `${PB}/scripts/mani.aspx`).reason, 'content-default');
});

test('classifyUrl: prod soft-404 is excluded, not content', () => {
  // Prod serves this with HTTP 200, so nothing downstream would catch it otherwise.
  assert.equal(classifyUrl('prod', `${PB}/Scripts/Error.aspx?aspxerrorpath=/scripts/ic_coins.aspx`), 'excluded');
});

test('classifyUrl: staging speech/statement hubs are archive, ordinary pages are content', () => {
  assert.equal(classifyUrl('staging', `${SB}/monetary-policy/speeches`), 'archive-section');
  assert.equal(classifyUrl('staging', `${SB}/banking-regulation/speeches`), 'archive-section');
  assert.equal(classifyUrl('staging', `${SB}/monetary-policy/statements`), 'archive-section');
  assert.equal(classifyUrl('staging', `${SB}/about-us`), 'content');
});

// ------------------------------------------------------------------ canonicalizeUrl

test('canonicalizeUrl: www, protocol, param-name case and trailing slash all fold', () => {
  const apex = canonicalizeUrl('prod', `${PB}/scripts/mani.aspx`, PB);
  assert.equal(canonicalizeUrl('prod', 'https://www.rbi.org.in/Scripts/MANI.aspx', PB), apex);
  assert.equal(canonicalizeUrl('prod', 'http://rbi.org.in/scripts/mani.aspx', PB), apex);
  assert.equal(
    canonicalizeUrl('prod', `${PB}/scripts/bs_viewcontent.aspx?Id=159`, PB),
    canonicalizeUrl('prod', `${PB}/scripts/bs_viewcontent.aspx?id=159`, PB),
  );
  assert.equal(canonicalizeUrl('staging', '/about-us/', SB), canonicalizeUrl('staging', '/about-us', SB));
  // param VALUES stay case-sensitive — `pg=Depts.htm` selects a real file
  assert.ok(canonicalizeUrl('prod', `${PB}/scripts/aboutusdisplay.aspx?pg=Depts.htm`, PB).includes('Depts.htm'));
});

test('canonicalizeUrl: a relative href resolves against the PAGE, not the site root', () => {
  // 15.4% of prod anchors look like this; resolving against the base silently invents a 404.
  assert.equal(
    canonicalizeUrl('prod', 'Regionaloffices.aspx', `${PB}/Scripts/SiteMap.aspx`),
    `${PB}/scripts/regionaloffices.aspx`,
  );
});

// ------------------------------------------------------------------ pageIdFromUrl

test('pageIdFromUrl: distinct paths sharing a filename no longer collide', () => {
  // ContentBlock.id is `${site}:${pageId}:${order}`, so a pageId collision means two different
  // pages emit identical block ids.
  const a = pageIdFromUrl('prod', `${PB}/home.aspx`);
  const b = pageIdFromUrl('prod', `${PB}/commonperson/english/scripts/home.aspx`);
  assert.notEqual(a, b);
  const roots = ['/', '/rekyc/', '/financialeducation/'].map((p) => pageIdFromUrl('prod', PB + p));
  assert.equal(new Set(roots).size, roots.length, 'root-ish directory paths must stay distinct');
});

// ------------------------------------------------------------------ discoverProd (depth-1)

/** Fake link graph, so traversal is testable without network. */
function fakeLinks(graph: Record<string, string[]>): (url: string) => Promise<ProdLinks> {
  return async (url: string) => ({
    links: (graph[url] ?? []).map((href) => ({ href, text: '' })),
    finalUrl: url,
    ok: url in graph,
  });
}

test('discoverProd: expands one hop off the hubs and stops there', async () => {
  const items = await discoverProd(PB, {
    baselineFile: null, // hermetic: do not read the real baseline file from disk
    getLinks: fakeLinks({
      [`${PB}/`]: ['/scripts/found-at-hop1.aspx'],
      // deliberately reachable only from a hop-1 page — must NOT be discovered
      [`${PB}/scripts/found-at-hop1.aspx`]: ['/scripts/hop2-should-not-appear.aspx'],
      [`${PB}/Scripts/SiteMap.aspx`]: [],
    }),
  });
  const urls = items.map((i) => i.url);
  assert.ok(urls.some((u) => u.includes('found-at-hop1')), 'hop-1 link must be discovered');
  assert.equal(urls.some((u) => u.includes('hop2-should-not-appear')), false, 'must not recurse past one hop');
});

test('discoverProd: drops off-origin links but keeps www-hosted ones', async () => {
  const items = await discoverProd(PB, {
    baselineFile: null, // hermetic: do not read the real baseline file from disk
    getLinks: fakeLinks({
      [`${PB}/`]: [
        'https://www.rbi.org.in/scripts/wwwpage.aspx',
        'https://rbidocs.rbi.org.in/scripts/doc.aspx',
        'https://example.com/scripts/other.aspx',
      ],
      [`${PB}/Scripts/SiteMap.aspx`]: [],
    }),
  });
  const urls = items.map((i) => i.url);
  assert.ok(urls.some((u) => u === `${PB}/scripts/wwwpage.aspx`), 'www host folds to apex and is kept');
  assert.equal(urls.some((u) => u.includes('rbidocs')), false, 'document CDN stays out');
  assert.equal(urls.some((u) => u.includes('example.com')), false, 'external host stays out');
});

test('discoverProd: rejects a path with an absolute URL or whitespace embedded in it', async () => {
  // Real entry in the external-crawl baseline: a stray space before an off-host absolute URL makes
  // it resolve to a *path* on rbi.org.in, so the same-origin check passes it — and requesting it is
  // what produced the single HTTP 418 in a 178-request measured crawl.
  const items = await discoverProd(PB, {
    baselineFile: null,
    getLinks: fakeLinks({
      [`${PB}/`]: [
        'https://rbi.org.in/%20https:/opportunities.rbi.org.in/scripts/resultsnew.aspx',
        '/scripts/legit.aspx',
      ],
      [`${PB}/Scripts/SiteMap.aspx`]: [],
    }),
  });
  const urls = items.map((i) => i.url);
  assert.equal(urls.some((u) => u.includes('opportunities')), false, 'embedded absolute URL must be rejected');
  assert.ok(urls.some((u) => u.endsWith('/scripts/legit.aspx')), 'ordinary links are unaffected');
});

test('discoverProd: link-discovered pages are tagged nav and deduped against each other', async () => {
  const items = await discoverProd(PB, {
    baselineFile: null, // hermetic: do not read the real baseline file from disk
    getLinks: fakeLinks({
      [`${PB}/`]: ['/scripts/shared.aspx'],
      [`${PB}/Scripts/SiteMap.aspx`]: ['/scripts/shared.aspx'], // same page from both hubs
    }),
  });
  const shared = items.filter((i) => i.url.endsWith('/scripts/shared.aspx'));
  assert.equal(shared.length, 1, 'discovered once, not per hub');
  assert.equal(shared[0]!.discoveredVia, 'nav');
});

// ------------------------------------------------------------------ inventory diff

const invItem = (url: string, klass: PageInventoryItem['klass'] = 'content'): PageInventoryItem => ({
  pageId: pageIdFromUrl('prod', url),
  site: 'prod',
  url,
  rawUrl: url,
  title: '',
  klass,
  discoveredVia: 'nav',
  sectionPath: [],
  status: 'ok',
  blockCount: 5,
  warnings: [],
});

test('diffInventories: reports pages added and removed since a previous run', () => {
  const prev = [invItem(`${PB}/scripts/a.aspx`), invItem(`${PB}/scripts/b.aspx`)];
  const curr = [invItem(`${PB}/scripts/b.aspx`), invItem(`${PB}/scripts/c.aspx`)];
  const { added, removed } = diffInventories(prev, curr);
  assert.deepEqual(added.map((i) => i.url), [`${PB}/scripts/c.aspx`]);
  assert.deepEqual(removed.map((i) => i.url), [`${PB}/scripts/a.aspx`]);
});

// ------------------------------------------------------------------ coverage health

test('buildCoverageHealth: surfaces failed, empty and thin pages', () => {
  const items: PageInventoryItem[] = [
    { ...invItem(`${PB}/scripts/ok.aspx`), blockCount: 40 },
    { ...invItem(`${PB}/scripts/dead.aspx`), status: 'nav-failed', warnings: ['http-404'] },
    { ...invItem(`${PB}/scripts/empty.aspx`), status: 'empty-extraction', blockCount: 0 },
    { ...invItem(`${PB}/scripts/thin.aspx`), blockCount: 2 },
  ];
  const h = buildCoverageHealth({ prod: items, staging: [] })!;
  const lane = h.lanes[0]!;
  assert.equal(lane.navFailed.length, 1);
  assert.equal(lane.emptyExtraction.length, 1);
  assert.equal(lane.thinPages.length, 1, 'a healthy 40-block page is not thin');
});

test('buildCoverageHealth: archived pages are grouped by the rule that archived them', () => {
  // Archived pages are never crawled, so this panel is the only place a wrong rule becomes visible.
  const items: PageInventoryItem[] = [
    { ...invItem(`${PB}/scripts/a.aspx?sectionid=1`, 'archive-section'), classifyReason: 'record-key-param', classifyDetail: 'sectionid' },
    { ...invItem(`${PB}/scripts/b.aspx?sectionid=2`, 'archive-section'), classifyReason: 'record-key-param', classifyDetail: 'sectionid' },
    { ...invItem(`${PB}/scripts/bs_viewmasterdirections.aspx`, 'archive-section'), classifyReason: 'archive-listing' },
    invItem(`${PB}/scripts/real.aspx`), // content — must not appear
  ];
  const lane = buildCoverageHealth({ prod: items, staging: [] })!.lanes[0]!;
  const byRule = Object.fromEntries(lane.archivedByRule.map((r) => [r.detail ? `${r.rule}:${r.detail}` : r.rule, r.count]));
  assert.deepEqual(byRule, { 'record-key-param:sectionid': 2, 'archive-listing': 1 });
  assert.ok(lane.archivedByRule[0]!.samples.length > 0, 'each rule carries example URLs');
});

test('buildCoverageHealth: flags twin sections including a typo variant', () => {
  const mk = (p: string) => ({ ...invItem(`${SB}${p}`), site: 'staging' as const });
  const items = [
    mk('/foreign-exchange-management/overview'),
    mk('/foreign-exchange-mangement/overview'), // typo shipped in staging's own /toc
    mk('/banker-to-government/x'),
    mk('/banker-to-governments/x'),
    mk('/about-us/x'), // no twin — must not pair with anything
  ];
  const lane = buildCoverageHealth({ prod: [], staging: items })!.lanes[0]!;
  const pairs = lane.twins.map((t) => `${t.a}|${t.b}`).sort();
  assert.ok(pairs.some((p) => p.includes('mangement')), 'typo twin detected');
  assert.ok(pairs.some((p) => p.includes('banker-to-government')), 'plural twin detected');
  assert.equal(lane.twins.length, 2, 'no spurious pairs');
});
