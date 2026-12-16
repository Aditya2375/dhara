/**
 * The only model call in the product.
 *
 * Param 2 Embedding, BharatGen's text embedding model. One POST to an
 * OpenAI-compatible /v1/embeddings endpoint. Nothing else in Dhara talks to a model.
 *
 * Env:
 *   PARAM2_BASE_URL  e.g. https://<event-host>            (no trailing /v1)
 *   PARAM2_API_KEY   the team's event-only key
 *   PARAM2_MODEL     optional, defaults to bharatgenai/Param2-Embedding-1.4B
 */

const DEFAULTS = {
  model: process.env.PARAM2_MODEL || "bharatgenai/Param2-Embedding-1.4B",
  dimensions: Number(process.env.PARAM2_DIMENSIONS || 1024),
};

export const QUERY_INSTRUCTION =
  "Find the offence in the Bharatiya Nyaya Sanhita that the person described has committed.";

export class Param2Error extends Error {
  constructor(message, status) {
    super(message);
    this.name = "Param2Error";
    this.status = status;
  }
}

function endpoint() {
  const base = (process.env.PARAM2_BASE_URL || "").replace(/\/+$/, "");
  if (!base) throw new Param2Error("PARAM2_BASE_URL is not set", 500);
  return base.endsWith("/v1") ? `${base}/embeddings` : `${base}/v1/embeddings`;
}

/**
 * @param {string[]} texts
 * @param {{instruction?: string, dimensions?: number, timeoutMs?: number}} [opts]
 * @returns {Promise<number[][]>} one vector per input text
 */
async function embedOnce(texts, opts) {
  const key = process.env.PARAM2_API_KEY;
  if (!key) throw new Param2Error("PARAM2_API_KEY is not set", 500);

  const body = {
    model: DEFAULTS.model,
    input: texts,
    dimensions: opts.dimensions || DEFAULTS.dimensions,
    encoding_format: "float",
  };
  if (opts.instruction) body.instruction = opts.instruction;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs || 20000);
  let res;
  try {
    res = await fetch(endpoint(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (err) {
    throw new Param2Error(`model request failed: ${err.message}`, 502);
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Param2Error(
      `model returned ${res.status}: ${detail.slice(0, 300)}`,
      res.status === 429 ? 429 : 502,
    );
  }

  const json = await res.json();
  const data = json?.data;
  if (!Array.isArray(data) || data.length !== texts.length) {
    throw new Param2Error("unexpected response shape from the model", 502);
  }
  return data
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map((row) => {
      const vec = row.embedding;
      if (!Array.isArray(vec) || vec.length === 0) {
        throw new Param2Error("model returned an empty embedding", 502);
      }
      return vec;
    });
}

/**
 * Retries transient failures, and splits a batch that keeps failing, because one
 * over-long passage should not cost the whole index build.
 */
export async function embed(texts, opts = {}) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await embedOnce(texts, opts);
    } catch (err) {
      lastErr = err;
      const retryable = !(err instanceof Param2Error) || err.status === 429 || err.status === 502 || err.status === 500;
      if (!retryable) throw err;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1) ** 2));
    }
  }
  if (texts.length > 1) {
    const out = [];
    for (const t of texts) {
      const [v] = await embed([t], opts);
      out.push(v);
    }
    return out;
  }
  throw lastErr;
}

/** Dot product of two L2-normalised vectors, i.e. cosine similarity. */
export function dot(a, b) {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) s += a[i] * b[i];
  return s;
}

export function normalise(vec) {
  let n = 0;
  for (let i = 0; i < vec.length; i += 1) n += vec[i] * vec[i];
  n = Math.sqrt(n) || 1;
  return vec.map((v) => v / n);
}
