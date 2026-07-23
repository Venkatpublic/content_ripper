/**
 * On-disk corpus writer — the contract handed to the matching layer.
 * output/<runId>/<site>/{inventory.json, blocks.ndjson, archives.json}
 */
import { mkdirSync, writeFileSync, appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ArchiveRecord, ContentBlock, PageInventoryItem, RunManifest, Site } from './schema.js';

export function siteDir(runDir: string, site: Site): string {
  const d = join(runDir, site);
  mkdirSync(d, { recursive: true });
  return d;
}

export function initBlocksFile(runDir: string, site: Site): string {
  const f = join(siteDir(runDir, site), 'blocks.ndjson');
  writeFileSync(f, ''); // truncate
  return f;
}

export function appendBlocks(blocksFile: string, blocks: ContentBlock[]): void {
  if (!blocks.length) return;
  appendFileSync(blocksFile, blocks.map((b) => JSON.stringify(b)).join('\n') + '\n');
}

export function writeInventory(runDir: string, site: Site, inv: PageInventoryItem[]): void {
  const sorted = [...inv].sort((a, b) => a.url.localeCompare(b.url));
  writeFileSync(join(siteDir(runDir, site), 'inventory.json'), JSON.stringify(sorted, null, 2));
}

export function writeArchives(runDir: string, site: Site, arc: ArchiveRecord[]): void {
  writeFileSync(join(siteDir(runDir, site), 'archives.json'), JSON.stringify(arc, null, 2));
}

export function writeManifest(runDir: string, manifest: RunManifest): void {
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'manifest.run.json'), JSON.stringify(manifest, null, 2));
}

export function readBlocks(runDir: string, site: Site): ContentBlock[] {
  const f = join(runDir, site, 'blocks.ndjson');
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as ContentBlock);
}
