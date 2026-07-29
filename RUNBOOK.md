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

Discovery is `sitemap.xml` **plus one hop** of links scraped from the homepage and
`/Scripts/SiteMap.aspx`. The sitemap alone is incomplete: that one hop finds ~46 additional
content pages it never lists (`mani.aspx`, `financialagents.aspx`, `rbsc.aspx`, `klems.aspx`,
`act.aspx`, `rules.aspx`, …), taking prod from 110 to ~148 content pages.

Deliberately **one** hop, not a recursive crawl — measured, expanding a second hop yields 3,131
content URLs, 2,901 of them opaque-id detail pages (a 39:1 fan-out) for about ten more real pages.
See "Why discovery stops at one hop" below.

Useful flags:
- `--only <substring>` / `--limit N` — scope a discovery-based crawl.
- `--compare-inventory <prevRunDir>` — after crawling, print pages added/removed vs a previous
  run and record the counts in `manifest.warnings`. This is how a page the dev team adds later
  gets noticed: each run reports what changed rather than trying to be exhaustive up front.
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
Serial (one page at a time through the VPN) — budget real time for a full crawl (~19 s per page:
205 pages took ~94 min).
Prints a reachability check first; `FAIL` means the VPN isn't active in that Chrome.
`--urls`, `--only`, `--limit`, `--include-archive`, `--compare-inventory` all work the same as
prod (§1).

Discovery reads `/toc` then follows links one hop into content-class pages. That already reaches
depth 4–5 (`/rbi-museum`'s 33 exhibit pages, the whole
`/about-us/rbi-history/milestones/chronological/*` tree) and leaves **zero** content-class pages
uncrawled, so the default is `--staging-max-hops 1`. Raising it is available but was measured as a
poor trade: hop 2 expands ~117 mostly-leaf pages for an estimated 5–20 new pages at ~48 min of
extra attended Chrome. Re-audit occasionally with `--staging-max-hops 2`; adopt permanently only
if it returns >20 new content pages.

If a content page yields no links at all, the item records `discovery-zero-links` (or
`discovery-failed:…`) in `inventory.json` and surfaces in the report's Coverage & health panel —
previously an unrendered hub silently deleted its whole subtree with nothing logged.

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

## Reading the report

The report answers **one** question: *what content is on prod but not on staging?*
Findings are grouped by prod page, worst page first, and each one lists the specific prod
sentences that couldn't be found anywhere in staging. Expand **context** for the full prod
block, the nearest staging block, and links to both pages.

A finding appears only if it carries **missing sentences**. That single rule is what
removes title/subtitle churn — a renamed heading (`ORGANISATION STRUCTURE` →
`Organisation Structure`) matches with nothing missing inside it, so it never surfaces.
Also not shown: content staging *added*, content merely relocated, and reworded-but-
complete blocks.

**Headings sit in their own collapsed section.** Prod promotes `<b>`/`<strong>` to
headings, so `blockType === 'heading'` does **not** reliably mean "title" — *"Has five
training establishments"* is a heading that states a fact and really is absent from
staging. Demoting rather than dropping keeps titles out of the way without losing that.

`results.json` is unchanged and still records **every** bucket (`same`/`moved`/`added`/
`changed`). The narrowing lives entirely in `src/report/html.ts`, so nothing is lost —
re-render or query the JSON if you need the wider view.

The nearest-staging block shown on a finding is an **unconfirmed candidate**, not a proven
match. It's there to speed up your check, not to replace it.

## Seeds, the record-key rule, and the dead content root

Four agents designed a full recursive-crawler redesign (engine + auto-classification + operations);
three more revalidated it empirically and **cut it ~10x**. What survived, and why:

**A dead selector was zeroing out 28 prod pages.** `PROD_CHROME.contentRoots` ended in
`'form#Form1'` — capital F, while prod's actual id is lowercase `form1`, and cheerio's id selectors
are case-sensitive even though IIS paths aren't. That made the final fallback match *nothing, ever*,
so any page not served under `#example-min` or `.content_area` extracted to zero blocks. Fixed to
`form#form1, form#form2`; measured recovery of 25k–32k characters per affected page. **`.container_12`
was tried and deliberately rejected** — it matches 5 times per page and `prodHtmlToIR` takes
`.first()`, which is the nav strip, so as a fallback it would silently select chrome instead of
content. Worse than the empty extraction it was meant to fix.

**Three section-index seeds replace speculative multi-hop crawling.** Verified live, each
enumerating a whole content family in one fetch: `/scripts/chronology.aspx` (all 9 `chro_*.aspx`
history articles), `/Scripts/msm_mintstreetmemos_all.aspx` **bare, no query string** (all 20 Mint
Street Memos — the `?months=&year=` form is a filtered subset, which is what made this URL look like
a paginated archive), and `/scripts/functional.aspx`. Plus
`discovery/external-crawl-prod-content-urls.json` merged as static seeds. Together: prod discovery
goes **148 → 253 content pages**.

**Why no crawl engine.** An unbounded BFS was designed and measured: expanding two seed pages one
extra hop produced 3,131 URLs from 350 — a 39:1 fan-out. A later simulation with improved
classification showed the frontier *does* converge (21.1 → 0.44 over 170 live fetches), so an engine
is buildable — but the same measurement showed **today's rules also converge (0.93) under the richer
seed set**, i.e. the collapse comes from seeds, not from traversal machinery. No evidence was found
of a page an engine finds that seeds don't. A proposed fan-out INDEX rule was also rejected: it
demoted the homepage itself (64 press-release links), transitively losing `financialagents.aspx`,
and would have silently dropped 238 FAQ URLs.

**The record-key param rule (both lanes).** Archives a URL when a param name **ends in `id`** or is
a **calendar term**, plus a small legacy set (`fn`, `mode`, `urlpage`) that matches neither shape.
Keying on the param NAME rather than its VALUE is load-bearing and was measured: `?param=6` and
`?year=2017` are the same shape (pure digits) but opposite verdicts — `bs_nsdpdisplay.aspx?param=N`
are **six genuinely distinct SDDS data tables** (International Reserves, Interest Rates, Exchange
Rates, Monetary Aggregates, Reserve Money, Stock Market) that exist on no other page, while
`msm_mintstreetmemos_all.aspx?year=2017` is a strict subset of the bare URL. A value-shape rule
would have silently deleted the former. Validated across all 47 param-bearing URLs in the known
content set: archives exactly 34, keeps exactly 13, zero errors either way. On staging it catches
the 8 `?id=` tab-variants of `/about-us/sources-of-information`, which together emit 711 blocks
holding only **79 distinct hashes** and 180 phantom `added` findings, while the canonical page stays.

*The shape rules are a SUPERSET of the old `PROD_OPAQUE_ID_PARAMS` allowlist, not a replacement* —
the regression test suite caught that `fn`/`mode`/`urlpage` match neither shape test and would
otherwise have been silently dropped (100 prod URLs hang off `fn` alone).

