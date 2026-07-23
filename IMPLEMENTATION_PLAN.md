# Scrubble — Automated Prod↔Staging Content Parity Checker

> **How to use this document.** This is a complete, self-contained implementation spec for **Scrubble**, a QA tool that verifies textual **content parity** between a production website and its redesigned staging counterpart (same CRM data, different UI). It is written to be handed to any engineer or AI coding agent and implemented **without further context** from the conversation that produced it — architecture, module layout, schemas, algorithms, the hardening decisions, cost model, and acceptance tests are all below.
>
> **Target stack:** Node ≥ 20, TypeScript, Playwright (library mode), `@anthropic-ai/sdk`. **Verify at build time:** the Anthropic structured-output API surface and the exact `claude-haiku-4-5-20251001` / `claude-sonnet-5` model IDs against current docs (confirmed as of 2026-07, but the API evolves). **Secrets** (`ANTHROPIC_API_KEY`, any staging-auth vars) come from env, never committed.
>
> **Suggested reading order for an implementer:** Context → Architecture → Components 1–4 (the meat) → Build phases → Verification → Definition of done.

## Context

**Problem.** Production runs the current website; the dev team is building a redesigned **staging** site with an elevated UI. Both render from the **same CRM data source**, so the *content* of each page must be identical even though the *design/DOM/layout* differs (e.g. the About page gets a new look but the same copy). Staging is under active development with **hundreds of pages**, so every release risks silently dropping, altering, or truncating content.

**Why this is needed.** Manual page-by-page verification doesn't scale. We need an automated, repeatable system that, given the two base URLs plus a mapping of page pairs, tells QA **which pages have real content differences** while ignoring the intentional design changes.

**Outcome.** A TypeScript CLI (`scrubble`) that (1) captures the entire visible text of each prod/staging page pair with a real browser, (2) runs a **deterministic line-diff** to find every textual change and uses an LLM to **classify** each change as real-content vs design/dynamic/reordering, and (3) emits an HTML + JSON report. It runs **on demand or on a schedule** (not as a blocking CI gate). Cross-run caching + a baseline keep it cheap and low-noise across frequent releases.

This plan was hardened against a two-agent adversarial runtime review; the review's fixes are integrated below. All Anthropic-API claims it relied on were verified against current docs (structured outputs, model IDs, Sonnet-5 temperature/thinking rules, cache floors, pricing — 6/6 confirmed).

## Locked decisions

| Decision | Choice |
|---|---|
| Stack | **Playwright + TypeScript** (Node ≥ 20), Playwright as a **library** (not the test runner) |
| Comparison | **Deterministic line-diff + AI classification** — code finds every textual delta; LLM judges only changed regions (real-content vs design/dynamic/reorder) |
| Page mapping | **Mapping file** of prod↔staging URL pairs (paths differ between sites) |
| Content scope | **Entire visible page text** (incl. header/nav/footer), with global-chrome diffs grouped/maskable |
| Hidden content | **Auto-expand** accordions/tabs/`<details>`/read-more before capture (tab-aware, click-guarded) |
| Execution | **Manual / scheduled** runs producing reports — not a blocking dev-pipeline gate |
| Privacy | Standard Anthropic API; flag DPA/zero-retention to the team; cache stores only `hash→verdict` and artifacts scrub raw text (pages assumed public marketing/CRM content) |
| LLM | Default **Claude Haiku 4.5** (`claude-haiku-4-5-20251001`); escalate uncertain/major deltas to **Claude Sonnet 5** (`claude-sonnet-5`). Key via `ANTHROPIC_API_KEY` |

## Architecture

```
mapping.(csv|json) ─┐
scrubble.config.json ┼─▶ Load+validate ─▶ CAPTURE (Playwright pool) ─▶ COMPARE (diff + AI) ─▶ REPORT
--prod-base/--staging-base ┘  per pair: goto→expand→stabilize→        per pair: line-diff → if no
env (auth, API key)           incremental-extract→normalize→hash      delta MATCH($0); else LLM
                                        │                              classifies changed regions
                                 output/<runId>/manifest.json ─────────────────┘
                                 (normalized text + status = handoff)   → report.html + results.json (+junit.xml)
```

