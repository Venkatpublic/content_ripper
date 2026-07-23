# Draft prod ↔ staging page pairing

Built by matching `prod_content_pages.md` against `staging_content_pages.md` by topic/name — staging's URLs share no structure with prod's (redesign), so this is inference, not a mechanical join. **Treat this as a draft for review, not a ready-to-run mapping file.** Once confirmed, this converts directly into the `mapping/pages.csv` the implementation plan expects (`id,name,prodUrl,stagingUrl,...`).

## ✅ Confident pairs

| Page | Prod | Staging |
|---|---|---|
| About Us | `/Scripts/AboutUsDisplay.aspx` | `/about-us` |
| Organisation Structure | `?pg=OrganizationStructure.htm` | `/about-us/organisation-structure` |
| Departments | `?pg=Departments.htm` | `/about-us/departments` |
| Central Board | `?pg=Central.htm` | `/about-us/central-board` |
| Offices | `?pg=Offices.htm` | `/about-us/offices` |
| Current Governors | `/Scripts/governors.aspx` | `/about-us/governors` |
| Communication Policy | `/Scripts/CommunicationPolicy.aspx` | `/about-us/communication-policy` |
| Right to Information Act | `/Scripts/Righttoinfoact.aspx` | `/right-to-information-act` |
| Complaints | `/Scripts/Complaints.aspx` | `/complaints` |
| Currency FAQs | `/Scripts/BS_ViewCurrencyfaq.aspx` | `/currency-management/faqs` |
| Banking Ombudsmen (addresses) | `?pg=BankingOmbudsmen.htm` | `/addresses-of-rbi-ombudsman` |

## 🟡 Likely pairs — worth a quick confirm, not spot-verified

| Page | Prod | Staging | Why not "confident" |
|---|---|---|---|
| RBI Clarification(s) | `/Scripts/rbi_clarification.aspx` | `/rbi-clarifications` | Both sides flagged borderline on content type (single page vs. listing) |
| Annual Monetary Policy | `/Scripts/Annualpolicy.aspx` | `/monetary-policy` | Staging's page may be broader than prod's specific policy page |
| Help Desk / Contact | `/Scripts/helpdesk.aspx` | `/contact-us` | Plausible merge, not confirmed |
| Regional Offices | `/Scripts/RegionalOffices.aspx` | `/about-us/offices` | May be the same page as "Offices" above, or a distinct addresses list |
| Bank Holidays | `/Scripts/HolidayMatrixDisplay.aspx` | `/bank-holidays` | Both sides independently flagged borderline (data vs. reference table) |
| Memorial Lectures | `/Scripts/LKJhaLecturers.aspx` | `/speech-and-media/memorial-lectures` | Both sides independently flagged borderline (static vs. listing) |

## 🔴 Structural — many-to-one, needs a different comparison strategy (not a simple pair)

See `staging_content_pages.md` → "Structural findings" for full detail.

| Prod (many) | Staging (one) |
|---|---|
| ~50 museum pages (`ic_*`, `mc_*`, `pm_*`, `ms_*`) | `/rbi-museum` |
| 7 bank-category pages (Nationalised/Foreign/Indian/SBI/RRB/StateCoop/PrimaryDealer) | `/banks-in-india` *(also reclassified to excluded — see below)* |
| `History.aspx` + `Project1.aspx` ("Our History") + `briefhistory.aspx` | `/about-us/rbi-history` *(probable — not verified)* |
| `Timlines.aspx` | `/about-us/rbi-history/milestones` + `/about-us/rbi-history/milestones/chronological` *(probable 1-to-2 split — not verified)* |

Note: the bank-registry row above is listed for completeness but both sides are now **excluded** (data-populating), so it doesn't need a content-parity pairing — just confirms the sections correspond, in case you want a structural presence check ("does staging have *a* banks-in-India page at all") rather than a content diff.

## ⚫ Unresolved — prod pages with no obvious staging counterpart found

`?pg=Local.htm` (Local Boards), `?pg=PastGovernors.htm`, `BS_RBIsCorePurpose.aspx`, `PublicEngagement.aspx`, `HistoryDisplay.aspx?pg=OtherPublic.html`, `Disclaimer.aspx`, `RBICautions.aspx`, `OtherLinks.aspx`, `Fema.aspx`, `DBOIntro.aspx`, `MICRDetails.aspx`, `ECSUser.aspx`, `FAQDisplay.aspx` (general FAQs — staging may have distributed this into per-department `/faqs` pages instead of one general page).

## ⚫ Unresolved — staging pages with no obvious prod counterpart found

`/about-us/deputy-governors`, `/about-us/executive-directors` (prod's `governors.aspx` may have covered these without a separate page — possibly new granularity, not missing content), `/citizens-charter`, `/prepaid-payment-instruments`, most of the 14 department Overview/Glossary pages (prod likely covers this content somewhere in its ~497 URLs, but not under an obviously-matching name — would need topic-level reading to place them).

## ⚠️ One classification tension worth flagging

Prod's `OccasionalPublications.aspx?head=Reserve%20Bank%20of%20India%20Act` (and siblings: `Banking%20Regulation%20Act`, `Government%20Securities%20Regulations`, `Indian%20Coinage%20Act`, `Payment%20and%20Settlement%20Systems%20Regulations`) were bucketed as **excluded** on prod (grouped with the other `OccasionalPublications?head=` dated-document listings, not individually opened). But staging has a dedicated static **Legal Framework** section (`/legal-framework/{act,rules,regulations,schemes}`) that these prod URLs plausibly correspond to — i.e. these specific prod URLs might actually be the Act's static text, not a listing, and got bucketed by pattern rather than by checked content. Worth opening one (e.g. the RBI Act one) to confirm before finalizing — if confirmed, move those 5 URLs from excluded to static on the prod side and pair them with the Legal Framework rows above.

## Recommended next step

Rather than manually confirm every unresolved/likely row, once the actual Scrubble capture tool exists (per `IMPLEMENTATION_PLAN.md`), the fastest path is: seed `mapping/pages.csv` with the confident + likely pairs above (17 rows), run a first pass, and read the actual captured text side-by-side for the unresolved rows to place them correctly — real content is a faster disambiguator than more manual guessing from titles/URLs alone.
