# RBI Prod — Content Page Discovery

**Source:** `https://rbi.org.in/sitemap.xml` (497 URLs, all under `/Scripts/*.aspx`) — fetched 2026-07-22.
**Method:** enumerated all `<loc>` entries, grouped by the ~140 distinct script endpoints, classified by URL pattern, then spot-verified ambiguous ones by fetching live page titles.
**Goal:** isolate pages that render fixed, human-readable informational text (About Us, history, policy explainers, FAQs, museum/education content) from pages that are listings/details of an evolving data feed (press releases, notifications, circulars, speeches, tenders, live statistics).

This site is entirely ASP.NET `Scripts/*.aspx` endpoints — there is no clean URL-per-page structure, so classification is by endpoint + query pattern, not by path.

## Summary

| Bucket | Distinct endpoints | Notes |
|---|---|---|
| ✅ Static content (include) | ~63 | About Us, History, Museum/Currency education, Policy & legal, FAQs |
| ❌ Excluded — data-populating | ~67 | Press releases, notifications, circulars, speeches, tenders, live statistics, publication listings, bank registries |
| ⚠️ Borderline — needs your call | 6 | Listed separately below with reasoning |

Plus an unknown number of pages missing from the sitemap entirely — see "Known gap" below.

---

## ✅ Static content pages (recommended for the mapping file)

### About Us / Organisation
| Title | URL |
|---|---|
| About Us (main) | `/Scripts/AboutUsDisplay.aspx` |
| Organisation Structure | `/Scripts/AboutUsDisplay.aspx?pg=OrganizationStructure.htm` |
| Departments | `/Scripts/AboutUsDisplay.aspx?pg=Departments.htm` / `?pg=Depts.htm` |
| Central Board | `/Scripts/AboutUsDisplay.aspx?pg=Central.htm` |
| Local Boards | `/Scripts/AboutUsDisplay.aspx?pg=Local.htm` |
| Offices | `/Scripts/AboutUsDisplay.aspx?pg=Offices.htm` |
| Past Governors | `/Scripts/AboutUsDisplay.aspx?pg=PastGovernors.htm` |
| Current Governors | `/Scripts/governors.aspx` |
| Banking Ombudsmen | `/Scripts/AboutUsDisplay.aspx?pg=BankingOmbudsmen.htm` |
| Regional Offices (addresses) | `/Scripts/RegionalOffices.aspx` |
| RBI's Core Purpose | `/Scripts/BS_RBIsCorePurpose.aspx` |
| Public Engagement | `/Scripts/PublicEngagement.aspx` |

### History
| Title | URL |
|---|---|
| History | `/Scripts/History.aspx` |
| Our History | `/Scripts/Project1.aspx` |
| Brief History | `/Scripts/briefhistory.aspx` |
| History — Other Public | `/Scripts/HistoryDisplay.aspx?pg=OtherPublic.html` |
| Timeline | `/Scripts/Timlines.aspx` |

### Currency & Coin Museum (education content — large static section)
| Title | URL |
|---|---|
| Currency intro | `/Scripts/ic_currency.aspx` |
| Bank Notes overview | `/Scripts/ic_banknotes.aspx` |
| Bank Notes — ₹1000/₹500/₹100/₹50/₹20/₹10/₹5 | `/Scripts/ic_banknotes_{1000,500,100,50,20,10,5}.aspx` |
| Bank Note Security Features | `/Scripts/ic_banknotessecurity.aspx` |
| Coins overview | `/Scripts/ic_coins.aspx` |
| Coins — ₹5 | `/Scripts/ic_coins_5.aspx` |
| Museum intro | `/Scripts/ic_museum.aspx` |
| Language Panel | `/Scripts/ic_languagepanel.aspx` |
| Exchange of Notes | `/Scripts/ic_exchangeofnotes.aspx` |
| Retrospect — Currency | `/Scripts/ic_retrospectcurrency.aspx` |
| Retrospect — Coins | `/Scripts/restrospectcoins.aspx` |
| Museum Gallery | `/Scripts/mc_gallery.aspx` |
| Coins — General Info | `/Scripts/mc_geninfo.aspx` |
| Coinage | `/Scripts/mc_coinage.aspx` |
| Ancient Coins | `/Scripts/mc_ancient.aspx` |
| Medieval Coins | `/Scripts/mc_medieval.aspx` |
| Mughal Coins | `/Scripts/mc_mughal.aspx` |
| Colonial Coins | `/Scripts/mc_colonial.aspx` |
| British Coins (overview + Early Issues, William IV, Queen Victoria, Edward VII, George V, George VI) | `/Scripts/mc_british*.aspx` (7 pages) |
| Republic Coins | `/Scripts/mc_republic.aspx` |
| Other Coins | `/Scripts/mc_others.aspx` |
| Paper Money — overview, Early Issues, British India, Republic India, Others, Burma, Cash Coupons, Haj, Hyderabad, Indo-French, Indo-Portuguese, Jammu & Kashmir, Persian Gulf | `/Scripts/pm_*.aspx` (13 pages) |
| Miscellaneous — Hundies, Shares, Personalities, Banks, Anecdotes | `/Scripts/ms_*.aspx` (5 pages) |

