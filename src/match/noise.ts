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
const hasPersonName = (text: string) => NAME_STRONG_RE.test(text) || NAME_WEAK_RE.test(text);

/** Job-title / designation words — a "role/posting" signal (used only to catch roster
 *  ROWS that list roles without an honorific, e.g. "Governor | Telephone | Email"). */
const DESIGNATION_RE =
  /\b(?:governor|deputy\s+governor|executive\s+director|principal\s+chief\s+general\s+manager|chief\s+general\s+manager|deputy\s+general\s+manager|assistant\s+general\s+manager|general\s+manager|regional\s+director|chief\s+public\s+information\s+officer|public\s+information\s+officer|adviser|advisor|secretary|director|manager|officer|cgm|dgm|agm|cpio|faa|aaa|portfolio)\b/i;

/** Block types that ARE a listing/row/card structure rather than narrative prose. */
const ROSTER_BLOCK_TYPES = new Set(['table-row', 'table', 'kv-pair', 'card']);

/** Phone / fax / email / postal-address / PIN — pure contact/address detail (also used
 *  at sentence granularity inside otherwise-kept narrative blocks). */
export function isContactAddressNoise(text: string): boolean {
  return CONTACT_PATTERNS.some((re) => re.test(text));
}

/**
 * True => suppress this block entirely (never report it, in any bucket). A block is
 * name/address/contact noise if ANY:
 *   - it carries contact/address patterns (phone / fax / email / address / PIN), OR
 *   - it names a specific person (honorific-led name) — bios and rosters alike, OR
 *   - it lists a designation/role AND is a roster row/table/card (catches header/role
 *     rows that carry no honorific, e.g. "Governor | Telephone | Fax No. | Email id").
 */
export function isRosterOrContactNoise(text: string, blockType?: string): boolean {
  if (isContactAddressNoise(text)) return true;
  if (hasPersonName(text)) return true;
  if (DESIGNATION_RE.test(text) && blockType !== undefined && ROSTER_BLOCK_TYPES.has(blockType)) return true;
  return false;
}