Capture never compares; it produces normalized text + a **status** per side. Compare only runs when **both** sides captured OK (a staging 404 is reported as "page not built", not a content diff).

## Project structure & dependencies

```
scrubble/
  package.json  tsconfig.json  scrubble.config.json  .env.example
  mapping/pages.csv|json
  src/
    cli.ts                                   # util.parseArgs → load → run → exit code
    config/{schema.ts,loadConfig.ts,loadMapping.ts}
    browser/{pool.ts,auth.ts,routes.ts,stabilize.ts,expand.ts}
    capture/{capturePage.ts,extract.injected.ts,normalize.ts,masks.ts,stability.ts}
    compare/{diff.ts,judge.ts,schema.ts,cache.ts,baseline.ts}
    orchestrator/{runCapture.ts,runCompare.ts,rateLimiter.ts,backoff.ts,taxonomy.ts}
    report/{results.ts,html.ts,junit.ts}
    util/{hash.ts,logger.ts}
  output/                                    # gitignored run artifacts
```

**Runtime deps (minimal):** `playwright`, `@anthropic-ai/sdk`, `zod`, `csv-parse`, `p-limit`, and a line-diff lib (`diff` / Myers). **Dev:** `typescript`, `tsx`, `@types/node`. Node built-ins for CLI (`util.parseArgs`), env (`node --env-file`), hashing (`node:crypto`).

**CLI surface:**
```
scrubble run --mapping mapping/pages.csv --out output \
  --prod-base https://www.example.com --staging-base https://staging.example.com \
  --concurrency 4 --tier --cache-dir .scrubble-cache --baseline baseline.json \
  [--only-tags critical] [--changed-only] [--junit]
# phases: scrubble capture | scrubble compare | scrubble report
# helpers: scrubble baseline accept --from results.json | scrubble estimate --mapping ...
```

## Component 1 — Mapping file (input contract)

Both CSV and JSON normalize to one zod-validated model:

```ts
MappingEntry = {
  id: string,               // filesystem-safe; names the artifact
  name?: string,
  prodUrl: string,          // absolute or path ("/about") resolved against --prod-base
  stagingUrl: string,
  tags?: string[],          // e.g. ["critical","wip"] for --only-tags / --skip-tags
  skip?: boolean,
  prodIgnore?: string[],    // CSS selectors — SIDE-SPECIFIC (DOMs differ)
  stagingIgnore?: string[],
  ignoreText?: string[],    // regex strings — DOM-agnostic mask, applied to BOTH sides
  waitForSelector?: { prod?: string, staging?: string },  // positive readiness anchor (encouraged for SPA)
}
```
CSV header: `id,name,prodUrl,stagingUrl,tags,skip,prodIgnore,stagingIgnore,ignoreText`; multi-value cells use `|`. **Lenient by default** (bad/duplicate rows → `SKIPPED` with reason); `--strict-mapping` makes them hard failures. Hard-fail only on unparseable file or zero valid rows. `ignoreText` (regex on normalized text) is the primary mask since it works identically on both differing DOMs.

## Component 2 — Capture layer (Playwright) — hardened

**Context per side:** fixed viewport `1366×900`, `locale:'en-US'`, `timezoneId:'UTC'`, `reducedMotion:'reduce'`. **Default to a real Chrome UA** (custom `Scrubble-QA` marker sent as a header, not the UA string — a custom UA is more likely to trip a WAF). **Pin locale+timezone identically on both sides** so geo/locale never fabricates currency/date diffs. **Fresh context per pair** (avoid state leakage); watch heap over long runs.