### Policy, Legal & Public Info
| Title | URL |
|---|---|
| Disclaimer | `/Scripts/Disclaimer.aspx` |
| Communication Policy | `/Scripts/CommunicationPolicy.aspx` |
| Right to Information Act | `/Scripts/Righttoinfoact.aspx` |
| RBI Cautions (public advisory) | `/Scripts/RBICautions.aspx` |
| RBI Clarification | `/Scripts/rbi_clarification.aspx` |
| Complaints (how-to info) | `/Scripts/Complaints.aspx` |
| Help Desk | `/Scripts/helpdesk.aspx` |
| Other Links | `/Scripts/OtherLinks.aspx` |
| FEMA overview | `/Scripts/Fema.aspx` |
| DBO Introduction | `/Scripts/DBOIntro.aspx` |
| MICR Details | `/Scripts/MICRDetails.aspx` |
| Annual Monetary Policy overview | `/Scripts/Annualpolicy.aspx` |
| Electronic Clearing Service (info) | `/Scripts/ECSUser.aspx` |
| Annual Report — Foreword | `/Scripts/Foreword.aspx` |

### FAQs
| Title | URL |
|---|---|
| FAQs | `/Scripts/FAQDisplay.aspx` |
| Currency FAQs | `/Scripts/BS_ViewCurrencyfaq.aspx` |

---

## ❌ Excluded — data-populating (listings / details / live data)

Grouped by pattern rather than enumerated (these are exactly the categories you asked to exclude):

