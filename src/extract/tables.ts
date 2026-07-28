/**
 * Table handling — the crux of cross-presentation matching.
 * Legacy prod uses <table> for BOTH data and page layout, so we must:
 *   1. tell data tables from layout tables (layout tables are descended into, not serialized),
 *   2. grid-normalize rowspan/colspan before reading rows,
 *   3. emit BOTH a whole-table block AND per-row kv/table-row blocks, so a fact in a
 *      prod table row can match the same fact rendered as a staging card.
 */
import type { CheerioAPI, Cheerio } from 'cheerio';
import type { AnyNode, Element } from 'domhandler';

export interface GridCell {
  text: string;
  isHeader: boolean;
}
export type Grid = GridCell[][];

const cellText = ($: CheerioAPI, el: AnyNode) => $(el).text().replace(/\s+/g, ' ').trim();

/** A table is "layout" (not data) if any cell contains a nested block container. */
export function isLayoutTable($: CheerioAPI, table: Element): boolean {
  if ($(table).find('table').length > 0) return true;
  // block-level descendants inside cells => being used for layout
  const blocky = $(table).find('td p, td div, td ul, td ol, th p, th div').length;
  const rows = $(table).find('tr').length;
  const cells = $(table).find('td, th').length;
  if (rows <= 1 && cells <= 1) return true; // single-cell wrapper
  // heavy block content and few rows => layout
  if (blocky > 0 && rows <= 2) return true;
  // A real data table's cells hold plain text/spans, not nested paragraphs/lists —
  // several such nested elements anywhere in the table (regardless of row count)
  // means it's an article/section wrapped in <table> for layout, not tabular data.
  // (Found via a real page: RBI's Communication Policy article — 159 <p> tags — sits
  // inside one 3-row table, which the row-count-only check above completely missed.)
  if (blocky >= 3) return true;
  return false;
}

/** Expand rowspan/colspan into a full rectangular grid. */
export function gridNormalize($: CheerioAPI, table: Element): Grid {
  const grid: Grid = [];
  const occupied: boolean[][] = [];
  const rows = $(table).children('tbody').length
    ? $(table).children('tbody').children('tr').toArray()
    : $(table).find('tr').toArray();

  rows.forEach((tr, r) => {
    if (!grid[r]) grid[r] = [];
    if (!occupied[r]) occupied[r] = [];
    let c = 0;
    $(tr)
      .children('td, th')
      .toArray()
      .forEach((cell) => {
        while (occupied[r]![c]) c++; // skip cells filled by a rowspan above
        const isHeader = (cell as Element).tagName?.toLowerCase() === 'th';
        const text = cellText($, cell);
        const colspan = Math.max(1, parseInt($(cell).attr('colspan') || '1', 10) || 1);
        const rowspan = Math.max(1, parseInt($(cell).attr('rowspan') || '1', 10) || 1);
        for (let dr = 0; dr < rowspan; dr++) {
          for (let dc = 0; dc < colspan; dc++) {
            const rr = r + dr;
            const cc = c + dc;
            if (!grid[rr]) grid[rr] = [];
            if (!occupied[rr]) occupied[rr] = [];
            grid[rr]![cc] = { text, isHeader };
            occupied[rr]![cc] = true;
          }
        }
        c += colspan;
      });
  });
  // pad ragged rows
  const width = grid.reduce((m, row) => Math.max(m, row.length), 0);
  for (const row of grid) for (let i = 0; i < width; i++) if (!row[i]) row[i] = { text: '', isHeader: false };
  return grid;
}

export interface TableExtract {
  caption?: string;
  headers: string[]; // best-effort column headers
  rows: Array<{ rowHeader?: string; columns: Record<string, string>; cells: string[] }>;
  notes: string[]; // spanning footnote/sub-title rows — not data, not the caption
  wholeText: string; // canonical serialization of the whole table
}

/** A "spanning" row is one merged cell stretched across the table (colspan) —
 *  i.e. a title/caption or a footnote, NOT a data row or column header. */
function rowMeta(row: GridCell[]) {
  const nonEmpty = row.map((c) => c.text).filter((t) => t !== '');
  const distinct = new Set(nonEmpty);
  return {
    allHeader: row.length > 0 && row.every((c) => c.isHeader),
    spanning: row.length > 1 && nonEmpty.length > 0 && distinct.size === 1,
    firstText: nonEmpty[0] ?? '',
  };
}

export function extractTable($: CheerioAPI, table: Element, tableId: string): TableExtract {
  const caption = cellText($, $(table).find('caption').get(0) as AnyNode) || undefined;
  return extractFromGrid(gridNormalize($, table), caption);
}

/** Grid -> structured table. Shared by the prod (cheerio) and staging (browser) lanes. */
export function extractFromGrid(grid: Grid, captionIn?: string): TableExtract {
  let caption = captionIn;
  if (grid.length === 0) return { headers: [], rows: [], notes: [], wholeText: '', caption };
  const meta = grid.map(rowMeta);

  // caption = explicit <caption>, else the leading spanning title row(s)
  let captionRowIdx = -1;
  if (!caption) {
    for (let i = 0; i < grid.length; i++) {
      if (meta[i]!.spanning) {
        caption = meta[i]!.firstText;
        captionRowIdx = i;
        break;
      }
      if (meta[i]!.firstText) break; // first real row reached
    }
  }

  // header = first NON-spanning all-<th> row
  const headerRowIdx = grid.findIndex((row, i) => !meta[i]!.spanning && meta[i]!.allHeader);
  const rawHeaders = headerRowIdx >= 0 ? grid[headerRowIdx]!.map((c) => c.text) : [];
  // de-dup repeated header labels
  const seen = new Map<string, number>();
  const headers = rawHeaders.map((h) => {
    if (!h) return h;
    const n = (seen.get(h) ?? 0) + 1;
    seen.set(h, n);
    return n > 1 ? `${h} (${n})` : h;
  });

  const rows: TableExtract['rows'] = [];
  const notes: string[] = [];
  for (let r = 0; r < grid.length; r++) {
    if (r === captionRowIdx || r === headerRowIdx) continue;
    if (headerRowIdx >= 0 && r < headerRowIdx) continue; // pre-header spanning/blank
    const m = meta[r]!;
    if (m.spanning) {
      notes.push(m.firstText); // footnote / sub-title row
      continue;
    }
    const cells = grid[r]!.map((c) => c.text);
    if (cells.every((t) => t === '')) continue;
    const columns: Record<string, string> = {};
    cells.forEach((val, i) => {
      const key = headers[i] && headers[i] !== '' ? headers[i]! : `col${i + 1}`;
      columns[key] = val;
    });
    const rowHeader = grid[r]!.find((c) => c.isHeader)?.text || cells.find((t) => t !== '');
    rows.push({ rowHeader, columns, cells });
  }

  const headerLine = headers.filter(Boolean).join(' | ');
  const rowLines = rows.map((row) => row.cells.filter((c) => c !== '').join(' | '));
  const wholeText = [caption, headerLine, ...rowLines, ...notes].filter(Boolean).join('\n');
  return { caption, headers, rows, notes, wholeText };
}

/** Convenience used by the walker. */
export const findTables = ($: CheerioAPI, root: Cheerio<AnyNode>) =>
  root.find('table').toArray() as Element[];
