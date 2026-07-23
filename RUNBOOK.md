# Scrubble — Run-book

Whole-site content parity checker: crawls prod (public) + staging (your VPN'd Chrome),
matches content **globally across pages** (not by URL — content gets reorganized in a
redesign), and reports what staging changed / dropped / added vs prod. Matching runs
**fully locally by default** (on-device embeddings, no API key, no rate limits) — you
triage the report.

## 0. One-time setup

```bash
npm install
```

`.env` (already created, gitignored) holds:
- `PROD_BASE`, `STAGING_BASE`
- `STAGING_AUTH_TYPE=basic`, `STAGING_BASIC_USER`/`STAGING_BASIC_PASS` — **leave these
  blank**. Header-injection was tried and rejected by the server
  (`ERR_INVALID_AUTH_CREDENTIALS`); the working approach is to let the debug Chrome's
  own cached Basic Auth handle it (§2 below). The real credentials are noted in a
  comment in `.env` for when you need to type them into the popup once.
- `ANTHROPIC_API_KEY` — unused by the current pipeline (no LLM in the loop).
- `VOYAGE_API_KEY` — only needed if you opt into `--provider voyage` (see §3). Not
  required for the default local-embeddings path.

## 1. Crawl prod (public — no VPN, runs anywhere, fast)

```bash
npx tsx src/cli.ts crawl --lane prod --out output/run1
```

Produces `output/run1/prod/{blocks.ndjson, inventory.json}`.

Useful flags:
- `--only <substring>` / `--limit N` — scope a discovery-based crawl.
- `--urls <file>` — crawl an **explicit** list of URLs instead of discovering from
  `sitemap.xml` (one URL per line, `#` comments allowed). See `testdata/urls-prod.txt`
  for a real example — 10 pages topically paired 1:1 with `testdata/urls-staging.txt`
  (same line number = same topic on both sites), which is how this was validated.
  Archive/excluded pages (press releases, notifications) are skipped automatically even
  with `--urls`; pass `--include-archive` to force-include them.

## 2. Crawl staging (needs your VPN'd Chrome, attached over CDP)

Staging is only reachable through the Chrome that has your VPN extension, and Scrubble
**attaches to that Chrome** rather than launching its own — a Playwright-launched
browser has no extension and would egress off-VPN.

### 2a. Launch a debug-enabled Chrome

Since Chrome 136, remote debugging is **blocked on your normal/default profile** for
security — you must point it at a separate profile directory, or it silently refuses
with *"DevTools remote debugging requires a non-default data directory."* A **fresh**
profile won't have your VPN extension or logins though, so the practical path is a
**one-time copy** of your real profile:

```bash
# ONE-TIME: quit Chrome, copy your profile (excludes caches, keeps extensions/cookies/VPN)
osascript -e 'tell application "Google Chrome" to quit'; sleep 3
rsync -a --delete \
  --exclude '*Cache*/' --exclude 'ShaderCache/' --exclude 'GrShaderCache/' \
  --exclude '*/Service Worker/CacheStorage/' --exclude 'Snapshots/' \
  --exclude 'component_crx_cache/' --exclude 'extensions_crx_cache/' \
  --exclude 'Singleton*' --exclude '*/GPUCache/' \
  "$HOME/Library/Application Support/Google/Chrome/" "$HOME/.scrubble-chrome-main/"

# EVERY TIME: launch the debug Chrome from that copy
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --remote-debugging-port=9222 \
  --user-data-dir="$HOME/.scrubble-chrome-main" \
  about:blank &
```

In that window: confirm the **VPN extension is connected**, then open
`https://stg-rbi.webc.in/` once. A native Basic-Auth popup will appear — enter the
credentials there (see `.env`'s comment). Chrome caches this for the session, which is
why `.env`'s own `STAGING_BASIC_*` stay blank.

Keep Chrome **open and foreground**, machine **awake**:
```bash
caffeinate -dimsu
```

### 2b. Run the crawl

```bash
npx tsx src/cli.ts crawl --lane staging --out output/run1
```
Serial (one page at a time through the VPN) — budget real time for a full crawl.
Prints a reachability check first; `FAIL` means the VPN isn't active in that Chrome.
`--urls`, `--only`, `--limit`, `--include-archive` all work the same as prod (§1).

## 3. Match + report

```bash
npx tsx src/cli.ts match  --run output/run1     # embeds (local, cached) + reconciles -> results.json
npx tsx src/cli.ts report --run output/run1     # -> report.html
open output/run1/report.html
```

Embeddings run **on-device** (`Xenova/all-MiniLM-L6-v2` via Transformers.js) by
default — first run downloads the model (~90MB, one-time, cached to `~/.cache`), no
API key, no rate limits. `--provider voyage` switches to Voyage's cloud API instead —
**only use this if you've added a payment method to that Voyage account**; the
no-billing tier caps requests at 3 items / 3-per-minute, which makes a real corpus take
hours and isn't worth fighting (learned the hard way).

The report opens with **dropped / changed / added** shown (low-signal *same*/*moved*
hidden behind the toggles), sorted by severity, with word-diffs and **both** prod and
staging links on every finding so you can jump straight to either page.

## Reading the report

| Bucket | Meaning | Action |
|---|---|---|
| **dropped** (red) | prod content with no match in staging | verify — report shows the nearest staging block + similarity score, but that's an unconfirmed *candidate*, not a proven match |
| **changed** (amber) | matched but text differs; `high` = a prod sentence is missing inside it | eyeball the word-diff |
| **added** (purple) | staging content with no prod source | usually new/redesign copy — but see calibration note below |
| **moved** | matcher thinks content is present elsewhere but never pinned exactly where | `staging` field is empty by design — treat as "probably fine, not verified" rather than confirmed |
| **same** | identical/equivalent | informational |

**Contact/address info is deliberately filtered** (phone, fax, STD codes, RBI's
`[at]`/`[dot]` emails, PIN-code addresses) — see `src/match/noise.ts`. A block is only
suppressed if it has a contact-detail pattern **and** (no person/role is named, **or**
the section heading itself says it's a directory — CPIO/Ombudsman/Local Board/Regional
Office). This two-signal design exists because the naive version (any contact pattern →
suppress) silently ate legitimate personnel records (Executive Directors, department
heads) that happen to list a phone number in the same table row — if you add new
page types, watch for the same trap.

## Calibration (`src/match/pipeline.ts` → `DEFAULT_CONFIG`)

Tuned against the **local MiniLM** model's real observed score distribution (not
Voyage's — re-tune if you switch providers, the distributions differ):
- `tauLow: 0.65` / `tauHigh: 0.93` — unmatched vs changed vs same bands.
- `wSem: 0.82` / `wLex: 0.18` — weighted toward semantic similarity, since prod's
  bureaucratic phrasing and staging's terse cards legitimately share few exact words
  for the same fact.
- `reuseThreshold: 0.80` — a staging block may satisfy *multiple* prod blocks above
  this score, because prod repeats facts (e.g. the Governor's name+role) across more
  pages than staging restates them; strict 1:1 matching would starve every repetition
  but the first.
- `sentCov: 0.90` — per-sentence "present in staging" threshold; validated against a
  real confirmed-dropped sentence (scored 0.86) vs confirmed-present ones (0.99+).

## Extraction gotchas already found and fixed (context if you're debugging further)

- **`isLayoutTable()` (`src/extract/tables.ts`)** — legacy prod wraps whole *articles*
  in `<table>` for layout, not just data. Originally only caught this for ≤2-row
  tables; a real page (Communication Policy, 159 paragraphs in one 3-row table) slipped
  through and collapsed into 2 giant blocks. Fixed via a `blocky >= 3` nested-element
  check independent of row count.
- **Chrome-stripping can destroy real content** — `unwrapSelectors` (not
  `stripSelectors`) exists specifically because `a[href^="#"]` sometimes wraps a whole
  paragraph of real content (an in-page cross-reference), not just a "back to top"
  link. `stripSelectors` fully deletes; `unwrapSelectors` keeps the text, drops only the
  tag. Get this backwards and content silently vanishes with no error.
- **Staging card UI fragments across sibling DOM elements** (Name / Role / "View Bio"
  as 3 separate nodes, no shared wrapper) — handled by `mergeShortRuns()` in
  `src/extract/walker.ts`, using CTA labels ("View Bio", "Read More", ...) as the card
  boundary since nothing else in the DOM marks it.

## Known open issues (not yet fixed)

- **Staging's `/about-us` hub page collapsed into one block** during the CDP crawl
  (should be dozens) — root cause needs live VPN access to re-inspect the rendered DOM;
  couldn't be diagnosed from a static corpus. Causes a few wrong pairings on that
  specific page pair.
- **Date-mask asymmetry** — prod's numeric dates get masked to `<DATE>`
  (`normalize/hash.ts`), staging's prose dates ("Dec 11, 2024") don't match the numeric
  regex and stay as real text, so the same fact can fail to match on date wording
  alone. Would need a second mask pattern for month-name dates, normalizing both to the
  same token.
- **Whole-table + per-row dual emission** can double-report: when a table's rows all
  match correctly individually but the whole-table block can't find its own match, you
  get a redundant `dropped`/`changed` for the table alongside already-correct per-row
  findings.

## Troubleshooting

- **`CDP connect failed` / `ECONNREFUSED`** → nothing on port 9222. Confirm with
  `curl -s http://127.0.0.1:9222/json/version` — empty means Chrome isn't running with
  `--remote-debugging-port` (§2a), or you launched it *without* `--user-data-dir` (the
  flag is silently ignored on Chrome's default profile).
- **CDP connects but then hangs / times out** → a stuck/hung tab in that Chrome window
  (e.g. mid-navigation to an unreachable page) blocks the whole session. List targets
  and close the offending one:
  ```bash
  curl -s http://127.0.0.1:9222/json   # list open tabs/targets
  curl -s http://127.0.0.1:9222/json/close/<targetId>
  ```
- **`ReferenceError: __name is not defined` inside `browserWalk`** → an esbuild/tsx
  name-preservation artifact: nested `const fn = () => {}` inside a function get
  wrapped with a `__name()` helper that only exists in the compiled module, not in the
  isolated page context `page.evaluate()` ships to. Already patched via a
  `page.addInitScript` polyfill in `src/acquire/stagingCdp.ts` — if you see this again,
  something removed that polyfill.
- **reachability FAIL** → VPN extension is off in that Chrome, or staging is down.
- **staging pages `empty-extraction`** → the SPA didn't hydrate in time, or content sits
  behind a control the reveal-all step didn't trigger; increase waits in
  `src/acquire/stagingCdp.ts` or add the selector to `revealAll`.
- **prod page `nav-failed`** → WAF/redirect; check the URL in `inventory.json` warnings.
- **`voyage 429` repeatedly, even after long backoff** → you're on `--provider voyage`
  without a payment method on the account; the limit is 3 items/request AND 3
  requests/minute simultaneously, not just a burst limit. Switch back to the default
  local provider, or add billing (the 200M free-token allowance stays free either way).

## What runs where

| Lane | Environment | Why |
|---|---|---|
| prod crawl | anywhere (public HTTP) | server-rendered, fast, concurrent |
| staging crawl | your machine + VPN'd Chrome (attended) | SPA + VPN-only + Basic Auth (CDP attach) |
| match/report | anywhere, no API key needed | local on-device embeddings + deterministic reconciliation |
