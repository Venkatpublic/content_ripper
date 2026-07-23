/**
 * Local, on-device embeddings via Transformers.js (ONNX runtime) — no API calls,
 * no rate limits, works fully offline after the one-time model download.
 *
 * Chosen over Voyage's cloud API because Voyage's no-billing-method tier caps
 * requests at 3 items / 3-per-minute, which would take hours for a real corpus.
 * `all-MiniLM-L6-v2` is the standard small, fast sentence-embedding model — good
 * semantic-similarity quality for general English content, ~90MB, CPU-friendly.
 */
import type { EmbedProvider, InputType } from './provider.js';

const MODEL_ID = process.env.LOCAL_EMBED_MODEL || 'Xenova/all-MiniLM-L6-v2';
const MAX_CHARS = 2000; // the model's own max sequence length truncates further anyway

type Extractor = (texts: string[], opts: { pooling: string; normalize: boolean }) => Promise<{ data: Float32Array; dims: number[] }>;

let extractorPromise: Promise<Extractor> | null = null;
async function getExtractor(): Promise<Extractor> {
  if (!extractorPromise) {
    process.stderr.write(`[embed] loading local model ${MODEL_ID} (one-time download to ~/.cache if not present)…\n`);
    extractorPromise = (async () => {
      const { pipeline } = await import('@huggingface/transformers');
      const p = await pipeline('feature-extraction', MODEL_ID);
      process.stderr.write(`[embed] local model ready\n`);
      return p as unknown as Extractor;
    })();
  }
  return extractorPromise;
}

export class LocalEmbedProvider implements EmbedProvider {
  name = 'local';
  model = MODEL_ID;
  dim = 384; // all-MiniLM-L6-v2 output dimension
  private batchSize = 32; // memory/throughput tuning only — no rate-limit concern locally

  async embed(texts: string[], _inputType: InputType): Promise<Float32Array[]> {
    if (!texts.length) return [];
    const extractor = await getExtractor();
    const out: Float32Array[] = [];
    const totalBatches = Math.ceil(texts.length / this.batchSize);
    const t0 = Date.now();
    for (let i = 0; i < texts.length; i += this.batchSize) {
      const chunk = texts.slice(i, i + this.batchSize).map((t) => (t.length > MAX_CHARS ? t.slice(0, MAX_CHARS) : t));
      const result = await extractor(chunk, { pooling: 'mean', normalize: true });
      const dim = result.dims[result.dims.length - 1]!;
      this.dim = dim;
      for (let r = 0; r < chunk.length; r++) out.push(Float32Array.from(result.data.slice(r * dim, (r + 1) * dim)));
      const batchNum = i / this.batchSize + 1;
      if (totalBatches > 5 && batchNum % 10 === 0) {
        process.stderr.write(`[embed] local batch ${batchNum}/${totalBatches} (${out.length}/${texts.length} texts, ${((Date.now() - t0) / 1000).toFixed(0)}s elapsed)…\n`);
      }
    }
    return out;
  }
}
