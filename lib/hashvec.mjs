/**
 * A hashed bag-of-words vector. Not a model: a deterministic hash of the words.
 *
 * Two uses:
 *   1. `npm run index -- --stub` lets the whole app be built and clicked through
 *      before the model key exists.
 *   2. It is the keyword baseline in the evaluation, in the same shape as a real
 *      embedding so the two are compared on identical footing.
 */
const DIMS = 1024;

function tokens(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1);
}

export function hashVector(text, dims = DIMS) {
  const v = new Float64Array(dims);
  for (const tok of tokens(text)) {
    // FNV-1a
    let h = 2166136261;
    for (let i = 0; i < tok.length; i += 1) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = (h >>> 0) % dims;
    const sign = (h >>> 31) & 1 ? -1 : 1;
    v[idx] += sign;
  }
  let n = 0;
  for (let i = 0; i < dims; i += 1) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  return Array.from(v, (x) => x / n);
}
