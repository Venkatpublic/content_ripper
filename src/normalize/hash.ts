/**
 * Deterministic, idempotent normalization + location-free block hashing.
 * The SAME function runs on prod (cheerio) and staging (browser) text, which is
 * what makes the two corpora comparable.
 */
import { createHash } from 'node:crypto';
import type { BlockType, StructuredValue } from '../corpus/schema.js';

const SEP = ''; // field separator that cannot occur in normalized text

/** Dynamic-value masks: applied to normalized text so volatile values inside
 *  otherwise-real content don't create false diffs. Substantive numbers
 *  (amounts, phone, addresses) are deliberately NOT masked. */
const MASKS: Array<{ re: RegExp; token: string }> = [
  // relative time: "3 minutes ago"
  { re: /\b\d+\s+(second|minute|hour|day|week|month|year)s?\s+ago\b/gi, token: '<RELTIME>' },
  // "last updated ... 21/07/2026" / "last reviewed and updated on ..."
  { re: /\b(last\s+(?:reviewed(?:\s+and\s+updated)?|updated)[^0-9]{0,20})\d[\d/.\-]{5,}\w*/gi, token: '$1<DATE>' },
  // clock times "04:35:15 IST" / "12:45 PM"
  { re: /\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm|ist|utc|gmt)?\b/gi, token: '<TIME>' },
  // ISO / dd-mm-yyyy / mm/dd/yyyy dates
  { re: /\b\d{4}-\d{2}-\d{2}\b/g, token: '<DATE>' },
  { re: /\b\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}\b/g, token: '<DATE>' },
  // visitor counters "Total Visitor : 6,613"
  { re: /\b(?:total|today|monthly)\s+visitors?\s*:?\s*[\d,]+/gi, token: '<COUNTER>' },
  // csrf/nonce-ish long hex tokens
  { re: /\b[A-Fa-f0-9]{24,}\b/g, token: '<NONCE>' },
];

export function normalizeText(input: string): string {
  let t = input.normalize('NFKC');
  // strip zero-width (200B-200D), BOM (FEFF), and Private-Use-Area (E000-F8FF, icon fonts)
  t = t.replace(/[​-‍﻿-]/g, '');
  // line endings
  t = t.replace(/\r\n?/g, '\n');
  // exotic spaces / NBSP / tabs -> single space
  t = t.replace(/[\t   -   　]/g, ' ');
  // canonicalize typography (kills redesign-driven punctuation churn)
  t = t.replace(/[‘’‚‛]/g, "'").replace(/[“”„‟]/g, '"');
  t = t.replace(/[–—―]/g, '-').replace(/…/g, '...');
  // apply dynamic-value masks
  for (const { re, token } of MASKS) t = t.replace(re, token);
  // collapse whitespace, drop empty lines, trim; PRESERVE CASE
  t = t
    .split('\n')
    .map((l) => l.replace(/ {2,}/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
  return t;
}

function canonicalStructured(v: StructuredValue | undefined): string {
  if (!v) return '';
  switch (v.kind) {
    case 'table-row': {
      const cols = Object.keys(v.columns)
        .sort()
        .map((k) => `${normalizeText(k)}=${normalizeText(v.columns[k] ?? '')}`)
        .join('|');
      return `row${SEP}${cols}`;
    }
    case 'kv':
      return `kv${SEP}${normalizeText(v.key)}=${normalizeText(v.value)}`;
    case 'faq':
      return `faq${SEP}${normalizeText(v.question)}${SEP}${normalizeText(v.answer)}`;
    case 'card':
      return `card${SEP}${normalizeText(v.title ?? '')}${SEP}${normalizeText(v.body ?? '')}`;
  }
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** Identity hash: blockType + normalized text (+ canonical structured value). */
export function blockHash(blockType: BlockType, normalizedText: string, structured?: StructuredValue): string {
  return sha256([blockType, normalizedText, canonicalStructured(structured)].join(SEP));
}

/** Order-insensitive token-set hash — powers within-page dedup + cheap near-match prefilter. */
export function softHash(normalizedText: string): string {
  const tokens = Array.from(
    new Set(
      normalizedText
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter(Boolean),
    ),
  ).sort();
  return sha256(tokens.join(' '));
}

/** Rough token estimate (chars/4) — used to decide sentence sub-indexing. */
export const estTokens = (s: string) => Math.ceil(s.length / 4);
