/**
 * Embeddings — Voyage cloud provider + content-hash disk cache + cosine ANN.
 * Cache is keyed by sha256(normalizedText) namespaced by (model,inputType), so
 * re-runs only embed changed blocks.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type InputType = 'document' | 'query';
export type Float32ArrayLike = Float32Array;

export interface EmbedProvider {
  name: string;
  model: string;
  dim: number;
  /** returns one unit-normalized vector per input text, in order. */
  embed(texts: string[], inputType: InputType): Promise<Float32Array[]>;
}

const textHash = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

function normalize(vec: number[]): Float32Array {
  let n = 0;
  for (const x of vec) n += x * x;
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i]! / n;
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const estTokens = (s: string) => Math.ceil(s.length / 4);

export class VoyageProvider implements EmbedProvider {
  name = 'voyage';
  dim = 1024;
  // Voyage's no-billing-method tier is 3 RPM / 10K TPM (confirmed via the
  // `x-api-warning` response header — the 200M free-token allowance is separate
  // and unaffected). Two independent safeguards, since either alone is insufficient:
  //  (a) per-text truncation — a single mis-extracted block (e.g. a legacy layout
  //      table misread as one giant table-row) can alone exceed 10K tokens, and no
  //      amount of retrying or spacing fixes an over-budget SINGLE request;
  //  (b) token-budget batching (not fixed item count) — many short texts still need
  //      to be grouped by actual size, not a guessed count, to stay under the cap.
  // Pacing every request (not just retries) against a GLOBAL last-request timestamp
  // keeps us under 3 RPM regardless of how many embed() calls run back to back.
  private maxCharsPerText = 4000; // ~1000 tokens ceiling per single text
  private maxTokensPerBatch = 8500; // safety margin under the 10K TPM ceiling
  private minIntervalMs = Number(process.env.VOYAGE_MIN_INTERVAL_MS) || 21000; // 60s/3rpm + margin
  private lastRequestAt = 0;
  constructor(private key: string, public model = process.env.VOYAGE_MODEL || 'voyage-3.5') {}

  /** Group texts into batches whose ESTIMATED token sum stays under the TPM cap. */
  private makeBatches(texts: string[]): string[][] {
    const batches: string[][] = [];
    let cur: string[] = [];
    let curTokens = 0;
    for (const raw of texts) {
      const t = raw.length > this.maxCharsPerText ? raw.slice(0, this.maxCharsPerText) + ' …[truncated]' : raw;
      const tok = estTokens(t);
      if (cur.length && curTokens + tok > this.maxTokensPerBatch) {
        batches.push(cur);
        cur = [];
        curTokens = 0;
      }
      cur.push(t);
      curTokens += tok;
    }
    if (cur.length) batches.push(cur);
    return batches;
  }

  private async throttle(): Promise<void> {
    const wait = this.minIntervalMs - (Date.now() - this.lastRequestAt);
    if (wait > 0) await sleep(wait);
    this.lastRequestAt = Date.now();
  }

