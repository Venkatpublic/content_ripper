/**
 * Regression tests for the label-prefix false positive.
 *
 * Prod renders "Functions : <body>" inline; the redesign promotes the label to its own
 * heading and leaves <body> bare. Identical content, but the prefix used to miss three
 * thresholds at once and surface as `changed`/`high` with a "Dropped from staging" panel.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPresenceIndex, isVerbatimPresent, sentences, stripLabelPrefix } from '../src/match/text.js';
import { isEmptyStatePlaceholder, isInstitutionalHistorySentence, isLeadInColonLabel, isPersonOrContactSentence, isRosterOrContactNoise } from '../src/match/noise.js';
import { reconcile, type EmbedFn } from '../src/match/pipeline.js';
import { blockHash, normalizeText, softHash } from '../src/normalize/hash.js';
import { hashOf } from '../src/embed/provider.js';
import type { BlockType, ContentBlock, Site } from '../src/corpus/schema.js';

const BODY =
  'To advise the Central Board on local matters and to represent territorial and economic ' +
  'interests of local cooperative and indigenous banks; to perform such other functions as ' +
  'delegated by Central Board from time to time.';

// ---------------------------------------------------------------- stripLabelPrefix

test('stripLabelPrefix removes a short leading label', () => {
  assert.equal(stripLabelPrefix(`Functions : ${BODY}`), BODY);
  assert.equal(stripLabelPrefix('Note : The bank is closed.'), 'The bank is closed.');
  assert.equal(stripLabelPrefix('Office Timings : Ten to five.'), 'Ten to five.');
  assert.equal(stripLabelPrefix('ORGANISATION STRUCTURE : Central Board.'), 'Central Board.');
});

test('stripLabelPrefix leaves prose that merely contains a colon', () => {
  // five words before the colon — over the four-word label bound
  const prose = 'Note that the following applies: The bank shall publish its report.';
  assert.equal(stripLabelPrefix(prose), prose);
  // lower-case body reads as a continuation, not a labelled block
  const cont = 'Functions : to advise the board.';
  assert.equal(stripLabelPrefix(cont), cont);
  // no label at all
  assert.equal(stripLabelPrefix(BODY), BODY);
});

// ---------------------------------------------------------------- isVerbatimPresent

test('isVerbatimPresent finds a contiguous token sequence', () => {
  const idx = buildPresenceIndex([`Role of the Local Boards. ${BODY}`]);
  assert.equal(isVerbatimPresent(BODY, idx), true);
  assert.equal(isVerbatimPresent(stripLabelPrefix(`Functions : ${BODY}`), idx), true);
});

test('isVerbatimPresent is order-sensitive, so a bag of matching tokens is not a match', () => {
  // Every token of the needle appears in the haystack, but never as a run. The rejected
  // token-SET design scored this 1.0 and wrongly suppressed genuinely-missing content.
  const idx = buildPresenceIndex(['market the in operations forex segments onshore and']);
  assert.equal(isVerbatimPresent('Forex market operations in the onshore segments', idx), false);
});

test('isVerbatimPresent refuses fragments too short to prove anything', () => {
  const idx = buildPresenceIndex(['the central board of directors meets monthly']);
  assert.equal(isVerbatimPresent('central board', idx), false); // 2 tokens, under the floor
  assert.equal(isVerbatimPresent('the central board of directors', idx), true);
});

// ---------------------------------------------------------------- reconcile()

let seq = 0;
function blk(site: Site, text: string, blockType: BlockType = 'paragraph'): ContentBlock {
  const t = normalizeText(text);
  const order = seq++;
  return {
    id: `${site}:page:${order}`,
    site,
    sourceUrl: site === 'prod' ? 'https://prod.example/p' : 'https://staging.example/p',
    pageId: 'page',
    sectionHeadingPath: [],
    blockType,
    text: t,
    order,
    provenance: { presentation: 'inline-text' },
    hash: blockHash(blockType, t),
    softHash: softHash(t),
  };
}

/**
 * Embedder with hand-set angles, so cosines are exact rather than model-dependent. Unit
 * vectors in 2-D: cosine between two texts is cos(θa − θb). Texts default to θ=0; the
 * `angles` map moves specific ones. acos(0.899) ≈ 0.4519 reproduces the real observed
 * similarity that sat 0.0008 under sentCov.
 */
const NEAR_MISS = Math.acos(0.899);
const embedderWith = (angles: Record<string, number>): EmbedFn => {
  return async (texts: string[]) => {
    const m = new Map<string, Float32Array>();
    for (const t of texts) {
      const th = angles[t] ?? 0;
      m.set(hashOf(t), Float32Array.from([Math.cos(th), Math.sin(th)]));
    }
    return m;
  };
};

test('label-prefix-only difference is `same`, not a high-severity drop', async () => {
  const prod = [blk('prod', `Functions : ${BODY}`)];
  const staging = [blk('staging', BODY)];
  // staging sits at the near-miss angle: 0.899 similarity, under both tauHigh and sentCov
  const embed = embedderWith({ [staging[0]!.text]: NEAR_MISS });

  const res = await reconcile(prod, staging, embed);

  assert.equal(res.findings.length, 1);
  const f = res.findings[0]!;
  assert.equal(f.relation, 'same', `expected same, got ${f.relation} (${f.note})`);
  assert.equal(f.severity, 'info');
  assert.equal(f.droppedSentences, undefined);
  assert.equal(res.counts.changed, 0);
  assert.equal(res.counts.dropped, 0);
});

test('a genuinely absent sentence is still reported as dropped', async () => {
  const gone = 'The Reserve Bank publishes an annual report on financial stability every December.';
  const prod = [blk('prod', gone)];
  const staging = [blk('staging', BODY)];
  // orthogonal => cosine 0, far below tauLow, and the wording appears nowhere in staging
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  const dropped = res.findings.filter((f) => f.relation === 'dropped');
  assert.equal(dropped.length, 1, 'a real drop must survive the presence fallback');
  assert.equal(dropped[0]!.severity, 'high');
  assert.ok(dropped[0]!.droppedSentences?.some((s) => s.includes('financial stability')));
});

// ---------------------------------------------------------------- name / contact noise

test('initials-and-surname is recognised as a person', () => {
  for (const name of ['K G Ambegaonkar', 'H V R Iengar', 'C D Deshmukh', 'N C Sen Gupta', 'L K Jha - 1967 to 1970'])
    assert.equal(isPersonOrContactSentence(name), true, `${name} should read as a person`);
});

test('acronyms and ordinary prose are not mistaken for names', () => {
  // the reason the pattern demands TWO space-separated initials
  for (const s of [
    'RBI Act 1934',
    'The IMF Report',
    'Section 4(1)(b) Information',
    'GDP Growth Rate',
    'A B testing framework',
    'I Introduction',
    'Issued by RBI Mumbai',
  ])
    assert.equal(isPersonOrContactSentence(s), false, `${s} should not read as a person`);
});

