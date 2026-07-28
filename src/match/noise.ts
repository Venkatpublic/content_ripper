/**
 * Name / address / contact suppressor.
 *
 * Per the user's explicit instruction, ANYTHING related to a person's name, an
 * address, or contact details is completely ignored — never reported in any bucket.
 * That includes personnel rosters, "who holds role X" postings, office addresses,
 * phone/fax/email, AND biographical/narrative prose that names a specific person
 * (e.g. a governor's biography). The earlier "keep prose that merely mentions a
 * person" carve-out has been removed on request.
 *
 * What is NOT suppressed: substantive content that carries no person NAME and no
 * contact/address data — policy, functions, history-of-the-institution, FAQs,
 * definitions, procedures. A bare role word in functional prose ("The Governor is
 * appointed for four years", "Regulator and supervisor of the financial system") is
 * kept, because it names no specific person and is about how the institution works —
 * only role words inside an actual roster ROW/CARD are treated as a listing.
 *
 * Person-name detection is intentionally HONORIFIC-LED (Shri/Smt/Dr/Ms/Sir/Prof/…):
 * RBI always prefixes officer/person names this way, so this reliably catches people
 * while NOT firing on capitalized institution names ("Reserve Bank", "Central Board")
 * or committee/act references that use a bare surname ("Rangarajan Committee").
 */

const CONTACT_PATTERNS: RegExp[] = [
  /\btel(?:ephone)?\s*(?:no\.?|number)?\s*[:.]/i, // "Tel:", "Telephone No:"
  /\bcontact\s*no\.?\s*[:.]/i, // "Contact No:"
  /\bfax\s*(?:no\.?)?\s*[:.]/i, // "Fax:"
  /\bstd\s*code\b/i, // "STD Code"
  /\[at\]|\[dot\]/i, // RBI's obfuscated-email convention: name[at]rbi[dot]org[dot]in
  /\be-?mail\s*(?:id|address)?\s*[:.]/i, // "Email id:", "E-mail:"
  /\baddress\s*[:.]/i, // "Address:"
  /[A-Za-z)\]]\s*[-–]\s*\d{3}\s?\d{3}\b/, // "...Mumbai - 400 001" / "-400001" — Indian PIN
  /\+91[\s\-|]?\d{2,5}[\s\-|]?\d{5,8}\b/, // "+91 22-22603110" phone (also pipe-delimited)
  /\b\d{2,4}[-\s|]\d{6,8}\b/, // bare phone-number-shaped digit groups
];

/** Honorific + a capitalized name — the "this text names a specific person" signal.
 *  Two tiers because staging strips spaces ("...2018Dr. Urjit..."):
 *   - DISTINCTIVE honorifics (Shri/Smt/Sri/Prof/Sir) match even glued mid-token; they
 *     still require " Name" after, so "Shrivastava" (no space) won't match.
 *   - AMBIGUOUS short ones (Dr/Ms/Mr/Mrs/Kum) use a non-letter boundary so they catch a
 *     digit prefix ("2018Dr.") but not a letter one ("forms Committees"). */
const NAME_STRONG_RE = /(?:Shri|Smt|Sri|Prof|Sir)\.?\s+[A-Z]/;
const NAME_WEAK_RE = /(?:^|[^A-Za-z])(?:[Dd]r|[Mm]s|[Mm]r|[Mm]rs|[Kk]um|[Kk]m)\.?\s+[A-Z]/;

/**
 * Initials-and-surname, the OTHER way RBI writes a person: "K G Ambegaonkar",
 * "H V R Iengar", "C D Deshmukh". The honorific rules above are blind to these, which is
 * how the entire historical-governors list leaked into the report.
 *
 * TWO space-separated initials are required, and that is the whole safety argument:
 * acronyms have no internal spaces, so "RBI Act 1934" and "GDP Growth Rate" can't match.
 * A single-initial version was tried and rejected — it also matches "A Bank" and
 * "I Introduction". Single-initial governors ("S Jagannathan", "M Narasimham") are covered
 * by isPersonDirectoryLocation() instead, since they only occur on the governors page.
 */
const NAME_INITIALS_RE = /\b[A-Z]\.?\s+[A-Z]\.?\s+[A-Z][a-z]{2,}/;

export const hasPersonName = (text: string) =>
  NAME_STRONG_RE.test(text) || NAME_WEAK_RE.test(text) || NAME_INITIALS_RE.test(text);

/** Job-title / designation words — a "role/posting" signal (used only to catch roster
 *  ROWS that list roles without an honorific, e.g. "Governor | Telephone | Email"). */