**Archiving is now visible, not silent.** An archive-classed page is never crawled, so a bad rule is
otherwise undetectable — the exact reason three real families leaked past the old allowlist for
months. `classifyUrlWithReason()` records which rule fired (and which param), it's persisted on
`PageInventoryItem`, and the report's Coverage & health panel shows an "auto-archived, not compared"
tally per rule. A future stale rule reads as a line in a report instead of a missing page. This
matters more than which rule we picked, because a name-based rule *will* eventually go stale.

## Why discovery stops at one hop

Measured against the live site, not assumed. Scraping links off `rbi.org.in/` and
`/Scripts/SiteMap.aspx` gives 350 content-class URLs; expanding those one hop further gives
**3,131**, of which **2,901 are opaque-id detail pages** — a 39:1 fan-out. A single page
(`notificationuserwithdrawncircular.aspx`) contributes +3,019 URLs on its own. Projected terminal
size of an unbounded crawl: 10k–50k pages, versus ~10 additional *real* content pages beyond what
hop 1 already found.

That is why there is no traversal engine, queue, or page cap here: at depth 1 there is no fan-out
to bound, so the machinery would be guarding against a problem the design has already avoided.

The corollary is that **classification is the real bound**, not a cap. Prod's content rule is a
catch-all (`/scripts/*.aspx`), which was safe while the sitemap did the filtering but lets
enumeration listings through the moment links are scraped. Two rules keep them out:

- **Opaque-id rule** — a `/scripts/*.aspx` carrying `id`/`prid`/`did`/`fn`/`mode`/`urlpage` is
  `archive-section`. Deliberately general rather than a list of ~28 script families, which goes
  stale as new ones ship. It must **not** catch *named* params: `aboutusdisplay.aspx?pg=Depts.htm`
  and `occasionalpublications.aspx?head=…` select a real page by name and stay `content`. There is
  a regression test pinning exactly this.
- **Listing archives** — eleven param-less enumeration pages (`bs_viewmasterdirections`,
  `fs_amendmentdirections`, `notificationuserwithdrawncircular`, …) that escape the rule above
  because they carry no query string at all.

**Soft-404s** are excluded at both layers: prod serves its ASP.NET error page with HTTP **200**
after a redirect (13 of 102 sitemap content URLs land there), so `classifyUrl` rejects
`Error.aspx`/`aspxerrorpath` and `fetchProdPage` returns `ok: false` when `finalUrl` matches. There
is also a match-time backstop (`deadPageIds`) for corpora crawled before this existed.

**Identity fixes that only matter once URLs come from links.** The sitemap happened to be
uniformly cased and single-host, masking all of these: `canonicalizeUrl` now folds `www.`,
normalizes `http:`→`https:`, lowercases query-param *names* (`?Id=` vs `?id=` were distinct keys
but produced the same pageId — meaning two pages emitting identical `ContentBlock.id`s), and
strips staging trailing slashes. `pageIdFromUrl` hashes the **full path**, not the trailing
filename, so `/home.aspx` no longer collides with `/commonperson/english/scripts/home.aspx`.
Relative hrefs resolve against the **page's** final URL, not the site root — 15.4% of prod anchors
are relative-without-leading-slash, so `Regionaloffices.aspx` on `/Scripts/SiteMap.aspx` would
otherwise resolve to a nonexistent `/regionaloffices.aspx`.

## Coverage & health panel

The parity report answers "what content is missing from staging." It cannot answer "did we
actually look at everything" — and without that, a page the crawler failed on is
indistinguishable from a page that genuinely matched: both simply produce no findings.

`src/report/coverage.ts` derives that second answer from `inventory.json` alone (no extra
crawling) and renders it above the findings:

- **Failed to load** — `nav-failed`. Currently **33 on staging**, all genuine `http-404`s in
  staging's own rendered navigation.
- **Extracted nothing** — `empty-extraction`. Currently **17 on prod**: fetched fine, produced zero
  blocks, so their silence means nothing.