  private async call(texts: string[], inputType: InputType, attempt = 0): Promise<number[][]> {
    await this.throttle();
    const res = await fetch('https://api.voyageai.com/v1/embeddings', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ input: texts, model: this.model, input_type: inputType }),
    });
    if (res.status === 429 || res.status >= 500) {
      const maxAttempts = 6;
      const body = await res.text().catch(() => '');
      if (attempt >= maxAttempts) throw new Error(`voyage ${res.status} after ${maxAttempts} retries: ${body.slice(0, 300)}`);
      const ra = parseFloat(res.headers.get('retry-after') || '0');
      const wait = ra > 0 ? ra * 1000 + 1000 : this.minIntervalMs * (attempt + 1);
      process.stderr.write(`[embed] voyage ${res.status}, retry ${attempt + 1}/${maxAttempts} in ${Math.round(wait / 1000)}s — ${body.slice(0, 150)}\n`);
      await sleep(wait);
      return this.call(texts, inputType, attempt + 1);
    }
    if (!res.ok) throw new Error(`voyage ${res.status}: ${JSON.stringify(await res.json()).slice(0, 200)}`);
    const j = (await res.json()) as { data: Array<{ embedding: number[]; index: number }> };
    return j.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
  }

  async embed(texts: string[], inputType: InputType): Promise<Float32Array[]> {
    const out: Float32Array[] = [];
    const batches = this.makeBatches(texts);
    const truncatedCount = texts.filter((t) => t.length > this.maxCharsPerText).length;
    if (batches.length > 1) {
      const etaMin = Math.ceil((batches.length * this.minIntervalMs) / 60000);
      process.stderr.write(`[embed] ${texts.length} texts in ${batches.length} token-budget batches, paced at ${Math.round(this.minIntervalMs / 1000)}s/req (free-tier 3 RPM) — ETA ~${etaMin} min\n`);
    }
    if (truncatedCount) process.stderr.write(`[embed] ${truncatedCount} oversized text(s) truncated to ${this.maxCharsPerText} chars before embedding (full text is preserved for matching/display)\n`);
    for (let b = 0; b < batches.length; b++) {
      const chunk = batches[b]!;
      if (batches.length > 1) {
        const tok = chunk.reduce((s, t) => s + estTokens(t), 0);
        process.stderr.write(`[embed] batch ${b + 1}/${batches.length} (${chunk.length} texts, ~${tok} est. tokens)…\n`);
      }
      const vecs = await this.call(chunk, inputType);
      for (const v of vecs) {
        if (this.dim !== v.length) this.dim = v.length;
        out.push(normalize(v));
      }
    }
    return out;
  }
}

export class EmbeddingCache {
  private map = new Map<string, Float32Array>();
  private file: string;
  private dirty = 0;
  constructor(cacheDir: string, model: string, inputType: InputType) {
    mkdirSync(cacheDir, { recursive: true });
    // model IDs can contain "/" (e.g. HF's "Xenova/all-MiniLM-L6-v2"), which path.join
    // would otherwise read as a subdirectory that was never created (ENOENT on save).
    const safeModel = model.replace(/[^a-zA-Z0-9_.-]/g, '_');
    this.file = join(cacheDir, `emb-${safeModel}-${inputType}.json`);
    if (existsSync(this.file)) {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, number[]>;
      for (const [h, v] of Object.entries(raw)) this.map.set(h, Float32Array.from(v));
    }
  }
  get(hash: string) {
    return this.map.get(hash);
  }
  set(hash: string, vec: Float32Array) {
    this.map.set(hash, vec);
    this.dirty++;
  }
  save() {
    if (!this.dirty) return;
    const obj: Record<string, number[]> = {};
    for (const [h, v] of this.map) obj[h] = Array.from(v);
    writeFileSync(this.file, JSON.stringify(obj));
    this.dirty = 0;
  }
}

/** Embed a set of texts, using the cache; returns hash -> vector. */
export async function embedTexts(
  texts: string[],
  provider: EmbedProvider,
  cache: EmbeddingCache,
  inputType: InputType = 'document',
): Promise<{ byHash: Map<string, Float32Array>; embedded: number; cached: number }> {
  const byHash = new Map<string, Float32Array>();
  const misses: string[] = [];
  const missHashes: string[] = [];
  let cached = 0;
  for (const t of texts) {
    const h = textHash(t);
    if (byHash.has(h)) continue;
    const hit = cache.get(h);
    if (hit) {
      byHash.set(h, hit);
      cached++;
    } else {
      misses.push(t);
      missHashes.push(h);
    }
  }
  if (misses.length) {
    const vecs = await provider.embed(misses, inputType);
    for (let i = 0; i < misses.length; i++) {
      const h = missHashes[i]!;
      const v = vecs[i]!;
      cache.set(h, v);
      byHash.set(h, v);
    }
    cache.save();
  }
  return { byHash, embedded: misses.length, cached };
}

export const hashOf = textHash;

export function cosine(a: Float32Array, b: Float32Array): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
}

/** Brute-force top-k nearest (cosine) of `query` over `pool`. Fine for a few thousand. */
export function topK(query: Float32Array, pool: Array<{ id: string; vec: Float32Array }>, k: number): Array<{ id: string; score: number }> {
  const scored = pool.map((p) => ({ id: p.id, score: cosine(query, p.vec) }));
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, k);
}