**Extraction — custom in-browser walker** (`extract.injected.ts`), not `innerText`:
- Reads **raw `Text.nodeValue`** so CSS `text-transform:uppercase` does not create false case diffs.
- Visibility gate via `Element.checkVisibility({ opacityProperty:true, visibilityProperty:true, contentVisibilityAuto:true })` — **options are mandatory**; the argless default does *not* filter `opacity:0`/`visibility:hidden`. `checkVisibility` does **not** detect off-screen/occluded elements, so add a **geometry gate** (`getBoundingClientRect` width/height > 0), exclude known fixed-overlay containers (sticky headers, chat bubbles), and **freeze carousels to their first slide or mask them** (carousels keep all slides in the DOM → duplicated/rotating text).
- Excludes `script/style/noscript/template/head`, `[hidden]`, `[aria-hidden=true]`, `.sr-only`. Strips zero-width **and Private-Use-Area** codepoints (icon fonts). Pierces open shadow DOM; same-origin iframes per-frame; cross-origin iframes excluded. Known blind spots (documented): `::before/::after` content, text baked into images/canvas.
- **Incremental extraction during scroll**: run the walker at each scroll step and **union+dedupe lines** — required so **virtualized/windowed lists** (react-window/virtua that unmount off-screen rows) aren't truncated to the last window. Emits an ordered visible-line array.

**Auto-expand before extract** (`expand.ts`) — tab-aware and click-guarded:
- **Accordions/`<details>`/read-more:** open in place.
- **Tabs (mutually exclusive):** iterate panels — activate tab → extract that panel's lines → accumulate — instead of click-all-then-extract-once (which would keep only the last tab).
- **Guard every click:** record `location.href`, click with a short timeout, assert URL unchanged **and** `aria-expanded` flipped to `true`; if the URL changed, roll back / abort and flag `OK_WITH_WARNINGS`. Block navigation during expand. Cap total clicks. **Record the expand-action list per side** so the report can surface prod-vs-staging expansion asymmetry.

**Stabilization** (`stabilize.ts`): `goto(domcontentloaded)` capturing status/redirects immediately → dismiss consent/GDPR banners (configurable, also added to drop list) → auto-scroll (capped for infinite scroll) → **poll the hash of masked/normalized text** (not raw body length — raw length false-positives on skeleton loaders and never settles on tickers) until unchanged ~500ms → optional per-page `waitForSelector` positive anchor. Neutralize `aria-live` regions and known tickers before polling. Kill CSS animations via `addInitScript`; note JS-driven carousels need masking/freezing, not just CSS. Detect never-stable → `OK_WITH_WARNINGS(dom-never-stable)`. Optional `context.route(...abort())` to block analytics/chat/ads for determinism.

**Determinism & data drift** (`stability.ts`): **double-capture stability check ON by default** — capture each side twice; any region differing across the two same-side loads is auto-flagged/masked (catches client nondeterinism, rotating content, and CRM/CDN drift). Compute an **order-insensitive secondary hash** (sorted lines) so reordered-but-identical content still short-circuits to MATCH and doesn't thrash the cache.

**Dynamic content & experiments** (`masks.ts`): typed regex masks convert volatile values to tokens on **both** sides (relative time, clock/ISO dates, counters, CSRF/nonce). **Do not** mask prices (CRM content). **Pin experiment/personalization cookies and force a known A/B variant on both sides** (first-class config) — bucketing differences are legit content diffs no regex can fix, and double-capture won't catch a sticky variant.

**Concurrency, auth, taxonomy** (`runCapture.ts`, `auth.ts`, `taxonomy.ts`): one headless Browser; worker pool (default 4); **unit of work = a pair** (prod then staging back-to-back → minimizes mid-run CRM edits showing as diffs); **per-host token-bucket rate limiter** (stricter for prod). Timeouts (nav 30s, hard per-capture 60s via `Promise.race`); retries×2 with backoff for transient failures (never retry 404). Auth env-driven, per-side, default off (basic / header / cookie preview-bypass / form-login→storageState); **check token TTL and re-auth mid-run** so a long run doesn't mass-fail on expiry; for prod behind Cloudflare/Akamai, plan for `--disable-blink-features=AutomationControlled`/headful/allow-listed egress IP (never solve CAPTCHAs). Failure taxonomy drives whether compare runs: `OK` · `OK_WITH_WARNINGS` · `NAV_FAILED{NOT_FOUND|SERVER_ERROR|AUTH_REQUIRED|TIMEOUT|UNEXPECTED_REDIRECT}` · `EMPTY_EXTRACTION` (2xx but no text → bot-block/blank SPA) · `SKIPPED` · `ERROR`. Each side writes a `CaptureRecord` (finalUrl, status, redirect chain, normalized text, textHash, sortedHash, warnings, expand actions, timings, optional screenshot on failure/volatility). A sorted `manifest.json` is the handoff.