test('a person-directory page is suppressed even when the text names nobody', () => {
  // governor bios are pronoun-led, so location is the only available signal
  const bio = 'During his tenure, he represented India at the Bretton Woods negotiations.';
  assert.equal(isRosterOrContactNoise(bio, 'paragraph'), false, 'no signal without location');
  assert.equal(isRosterOrContactNoise(bio, 'paragraph', 'https://rbi.org.in/scripts/governors.aspx'), true);
  assert.equal(
    isRosterOrContactNoise('Shri X, CPIO', 'heading', 'https://rbi.org.in/x', ['Right to Information Act', 'Alternate First Appellate Authority']),
    true,
  );
});

test('institutional content mentioning a role is NOT suppressed', () => {
  // the trap noise.ts warns about: matching on "Governor" would eat board-composition facts
  const structural = 'Full-time : Governor and not more than four Deputy Governors';
  assert.equal(isPersonOrContactSentence(structural), false);
  assert.equal(isRosterOrContactNoise(structural, 'listitem', 'https://rbi.org.in/scripts/aboutusdisplay.aspx', ['Central Board']), false);
  assert.equal(isRosterOrContactNoise('Manager of Foreign Exchange', 'heading'), false);
});

test('coverage fallback downgrades a re-chunked block instead of calling it dropped', async () => {
  // prod states the fact on its own; staging folds the same wording into a larger block
  const prod = [blk('prod', BODY)];
  const staging = [blk('staging', `Role of the Local Boards. ${BODY} Members serve four years.`)];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  assert.equal(res.counts.dropped, 0, 'wording is present verbatim — must not report dropped');
  assert.equal(res.findings.some((f) => f.relation === 'moved'), true);
});

// ---------------------------------------------------------------- table vs. its own rows

// helper: build a block with explicit pageId/order control, since siblingRowsOf() in
// pipeline.ts identifies a table's rows by pure order-adjacency within a page.
function tblk(site: Site, text: string, blockType: BlockType, pageId: string): ContentBlock {
  const t = normalizeText(text);
  const order = seq++;
  return {
    id: `${site}:${pageId}:${order}`,
    site,
    sourceUrl: `https://${site}.example/${pageId}`,
    pageId,
    sectionHeadingPath: [],
    blockType,
    text: t,
    order,
    provenance: { presentation: 'inline-table' },
    hash: blockHash(blockType, t),
    softHash: softHash(t),
  };
}

test('a table finding clears when every one of its own rows already matched', async () => {
  const page = 'fees-page-1';
  // no periods — one clean "sentence", so coverage() garbling isn't what's under test here
  const table = tblk('prod', 'Sr No Type Fee Central Board 60000 Local Board 60000', 'table', page);
  const row1 = tblk('prod', 'Sr No 1 Type Central Board Fee 60000', 'table-row', page);
  const row2 = tblk('prod', 'Sr No 2 Type Local Board Fee 60000', 'table-row', page);
  const srow1 = tblk('staging', 'Type Central Board Fee 60000', 'table-row', page);
  const srow2 = tblk('staging', 'Type Local Board Fee 60000', 'table-row', page);

  const embed = embedderWith({
    [table.text]: Math.PI / 2, // orthogonal to the rows — the table's own aggregate never matches
    [row1.text]: 0.05,
    [row2.text]: 0.05, // shared angle: both rows should match SOME staging row, pairing specifics don't matter
    [srow1.text]: 0.05,
    [srow2.text]: 0.05,
  });

  const res = await reconcile([table, row1, row2], [srow1, srow2], embed);

  const tableFinding = res.findings.find((f) => f.prod?.id === table.id)!;
  assert.ok(tableFinding, 'the table must still produce a finding');
  assert.equal(tableFinding.droppedSentences, undefined, 'rows all matched — the aggregate mismatch is presentation, not content');
  assert.equal(tableFinding.note.includes('verified via its own rows'), true);
});

test('a table finding stays reported when its rows are genuinely unmatched', async () => {
  const page = 'institutes-page';
  const table = tblk('prod', 'Institutes CAFRAL IGIDR fully funded by RBI', 'table', page);
  const row1 = tblk('prod', 'Institute CAFRAL Description Fully funded by RBI', 'table-row', page);
  const row2 = tblk('prod', 'Institute IGIDR Description Fully funded by RBI', 'table-row', page);
  // staging has nothing resembling this — no matching angles at all, everything orthogonal
  const staging = [tblk('staging', 'Unrelated staging content about currency design.', 'paragraph', page)];

  const embed = embedderWith({
    [table.text]: Math.PI / 2,
    [row1.text]: Math.PI / 2,
    [row2.text]: Math.PI / 2,
    [staging[0]!.text]: 0,
  });

  const res = await reconcile([table, row1, row2], staging, embed);

  const tableFinding = res.findings.find((f) => f.prod?.id === table.id)!;
  assert.ok(tableFinding, 'the table must still produce a finding');
  assert.ok(tableFinding.droppedSentences?.length, 'rows never matched — this is a genuine gap, must not be cleared');
});

// ---------------------------------------------------------------- table content is row/column/value only

// helper: a table-row block with a real rawStructuredValue, since canonicalRowValues()
// reads columns from there, not from the display text.
function rowBlk(site: Site, columns: Record<string, string>, pageId: string): ContentBlock {
  const text = Object.entries(columns).map(([k, v]) => `${k}: ${v}`).join('; ');
  const t = normalizeText(text);
  const order = seq++;
  const structured = { kind: 'table-row' as const, columns, tableId: `${pageId}#tbl0` };
  return {
    id: `${site}:${pageId}:${order}`,
    site,
    sourceUrl: `https://${site}.example/${pageId}`,
    pageId,
    sectionHeadingPath: [],
    blockType: 'table-row',
    text: t,
    rawStructuredValue: structured,
    order,
    provenance: { presentation: 'inline-table' },
    hash: blockHash('table-row', t, structured),
    softHash: softHash(t),
  };
}