const DESIGNATION_RE =
  /\b(?:governor|deputy\s+governor|executive\s+director|principal\s+chief\s+general\s+manager|chief\s+general\s+manager|deputy\s+general\s+manager|assistant\s+general\s+manager|general\s+manager|regional\s+director|chief\s+public\s+information\s+officer|public\s+information\s+officer|adviser|advisor|secretary|director|manager|officer|cgm|dgm|agm|cpio|faa|aaa|portfolio)\b/i;

/** Block types that ARE a listing/row/card structure rather than narrative prose. */
const ROSTER_BLOCK_TYPES = new Set(['table-row', 'table', 'kv-pair', 'card']);

/**
 * Pages / sections that are wholly personnel directories.
 *
 * Needed because biography prose is PRONOUN-led — "During his tenure as Governor, he
 * represented India at the Bretton Woods negotiations…" names nobody, so no text-level
 * rule can ever recognise it as being about a person. Location is the only signal left.
 *
 * Deliberately a short, explicit allow-list: every entry suppresses everything at that
 * location, so an entry is only justified where the ENTIRE page/section is people. Do not
 * grow this with places that merely happen to mention someone.
 */
const PERSON_DIRECTORY_URLS = [/\/governors\.aspx/i];
const PERSON_DIRECTORY_SECTIONS =
  /(?:first\s+|alternate\s+)*appellate\s+authority|\bcpio\b|public\s+information\s+officer|ombudsman|local\s+board\s+members/i;

export function isPersonDirectoryLocation(url?: string, sectionPath?: string[]): boolean {
  if (url && PERSON_DIRECTORY_URLS.some((re) => re.test(url))) return true;
  return Boolean(sectionPath?.some((s) => PERSON_DIRECTORY_SECTIONS.test(s)));
}

/** Phone / fax / email / postal-address / PIN — pure contact/address detail (also used
 *  at sentence granularity inside otherwise-kept narrative blocks). */
export function isContactAddressNoise(text: string): boolean {
  return CONTACT_PATTERNS.some((re) => re.test(text));
}

/**
 * "Nothing here" empty-state placeholder — prod and staging word these differently ("No
 * Currency FAQs Found." vs "No results found.") on the equivalent page, and diffing one
 * against the other reports a non-actionable phantom gap. Both are just "the list is
 * empty" states, not content.
 *
 * Deliberately ANCHORED tight so it can't eat a real short sentence that merely starts
 * with "No": the whole string must start with "No", be short (<= 6 words — a placeholder,
 * not prose), and END in found/available/records(.). "No bank may lend beyond the
 * ceiling." fails on both the word count and the tail; "No entry." fails the tail. A unit
 * test pins that a real sentence is not filtered.
 */
const EMPTY_STATE_TAIL_RE = /\b(?:found|available|records?)\.?$/i;
const EMPTY_STATE_MAX_WORDS = 6;
export function isEmptyStatePlaceholder(text: string): boolean {
  const t = text.trim();
  if (!/^no\b/i.test(t)) return false;
  if (t.split(/\s+/).filter(Boolean).length > EMPTY_STATE_MAX_WORDS) return false;
  return EMPTY_STATE_TAIL_RE.test(t);
}

/**
 * A lead-in / label sentence whose payload is a SEPARATE block — presentational scaffolding
 * the redesign legitimately drops. Prod's Preamble section is a heading "Preamble" + a
 * lead-in *"The Preamble … describes the basic functions … as:"* + the actual quote; staging
 * keeps the heading and the quote but drops the verbose lead-in. The lead-in carries no fact
 * of its own, so reporting it as "missing content" is noise.
 *
 * Signal: the trimmed text ENDS WITH A COLON (grammatically, "content follows") AND contains
 * NO DIGIT. The no-digit guard is the safety line: every genuinely content-bearing colon
 * sentence in the corpus carries a factual anchor — a year, an Act/Section/Rule citation, a
 * dated framework name ("…Rules, 2005, the public authority shall charge:", "…Utkarsh 2.0 …
 * following Vision Statements:", "…Section 7(5) …:") — i.e. a digit; pure lead-ins/labels
 * ("…as:", "Issuer of currency:", "…for more information:") have none. Validated against the
 * whole prod corpus: this marks exactly the 3 lead-in findings and touches nothing else.
 *
 * Why this can never hide a real gap: a colon lead-in's payload is a separate block. If that
 * payload is present in staging the lead-in is redundant; if it's absent it surfaces as its
 * OWN finding. Only the scaffolding is dropped, never a fact.
 */
export function isLeadInColonLabel(text: string): boolean {
  const t = text.trim();
  return t.endsWith(':') && !/\d/.test(t);
}