## Component 3 — Diff + AI classification layer

The core change from a naive design: **deterministic diff finds the changes; the LLM only judges them.** This makes missed regressions structurally impossible (a textual change always produces a delta) and makes the LLM's job reliable (classify a bounded region, not hunt a needle in a blob).

**Pipeline per pair** (`compare/`):
1. If either side ≠ `OK`/`OK_WITH_WARNINGS` → `status: ERROR` (page-not-built etc.), no LLM.
2. **Exact-hash short-circuit** — normalized prod hash == staging hash → `MATCH ($0)`.
3. **Order-insensitive short-circuit** — sorted-line hashes equal → `MATCH (reordered) ($0)`.
4. **Deterministic line-diff** (`diff.ts`, LCS/Myers over normalized visible lines, masks applied) → aligned deltas. Alignment is content-based (match on equal lines/headings, diff the gaps) — **not** positional index alignment, which cascades false added/removed on any insert.
5. No deltas → `MATCH ($0)`. Deltas exist → **LLM classifies each changed region** (with local context) as `content_change | design | dynamic | reorder | uncertain`, plus severity.
6. Aggregate: any `content_change` (major) → `MISMATCH`; any `uncertain` and no content_change → `NEEDS_REVIEW`; else `MATCH`.

**LLM call** (`judge.ts`) — Anthropic TS SDK, structured output via `output_config.format` + `zodOutputFormat` (fallback: forced tool-use). Verified gotchas handled: **enum casing is not guaranteed** → compare case-insensitively; branch on `stop_reason` (`refusal`/`max_tokens` → `NEEDS_REVIEW`/retry, never crash or false MISMATCH); validate `parsed_output` non-null; set `max_tokens` generously and cap per-delta quoted text so a many-diff page can't truncate the JSON. Haiku 4.5 uses `temperature:0`. **Sonnet 5 escalation:** omit `temperature` (non-default is rejected) **and send `thinking:{type:"disabled"}` explicitly** — omitting `thinking` silently runs adaptive high-effort thinking at $15/1M out; if accuracy-first, instead bound it with `effort:"low"|"medium"`. Because deltas are small/bounded, per-page `count_tokens` API calls are unnecessary — use a local `chars/4` heuristic.

**Classification schema** (`schema.ts`):
```ts
Verdict = {
  verdict: "MATCH" | "MISMATCH" | "NEEDS_REVIEW",
  confidence: number,                       // clamp [0,1]
  deltas: Array<{
    classification: "content_change" | "design" | "dynamic" | "reorder" | "uncertain",
    region: "header" | "nav" | "main" | "footer" | "unknown",
    prodText: string, stagingText: string,  // from the deterministic diff, capped length
    severity: "minor" | "major",
    note: string,
  }>,
  summary: string,
}
```

**Prompt** (`compare/`): static, versioned system prompt `[PROMPT_VERSION: v1]` (below the cache floor on Haiku, so treat prompt caching as negligible — the cross-run cache is the real lever). It states the two inputs are the same CRM page in two designs; for each supplied delta, classify whether it's a substantive content change vs pure design/whitespace/ordering vs an obviously dynamic value; precision bias (drop-when-unsure → `uncertain`, not a false `content_change`). User message contains the **changed regions with context**, not whole pages.