test('rows with different column keys/order and an extra serial number are `same` if the values match', async () => {
  const page = 'fees-values';
  // ordinal-key detection walks a TABLE block's sibling rows, so each side needs its own
  // parent table block preceding the row (order-adjacency), exactly as buildBlocks emits.
  const ptable = tblk('prod', 'Sitting Fees table', 'table', page);
  // prod: extra "Sr. No." column, plural/lowercase header wording
  const prow = rowBlk(
    'prod',
    { 'Sr. No.': '1.', 'Type of the Meetings': 'Central Board', 'Sitting Fees per meeting (in INR)': '60,000', 'Halting allowance per diem (in INR)': '3,750' },
    page,
  );
  const stable = tblk('staging', 'Sitting Fees table', 'table', page);
  // staging: no serial column, singular/capitalized wording, different key order
  const srow = rowBlk(
    'staging',
    { 'Halting Allowance per diem (in INR)': '3,750', 'Sitting Fees per meeting (in INR)': '60,000', 'Type of the Meeting': 'Central Board' },
    page,
  );
  // near-miss angle so score alone would NOT already call this `same` — the fingerprint
  // equality has to be what does the work, not a lucky embedding score. The parent table
  // blocks are given a distinct, non-matching angle so they don't interfere with the row pair.
  const embed = embedderWith({ [srow.text]: Math.acos(0.85), [ptable.text]: Math.PI / 2, [stable.text]: -Math.PI / 2 });

  const res = await reconcile([ptable, prow], [stable, srow], embed);

  const f = res.findings.find((x) => x.prod?.id === prow.id)!;
  assert.equal(f.relation, 'same', `expected same, got ${f.relation} (${f.note})`);
  assert.equal(f.note.includes('row values match'), true);
});

test("a lone one-row sub-table's un-provable serial number is tolerated as a stray digit, not a real value mismatch", async () => {
  const page = 'citichart-like';
  // prod: this department's whole section is ONE row, so ordinalKeysOf's single-row guard
  // (a lone row can't prove "this is a consecutive run") correctly refuses to call "146"
  // ordinal on its own — it survives into the row's fingerprint as a real value. Confirmed
  // live on citichart.aspx, where several department sections render as exactly this.
  const ptable = tblk('prod', 'Enforcement Department table', 'table', page);
  const prow = rowBlk('prod', { col1: '146', col2: 'Compounding of Contravention under the Act', col3: '180', col4: 'PRAVAAH' }, page);
  // staging: the SAME row sits inside one long, continuously-numbered table (2+ rows proves
  // the run), so its own "Sl.No" IS correctly excluded as ordinal.
  const stable = tblk('staging', 'Citizens Charter table', 'table', page);
  const srowPrev = rowBlk('staging', { 'Sl.No': '145.', Service: 'Some earlier service', Timeline: '10', Mode: 'PRAVAAH' }, page);
  const srowTarget = rowBlk('staging', { 'Sl.No': '146.', Service: 'Compounding of Contravention under the Act', Timeline: '180', Mode: 'PRAVAAH' }, page);

  const embed = embedderWith({
    // close enough to be proposed as prow's candidate pair, not so close the score alone
    // would already call it `same` — the fingerprint tolerance has to do the work.
    [srowTarget.text]: NEAR_MISS,
    [ptable.text]: Math.PI / 2,
    [stable.text]: -Math.PI / 2,
    [srowPrev.text]: Math.PI / 2,
  });

  const res = await reconcile([ptable, prow], [stable, srowPrev, srowTarget], embed);

  const f = res.findings.find((x) => x.prod?.id === prow.id)!;
  assert.equal(f.relation, 'same', `expected same, got ${f.relation} (${f.note})`);
  assert.equal(f.staging?.id, srowTarget.id);
});

test('an unassigned table-row is still found via a full-corpus row-fingerprint sweep, not just the embedding-proposed candidate', async () => {
  const page = 'listing-page';
  // Distinct captions on purpose: the mock embedder keys vectors by exact TEXT, so an
  // identical caption on both sides would coincidentally give the prod table and staging
  // table the same vector — which then wrongly becomes a top-K candidate for the ROWS too
  // (matching is global across the whole corpus, not scoped to a page).
  const ptable = tblk('prod', 'Some listing table PROD', 'table', page);
  const prow1 = rowBlk('prod', { col1: '1', Service: 'Alpha service', Timeframe: '5' }, page);
  const prow2 = rowBlk('prod', { col1: '2', Service: 'Refund of advance', Timeframe: '10' }, page);
  const stable = tblk('staging', 'Some listing table STAGING', 'table', page);
  const srow1 = rowBlk('staging', { 'Sl.No': '1', Service: 'Alpha service', Timeframe: '5' }, page);
  const srow2 = rowBlk('staging', { 'Sl.No': '2', Service: 'Refund of advance', Timeframe: '10' }, page);

  // Every prod block is orthogonal to every staging block: no pair ever reaches tauLow, so
  // nothing gets embedding-assigned — this isolates the full-corpus fingerprint sweep as the
  // only mechanism that could possibly resolve prow2, mirroring citichart.aspx's rows whose
  // true staging match scored too low to be proposed as a candidate at all (labels interleaved
  // into staging's text dilute the embedding).
  const embed = embedderWith({
    [ptable.text]: Math.PI / 2,
    [prow1.text]: Math.PI / 2,
    [prow2.text]: Math.PI / 2,
  });

  const res = await reconcile([ptable, prow1, prow2], [stable, srow1, srow2], embed);

  const f = res.findings.find((x) => x.prod?.id === prow2.id)!;
  assert.equal(f.relation, 'moved', `expected moved (found via full-corpus row sweep), got ${f.relation} (${f.note})`);
  assert.equal(f.staging?.id, srow2.id);
  assert.equal(f.note.includes('row values match a staging table row elsewhere'), true);
});

test('a serial column is detected by its VALUE PATTERN (bare "1","2",...), not by name', async () => {
  const page = 'sl-no-values';
  const ptable = tblk('prod', 'Institutes table', 'table', page);
  const prow = rowBlk('prod', { 'Sl.No.': '1', 'Institute': 'CAFRAL', 'Description': 'Fully funded by RBI' }, page);
  const stable = tblk('staging', 'Institutes table', 'table', page);
  const srow = rowBlk('staging', { 'Institute': 'CAFRAL', 'Description': 'Fully funded by RBI' }, page);
  const embed = embedderWith({ [srow.text]: Math.acos(0.85), [ptable.text]: Math.PI / 2, [stable.text]: -Math.PI / 2 });

  const res = await reconcile([ptable, prow], [stable, srow], embed);

  const f = res.findings.find((x) => x.prod?.id === prow.id)!;
  assert.equal(f.relation, 'same', `expected same, got ${f.relation} (${f.note})`);
});

