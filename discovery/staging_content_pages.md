# RBI Staging — Content Page Discovery

**Source:** `https://stg-rbi.webc.in/toc` — a human-readable site map linked from the site's own 404 page (no `sitemap.xml`/`robots.txt` at the standard paths). Fetched 2026-07-22, via VPN + Basic Auth through the user's own Chrome (this host is unreachable from sandboxed/hosted tools — see chat).
**Method:** the TOC groups pages into "CUG" (content-user-group) sections with clean paths. Classified by name/path pattern, spot-verified 2 structurally-suspicious cases by visiting them live.
**Note:** staging's IA (information architecture) is reorganized vs. prod — same underlying CRM content, restructured navigation. Section names below are the TOC's own groupings, not a 1:1 mirror of prod's structure.

## Summary

| Bucket | Count | Notes |
|---|---|---|
| ✅ Static content (include) | ~55 | About Us, Leadership, History, Legal Framework, per-department Overview/FAQ pages, Citizen's Corner |
| ❌ Excluded — data-populating | ~75 | Notifications, Press Releases, Speeches, Publications, live statistics/data, RTI disclosure logs, bank registry |
| ⚠️ Borderline / needs verification | 6 | Listed separately below |

---

## ✅ Static content pages

### About Us / Leadership / Offices
| Title | URL |
|---|---|
| About Us | `/about-us` |
| Organisation Structure | `/about-us/organisation-structure` |
| Departments | `/about-us/departments` |
| Communication Policy | `/about-us/communication-policy` |
| Legal Framework (overview) | `/about-us/legal-framework` |
| Governors | `/about-us/governors` |
| Deputy Governors | `/about-us/deputy-governors` |
| Executive Directors | `/about-us/executive-directors` |
| Central Board | `/about-us/central-board` |
| Offices | `/about-us/offices` |
| Reserve Bank Staff College | `/about-us/training-establishment/reserve-bank-staff-college` |

### History & Museum
| Title | URL |
|---|---|
| RBI History | `/about-us/rbi-history` |
| Milestones | `/about-us/rbi-history/milestones` |
| Chronology of Events | `/about-us/rbi-history/milestones/chronological` |
| RBI Museum | `/rbi-museum` — **verified live:** a single consolidated landing page (intro + "Explore the collection": Coinage / Paper Money / Miscellany + 3 PDF downloads). Prod has ~50 separate museum pages for this same content (`ic_*`, `mc_*`, `pm_*`, `ms_*`) — see "Structural findings" below. |

### Monetary Policy & Legal
| Title | URL |
|---|---|
| Monetary Policy (overview) | `/monetary-policy` |
| Legal Framework — Act | `/legal-framework/act` |
| Legal Framework — Rules | `/legal-framework/rules` |
| Legal Framework — Regulations | `/legal-framework/regulations` |
| Legal Framework — Schemes | `/legal-framework/schemes` |

### Public Awareness
| Title | URL |
|---|---|
| RBI Kehta Hai | `/rbi-kehta-hai` — public financial-literacy campaign; treating as static/educational, not spot-verified |

### Function-wise department sites — Overview + FAQs (+1 Glossary)
Staging organizes 14 departments as mini-sites, each repeating the same sub-page pattern (**Overview, Notifications, Press Release, Speeches, FAQs**, some also **RTI Disclosure Log**). Only **Overview** and **FAQs** are static content — the rest are per-department feeds, excluded below.

| Department | Overview | FAQs | Other static |
|---|---|---|---|
| Banker to Governments and Banks | `/banker-to-government` | — | Glossary: `/banker-to-government/glossary` |
| Currency Management | `/currency-management` | `/currency-management/faqs` | |
| Consumer Education and Protection | `/consumer-education-protection` | `/consumer-education-protection/faqs` | |
| Debt Management | `/debt-management` | `/debt-management/faqs` | |
| Research and Data | `/research-and-data` | `/research-and-data/faqs` | |
| Enforcement | `/enforcement` | `/enforcement/faqs` | |
| External Investments and Operations | `/external-investments-operations` | `/external-investments-operations/faqs` | |
| Financial Inclusion and Development | `/financial-inclusion-and-development` | `/financial-inclusion-and-development/faqs` | |
| Financial Markets | `/financial-markets` | `/financial-markets/faqs` | |
| Financial Stability Unit | `/financial-stability-analysis` | `/financial-stability-analysis/faqs` | |
| Foreign Exchange | *(no Overview in TOC)* | `/foreign-exchange-mangement/faqs` | |
| International Relations | *(no Overview in TOC)* | `/international-relations/faqs` | |
| Payment and Settlement Systems | *(no Overview in TOC)* | `/payment-and-settlement-systems/faqs` | |
| Banking Regulation | *(no Overview in TOC)* | `/banking-regulation/faqs` | |

### Citizen's Services / Corner
| Title | URL |
|---|---|
| Contact Us | `/contact-us` |
| Citizen's Charter | `/citizens-charter` |
| Complaints (how-to info) | `/complaints` |
| Right to Information Act | `/right-to-information-act` |
| Prepaid Payment Instruments (PPI) | `/prepaid-payment-instruments` |
| Addresses of RBI Ombudsmen | `/addresses-of-rbi-ombudsman` |

