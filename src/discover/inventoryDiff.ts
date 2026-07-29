/**
 * Run-over-run inventory comparison.
 *
 * This is how pages added later get noticed: rather than trying to be exhaustive in a single
 * crawl, each run reports which URLs appeared and disappeared since the previous one. Pure
 * function over two inventories — no crawling, no I/O.
 */
import type { PageInventoryItem } from '../corpus/schema.js';

export function diffInventories(
  prev: PageInventoryItem[],
  curr: PageInventoryItem[],
): { added: PageInventoryItem[]; removed: PageInventoryItem[] } {
  const prevUrls = new Set(prev.map((i) => i.url));
  const currUrls = new Set(curr.map((i) => i.url));
  return {
    added: curr.filter((i) => !prevUrls.has(i.url)),
    removed: prev.filter((i) => !currUrls.has(i.url)),
  };
}