test('a serial column that CONTINUES from a previous table (10, 11, 12, ...) is still detected as ordinal', async () => {
  // mirrors the live corpus exactly: prod renders one Citizen's Charter as 11 separate
  // per-department <table>s, each its own sibling-row group here, but the serial column
  // keeps counting from the previous table (table 0: 1-9, table 1: 10-20, ...) — while
  // staging renders the identical data as ONE combined table numbered straight through.
  // Requiring row i's value to equal i+1 only catches table 0's serial column; every later
  // table's serial column would stay in the fingerprint and could never equal staging's
  // (correctly ordinal-excluded) one.
  const page = 'citichart-like';
  const ptable0 = tblk('prod', 'DCM table', 'table', page);
  const prow0 = rowBlk('prod', { 'Sl. No.': '1', Service: 'Opening of Currency Chests', 'Submission Mode': 'PRAVAAH' }, page);
  // table 1 needs >=2 rows — a single row can't PROVE a sequence, so the ordinal check falls
  // back to requiring it start at 1, which a lone continuing row (e.g. just "10") would fail
  // for reasons unrelated to what this test targets. Real sub-tables on citichart.aspx always
  // have multiple rows; this mirrors that.
  const ptable1 = tblk('prod', 'DGBA table', 'table', page);
  const prow1 = rowBlk('prod', { col1: '10', col2: 'Delivery of receipted challans', col3: 'PRAVAAH' }, page);
  const prow2 = rowBlk('prod', { col1: '11', col2: 'Second DGBA service', col3: 'PRAVAAH' }, page);

  const stable = tblk('staging', 'Citizens charter table', 'table', page);
  const srow0 = rowBlk('staging', { Service: 'Opening of Currency Chests', 'Submission Mode': 'PRAVAAH' }, page);
  const srow1 = rowBlk('staging', { Service: 'Delivery of receipted challans', 'Submission Mode': 'PRAVAAH' }, page);
  const srow2 = rowBlk('staging', { Service: 'Second DGBA service', 'Submission Mode': 'PRAVAAH' }, page);

  const embed = embedderWith({
    [srow0.text]: Math.acos(0.85),
    [srow1.text]: Math.acos(0.85),
    [srow2.text]: Math.acos(0.85),
    [ptable0.text]: Math.PI / 2,
    [ptable1.text]: Math.PI / 2,
    [stable.text]: -Math.PI / 2,
  });

  const res = await reconcile([ptable0, prow0, ptable1, prow1, prow2], [stable, srow0, srow1, srow2], embed);

  const f0 = res.findings.find((x) => x.prod?.id === prow0.id)!;
  const f1 = res.findings.find((x) => x.prod?.id === prow1.id)!;
  assert.equal(f0.relation, 'same', `table 0 (starts at 1): expected same, got ${f0.relation} (${f0.note})`);
  assert.equal(f1.relation, 'same', `table 1 (continues at 10): expected same, got ${f1.relation} (${f1.note})`);
});

test('rows with genuinely different values are NOT equalized', async () => {
  const page = 'fees-changed';
  const prow = rowBlk('prod', { 'Sr. No.': '1.', 'Type of the Meetings': 'Central Board', 'Sitting Fees per meeting (in INR)': '60,000' }, page);
  // the actual fee changed — this must NOT be masked as a structural-only difference
  const srow = rowBlk('staging', { 'Type of the Meeting': 'Central Board', 'Sitting Fees per meeting (in INR)': '75,000' }, page);
  const embed = embedderWith({ [srow.text]: Math.acos(0.85) });

  const res = await reconcile([prow], [srow], embed);

  const f = res.findings.find((x) => x.prod?.id === prow.id)!;
  assert.notEqual(f.relation, 'same', 'a genuine value change must not be equalized away');
});

// ---------------------------------------------------------------- whole-block vs. sentence-level noise

test('a table finding survives when one of its lines is an address but another is genuinely missing', async () => {
  // mirrors the live bug exactly: a `table` wholeText mixes an address roster LINE (noise)
  // with a genuinely-missing footnote LINE. Scoped to `table` blockType deliberately — this
  // is the one shape where per-line noise judgment is safe (see the scope note in
  // pipeline.ts's noiseSubject): each line is a complete, unfragmented unit, never a
  // mid-entity fragment the way a prose `sentences()` split can produce.
  const page = 'quorum-page';
  const table = tblk(
    'prod',
    'Address: 123 Fake Street.\nThe Committee meets quarterly to review policy.',
    'table',
    page,
  );
  const staging = [tblk('staging', 'Staging discusses entirely unrelated topics.', 'paragraph', page)];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile([table], staging, embed);

  const f = res.findings.find((x) => x.prod?.id === table.id);
  assert.ok(f, 'the finding must survive — an address line elsewhere in the table must not hide it');
  assert.ok(f!.droppedSentences?.some((s) => s.includes('Committee meets quarterly')), 'genuine line must be present');
  assert.equal(
    f!.droppedSentences?.some((s) => s.includes('Address:')),
    false,
    'the address line must never enter droppedSentences in the first place',
  );
});