- **Suspiciously thin** — captured but ≤3 blocks; near-misses of the above.
- **Duplicate sections** — two near-identical top-level paths both serving pages. Detected by
  normalizing plurals/`and`/hyphens, plus a bounded edit distance for typos. Confirmed live:
  `/banker-to-government` vs `/banker-to-governments`,
  `/financial-inclusion-and-development` vs `/financial-inclusion-development`, and
  `/foreign-exchange-mangement` (a misspelling shipped in staging's own `/toc`) vs
  `/foreign-exchange-management` — all three pairs live with mirrored children. This duplicates
  content in the corpus and lets a prod block match the wrong twin, so it threatens pinpoint
  accuracy even though the fix belongs to the site's authors.

## Name / address / contact suppression

Personnel, addresses and contact details are excluded outright — they churn on their own
schedule and diffing them is never actionable. `src/match/noise.ts` suppresses on four
signals: contact patterns (phone, fax, STD codes, RBI's `[at]`/`[dot]` emails, PIN-code
addresses), honorific-led names (`Shri`/`Smt`/`Dr`/…), **initials-and-surname** names, and
**person-directory locations**.

The last two exist because the honorific rule alone was quietly missing most of it:

- **Initials-and-surname** (`K G Ambegaonkar`, `H V R Iengar`, `C D Deshmukh`) is how the
  *historical* governors are written — no honorific anywhere. The pattern demands **two
  space-separated initials**, and that is the entire safety argument: acronyms have no
  internal spaces, so `RBI Act 1934` and `GDP Growth Rate` can't match. **Don't relax it to
  a single initial** — that also matches `A Bank` and `I Introduction`.
- **Person-directory locations** (`src/match/noise.ts` → `PERSON_DIRECTORY_URLS` /
  `PERSON_DIRECTORY_SECTIONS`) catch what no text rule can: governor biographies are
  **pronoun-led** (*"During his tenure as Governor, he represented India at…"*) and name
  nobody, so only the page they live on identifies them. Keep this list short — each entry
  suppresses *everything* at that location, so only add places that are wholly personnel.

**The trap to avoid:** role words are deliberately non-decisive. `"Full-time : Governor and
not more than four Deputy Governors"` is board-composition content and `"Manager of Foreign
Exchange"` is an institutional function — matching on "Governor" would eat both. There are
regression tests pinning this in `test/match.test.ts`.

### Institutional-history recovery — the one carve-out from location-suppression

Suppressing `governors.aspx` wholesale used to also hide the genuine RBI institutional
history embedded in those biographies (*"His tenure saw the establishment of the Industrial
Development Bank of India (1964)"*, *"Regional Rural Banks were set up; the Asian Clearing
Union commenced operations"*, *"the demonetisation of high denomination notes"* — all
confirmed absent from staging). `isInstitutionalHistorySentence()` (`src/match/noise.ts`)
re-admits **only** those sentences, under **three simultaneous guards** — the *careful*
recovery, chosen over cheaply dropping the location rule (which would re-surface the
biographies wholesale and leak single-initial governors):

1. matches a **curated allow-list** of named institutional events/policies
   (`INSTITUTIONAL_EVENT_RE` — Bretton Woods, decimal coinage, IDBI, Regional Rural Banks,
   demonetisation, nationalisation, …). Extend this list explicitly; do **not** loosen it
   to a generic "mentions a year" heuristic — the curation *is* the safety.
2. names **no person** (`hasPersonName` — honorific or initials), and
3. contains **no nominative pronoun** `he`/`she` — i.e. the person is never the acting
   subject. *"His tenure saw <event>"* (possessive frame, the institution is the subject)
   is kept; *"he represented India at Bretton Woods"* / *"He was a Director of…"* (person is
   the actor — biography) is rejected. A bare `\bhe\b`/`\bshe\b` is the robust signal:
   possessive is *his*/*her*, so it can't fire on the kept framing, and it needs no fragile
   per-verb denylist (an earlier denylist had already missed *"he heralded"*).

The carve-out is wired in two places: `isPersonOrContactSentence()` returns `false` for such
a sentence (so it survives `coverage()`'s per-sentence filter and reaches
`droppedSentences`), and `noiseSubject()` in `pipeline.ts` un-suppresses a finding **only
when EVERY** surviving dropped sentence is institutional history (`every(...)` is the fence —
one personnel sentence sneaking in fails it and the whole block stays suppressed). The
sentences surface through **normal matching**, so only the ones genuinely absent from
staging become findings — the rest match/move as usual.

Measured effect on the corpus: **12 institutional-history sentences recovered across 9
governors.aspx findings** (decimal coinage, IDBI 1964, RRBs, demonetisation, the 1969
bank nationalisation, …); a full before/after audit confirmed **zero** recovered sentence
carries a person name, a nominative pronoun, or a contact pattern, and nothing outside
governors.aspx moved. The roster rows and the pronoun-led biographies stay fully suppressed.
Regression tests pin all three guards in `test/match.test.ts`.

### The contact-address arm is content-aware for prose; the name arm is not

Root cause + evidence: `noiseSubject` (`src/match/pipeline.ts`) judged prose findings on the
**whole block** via `isRosterOrContactNoise`, whose contact arm (`isContactAddressNoise`)
fires on a PIN/address pattern appearing **anywhere** in the text. Two genuine RTI-Act
procedural paragraphs were being discarded **entirely** (present in no finding) as a result:
`prod:prod-righttoinfoact:92` (the RE-complaint escalation path — first complain to the RE,
then the CMS portal, then the RBI Ombudsman / CEP cells) and `:108` (how to file an RTI
request by post), each because an incidental address glued later in the same paragraph
(`"…Chandigarh - 160017"`, `"…Mumbai - 400 001"`) tripped the PIN regex and suppressed the
whole block, narrative included.

**Fix:** for **prose** subject blocks (`paragraph`/`listitem`) that carry
`droppedSentences`, make only the **contact-address** decision content-aware. `coverage()`
has already screened contact/person sentences out at sentence granularity, so any surviving
dropped sentence is genuine non-contact narrative — keep the finding. The address/PIN
sentences never enter `droppedSentences` in the first place, so they're stripped at sentence
granularity without hiding the narrative around them.

**Hard fence — the name arm stays whole-block.** The `~90-names` leak documented above came
from `sentences()` cutting an honorific off its name (`"Dr. Poonam Gupta…"` → `"Dr."` +
`"Poonam Gupta Deputy Governor…"`, the second half slipping `hasPersonName`). So the fix
checks `hasPersonName` / `isPersonDirectoryLocation` on the **whole block** first and
suppresses if either fires (the parent block still contains `"Dr. Poonam…"`); only the
contact-address arm is relaxed. A pure address/contact paragraph produces no surviving
narrative sentence, so it falls through to the untouched whole-block contact check and stays
suppressed. Three-way regression test in `test/match.test.ts`: narrative-plus-address
kept (address stripped), a name-bearing roster paragraph still suppressed whole, a
pure-address paragraph still suppressed. (This **replaces** the older *"accepted tradeoff"*
test, which pinned the now-removed behavior of suppressing address-glued prose wholesale.)

**Measured effect (`output/run1`, no re-crawl):** `prod:prod-righttoinfoact:92` now surfaces
as a `changed` finding carrying 3 genuine procedural sentences (`"complaints against a
specific RE…"` etc., confirmed absent from staging), with its embedded address stripped.
`:108`, despite the plan's expectation, correctly does **not** surface — its content turns
out to be genuinely present in staging (`staging:staging-right-to-information-act:106` is a
near-verbatim copy of the same paragraph), so there is nothing missing to report. This is
the right outcome: the fix recovers narrative only where it is actually dropped.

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
  **This threshold is no longer trusted alone** — see below.

## Why cosine alone can't decide "is this sentence still there"

The `sentCov` band above assumed a clean gap: confirmed drops at 0.86, confirmed
survivors at 0.99+. That gap turned out to be an artifact of the calibration sample. A
verbatim-present sentence was later observed at **0.899** — 0.0008 under the threshold,
inside the old "dropped" band. The classes overlap, so no value of `sentCov` separates
them and re-tuning it just trades one error for the other.

The cause was presentational: prod glues a label onto the sentence it introduces
(`Functions : To advise the Central Board…`) while the redesign promotes that label to a
heading and leaves the body bare. One 12-character prefix was enough to miss **three**
gates at once — block score 0.9173 vs `tauHigh` 0.93, `changedRatio` 0.0517 vs 0.04, and
coverage 0.8992 vs `sentCov` 0.90 — and the sentence surfaced as `changed`/`high` with a
"Dropped from staging" panel quoting text that was plainly on the page.

Two non-scoring signals now backstop it (`src/match/text.ts`, applied in
`src/match/pipeline.ts`):

- **`stripLabelPrefix()`** — removes a leading `Label : ` run, bounded to **four words**
  so it strips labels and not prose (`Note that the following applies: …` is five words
  and survives). Two blocks that are byte-identical after stripping are `same` by exact
  equality, never by score. Only applied to prose block types — for `kv-pair`/`table-row`
  the `Key: Value` prefix *is* the payload.
- **`isVerbatimPresent()`** — a sentence that failed the cosine check is re-checked for
  its exact token sequence appearing **contiguously** in some staging block.

**Do not "simplify" that second check to token-set containment.** It was tried and
rejected: staging emits periodless mega-blocks (rosters with no sentence punctuation),
against which set-containment hits 1.0 by coincidence and suppressed genuinely-missing
content — a forex-policy sentence "matched" a personnel roster. Requiring the exact
sequence is what makes a hit mean anything. There's a regression test pinning this
(`test/match.test.ts`).

Measured effect on the 10-page corpus: reported dropped-sentences **203 → 153**,
high-severity findings **158 → 115**, with all 29 re-bucketed findings independently
confirmed verbatim-present in staging.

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

- **Staging concatenates sibling DOM text nodes with no separator** — ✅ **FIXED IN CODE,
  PENDING RE-CRAWL** (was: the glued-text root cause). `output/run1/staging/blocks.ndjson`
  showed glued text everywhere a heading sits next to its body with no shared wrapper, e.g.
  `"Manager of Foreign ExchangeManages the Foreign Exchange Management Act"`, `"...Executive
  DirectorsDownload Organisation Chart PDF (231 KB)"`. Mechanism: `browserWalk`
  (`src/extract/domWalker.ts`) read block text via `norm(el.textContent)` /
  `norm(child.textContent)`, and `textContent` concatenates sibling text nodes with **no**
  separator, so glued text fuses into one token (`exchangemanages`, `directorsdownload`)
  that `tokens()` can never match against the correctly-spaced needle from prod — silently
  defeating `isVerbatimPresent()`'s contiguous-token safety net for ~22% of staging blocks
  (11+ "Main Functions" findings, and the residual "Download Organisation Chart" case noted
  below). **The fix** replaces every `norm(x.textContent)` read with `norm(textOf(x))`, where
  `textOf` walks the node tree and inserts a space at every element boundary (then `norm`
  collapses the doubles). It stays self-contained for `page.evaluate` (numeric `nodeType`
  literals `3`/`1`, no imports, no `Node.*` constants). **This is an EXTRACTION change: it
  does not take effect until staging is re-crawled**, so `output/run1` is unchanged this
  round and was NOT re-crawled (standing preference). Verify with `npx tsc --noEmit`; then on
  the next staging crawl the glued blocks should split, and the plural/wording near-misses
  (see the literal-matching known-issue) are expected to shrink as a side effect. **Likely
  also resolves** the governor-roster header case (`"Sanjay MalhotraGovernorView Bio"`) once
  re-crawled — re-check then.
- **`sentences()` mangles text with non-terminal periods outside tables** — the
  newline-split fix for `blockType === 'table'` (below) doesn't help `heading`/
  `table-row` blocks, which still use the naive period-based `sentences()`. Confirmed:
  prod `"(Version 3.0, January 2025)"` reports as missing with the leading `"(Version
  3."` silently swallowed, and a `Sl.No.` table-row label vanishes the same way. Usually
  rides along with a genuine gap rather than flipping the verdict, but the *displayed*
  "missing" text is corrupted, which can mislead a reviewer. A full fix needs to extend
  something like the table fix's line-splitting to these block types without
  reintroducing the honorific-fragmentation regression that scoped it to tables only in
  the first place (see "Rule: table-of-contents..." below) — needs care, not attempted
  yet.
- **A whole narrative gap on the RTI Act page may be a genuine content gap, not a bug** —
  prod's "Complaints against Services Provided by RBI Regulated Entities (REs)" section
  (deficiency-in-service definition, CEP-cell addresses, the 14448 toll-free contact
  centre, RB-IOS links) has no trace anywhere in the staging corpus. Worth a human check
  that this wasn't simply moved to a staging URL outside the crawled set, rather than
  assuming it's dropped.
- **A staging table has mismatched column headers vs. its own row data** — prod's
  complaints table header reads `"...Ombudsman Scheme | Complaints Against RBI"`; the
  row *values* match staging's equivalent table, but staging's own header for those same
  columns reads `"...Release Date | Publications"`. This is a defect in staging's
  content, not in Scrubble's matching — surfaced correctly, flagged only because the
  cause is unusual enough to record.
- **A fact split across a staging heading + multiple listitems, heavily reworded** — e.g.
  prod's `"Full-time : Governor and not more than four Deputy Governors"` versus
  staging's separate `heading "Official Directors"` + `listitem "Governor"` +
  `listitem "Deputy Governors (up to four)"`. Recognizing this needs combining multiple
  non-adjacent staging blocks, which the matcher doesn't attempt today — a real design
  limitation, not a quick fix.
- **Trivial plural/wording variance still defeats exact verbatim matching outside
  tables** — e.g. prod `"Addresses of RBI Ombudsmen"` vs. staging's literal `"Addresses
  of the RBI Ombudsman"`. The same tolerance already granted to table values via
  `canonicalRowValues()` (drop structure, compare content) isn't extended to
  listitem/heading literal matching — a plausible future generalization, not attempted
  this round.
- **Empty-state placeholder wording is treated as content** — ✅ **FIXED** (match-time,
  `output/run1`). Prod's `"No Currency FAQs Found."` vs. staging's `"No results found."` on
  the equivalent page are both "nothing here" states, not content, and reporting one against
  the other is a non-actionable phantom. Fixed with `isEmptyStatePlaceholder`
  (`src/match/noise.ts`), applied symmetrically: as a per-sentence screen in `coverage()`
  (prod side) and as a skip in the `added` loop (staging side). The predicate is anchored
  tight — the whole string must start with "No", be ≤ 6 words, and end in
  found/available/records(.) — so it can't eat a real short sentence (`"No entry is permitted
  here."` fails the tail; `"No bank may lend beyond the prescribed ceiling."` fails the word
  count). Regression tests in `test/match.test.ts` pin both the predicate and that a real
  sentence is not filtered. Measured effect: the `prod:prod-bs-viewcurrencyfaq:1` empty-state
  finding stopped reporting (reclassified `dropped` → `moved`, no missing content).
- **Verbose lead-in / label sentences reported when the redesign simplifies them** — ✅
  **FIXED** (match-time, `output/run1`). Prod's Preamble section is a heading `"Preamble"` +
  a lead-in *"The Preamble … describes the basic functions … as:"* + the actual quote; the
  redesign keeps the heading and the quote but drops the verbose lead-in, so the lead-in
  surfaced as a phantom "missing" finding (made worse by the /about-us concatenation bug
  below, which sent its nearest-candidate to the wrong page). The lead-in is presentational
  scaffolding: it ends in a colon ("content follows") and its payload is a *separate* block.
  Fixed with `isLeadInColonLabel` (`src/match/noise.ts`) — trimmed text **ends with a colon
  AND contains no digit** — applied as a per-sentence screen in `coverage()`. The **no-digit
  guard is the safety line**: every genuinely content-bearing colon sentence carries a
  factual anchor — a year, an Act/Section/Rule citation, a dated framework ("…Rules, 2005 …
  shall charge:", "…Utkarsh 2.0 … Vision Statements:", "…Section 7(5) …:") — i.e. a digit;
  pure lead-ins/labels ("…as:", "Issuer of currency:", "…for more information:") have none.
  **Why it can't hide a gap:** a lead-in's payload is a separate block — if present it's
  redundant, if absent it surfaces as its own finding, so only scaffolding is dropped.
  Validated against the whole prod corpus: touches **exactly** the 3 real lead-in findings
  (`prod-aboutusdisplay:17`, `:113` "Issuer of currency:", `righttoinfoact:93`) and nothing
  else — every citation-bearing colon sentence stays. Regression tests pin the predicate, the
  digit guard, and that a multi-sentence block keeps its content sentence while dropping only
  a trailing lead-in.
- **Date-mask asymmetry** — prod's numeric dates get masked to `<DATE>`
  (`normalize/hash.ts`), staging's prose dates ("Dec 11, 2024") don't match the numeric
  regex and stay as real text, so the same fact can fail to match on date wording
  alone. Would need a second mask pattern for month-name dates, normalizing both to the
  same token.

## Rule: table-of-contents / in-page navigation tables are chrome, never content

Legacy prod pages often open with a jump-link index — a `role="presentation"` table of
`<a href="#anchor">` entries naming the sections further down the same page (confirmed
live: `<li><a href="#FEES">Sitting Fees and Halting Allowance...</a></li>`). The redesign
may legitimately drop this table of contents entirely — that's a design choice, not a
content regression — so it must never read as "missing," on any page.

**Detection, verified across the whole corpus, not one table:** a table-of-contents row's
text is a duplicate of a real `heading` block found elsewhere on the same page — naming
the section it jumps to is the entire point of a jump-link. The one real
table-of-contents in the corpus scores **0.80** (8 of 10 rows exactly match a heading
elsewhere on the page); every genuine data table on every other page scores **exactly
0.00**. That margin is wide, not a fragile coincidence, so `src/match/pipeline.ts` flags
a table as navigation when `matches / rows.length >= 0.5` **and** `rows.length >= 3` (the
row floor stops a 1-row table from triggering off a single coincidental duplicate).
Computed for prod and staging independently — no re-crawl, it only needs headings and
tables already in the corpus.

**Suppressed entirely**, not merely cleared like the structural-noise fixes below: the
table's own id and every one of its sibling rows' ids go into `tocNoiseIds`, checked
first in `noiseSubject` — a confirmed table of contents never surfaces under any
relation (`same`/`changed`/`moved`/`dropped`/`added`), the same way person/contact noise
never does.

### Extended to non-table nav chrome: compound "Label - Label" paragraphs

The table rule above only examines `blockType === 'table'`. A validation pass over the
report found the same phenomenon without a table: prod's RTI Act page has a rail of
`<div class="menuButton"><a href="#anchor">Label</a></div>` in-page jump-links (confirmed
live via `curl`), two of which live in adjacent one-line `<p>` tags that the walker's
short-run merge glues into one `paragraph` block — `"Disclosure Policy - Disclosure
Log"` (`prod:prod-righttoinfoact:86`). Neither fragment is typed `heading` on *this*
page (its section titles are plain paragraphs, never promoted), but staging's redesign
has a real `heading` reading exactly `"Disclosure Policy"` on the page this prod block
best-matches — proof the block is a label pair, not a fact.

Reuses the table rule's heading-overlap signal, checked against **both** the prod
block's own page headings *and* the heading set of whichever staging page it best
matches (via the already-computed candidate `pairs`, before assignment) — the natural
place a redesign's real heading for the same topic would land, since this page's own
headings alone would find nothing. Deliberately narrower than the table rule:

- Only `paragraph`/`listitem` blocks (never `heading` — already real content there).
- Requires ≥ 2 segments after splitting on `" - "` or `"/"` (the same separator the
  slash-decomposition fix below uses) — one fragment can't be "almost entirely"
  anything.
- Each segment must be short (≤ 6 tokens) — a shape check for "looks like a section
  label," not an unbounded split; ordinary prose with an incidental dash won't produce
  short label-shaped segments on both sides (verified: a "rates rose - inflation
  remained a concern throughout the year" style sentence fails this on its own, since
  real prose clauses run longer than 6 tokens).
- Defers to the existing person/contact noise rule per segment first — a name-bearing
  segment (e.g. `"Executive Directors - Departments - Shri Vivek Deep"`, confirmed live)
  is already fully suppressed via `isRosterOrContactNoise`'s honorific match regardless,
  so this refusal keeps the new mechanism scoped strictly to nav/label chrome and
  prevents the two suppression paths from silently diverging later.
- Compares normalized text equality against the heading set, not a cosine score — can't
  be fooled by a coincidentally-similar but different heading.

"Disclosure Log" itself (the other half of the pair) has no heading anywhere in
staging — a genuine, separate content gap — but suppressing this compound block doesn't
hide it: the real disclosure-log prose lives in a different, adjacent prod block that
keeps surfacing as its own independent finding.

## Universal rule: table content is row/column/value only, never structure

Two tables (or two rows) are the SAME content if their row/column/value combinations
match — column order, extra/missing structural columns (serial numbers), header wording,
and whole-table-string vs. per-row rendering are all structure, never content. This is a
standing rule (`src/match/pipeline.ts`'s assigned-pair loop, `src/match/text.ts`'s
`canonicalRowValues()`/`setsEqual()`), not a special case for any specific table.

**Column KEYS are dropped from the comparison; only VALUES matter, grouped per row.**
Verified against real data that keys can't be the join point: the Sitting Fees table's
identical column reads `"Type of the Meetings"` on prod and `"Type of the Meeting"` on
staging, `"Halting allowance..."` vs `"Halting Allowance..."` — different
pluralization/capitalization for the same field, not an edge case. The VALUES, once the
serial-number column is dropped, are byte-identical: prod `['1.', 'Central Board',
'60,000', '3,750']` → drop `'1.'` → `['Central Board', '60,000', '3,750']` matches
staging's `['Central Board', '60,000', '3,750']` exactly. Values stay grouped per ROW
(never pooled across the whole table) — that's what keeps "row" a real boundary even
though "column" collapses to "some value in this row" rather than a named slot.

**Serial/ordinal columns are detected by VALUE PATTERN, not by column name.** A column is
ordinal if, across every row of a table, its value (with `.`/whitespace stripped) equals
the row's own 1-based position. Confirmed both `'1.', '2.', '3.'` (under `Sr. No.`) and
bare `'1', '2', '3'` (under `Sl.No.`) in the real corpus — a name denylist would miss
variants and reintroduce the exact per-table special-casing this rule exists to
eliminate. Table blocks are grouped with their own sibling rows independently on **each**
side (prod and staging are unrelated corpora with unrelated tables).

**This is an equality test on pairs the embedding/lex scorer already proposed** — it can
only *reclassify* an existing candidate pair to `same`, never manufacture one, which
bounds the false-positive risk to "two already-candidate rows whose value sets
coincidentally match exactly." Measured effect on the 10-page corpus: exactly the 3
Sitting Fees rows moved `changed` → `same`; nothing else in the corpus changed bucket.

**Why this doesn't touch the table-vs-its-own-rows containment check below.** That check
(`explainedByRow`) compares a table's own line against its OWN sibling row — same
extraction, same side, no cross-corpus wording mismatch to guard against. It deliberately
keeps using the row's full TEXT (keys included), not the value-only fingerprint: some
prod tables use the header words themselves AS column keys (e.g. a "Local Boards" table
where `"NORTHERN AREA"` is a column *name*, not a value) — dropping keys there would
break exactly the case it fixes. The two mechanisms solve different problems and are
correct to use different bases for comparison.

## Table findings: serialization noise vs. a genuinely missing line

Two related defects, both traced to the same root cause and fixed together
(`src/match/pipeline.ts`, `src/match/noise.ts`).

**A table's `wholeText` is not sentence-shaped — treat it as one atomic string and two
things go wrong in OPPOSITE directions:**

1. **A structural difference reads as a content change.** The "Sitting Fees and Halting
   Allowance" table showed 4 "missing" lines even though every fee amount was identical —
   prod's table has an extra "Sr. No." column staging doesn't. Naive `sentences()`
   (period-based) fused the serial-number digit ("1.", "2.") with adjacent row text into
   chunks that align with nothing in staging, even though the row's OWN block (`table-row`)
   had already matched fine independently (just below `tauHigh`, because of the extra key).
2. **A genuinely missing line gets buried by noise elsewhere in the same block.** A "Local
   Boards not functioning due to lack of quorum" footnote was glued, in the SAME `wholeText`,
   next to member addresses. The whole-block noise check (`isRosterOrContactNoise`) saw
   `"Address:"` *somewhere* in that ~2500-character string and discarded the **entire**
   finding — footnote included — even though `coverage()`'s own per-line check had already
   correctly separated the two.

**Fix — split a table's `wholeText` on NEWLINE, not on prose sentences.** `extractFromGrid`
(`src/extract/tables.ts`) builds `wholeText` as `[caption, headerLine, ...rowLines,
...notes].join('\n')` — one complete row/note per line, by construction. That's the correct
structural boundary. Splitting on newline instead of periods keeps each line whole (a
`"Dr. Poonam Gupta Deputy Governor..."` roster line stays together, rather than shattering
at `"Dr."`'s own period into two harmless-looking fragments), which fixes noise detection
AND coverage at once. This is scoped to `blockType === 'table'` only — see below for why.

**Then, per-line containment against matched sibling rows.** For each line coverage()
still calls "missing," check whether a MATCHED sibling `table-row` block's own text already
explains most of that line's vocabulary (containment: what fraction of the line's tokens
appear in the row's text — NOT symmetric jaccard, which under-scores a short header line
against a much longer row). If so, the line is redundant with that row — clear it. If not,
keep it. Verified live on the quorum case: the table's own header line scored **0.80**
containment against its matched row (cleared) while the footnote scored **0.17** (kept) —
a clean split. This is genuinely per-LINE, not "all rows matched → clear everything": a
table can have some rows matched and still carry an independent, real gap at the same time.

**Why the noise-scoping is `table`-only, not universal.** The natural instinct is to trust
`droppedSentences` over the whole block for every relation — it's already been through
`coverage()`'s per-unit noise check. Tried it broadly first and it was a real regression:
prose `sentences()` fragments on ANY period, so an honorific gets cut from its name
(`"Dr. Poonam Gupta..."` → `"Dr."` + `"Poonam Gupta..."`, neither half alone matches the
honorific pattern) — that leaked **~90 names and phone numbers** into the report across
`table-row` and `paragraph` blocks on this corpus alone. A `paragraph` or a single
`table-row` block IS meant to be one atomic entity; splitting it further doesn't correspond
to a real structural boundary the way a table's newline-joined rows do. Every other
blockType keeps the original whole-block judgment. Regression tests for both directions
(the table case AND the accepted paragraph tradeoff — now updated, see the I2 note below)
live in `test/match.test.ts`.

### Extended: a bare column-header line clears even when NO sibling row matched

The `explainedByRow` post-pass above reconciles a dropped table LINE against its own
**matched** sibling rows. Its opening guard `if (!matchedRowTexts.length) continue;` gives
up entirely when zero rows matched — and that left a whole class of phantom findings. Root
cause + evidence: the three "Central Board of Directors" tables
(`prod:prod-aboutusdisplay:29`, `:52`, `prod:prod-aboutusdisplay-pg-central-htm:0`) have
data rows that are **all suppressed personnel** (`"Shri Sanjay Malhotra Governor"`, `"Ms.
Revathy Iyer"`, …). No row ever enters `usedProd` (they score under `tauLow`, or their
staging card counterpart gets `reuseThreshold`-locked by the first page's copy of the
table), so the guard `continue`s and the table's bare column-header line `"Section of RBI
Act | Sr. No. | Name"` surfaces as a `dropped`/`high` finding — pure structure reported as
missing content, on three pages.

**Fix (`src/match/pipeline.ts`, the `matchedRowTexts.length === 0` branch):** instead of
giving up, fall back to a **pure-structure** test built from the table's own sibling rows'
column **KEYS**. Build the vocabulary of key tokens across every sibling row
(`structuralVocabOf`), and clear a dropped line only when **every** one of its tokens is in
that vocabulary (`isPureStructureLine`). A column-header line is, by construction, exactly
the keys joined by `" | "`, so all its tokens are structural; the appointment-basis values
(`8 (1) (a)`) and the names live in the ROWS, never the header, so one value token defeats
the test.

**Why scoped this way / the hard fence.** Clearing the header loses nothing reportable: the
`Section of RBI Act` appointment-basis *values* are genuine content staging's card view
drops, but they live on the **person rows the user's policy already suppresses** — the fix
must not (and does not) resurrect them. The every-token-is-a-column-key requirement is the
fence: the **Local-Boards quorum footnote** (`"*The four Local Boards are not functioning
due to lack of quorum…"`, glued into the `prod:prod-aboutusdisplay:50` roster table) carries
value tokens (`functioning`, `quorum`, `lack`) absent from any column key, so it does **not**
clear and still surfaces. Deliberately excludes caption tokens (a caption carries real words
like `appointed`/`1934` that would widen the clear past pure structure). This only ever
*removes* an already-reported line, never manufactures a match. Regression test:
`test/match.test.ts` → *"I1: a bare column-header line clears even with zero matched rows,
while a real footnote survives"*.

**Measured effect (`output/run1`, no re-crawl):** the 3 `"Section of RBI Act | Sr. No. |
Name"` HIGH findings dropped out entirely; additionally the CAFRAL/IGIDR institutes table
(`prod:prod-aboutusdisplay:132`) shed its phantom `"Sl.No. | Institutes | Description"`
header line while correctly keeping its 4 genuine data rows (the header is pure structure;
the rows carry real, genuinely-missing content). No other finding moved.

## Two more literal-matching gaps found by a validation pass over the report

A pass that checked every current "missing content" finding against the live prod pages
and the staging corpus (not just the nearest-candidate shown in the report) surfaced two
further gaps in the verbatim-presence fallback (`isVerbatimPresent()`, `src/match/text.ts`).

**The 4-token floor refused genuinely-verbatim short table lines.** A table's newline-split
lines (see above) are a narrower, safer corpus than free prose — the 4-token floor's
purpose (guarding against prose collisions) doesn't really apply there. Confirmed live:
prod's Organisation Structure table wholeText splits into `"Download Organisation Chart"`
and `"PDF (231 kb)"`, each only 3 tokens, refused outright by the default floor even though
staging genuinely has `"Download Organisation Chart PDF (231 KB)"` verbatim. Fix:
`isVerbatimPresent()` takes an optional `minTokens` override (default unchanged at 4 for
every other caller); `coverage()`'s table-line path passes `TABLE_LINE_MIN_TOKENS = 2` —
lowered, not removed, so single-token noise is still refused, and table lines are a much
narrower corpus than prose so short-fragment collisions are far less likely there.
**Known interaction:** on the current corpus this specific example still doesn't clear,
*not* because this fix is wrong — the staging text is `"...Executive
DirectorsDownload Organisation Chart PDF (231 KB)"`, glued with no separator by the
concatenation bug above, so `tokens()` fuses `"directorsdownload"` into one token and
`"download"` never exists standalone in the haystack. Confirmed by unit-testing
`isVerbatimPresent()` directly against clean, correctly-spaced text — the fix itself is
correct; this residual case will very likely clear on its own once the concatenation bug
gets its own fix and staging is re-crawled.

**Slash-joined dual-facts don't decompose for coverage matching.** `sentences()`
deliberately never splits on `/` (real prose legitimately uses it — dates, "and/or" — a
global split would mangle those elsewhere), so a prod string like `"Public Debt Act,
1944/Government Securities Act, 2006"` stays one unit for coverage purposes even though
staging genuinely carries it as two **separate** listitems, each individually present.
Fixed as a fallback tier in `coverage()` (`slashSplitCovered`), same spirit as the
label-stripped verbatim retry, not by changing `sentences()` globally: split on `/`, and
treat the original as covered only if **every** half is independently verbatim-present or
cosine-covered, **and** each half is a "real fragment" (≥ 2 tokens). That floor is what
keeps a genuine partial gap from being hidden — the other confirmed example,
`"Branches/Regional Offices"`, has `"Regional Offices"` present in staging but
`"Branches"` nowhere at all; `"Branches"` alone is 1 token, fails the real-fragment check,
so the split is refused and the line correctly stays reported as missing.

## Validation of the depth-1 crawl (46 newly-discovered prod pages)

Two agents spot-validated the ~750 findings on the biggest newly-discovered pages after the
depth-1 discovery fix landed, plus a regression check on two pages already validated in the
prior pass. No regression found — `aboutusdisplay.aspx?pg=Depts.htm` and `bs_nsdpdisplay.aspx`
held their same TRUE_MISSING/FALSE_POSITIVE ratios. Two new bugs found and fixed:

- **Table rows split across multiple `<table>` elements defeated ordinal-column detection** —
  ✅ **FIXED** (match-time). `ordinalKeysOf()` (`src/match/pipeline.ts`) required a serial-number
  column's value to equal the row's own 1-based position (`row 0 → "1"`). Confirmed live:
  `citichart.aspx` renders one Citizen's Charter as 11 separate per-department `<table>`s (own
  caption each), and the serial column **continues** from the previous table (table 0: 1-9,
  table 1: 10-20, ...) rather than restarting — so only table 0's serial column was recognized as
  ordinal and excluded from the row fingerprint; every later table kept its serial value IN the
  fingerprint, which could then never equal staging's single combined table (numbered 1-213
  straight through, correctly ordinal-excluded). Result: 202 of 213 genuinely-identical rows
  reported "missing" purely from this mismatch. Fixed by detecting a column as ordinal when its
  values form a run of **consecutive integers from any starting point**, not only "starts at 1 at
  row 0" — a strict superset of the old check, so nothing that passed before stops passing.
  Measured: 162 of `citichart.aspx`'s 169 findings cleared (the remaining 7 are genuine — 4 rows
  confirmed absent from staging entirely, 2 single-row tables where a lone value can't prove a
  sequence, 1 more genuine gap), zero new findings introduced sitewide.
- **Site-wide nav/footer chrome duplicated as a "finding" on every page carrying it** — ✅
  **FIXED** (match-time). Sidebar mega-menu items, the browser-support notice, "Website last
  updated date:", and the accessibility footer are extracted as their own prod blocks on every
  page and diffed like content. Confirmed live: with headings excluded, the exact-text-by-page-
  count histogram has a clean gap on this corpus — nothing legitimate repeats past 4 pages, then
  116 distinct chrome strings all repeat on 13-15 pages, every single one of them chrome (verified
  by inspecting the full list). Fixed with a `crossPageChromeIds` noise set in `reconcile()`
  (`src/match/pipeline.ts`), unconditional like `deadPageIds` above: a prod block's text appearing
  on ≥8 distinct pages (paragraph/listitem/etc., **not** table/table-row — already covered by the
  row-fingerprint machinery above) is chrome, never content. The threshold sits with margin on
  both sides of the observed gap (max legitimate repeat 4, min chrome repeat 13). Measured: 261
  findings removed, zero new ones, and confirmed the excluded `table-row` case ("Departments",
  "Reports", etc.) was already fully handled by the existing table-noise logic — no gap left.
- Also confirmed still open, not fixed this round: staging pagination on `/legal-framework/rules`
  and `/legal-framework/regulations` — only page 1 of a "1 2 Next" listing was crawled, so some
  `rules.aspx`/`regulations.aspx` TRUE_MISSING verdicts may be uncrawled page 2, not real gaps.
  And a trailing `| NNN kb` file-size suffix baked into notification/circular titles defeats exact
  matching for items that do exist elsewhere (staging's homepage "What's New" feed) — worth
  stripping such annotations before scoring, not just at display time.

## Full-site validation pass (1566 → findings, every page checked, not sampled)

A 10-agent validation pass exhaustively checked every finding on the first full-site
crawl (86 pages) against the live prod page and the *entire* staging corpus (not just
the nearest-candidate URL). Fixed this round, in order of impact:

- **A whole-sentence 3-token verbatim floor refused genuine short-label matches** — ✅
  **FIXED** (match-time). Same root cause as the table-line floor above, for prose: a
  short nav-label sentence ("RBI Monetary Museum", "Citizen's Charter", "External
  Research Schemes") that exists verbatim on some OTHER staging page was refused by
  `isVerbatimPresent()`'s default 4-token floor simply because the whole sentence has
  only 3 tokens. Fixed by lowering the floor to 3 for sentences with **no digit and no
  slash** (`SHORT_LABEL_MIN_TOKENS`, `src/match/pipeline.ts`) — digits repeat by pure
  coincidence across an unrelated corpus ("4 per cent." spuriously matched an unrelated
  monetary-policy figure), and slash-joined phrases already get a correct per-half
  verdict from `slashSplitCovered` that a naive whole-string check would silently
  overturn. Measured against the full-site run: flips exactly 81 findings, all
  confirmed genuine, zero new/unintended changes.
- **Dead/soft-404 legacy pages crawled and diffed as if they had real content** — ✅
  **FIXED** (match-time). 13 prod URLs (the `ic_banknotes_*`/`ic_coins_*` family plus
  `ic_banknotes.aspx`, `bs_rbiscorepurpose.aspx`, `timlines.aspx`,
  `draftnotificationsguildelines20.aspx`) return HTTP 200 but actually redirect to the
  site's generic ASP.NET error page — confirmed every block on all 13 is nav/footer
  chrome plus the literal sentinel *"Sorry for your inconvenience. The file you are
  looking for is not available or misspelled."* Diffing that chrome against staging's
  differently-worded nav produced 260 zero-signal findings sitewide. Fixed with a
  `deadPageIds` noise set in `reconcile()` (`src/match/pipeline.ts`) — any block
  containing the sentinel marks its **whole page** as noise, unconditionally, the same
  way a confirmed table-of-contents is suppressed. Measured: exactly 260 findings
  removed, zero new ones.
- **A table's rows are extracted TWICE — once as a whole-table blob, once per row** — ✅
  **FIXED IN CODE, PENDING RE-CRAWL** (extraction change). `buildBlocks`
  (`src/extract/walker.ts`) always pushed a `table` block carrying the FULL
  serialization (caption + header + every row line + notes) *and* a `table-row` block
  per row — both entered the matcher independently, so one genuinely-missing table was
  reported once per row PLUS once more for the table-level blob restating the same rows
  (confirmed live: `ms_banks.aspx`'s "35 findings" are one 34-row historical-bank table
  counted 35 times over; `mc_republic.aspx` had 32 of 96 findings as pure duplicates).
  Fixed by adding `notes` to `TableExtract` (`src/extract/tables.ts`) and, in
  `buildBlocks`, only pushing the FULL wholeText blob when there are no separately
  extracted rows (the row-extractor genuinely couldn't parse it) — otherwise the
  table-level block carries only what the rows don't (`caption` + `notes`), so the two
  representations never overlap. New tests in `test/extract.test.ts`. **This is an
  extraction change — takes effect only on the next crawl**, not applied to the existing
  `output/run1` corpus.
- **`sentences()` fractures "Rs." / "Re." (Indian Rupee abbreviations) as sentence
  boundaries** — ✅ **FIXED** (match-time). Identical mechanism to the honorific-splitting
  problem already solved for table rows (`Dr.` / `Sr. No.`), but the general prose
  splitter (`src/match/text.ts`) had no abbreviation awareness at all — `"...for Rs.
  1000 denomination..."` fractured into `"...for Rs."` + `"1000 denomination..."`, two
  fragments that independently fail coverage even when the whole sentence is genuinely
  present. Fixed with a narrow, measured guard (`NO_SPLIT_AFTER_RE`) scoped to exactly
  the two abbreviations confirmed live, not a broad abbreviation list. Effect on the
  full-site corpus: total dropped-sentence count fell from 3,212 to 2,801 as fragments
  correctly re-merged into complete sentences (same real gaps, more precise findings).
- **Staging discovery never followed a link past `/toc` (hub→detail gap)** — ✅ **FIXED
  IN CODE, PENDING RE-CRAWL** (this is the single biggest lever found this round).
  `discoverStaging` (`src/discover/stagingDiscovery.ts`) visited exactly one page,
  `/toc`, and never followed links found on the pages it discovered — the file's own
  prior comment called this out as a "v1 enhancement," never implemented. Consequence:
  any staging content living one hop below a hub `/toc` links to only once was never
  crawled at all — not mismatched, not reworded, **never fetched**. Confirmed: `/rbi-
  museum`'s own on-page nav names sub-pages (coinage eras, British India issues,
  individual princely-state histories) matching several prod pages that validation
  called "genuine content gap," but those staging sub-pages have zero blocks in the
  corpus; same for `/monetary-policy/statements` and `/monetary-policy/speeches` (hub
  pages with no individual dated transcript page ever crawled). **This means a real
  slice of what this validation pass called TRUE_MISSING may actually be
  never-crawled, not genuinely removed** — re-crawl staging and re-validate the
  historical/museum-content pages before trusting those verdicts. Fixed by making
  discovery follow links on every discovered `content`-classed page one hop deeper
  (`maxHops`, default 1), tagging newly found pages `discoveredVia: 'hub-link'` (a value
  the schema already reserved for this). **Extraction/crawl change — requires re-running
  the staging crawl lane to take effect**; not verifiable against the existing corpus
  since it changes what gets visited during a live crawl.

Confirmed but **not yet fixed** (documented for a future pass):

- **Date-format mismatch defeats matching for date-prefixed list titles** — prod writes
  "Feb 16, 2024", staging's redesign writes "16 February 2024" for the exact same FAQ
  titles — confirmed 18 of 77 findings on `faqdisplay.aspx` are false positives purely
  from this formatting difference. Would need date-token normalization to a canonical
  form before lexical/literal comparison for list/table-item content.
- **Sentence-to-paragraph granularity gap, even with CORRECT page-pairing** — on
  `aboutusdisplay.aspx?pg=Depts.htm` (227 findings, the largest single page), ~57% of the
  42 confirmed false positives had the matcher already pointing at the *right* staging
  page — the prod bullet ("Regulation of payment and settlement systems") is a short
  list-item label, and the correct staging page restates the same fact as a clause
  embedded inside a long flowing paragraph. Per-sentence cosine similarity against
  `stagingSentVecs` apparently dilutes too far when one side is a compact noun-phrase and
  the other is a clause inside a 3-4 sentence paragraph. A safe fix needs measuring
  carefully — this codebase has already rejected one fuzzy-matching approach
  (token-SET containment) for producing exactly this kind of false coverage, so any fix
  here needs the same blast-radius rigor before landing.
- **Interactive-widget pages are snapshotted in only their default UI state** —
  `aboutusdisplay.aspx?pg=Offices.htm` maps to a city-picker map component; the crawl
  only captured whichever city loads by default (Mumbai), so the other ~33 offices'
  addresses were never in scope. Distinct from the hub-link gap above (same URL,
  different client-side state, not a missing link) — will recur on any staging page
  built as tabs/accordions/pickers. No generic fix identified yet.
- **Rare: a staging sentence-merge (comma+conjunction instead of period) dilutes
  per-sentence coverage** — one confirmed instance (`project1.aspx`): prod's period-
  separated sentence got fused into staging's via ", and" instead of ". It", so the
  per-sentence embedding for the tail clause was diluted by the unrelated leading clause,
  and the literal check failed since "It is" never appears verbatim. The finding's own
  `wordDiff` shows the content as `equal` — i.e. it contradicts its own verdict. Scanned
  the whole site for this signature and found only this one case — noted, not fixed,
  given how rare it is.
- **Minor extraction glitches, not investigated further**: some prod table cells are
  missing a separating space when concatenated (`"5 gmCircular16 mm"`), a smaller cousin
  of the DOM-concatenation bug already fixed on the staging/browser side, but here on the
  prod/cheerio table-extraction path; a CTA prefix ("Click here for Profile") isn't
  stripped before the dropped-sentence check the way short labels are; and
  `bs_viewcontent.aspx` (a one-off dated transcript viewer) is absent from
  `classifyUrl.ts`'s `PROD_ARCHIVE` list even though structurally identical to pages that
  already are.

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