**Cost control** (`cache.ts`, opt-in but default-on): exact + sorted-hash short-circuits (above); **cross-run cache** keyed `sha256(prodHash|stagingHash|model|PROMPT_VERSION|SCHEMA_VERSION)` → stores `hash→verdict` only (no raw text; PII-safe); **only cache terminal MATCH/MISMATCH** (never `ERROR`; re-derive `NEEDS_REVIEW` or short-TTL it so a transient blip isn't frozen forever); **atomic writes** (temp-file + rename). Model tiering escalates only uncertain/major deltas to Sonnet 5. SDK `maxRetries:~5` with jitter, explicit client timeout, gradual concurrency ramp from cold to avoid 429/acceleration limits.

**Baseline** (`baseline.ts`): key on the **content-hash pair only** (`prodHash+stagingHash`), **not** LLM-derived diff ids (which flap run-to-run). An approved pair downgrades a MISMATCH to `PASS (ACCEPTED)`; any later text change breaks the hash and re-fires it. `scrubble baseline accept` records approvals (who/when/ticket) after human review.

## Component 4 — Reporting & runs (manual / scheduled)

Not a blocking dev-pipeline gate. Two run modes: **on-demand CLI** and a **scheduled sweep** (cron / GitHub Actions `schedule:` / the user's scheduler) that produces a report and optionally posts a summary to Slack/email.

- **`results.json`** — machine source of truth (per-page verdict, confidence, deltas, `evaluated: hash|sorted|cache|model`, cost, status) → feeds history/trends.
- **`report.html`** — self-contained: summary dashboard (pass/fail/review/error counts, cost, cache-hit rate) + per-page table with status pill, verdict, expandable deltas (classification/region/severity badges + side-by-side strings), links to both live URLs; **screenshots linked as separate files, not inlined** (500 rows of data-URIs balloon the file). **Global-chrome grouping:** identical deltas appearing across many pages are grouped as one "likely global chrome change" so a nav/footer edit doesn't read as 500 separate failures. Filter/sort by status/region/severity/classification.
- **`junit.xml`** (opt-in) for anyone who wants a test-panel view.
- **Exit codes** still set for scripting/notifications (`0` clean, `1` content mismatches over `--max-mismatches`/`--fail-on major`, `2` operational errors) — used to drive alerts, not to block merges. NEEDS_REVIEW and operational errors don't count as content failures by default; treat exit-2 as "retry the run."
- **`--changed-only`** capture pre-filter (ETag/conditional-GET/sitemap `lastmod`/lightweight HTML hash) skips the expensive browser render for unchanged pages — the main lever for keeping scheduled sweeps fast (the cross-run cache saves LLM cost but **not** capture time).
- **Artifacts/PII:** don't persist raw page text in the cache; scrub/omit captured text from any uploaded artifact bundle; run the optional PII-scrub pass (if enabled) *before* anything is written to cache/artifacts/API.

## Cost (rough, ~500 pages)

With diff-first, most pages have no delta → `$0`; only changed regions hit the LLM. Cold full Haiku run ≈ **~$3 or less**; tiered adds a little Sonnet for uncertain/major deltas (keep Sonnet thinking disabled/bounded per above). Steady-state with cache + `--changed-only` ≈ **cents**. Caveat (content scope includes chrome): a **global nav/footer change invalidates every page's hash at once** → a cold release that day; mitigated by chrome-grouping and an optional "compare chrome once" mask. `scrubble estimate` projects cost before spending. Capture wall-clock (~45–90 min full, cold) is the real per-run cost — hence `--changed-only` and scheduled (not per-commit) execution.

## Runtime preconditions & risks (from adversarial review)

- **Data parity precondition (loudest):** staging must read the same CRM instance/snapshot as prod at capture time. Stale snapshots, separately-seeded CRMs, or live values captured seconds apart are the **dominant** false-`MISMATCH` source. Mitigations: pair capture back-to-back, double-capture stability gate on by default, and a documented "data-diff tolerance" for known-live fields.
- **Capture nondeterminism kills cache economics** — expand order, virtualization, live regions, carousels must be deterministic (fixes above) or hashes flap and the cache thrashes.
- **Anti-bot/auth:** long runs outlive short SSO/preview tokens (re-auth mid-run); headless fingerprint / custom-UA vs WAF (real UA + allow-listed IP + stealth flags); coordinate prod WAF allow-listing as a hard external dependency.
- **PII surfaces:** page text reaches the Anthropic API **and** would otherwise reach the CI cache/artifacts — the design keeps text out of cache and scrubs artifacts; confirm a DPA/zero-retention posture with the team.

## Build phases

1. **Scaffold** — package.json/tsconfig, config+mapping zod schemas, CLI skeleton, sample `mapping/pages.csv`.
2. **Capture** — visibility walker (explicit `checkVisibility` opts + geometry gate + incremental-scroll extraction), tab-aware guarded expand, masked-hash stabilization, double-capture, normalize + textHash + sortedHash, pool/rate-limit/retries/taxonomy, `manifest.json`. Unit-test extractor/normalizer on fixture DOMs.
3. **Compare** — deterministic line-diff + content-based alignment; LLM classifier with structured-output/enum/stop_reason/thinking handling; short-circuits + cross-run cache (terminal-only, atomic, hash→verdict); `results.json`.
4. **Report** — HTML (chrome-grouping, linked screenshots) + JSON (+ optional JUnit); baseline accept.
5. **Schedule + calibrate** — cron/scheduled sweep + optional Slack/email summary; `--changed-only` pre-filter; tune masks/thresholds/prompt against the golden set.

## Verification (end-to-end)

- **Unit**: extractor + normalizer on saved fixture HTML — two hand-written DOMs with identical content but different markup **and different section order** must yield MATCH (via exact or sorted-hash); a fixture with a real copy change must diff. Include fixtures for **tabs, accordions, a carousel, and a virtualized list** to prove expansion/incremental-scroll capture.
- **Golden set (critical)**: hand-label ~10–15 real page pairs including a **subtle price/clause regression** (must → MISMATCH with the exact delta), a **design-only redesign** (must → MATCH), a **reordered-but-equivalent** page (must → MATCH), a **many-delta** page (JSON must not truncate), and **security/medical-adjacent copy** (refusal handled as NEEDS_REVIEW, not crash). This validates the core premise and calibrates thresholds before trusting it at scale.
- **Smoke**: `scrubble estimate` for cost, then a 2–3 row run dumping captured text + opening `report.html`.
- **Regression/idempotency**: re-run unchanged → sorted-hash/cache hits, near-$0, identical verdicts; change one staging page → only that page re-captured (`--changed-only`), re-billed, and flagged.

## Definition of done (acceptance criteria)

- `scrubble run --mapping <file> --prod-base <url> --staging-base <url>` executes capture → diff → classify → report end-to-end and writes `report.html` + `results.json`.
- Capture yields a **stable normalized-text hash** across repeated runs of an unchanged page (determinism test green).
- The **deterministic diff catches a one-character content change** (e.g. `$199`→`$189`) buried in an otherwise-identical long page — flagged as MISMATCH with exact before/after.
- A **design-only redesign** and a **section-reordered** page both resolve to MATCH (no false positives).
- Pages where one side is 404/blocked are reported as operational (`ERROR`/page-not-built), never as content diffs.
- Structured-output edge cases handled without crashing: enum-case variance, `refusal`, `max_tokens` truncation → routed to NEEDS_REVIEW/retry.
- Cross-run cache serves unchanged pages without re-billing; only terminal MATCH/MISMATCH cached; **cache and uploaded artifacts contain no raw page text**.
- `scrubble baseline accept` suppresses an approved intentional change on later runs until the content changes again.
- A scheduled run produces the report and (optionally) posts a summary to Slack/email.

## Assumptions & things to confirm during build

- **Inputs still needed from you**: the two base URLs, the initial `mapping/pages.csv` of page pairs, staging **auth mechanism** (basic/cookie/header/SSO), `ANTHROPIC_API_KEY`, and any experiment/personalization cookies to pin. Confirm **prod WAF allow-listing** for the QA bot if prod is behind Cloudflare/Akamai.
- **Data parity**: confirm staging and prod read the same CRM snapshot at capture time (or which fields are known-live).
- **Privacy**: prod text is sent to the Anthropic API; confirm zero-retention/DPA suits your data; enable the PII-scrub pass if pages render customer data.
- **Defaults you can override**: canonical viewport (desktop 1366×900; add a mobile pass = a second config run), exclude visually-hidden text, single canonical locale, lenient mapping validation, pinned Playwright/browser version, Sonnet thinking cost-vs-accuracy, and whether chrome is compared per-page (grouped) or masked/compared-once.