test('I2: a prose paragraph with an incidental address survives, address stripped at sentence granularity', async () => {
  // The RTI-Act recovery: a genuine procedural paragraph carries one incidental postal
  // address. Before I2 the whole block was discarded because isContactAddressNoise fired on
  // the PIN somewhere inside it; now the CONTACT arm is sentence-scoped for prose, so the
  // narrative survives while the address sentence never enters droppedSentences.
  const prod = [
    blk('prod', 'The complainant may lodge the complaint online on the CMS portal. Address: 4th Floor, Sector 17, Chandigarh - 160017.'),
  ];
  const staging = [blk('staging', 'Staging discusses entirely unrelated topics.')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  const f = res.findings.find((x) => x.prod?.id === prod[0]!.id);
  assert.ok(f, 'the narrative paragraph must survive — an incidental address must not hide it');
  assert.ok(
    f!.droppedSentences?.some((s) => s.includes('lodge the complaint online')),
    'the genuine narrative sentence must be reported',
  );
  assert.equal(
    f!.droppedSentences?.some((s) => s.includes('Chandigarh')),
    false,
    'the address sentence must be stripped at sentence granularity, never reported',
  );
});

test('I2 fence: a roster paragraph naming a person stays suppressed WHOLE-BLOCK', async () => {
  // the ~90-names regression the RUNBOOK documents: sentences() cuts "Dr." off "Poonam
  // Gupta Deputy Governor", and the fragment slips hasPersonName — so the NAME arm must stay
  // whole-block. The parent block still contains "Dr. Poonam...", so it is caught.
  const prod = [blk('prod', 'Dr. Poonam Gupta Deputy Governor. Contact No: 022-22610000, Mumbai - 400 001.')];
  const staging = [blk('staging', 'Staging discusses entirely unrelated topics.')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  assert.equal(
    res.findings.some((f) => f.prod?.id === prod[0]!.id),
    false,
    'a name-bearing paragraph must stay whole-block suppressed — the I2 contact relaxation must NOT leak names',
  );
});

test('I2: a pure address/contact paragraph is still suppressed whole', async () => {
  // no surviving non-contact narrative → coverage() screens every sentence out → the finding
  // carries no droppedSentences → falls through to the untouched whole-block contact check.
  const prod = [blk('prod', 'Address: Central Office Building, Shahid Bhagat Singh Marg, Mumbai - 400 001.')];
  const staging = [blk('staging', 'Staging discusses entirely unrelated topics.')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  assert.equal(
    res.findings.some((f) => f.prod?.id === prod[0]!.id),
    false,
    'a paragraph that is purely a postal address must stay suppressed',
  );
});

test('a pure contact/roster block with no sentence-level evidence is still suppressed whole', async () => {
  // 'added' findings never carry droppedSentences — confirms the untouched fallback path
  // (whole-block isRosterOrContactNoise) still works after the sentence-level branch was added.
  const staging = [blk('staging', 'Tel: 022-22610000', 'card')];
  const res = await reconcile([], staging, embedderWith({}));
  assert.equal(res.findings.length, 0, 'pure contact info must be suppressed entirely, not surfaced as `added`');
});

test('governor-bio suppression still works once findings carry sentence-level evidence', async () => {
  // pronoun-led bio — no name in the TEXT at all, location (governors.aspx) is the only signal.
  const prod = [
    { ...blk('prod', 'During his tenure, he represented India at the Bretton Woods negotiations.'), sourceUrl: 'https://rbi.org.in/scripts/governors.aspx' },
  ];
  const staging = [blk('staging', 'Entirely unrelated staging content.')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  assert.equal(res.findings.some((f) => f.prod?.url.includes('governors.aspx')), false, 'must be suppressed via location, not surfaced as dropped');
});

// ---------------------------------------------------------------- institutional-history recovery (I8)

test('isInstitutionalHistorySentence admits clean institutional events, rejects biography', () => {
  // the exact real sentences from governors.aspx — the three-guard filter, validated live
  for (const s of [
    'His tenure saw the establishment of the Industrial Development Bank of India (1964).',
    'During his tenure, Regional Rural Banks were set up; the Asian Clearing Union commenced operations.',
    'His tenure witnessed the demonetisation of high denomination notes.',
    'Deposit Insurance for bank deposits was introduced in 1962.',
  ])
    assert.equal(isInstitutionalHistorySentence(s), true, `should recover: ${s}`);

  // rejected — the person is the acting SUBJECT (nominative "he"/"she") or is named, even
  // though an institutional keyword is present. These are the bleed the guards catch.
  for (const s of [
    'During his tenure as Governor, he represented India at the Bretton Woods negotiations in 1944.', // "he represented"
    'He was also a Director of the Industrial Development Bank of India.', // "He was" — career biography
    'His tenure as Finance Minister was notable for the fact that he heralded in liberalisation.', // "he heralded" — verb denylist would miss this; \bhe\b does not
    'Dr. Manmohan Singh oversaw banking-sector liberalisation.', // names a person
  ])
    assert.equal(isInstitutionalHistorySentence(s), false, `should reject (bleed): ${s}`);

  // rejected — no curated institutional keyword at all (a generic tenured sentence)
  assert.equal(isInstitutionalHistorySentence('His tenure was a period of steady administration.'), false);
});

test('a governors.aspx block of pure institutional history surfaces despite location-suppression', async () => {
  const hist =
    'His tenure saw the establishment of the Industrial Development Bank of India (1964). ' +
    'During his tenure, Regional Rural Banks were set up.';
  const prod = [{ ...blk('prod', hist), sourceUrl: 'https://rbi.org.in/scripts/governors.aspx' }];
  const staging = [blk('staging', 'Entirely unrelated staging content about currency design.')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  const f = res.findings.find((x) => x.prod?.url.includes('governors.aspx'));
  assert.ok(f, 'institutional history must surface, not be wholesale location-suppressed');
  assert.ok(f!.droppedSentences?.some((s) => s.includes('Industrial Development Bank')));
  // FENCE: nothing naming a person or with a nominative pronoun may appear
  assert.equal(f!.droppedSentences?.some((s) => /\b(?:he|she)\b/i.test(s)), false, 'no person-actor sentence may leak');
});

test('a governors.aspx biography (person-actor / named) stays suppressed even next to a keyword', async () => {
  // mixes an institutional keyword with biographical framing — the whole block must stay
  // hidden, because the surviving sentence is person-actor, not institutional history.
  const bio = 'He was also a Director of the Industrial Development Bank of India and held other posts.';
  const prod = [{ ...blk('prod', bio), sourceUrl: 'https://rbi.org.in/scripts/governors.aspx' }];
  const staging = [blk('staging', 'Entirely unrelated staging content.')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  assert.equal(res.findings.some((f) => f.prod?.url.includes('governors.aspx')), false, 'a person-actor biography must remain suppressed');
});

// ---------------------------------------------------------------- table-of-contents suppression

test('a table whose rows mostly duplicate page headings is suppressed entirely', async () => {
  // mirrors the live bug: a jump-link index whose entries name sections found elsewhere on
  // the same page — genuinely absent from staging, but it's chrome, not content.
  const page = 'toc-page';
  const h1 = tblk('prod', 'Central Board', 'heading', page);
  const h2 = tblk('prod', 'Local Boards', 'heading', page);
  const h3 = tblk('prod', 'Legal Framework', 'heading', page);
  const table = tblk('prod', 'Central Board Local Boards Legal Framework', 'table', page);
  const row1 = tblk('prod', 'Central Board', 'table-row', page);
  const row2 = tblk('prod', 'Local Boards', 'table-row', page);
  const row3 = tblk('prod', 'Legal Framework', 'table-row', page);
  const staging = [tblk('staging', 'Entirely unrelated staging content about currency.', 'paragraph', 'staging-page')];
  // orthogonal to everything — if suppression fails, every one of these would surface as dropped
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile([h1, h2, h3, table, row1, row2, row3], staging, embed);

  for (const b of [table, row1, row2, row3]) {
    assert.equal(res.findings.some((f) => f.prod?.id === b.id), false, `${b.text} must be suppressed as table-of-contents`);
  }
});

test('a real data table is unaffected by the table-of-contents rule', async () => {
  const page = 'data-page';
  const h1 = tblk('prod', 'Some Unrelated Section', 'heading', page);
  const table = tblk('prod', 'Institutes CAFRAL IGIDR IIBM', 'table', page);
  const row1 = tblk('prod', 'CAFRAL fully funded by RBI', 'table-row', page);
  const row2 = tblk('prod', 'IGIDR fully funded by RBI', 'table-row', page);
  const row3 = tblk('prod', 'IIBM co-sponsored by RBI', 'table-row', page);
  const staging = [tblk('staging', 'Entirely unrelated staging content.', 'paragraph', 'staging-page')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile([h1, table, row1, row2, row3], staging, embed);

  // none of the rows duplicate any heading — this is a genuine (if unmatched) data table
  assert.equal(res.findings.some((f) => f.prod?.id === table.id), true, 'a real table must not be suppressed');
});

// ---------------------------------------------------------------- non-table nav chrome (compound labels)

test('a compound "Label - Label" paragraph is suppressed when a segment matches the paired staging page\'s heading', async () => {
  // mirrors the live corpus exactly: prod's RTI Act page has two in-page jump-link labels
  // ("Disclosure Policy", "Disclosure Log") merged by the walker's short-run merge into one
  // paragraph. Neither is typed `heading` on prod's OWN page, but staging's redesign has a
  // real heading reading "Disclosure Policy" on the page this prod block best matches —
  // proof this is a label pair, not a fact.
  const prod = [blk('prod', 'Disclosure Policy - Disclosure Log', 'paragraph')];
  const staging = [tblk('staging', 'Disclosure Policy', 'heading', 'staging-rti-page')];
  const embed = embedderWith({});

  const res = await reconcile(prod, staging, embed);

  assert.equal(res.findings.some((f) => f.prod?.id === prod[0]!.id), false, 'compound nav label must be suppressed entirely');
});

test('ordinary prose with an incidental dash is not swept up by the compound-label rule', async () => {
  // the second segment is 7 tokens, over the 6-token label-shape cap — must not be treated as chrome
  const prod = [blk('prod', 'Interest rates rose sharply - inflation remained a concern throughout the year', 'paragraph')];
  const staging = [tblk('staging', 'Entirely unrelated staging content.', 'paragraph', 'staging-prose-page')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  assert.equal(res.findings.some((f) => f.prod?.id === prod[0]!.id), true, 'ordinary prose must still be reported normally');
});

// ---------------------------------------------------------------- slash-joined dual-facts

test('a slash-joined pair covers when staging has BOTH halves as separate listitems', async () => {
  // mirrors the live corpus: prod's Legal Framework page states both acts as one
  // slash-joined listitem; staging's redesign lists them as two separate listitems,
  // each individually present, but never as the joined string.
  const prod = [blk('prod', 'Public Debt Act, 1944/Government Securities Act, 2006', 'listitem')];
  const staging = [
    blk('staging', 'Public Debt Act, 1944 (opens in a new tab)', 'listitem'),
    blk('staging', 'Government Securities Act, 2006 (opens in a new tab)', 'listitem'),
  ];
  // orthogonal cosine on both sides — the fix must work off literal presence, not score
  const embed = embedderWith({
    [staging[0]!.text]: Math.PI / 2,
    [staging[1]!.text]: Math.PI / 2,
  });

  const res = await reconcile(prod, staging, embed);

  const f = res.findings.find((x) => x.prod?.id === prod[0]!.id);
  assert.ok(f, 'the prod block must still produce a finding record');
  assert.equal(f!.droppedSentences, undefined, 'both slash-separated halves are independently present in staging');
});

test('a slash-joined pair stays reported when only ONE half is actually present', async () => {
  // the other confirmed real example: "Regional Offices" is present in staging
  // (buried in a glued mega-block), but "Branches" appears nowhere at all. Must NOT
  // clear — a partial slash-match hiding a real gap is exactly what this fix must avoid.
  const prod = [blk('prod', 'Branches/Regional Offices', 'paragraph')];
  const staging = [blk('staging', 'A directory of Regional Offices across the country.', 'paragraph')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  const dropped = res.findings.find((f) => f.relation === 'dropped' && f.prod?.id === prod[0]!.id);
  assert.ok(dropped, 'must remain a reported drop — "Branches" is genuinely missing');
  assert.ok(dropped!.droppedSentences?.includes('Branches/Regional Offices'));
});

test('slash-splitting refuses a single-token half (not a real fragment)', () => {
  // guards the isRealFragment floor directly: a bare one-token half like "Branches"
  // must never be checked in isolation — it collides too easily to prove anything.
  const idx = buildPresenceIndex(['A page about Branches of the bank.']);
  // "Branches" alone is verbatim-present with a low-enough floor, but the slash-split
  // path must never get there in the first place because of the 2-token real-fragment
  // gate — this test simply pins that isVerbatimPresent itself still needs 4+ tokens
  // by default, which is what makes the gate meaningful.
  assert.equal(isVerbatimPresent('Branches', idx), false);
});

// ---------------------------------------------------------------- table line minTokens floor

test('isVerbatimPresent accepts a short fragment when minTokens is lowered', () => {
  const idx = buildPresenceIndex(['Download Organisation Chart PDF (231 KB)']);
  // 3 tokens each — refused at the default floor of 4, accepted at 2
  assert.equal(isVerbatimPresent('Download Organisation Chart', idx), false);
  assert.equal(isVerbatimPresent('Download Organisation Chart', idx, 2), true);
  assert.equal(isVerbatimPresent('PDF (231 kb)', idx), false);
  assert.equal(isVerbatimPresent('PDF (231 kb)', idx, 2), true);
});

test('a table caption/line fragment under the default 4-token floor still clears when verbatim in staging', async () => {
  // mirrors the live corpus exactly: prod's Organisation Structure table wholeText
  // splits (newline) into two 3-token lines; staging genuinely has the same words
  // verbatim, glued into a larger paragraph with no separating whitespace.
  const page = 'org-structure-page';
  const table = tblk('prod', 'Download Organisation Chart\nPDF (231 kb)', 'table', page);
  const staging = [
    tblk(
      'staging',
      'Download Organisation Chart PDF (231 KB)',
      'paragraph',
      page,
    ),
  ];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile([table], staging, embed);

  const f = res.findings.find((x) => x.prod?.id === table.id);
  assert.ok(f, 'the table must still produce a finding record');
  assert.equal(f!.droppedSentences, undefined, 'both lines are verbatim-present in staging once the floor is lowered');
});

test('a table below the row-count floor is not flagged, even if every row duplicates a heading', async () => {
  const page = 'small-toc-page';
  const h1 = tblk('prod', 'Central Board', 'heading', page);
  const h2 = tblk('prod', 'Local Boards', 'heading', page);
  const table = tblk('prod', 'Central Board Local Boards', 'table', page);
  const row1 = tblk('prod', 'Central Board', 'table-row', page);
  const row2 = tblk('prod', 'Local Boards', 'table-row', page);
  const staging = [tblk('staging', 'Entirely unrelated staging content.', 'paragraph', 'staging-page')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile([h1, h2, table, row1, row2], staging, embed);

  // TOC_MIN_ROWS = 3 — a 2-row table must not trigger the rule even at 100% overlap
  assert.equal(res.findings.some((f) => f.prod?.id === row1.id), true, 'below the row floor, rows report normally');
});

// ---------------------------------------------------------------- I1: orphaned table column-header

test('I1: a bare column-header line clears even with zero matched rows, while a real footnote survives', async () => {
  // mirrors the live bug exactly: the "Central Board of Directors" table's data rows are ALL
  // suppressed personnel ("Shri …", "Ms. …"), so NONE enters usedProd — the existing
  // explainedByRow guard `continue`s and the bare header "Section of RBI Act | Sr. No. |
  // Name" leaks as a phantom dropped finding. The fix clears a dropped line only when every
  // token is drawn from the table's own column-key vocabulary. The Local-Boards quorum
  // footnote carries value tokens absent from any column key, so it MUST still survive.
  const page = 'rbi-act-table-page';
  const table = tblk(
    'prod',
    'Section of RBI Act | Sr. No. | Name\nThe four Local Boards are not functioning due to lack of quorum.',
    'table',
    page,
  );
  const prow1 = rowBlk('prod', { 'Section of RBI Act': '8 (1) (a)', 'Sr. No.': '1.', Name: 'Shri Sanjay Malhotra Governor' }, page);
  const prow2 = rowBlk('prod', { 'Section of RBI Act': '8 (1) (b)', 'Sr. No.': '2.', Name: 'Ms. Revathy Iyer' }, page);
  const staging = [tblk('staging', 'Entirely unrelated staging content about currency.', 'paragraph', 'staging-page')];
  // everything orthogonal — no row ever matches, so matchedRowTexts is empty (the exact
  // failure). If the fix regressed, the header would still surface as dropped.
  const embed = embedderWith({
    [table.text]: Math.PI / 2,
    [prow1.text]: Math.PI / 2,
    [prow2.text]: Math.PI / 2,
    [staging[0]!.text]: 0,
  });

  const res = await reconcile([table, prow1, prow2], staging, embed);

  const f = res.findings.find((x) => x.prod?.id === table.id);
  assert.ok(f, 'the table must still produce a finding record');
  assert.equal(
    f!.droppedSentences?.some((s) => s.includes('Section of RBI Act')),
    false,
    'the bare column-header line must be cleared as pure structure',
  );
  assert.ok(
    f!.droppedSentences?.some((s) => s.includes('quorum')),
    'the genuine quorum footnote carries value tokens and MUST survive',
  );
});

// ---------------------------------------------------------------- I3: empty-state placeholders

test('I3: isEmptyStatePlaceholder matches empty-states but not a real short sentence', () => {
  for (const s of ['No Currency FAQs Found.', 'No results found.', 'No data available', 'No records found.'])
    assert.equal(isEmptyStatePlaceholder(s), true, `${s} should read as an empty-state`);
  for (const s of [
    'No bank may lend beyond the prescribed ceiling.', // >6 words
    'No entry is permitted here.', // tail is not found/available/records
    'No smoking allowed', // "allowed" is not in the tail set
    'Notes on the currency were found.', // does not start with the word "No"
  ])
    assert.equal(isEmptyStatePlaceholder(s), false, `${s} must NOT read as an empty-state`);
});

test('I3: a prod empty-state placeholder is not reported as missing content', async () => {
  // mirrors idx59: prod "No Currency FAQs Found." vs staging "No results found." — both are
  // "nothing here" states, not content, so the prod one must not surface as a drop.
  const prod = [blk('prod', 'No Currency FAQs Found.', 'paragraph')];
  const staging = [blk('staging', 'Entirely unrelated staging content.', 'paragraph')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  const f = res.findings.find((x) => x.prod?.id === prod[0]!.id);
  assert.equal(f?.droppedSentences?.length ?? 0, 0, 'an empty-state placeholder must not be reported as missing content');
});

test('I3: a real short sentence starting with "No" is still reported as missing', async () => {
  const prod = [blk('prod', 'No entry is permitted here.', 'paragraph')];
  const staging = [blk('staging', 'Entirely unrelated staging content.', 'paragraph')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  const dropped = res.findings.find((x) => x.relation === 'dropped' && x.prod?.id === prod[0]!.id);
  assert.ok(dropped?.droppedSentences?.some((s) => s.includes('No entry')), 'a real sentence must not be eaten by the empty-state filter');
});

// ---------------------------------------------------------------- lead-in / label scaffolding

test('isLeadInColonLabel: pure lead-ins/labels match; citation-bearing colon sentences do not', () => {
  // the 3 real corpus lead-ins the redesign drops as scaffolding
  for (const s of [
    'The Preamble of the Reserve Bank of India describes the basic functions of the Reserve Bank as:',
    'Issuer of currency:',
    'You may visit the following links for more information:',
  ])
    assert.equal(isLeadInColonLabel(s), true, `should read as a lead-in/label: ${s}`);

  // content-bearing colon sentences carry a factual anchor (a digit) — must be KEPT
  for (const s of [
    'As per the Right to Information (Regulation of Fee and Cost) Rules, 2005, the public authority shall charge:',
    "In its Medium-term Strategy Framework for the period 2023-2025 - 'Utkarsh 2.0', the Reserve Bank has the following Vision Statements:",
    'Further, to provide information under Section 7(5) of the Right to Information Act, 2005, the public authority shall:',
  ])
    assert.equal(isLeadInColonLabel(s), false, `citation-bearing sentence must be kept: ${s}`);

  // an ordinary content sentence that does not end with a colon is unaffected
  assert.equal(isLeadInColonLabel('The Reserve Bank regulates the issue of bank notes.'), false);
});

test('a colon-terminated lead-in block is not reported as missing content', async () => {
  // mirrors prod:prod-aboutusdisplay:17 — the verbose Preamble lead-in staging simplified away.
  const prod = [blk('prod', 'The Preamble of the Reserve Bank of India describes the basic functions of the Reserve Bank as:', 'paragraph')];
  const staging = [blk('staging', 'Entirely unrelated staging content.', 'paragraph')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  const f = res.findings.find((x) => x.prod?.id === prod[0]!.id);
  assert.equal(f?.droppedSentences?.length ?? 0, 0, 'a colon lead-in is scaffolding, not missing content');
});

test('a citation-bearing colon sentence IS still reported when genuinely absent (digit guard)', async () => {
  const prod = [blk('prod', 'As per the Right to Information Rules, 2005, the public authority shall charge:', 'paragraph')];
  const staging = [blk('staging', 'Entirely unrelated staging content.', 'paragraph')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  const dropped = res.findings.find((x) => x.relation === 'dropped' && x.prod?.id === prod[0]!.id);
  assert.ok(dropped?.droppedSentences?.some((s) => s.includes('Rules, 2005')), 'a citation-bearing colon sentence must not be dropped by the lead-in rule');
});

test('a multi-sentence block keeps its content sentence while dropping only a trailing lead-in', async () => {
  // only the colon lead-in clause is scaffolding; the real sentence beside it must survive.
  const prod = [blk('prod', 'The Reserve Bank publishes an annual financial-stability report. The report covers the following areas:', 'paragraph')];
  const staging = [blk('staging', 'Entirely unrelated staging content.', 'paragraph')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  const f = res.findings.find((x) => x.prod?.id === prod[0]!.id);
  assert.ok(f?.droppedSentences?.some((s) => s.includes('annual financial-stability report')), 'the real content sentence must survive');
  assert.equal(f?.droppedSentences?.some((s) => s.trim().endsWith('following areas:')), false, 'the trailing lead-in clause must be dropped');
});

// -------------------------------------------------------- short (3-token) label sentence floor

test('a 3-token nav-label sentence clears when verbatim elsewhere in staging (full-site validation case)', async () => {
  // mirrors the live full-site run: prod's sidebar nav includes "RBI Monetary Museum" as
  // its own listitem; staging carries the identical phrase verbatim, but glued into an
  // unrelated page's heading block, so cosine similarity between the two BLOCKS is weak.
  const prod = [blk('prod', 'RBI Monetary Museum', 'listitem')];
  const staging = [blk('staging', 'Home About Us RBI Museum RBI Monetary Museum Money is an intrinsic component of heritage.', 'paragraph')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  const f = res.findings.find((x) => x.prod?.id === prod[0]!.id);
  assert.equal(f?.droppedSentences, undefined, '3-token label verbatim-present elsewhere in staging must not be reported as missing');
});

test('a 3-token sentence containing a digit is NOT covered by the lowered floor (collision guard)', async () => {
  // "4 per cent." is exactly the kind of short numeric phrase that recurs by pure
  // coincidence across an unrelated staging page (a different rate, different context) —
  // the digit guard must keep this on the default (safer) 4-token floor.
  const prod = [blk('prod', 'The repo rate was cut to 4 per cent.', 'paragraph')];
  const staging = [blk('staging', 'An unrelated mention: inflation eased to 4 per cent last quarter.', 'paragraph')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  const f = res.findings.find((x) => x.prod?.id === prod[0]!.id);
  assert.ok(f?.droppedSentences?.some((s) => s.includes('4 per cent')), 'a digit-bearing short phrase must stay reported even if it coincidentally recurs elsewhere');
});

test('isVerbatimPresent: a 3-token label is refused at the default floor but accepted at the lowered short-label floor', () => {
  const idx = buildPresenceIndex(['Home About Us RBI Museum RBI Monetary Museum Money is an intrinsic component.']);
  assert.equal(isVerbatimPresent('RBI Monetary Museum', idx), false, 'refused at the default 4-token floor');
  assert.equal(isVerbatimPresent('RBI Monetary Museum', idx, 3), true, 'accepted once the floor is lowered to 3');
});

// ------------------------------------------------------------------------- dead/soft-404 pages

test('every block on a dead/soft-404 page is suppressed, even nav chrome that looks "missing"', async () => {
  // mirrors the live corpus exactly: a legacy URL that 200s but actually redirects to the
  // site's generic error template — the page never had real content, so its nav/footer
  // chrome must never surface as a "dropped" finding just because staging phrases its own
  // nav differently.
  // blk() defaults every block to the same pageId, so these three share one page.
  const nav1 = blk('prod', 'Sources of Information', 'listitem');
  const nav2 = blk('prod', 'Citizen\'s Charter', 'listitem');
  const errorMsg = blk('prod', 'Sorry for your inconvenience. The file you are looking for is not available or misspelled.', 'paragraph');
  const staging = [blk('staging', 'Entirely unrelated staging content.', 'paragraph')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile([nav1, nav2, errorMsg], staging, embed);

  for (const b of [nav1, nav2, errorMsg]) {
    assert.equal(res.findings.some((f) => f.prod?.id === b.id), false, `${b.text} must be suppressed as dead-page chrome`);
  }
});

// ------------------------------------------------------------------------- cross-page chrome

test('the same prod text repeated across many pages is suppressed as site chrome', async () => {
  // mirrors the live corpus: sidebar nav/footer chrome is extracted as its own block on every
  // page, identical text each time — genuinely absent from staging's differently-worded nav,
  // but that's presentation, not a content loss, on any ONE of those pages.
  const CHROME_TEXT = 'Skip to main content';
  const chromeBlocks = Array.from({ length: 9 }, (_, i) => tblk('prod', CHROME_TEXT, 'paragraph', `chrome-page-${i}`));
  // a real fact that happens to repeat on a couple of related pages must NOT be swept up —
  // well under the threshold.
  const realFact = [tblk('prod', 'Established in 1935 under the RBI Act.', 'paragraph', 'real-a'), tblk('prod', 'Established in 1935 under the RBI Act.', 'paragraph', 'real-b')];
  const staging = [tblk('staging', 'Entirely unrelated staging content.', 'paragraph', 'staging-page')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile([...chromeBlocks, ...realFact], staging, embed);

  for (const b of chromeBlocks) assert.equal(res.findings.some((f) => f.prod?.id === b.id), false, 'chrome repeated on 9 pages must be suppressed');
  for (const b of realFact) assert.equal(res.findings.some((f) => f.prod?.id === b.id), true, 'a fact repeated on only 2 pages must still be reported');
});

// ------------------------------------------------------------------------- Rs./Re. abbreviation

test('sentences() does not fracture "Rs." / "Re." as a sentence boundary', () => {
  assert.deepEqual(
    sentences('In 1982, the Rs. 5 note was introduced. A new series followed in 1985.'),
    ['In 1982, the Rs. 5 note was introduced.', 'A new series followed in 1985.'],
  );
  assert.deepEqual(sentences('The Re. 1 note remains legal tender.'), ['The Re. 1 note remains legal tender.']);
  // an ordinary sentence ending in a real word must still split normally
  assert.deepEqual(sentences('This is one sentence. This is another.'), ['This is one sentence.', 'This is another.']);
});

test('a paragraph containing "Rs." mid-sentence is covered as one unit, not two fragments', async () => {
  const prod = [blk('prod', 'In 2007, Rs. 1000 denomination notes were withdrawn from circulation.', 'paragraph')];
  const staging = [blk('staging', 'In 2007, Rs. 1000 denomination notes were withdrawn from circulation.', 'paragraph')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile(prod, staging, embed);

  const f = res.findings.find((x) => x.prod?.id === prod[0]!.id);
  assert.equal(f?.droppedSentences, undefined, 'the identical sentence must be fully covered, not split into two unmatched fragments');
});

test('a page with no error sentinel is unaffected by the dead-page rule', async () => {
  const real = blk('prod', 'A genuine paragraph of real content about monetary policy.', 'paragraph');
  const staging = [blk('staging', 'Entirely unrelated staging content.', 'paragraph')];
  const embed = embedderWith({ [staging[0]!.text]: Math.PI / 2 });

  const res = await reconcile([real], staging, embed);

  assert.equal(res.findings.some((f) => f.prod?.id === real.id), true, 'a normal page must not be swept up by the dead-page rule');
});
