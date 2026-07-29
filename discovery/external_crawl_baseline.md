# External crawl baseline (independent page-count ground truth)

**Source:** SiteOne Crawler v1.0.7.20231222 (a real third-party recursive crawler, distinct from
our own discovery logic), run by the user against both sites on 2026-07-28. Raw output at
`external/crawler/{prod,staging}/`. Not authoritative — both runs hit real limitations (below) —
but useful as an independent cross-check on our own crawl's completeness.

**Method:** loaded each site's `output.*.json`, filtered to entries the crawler itself classified
as HTML (`type === 1`), canonicalized every URL through our own `canonicalizeUrl()` and classified
through our own `classifyUrl()` — so the "content page" count below uses the exact same yardstick
as the rest of this tool, not the external crawler's own opinion.

## Prod — solid ground truth (public site, no auth needed)

| | Count |
|---|---|
| Distinct canonical HTML URLs found | 2,251 |
| → classified `content` (by our rules) | **226** |
| → classified `archive-section` | 1,718 |
| → classified `excluded` | 307 |
| Content pages confirmed live (HTTP 200) | 106 |
| Content pages WAF-blocked mid-crawl (HTTP 418) | 120 |

**Caveat:** the site's WAF started returning HTTP 418 ("too many requests") partway through the
external crawl — visible in its own log (`output.rbi.org.in.*.txt`: *"URL '.../NotificationUser.aspx'
ignored because there are too many (>= 5) non-200 URLs with same basename"*). The 120 blocked
content pages are still real, linked pages — just not confirmed reachable in this specific run.

**Vs. our own inventory** (`output/run1/prod/inventory.json`, 148 content pages found by the
depth-1 crawl): **102 of the external crawler's 226 content pages are not in ours.** Broken down:

- **71 genuinely distinct pages** we haven't discovered — mostly individual numbered "Mint
  Street Memo" research notes (`msm_mintstreetmemos3.aspx` through `...20.aspx`, ~18 of them),
  RBI history/chronology articles (`chro_1935.aspx`, `chro_1950.aspx`, ... `rbihistory.aspx`,
  `ourhistory.aspx`), and assorted one-off functional/data pages (`rtgs.aspx`,
  `bs_viewfemaforms.aspx`, `bs_swarnabharat.aspx`, etc.). These are past what a single hop off the
  homepage/SiteMap.aspx reaches — they're linked from pages that are themselves link-discovered,
  i.e. genuinely 2+ hops deep.
- **31 date/section-filtered listing views** (`pr_datarelease.aspx?sectionid=NNN`,
  `msm_mintstreetmemos_all.aspx?months=N&year=YYYY`, `bs_nsdpdisplay.aspx?param=N`) — debatable:
  structurally similar to already-archived enumeration pages, but not caught by the current
  opaque-id rule (`id`/`prid`/`did`/`fn`/`mode`/`urlpage`) since these use different param names
  (`sectionid`, `param`, `months`/`year`). Flagging as a candidate for a future classification
  refinement rather than reclassifying now — each family needs the same one-by-one check the
  existing opaque-id rule got before landing.

**Revised estimate: prod has on the order of ~190–226 real content pages** (189 if the 31
listing-variant pages above are excluded as arguably-archive; 226 if counted at face value) —
meaningfully more than the 148 our depth-1 crawl currently reaches, and more than double the
original 110-page sitemap-only baseline.

## Staging — NOT reliable ground truth

| | Count |
|---|---|
| Distinct HTML URLs found | 681 |
| → HTTP 200 | 119 |
| → HTTP 404 | 558 |
| → classified `content` | 45 (44 confirmed 200) |

**All 45 external-found content pages are already in our own inventory** (205 content pages via
the depth-1 hub-link crawl) — zero new pages surfaced.

**Why this run isn't meaningful for staging:** 558 of 681 URLs (82%) came back 404. Staging sits
behind VPN + HTTP Basic-Auth (see RUNBOOK §2); our own crawler works because it drives an
already-authenticated, VPN'd browser session. An external crawler run from outside that network,
even with `--http-auth` credentials supplied, is almost certainly hitting a perimeter block before
reaching the real origin for anything beyond the small public-facing surface. **Treat our own
205-page staging crawl as the more authoritative source until a real route manifest arrives from
the frontend/backend teams** (see RUNBOOK's "Why discovery stops at one hop" section).

## Saved artifacts

- `discovery/external-crawl-prod-content-urls.json` — all 226 prod URLs this analysis classified
  `content`, canonicalized.
- `discovery/external-crawl-staging-content-urls.json` — the 45 staging URLs (informational only,
  per the caveat above).

Both are plain JSON arrays of canonical URLs — usable directly as `--urls` input, or as the
"expected" side of a future coverage-reconcile command.