---

## ❌ Excluded — data-populating

- **Notifications / circulars:** `/notifications` (+ `/master-directions`, `/amendment-directions`, `/index-to-rbi-circulars`, `/master-circulars`, `/standalone-circulars`, `/circular-withdrawn`, `/draft-notifications`, `/draft-directions-re-wise`), plus every department's own `.../notifications`
- **Press releases:** `/press-releases`, `/monetary-policy/press-releases`, and every department's `.../press-releases`
- **Speeches / media:** `/speech-and-media/speeches`, `/speech-and-media/media-interactions`, `/speech-and-media/podcasts`, `/monetary-policy/speeches`, and every department's `.../speeches`
- **Publications (dated document listings):** `/publications/{annual,half-yearly,quarterly,bi-monthly,monthly,weekly,occasional,working-papers,occasional-papers}`, `/publications/annual/annual-report`, `/rbi-bulletin`, `/drg-studies-series`
- **Live statistics / data:** `/klems-database`, `/state-statistics-and-finance`, `/public-debt-statistics`, `/data-releases`, `/source-of-information/data-releases`, `/money-market-operations`, `/financial-indicators`, `/about-us/sources-of-information/sdds`, `/about-us/sources-of-information/nsdp`
- **Bank registry:** `/banks-in-india` — **verified live:** 100+ row directory (State Bank, Nationalised, Indian, Foreign, LABs, SFBs, Payments Banks, State Co-op, Urban Co-op, Regional Rural by state, Financial Institutions), each linking out to that bank's own grievance page. Same content prod exposes via 7 separate `AboutUsDisplay.aspx?pg=...` pages — see "Structural findings."
- **NBFCs registry:** `/nbfcs`
- **RTI Disclosure Logs (per department):** `/currency-management-rti-disclosure-log`, `/consumer-education-protection-rti-disclosure-log`, `/financial-inclusion-and-development/rti-disclosure-log`, `/financial-markets-rti-disclosure-log`, `/regulation-commercial-banking-rti-disclosure-log`, `/currency-management/faqs`-adjacent logs — these are logs of dated entries, distinct from the general static `/right-to-information-act` page
- **Upcoming Events / What's New:** `/upcoming-events`, `/whats-new`
- **Search:** `/search` (utility, not content)
- **Memorial Lectures:** `/speech-and-media/memorial-lectures` — leaning exclude (listing of past lectures); mirrors prod's borderline `LKJhaLecturers.aspx`, see below
- **External Research Schemes:** `/external-research-schemes` — leaning exclude (likely a listing); flagged, not verified

---

## ⚠️ Borderline — needs your call

| URL | Why ambiguous |
|---|---|
| `/rbi-clarifications` | Plural naming suggests this might be a *listing* of clarification notices rather than one static page — prod's singular `rbi_clarification.aspx` was bucketed static without a content check. Worth verifying both sides. |
| `/bank-holidays` | Same ambiguity as prod's `HolidayMatrixDisplay.aspx` — a yearly calendar table, structured like data but reads like a reference page. |
| `/about-us/sources-of-information` and `/source-of-information` | Two similarly-named paths in the TOC — likely one is an index/overview and unclear if duplicate or distinct. Not verified. |
| `/legal-framework/regulations` and `/legal-framework/schemes` | Could be long listings of individual regulations/schemes rather than fixed text, similar to prod's Exchange Control Manual concern. |
| `/speech-and-media/memorial-lectures` | Could be a static about-the-series page or a listing of past lectures — mirrors prod's `LKJhaLecturers.aspx` borderline case. |
| `/rbi-kehta-hai` | Public awareness campaign — likely educational/static but not verified; could contain a listing of campaign items. |

---

## Structural findings — affects how the mapping file must work

These aren't ambiguous classifications, they're **consolidation**: staging merged several prod pages into one. A simple 1:1 `prodUrl ↔ stagingUrl` pairing won't work for these; the parity check needs to either compare staging's one page against the *union* of the prod pages' content, or be scoped down to a shared subset.

1. **RBI Museum:** prod has ~50 separate pages (`ic_currency`, `ic_banknotes*`, `ic_coins*`, `mc_ancient`, `mc_medieval`, `mc_mughal`, `mc_british*`, `pm_*` ×13, `ms_*` ×5, etc.) → staging has **one** `/rbi-museum` landing page referencing "Coinage / Paper Money / Miscellany" as categories. Unclear yet whether those categories expand in-page or link to further staging sub-pages not listed in `/toc` — needs a follow-up look before deciding the comparison strategy.
2. **Banks in India:** prod has 7 separate pages (Nationalised, Foreign, Indian, SBI & Associates, Regional Rural, State Cooperative, Primary Dealer banks) → staging has **one** `/banks-in-india` page containing all categories as sections in one long table.

---

## Next steps
See `mapping_draft.md` for the best-effort prod↔staging pairing built from these two inventories, including what's paired with confidence vs. what's flagged unresolved.