- **Bank registries (corrected after cross-checking staging):** `AboutUsDisplay.aspx?pg={Nationalised,Foreign,Indian,SBIandAssociates,RegionalRuralBanks,StateCooperativeBanks,PrimaryDealer}.htm` — these were initially bucketed as static "About Us" content based on naming, but fetching one directly (`?pg=Nationalised.htm`) showed a numbered directory of banks with headquarters addresses, not narrative text. Staging's equivalent (`/banks-in-india`) confirmed this: it's a single consolidated page with 100+ rows across every bank category, each linking to that bank's own external grievance-redressal page — a registry, not fixed content. Moved here from the static list.
- **Notifications:** `NotificationUser.aspx` (listing + `?Id=…&Mode=0` details — ~26 URLs in the sitemap alone), `Bs_FemaNotifications.aspx`, `BS_ViewCurrencynotification.aspx`, `DraftNotificationsGuildelines20.aspx`
- **Press releases:** `BS_PressReleaseDisplay.aspx` / `BS_PressreleaseDisplay.aspx` (listing + `?prid=…` details — ~75 URLs), `BS_ViewCurrencypressrelease.aspx`
- **Circulars:** `BS_CircularIndexDisplay.aspx` (+`?Id=`), `BS_ViewMasterCirculardetails.aspx` (+`?did=`), `BS_ViewMasCirculardetails.aspx` (+`?id=`) — the single largest bucket, ~90 URLs
- **Speeches:** `BS_ViewSpeeches.aspx`, `BS_SpeechesView.aspx?Id=…`
- **Tenders:** `BS_ViewTenders.aspx` (+`?Id=`), `Bs_ViewTendersAwarded_New.aspx`
- **Publications listings (dated documents, not fixed text):** `Publications.aspx`, `AnnualPublications.aspx`, `HalfYearlyPublications.aspx`, `QuarterlyPublications.aspx`, `MonthlyPublications.aspx`, `OccasionalPublications.aspx` (all `?head=…` variants), `PublicationsView.aspx?id=…`, `PublicationDraftReports.aspx`, `Occas_DRG_Studies.aspx`, `Bispublications.aspx`, `FeedBackPublications.aspx`
- **Live statistics / market data:** `Statistics.aspx`, `BS_StatisticsDisplay.aspx`, `Data_ReserveMoney/MSupply/Sectoral_Deployment/Overseas_Investment/IndiasInvisibles/ForeignStatistics.aspx`, `IIP.aspx`, `BankingIndicatorsDisplay.aspx?Id=…`, `BS_ForeignExchangeDisplay.aspx`, `ECBView.aspx`, `NEFTView.aspx`, `BS_ViewRTGS.aspx`, `BS_ViewWSS*.aspx`, `StateRegionATMView.aspx`, `BS_LAF*.aspx`, `LAFUserView.aspx`, `BS_NSDPDisplay.aspx`, `financialmarketswatch.aspx`, `CitiChart.aspx`, `SDDSview.aspx`, `SDDS_ViewDetails.aspx`, `BS_ViewMMO.aspx`, `Foreign_LA_MF.aspx` ("Data Releases")
- **Registries:** `BS_NBFCList.aspx` (NBFC list), `BS_FiiUSer.aspx` (FII investment data)
- **News/what's-new feed:** `NewLinkDetails.aspx`, `EventsDisplay.aspx`
- **Utility (not content):** `rss.aspx`, `sitemap.aspx`

`bs_viewcontent.aspx?Id=NNNN` — a generic content-by-ID template reused for many purposes. The one sampled (`Id=986`) rendered a "Database - Historical Data" page, so this pattern is treated as data-leaning by default, but each `Id` is independent and some may be static articles — worth a second pass if you want full recall on this one.

---

## ⚠️ Borderline — flagging for your call rather than guessing

| URL | Title | Why it's ambiguous |
|---|---|---|
| `/Scripts/BS_ViewForms.aspx` | Forms | A relatively stable reference index of downloadable forms — more like a static utility page than a feed, but structurally a listing |
| `/Scripts/AnnualReportMainDisplay.aspx` | Annual Report | Landing page with static framing text, but links out to dated yearly editions |
| `/Scripts/HolidayMatrixDisplay.aspx` | Holidays | A holiday calendar table — updates yearly, structured like data but reads like a reference page |
| `/Scripts/LKJhaLecturers.aspx` | L K Jha Memorial Lectures | Could be a static about-the-series page or a listing of past lectures |
| `/Scripts/BS_ECMCategory.aspx` | Exchange Control Manual | Reference manual index — likely links to many chapters |
| `/Scripts/BS_ApplicationFormForRepoAuction.aspx` + `...ReverseRepoAuction.aspx` | Application forms | Blank transactional forms, not really "content" to diff either way |

---

## ⚠️ Known gap — the sitemap.xml is not fully complete

Reading a prod page's own footer nav ("More Links") surfaced page names that never appeared in `sitemap.xml` (a third-party-generated file, evidently not a full crawl): **Banking Glossary, Citizen's Charter, COVID-19 Measures, E-LMS, Financial Education, IFSC/MICR Codes, Important Websites, Opportunities @ RBI, RBI Kehta Hai, RBI's Vision and Values (PDF), Tenders**. Most of these look like static content (glossary, citizen's charter, financial education) and should be added once located. Not yet chased down — flagging so this list isn't mistaken for exhaustive.

## Next steps
1. See `staging_content_pages.md` and `mapping_draft.md` for the staging inventory and best-effort prod↔staging pairing.
2. Your call on the 6 borderline rows above, and optionally a deeper pass on `bs_viewcontent.aspx?Id=…` if you want every one individually checked.
3. The sitemap gap above — worth a supplementary nav-based crawl if you want full recall on prod.
