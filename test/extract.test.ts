/** Extraction-layer tests: src/extract/*. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractFromGrid, type Grid } from '../src/extract/tables.js';
import { buildBlocks } from '../src/extract/walker.js';

function cell(text: string, isHeader = false) {
  return { text, isHeader };
}

test('extractFromGrid: rows carry the notes/caption separately, wholeText still has everything', () => {
  const grid: Grid = [
    [cell('Historical Banks', true), cell('', true)], // spanning caption row
    [cell('Name', true), cell('Year', true)],
    [cell('Bank of Hindostan'), cell('1770')],
    [cell('Discontinued in 1832', true), cell('', true)], // spanning footnote row
  ];
  const ex = extractFromGrid(grid);
  assert.equal(ex.caption, 'Historical Banks');
  assert.deepEqual(ex.notes, ['Discontinued in 1832']);
  assert.equal(ex.rows.length, 1);
  assert.ok(ex.wholeText.includes('Bank of Hindostan'), 'wholeText still carries full row data');
  assert.ok(ex.wholeText.includes('Discontinued in 1832'), 'wholeText still carries notes');
});

test('buildBlocks: a table with extractable rows emits caption/notes at the table level, NOT the row lines again', () => {
  const ex = extractFromGrid([
    [cell('Historical Banks', true), cell('', true)],
    [cell('Name', true), cell('Year', true)],
    [cell('Bank of Hindostan'), cell('1770')],
    [cell('Agra Bank'), cell('1833')],
    [cell('Discontinued in 1832', true), cell('', true)],
  ]);
  const blocks = buildBlocks([{ t: 'table', extract: ex }], { site: 'prod', sourceUrl: 'https://x/y', pageId: 'p' });

  const tableBlock = blocks.find((b) => b.blockType === 'table');
  const rowBlocks = blocks.filter((b) => b.blockType === 'table-row');

  assert.equal(rowBlocks.length, 2, 'both rows still get their own row-level block');
  assert.ok(tableBlock, 'the table-level block still exists (it carries the caption/notes)');
  assert.ok(tableBlock!.text.includes('Historical Banks'), 'table-level block keeps the caption');
  assert.ok(tableBlock!.text.includes('Discontinued in 1832'), 'table-level block keeps the notes');
  assert.equal(tableBlock!.text.includes('Bank of Hindostan'), false, 'row content must NOT be duplicated at the table level');
  assert.equal(tableBlock!.text.includes('Agra Bank'), false, 'row content must NOT be duplicated at the table level');
});

test('buildBlocks: a table with NO extractable rows still falls back to the full wholeText blob', () => {
  // A table the row-extractor couldn't parse (e.g. no real rows) — wholeText is the only
  // representation of it, so it must still be emitted in full.
  const ex = extractFromGrid([[cell('Just a caption span', true), cell('', true)]]);
  assert.equal(ex.rows.length, 0);
  const blocks = buildBlocks([{ t: 'table', extract: ex }], { site: 'prod', sourceUrl: 'https://x/y', pageId: 'p' });

  const tableBlock = blocks.find((b) => b.blockType === 'table');
  assert.ok(tableBlock);
  assert.equal(tableBlock!.text, ex.wholeText);
});