/**
 * Institutional-history recovery — the ONE carve-out from wholesale person-directory
 * suppression, added deliberately and narrowly.
 *
 * `governors.aspx` is suppressed by LOCATION (see isPersonDirectoryLocation) because its
 * biographies are pronoun-led and name nobody, so no text rule can tell them from history.
 * But ~a dozen sentences on that page are genuine RBI institutional history — "His tenure
 * saw the establishment of the Industrial Development Bank of India (1964)", "Regional
 * Rural Banks were set up", "the demonetisation of high denomination notes" — all confirmed
 * absent from staging. Wholesale location-suppression hid that real gap. This re-admits
 * ONLY those sentences, under THREE simultaneous guards (validated against the live corpus,
 * zero personnel bleed):
 *   1. matches a CURATED allow-list of named institutional events/policies (not a generic
 *      "mentions a year" heuristic — the user chose the careful curated path over the cheap
 *      one; extend the list explicitly rather than loosening it);
 *   2. names no person (honorific / initials — reuse hasPersonName); and
 *   3. contains NO nominative pronoun "he"/"she" — i.e. the person is never the acting
 *      SUBJECT. "His tenure saw <event>" (possessive frame, institution is the subject) is
 *      kept; "he represented India at Bretton Woods" / "He was a Director of..." (person is
 *      the actor — biography) is rejected. A bare \bhe\b/\bshe\b is the robust signal:
 *      possessive is "his"/"her", so this can't fire on the kept framing, and it needs no
 *      fragile per-verb denylist (which had already missed "he heralded").
 * Also requires no contact/address pattern, so the isPersonOrContactSentence override below
 * can safely treat a hit as fully non-noise.
 */
const INSTITUTIONAL_EVENT_RE =
  /\b(Bretton Woods|decimal coinage|Industrial Development Bank|Agricultural Refinance|Credit Authorisation|National Credit Council|Deposit Insurance|Regional Rural Banks?|Asian Clearing Union|twenty point|demonetisation|gold auctions|gold controls|Discount and Finance House|nationalis(?:ed|ation)|Unit Trust of India|National Housing Bank|social controls over commercial banks|Banking (?:Regulation|Companies) Act|liberalisation|Credit Guarantee Corporation)\b/i;
const PERSON_SUBJECT_RE = /\b(?:he|she)\b/i;

export function isInstitutionalHistorySentence(text: string): boolean {
  return (
    INSTITUTIONAL_EVENT_RE.test(text) &&
    !hasPersonName(text) &&
    !PERSON_SUBJECT_RE.test(text) &&
    !isContactAddressNoise(text)
  );
}

/**
 * Sentence-granular screen, for individual sentences inside a block that was itself kept.
 * Contact details, person names, and person-directory location — but NOT the
 * designation/roster rule, which needs block-type context a lone sentence doesn't carry.
 *
 * `url`/`sectionPath` matter here for the same reason they matter in
 * `isRosterOrContactNoise`: a governor's biography names nobody in the sentence itself
 * ("During his tenure, he represented India at..."), so location is the only signal that
 * can catch it. Omitting these two params here would silently un-suppress those bios the
 * moment a caller (like `noiseSubject` below) starts trusting sentence-level judgment.
 *
 * The institutional-history carve-out comes FIRST: such a sentence is genuine content, so
 * it must not be filtered out by the location signal — this is what lets it reach
 * `droppedSentences` on a governors.aspx block.
 */
export function isPersonOrContactSentence(text: string, url?: string, sectionPath?: string[]): boolean {
  if (isInstitutionalHistorySentence(text)) return false;
  return isPersonDirectoryLocation(url, sectionPath) || isContactAddressNoise(text) || hasPersonName(text);
}

/**
 * True => suppress this block entirely (never report it, in any bucket). A block is
 * name/address/contact noise if ANY:
 *   - it carries contact/address patterns (phone / fax / email / address / PIN), OR
 *   - it names a specific person (honorific-led name) — bios and rosters alike, OR
 *   - it lists a designation/role AND is a roster row/table/card (catches header/role
 *     rows that carry no honorific, e.g. "Governor | Telephone | Fax No. | Email id").
 */
export function isRosterOrContactNoise(
  text: string,
  blockType?: string,
  url?: string,
  sectionPath?: string[],
): boolean {
  if (isPersonDirectoryLocation(url, sectionPath)) return true;
  if (isContactAddressNoise(text)) return true;
  if (hasPersonName(text)) return true;
  if (DESIGNATION_RE.test(text) && blockType !== undefined && ROSTER_BLOCK_TYPES.has(blockType)) return true;
  return false;
}
