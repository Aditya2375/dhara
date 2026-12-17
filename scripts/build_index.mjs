#!/usr/bin/env node
/**
 * Build the search index.
 *
 *   node scripts/build_index.mjs           # real embeddings (needs PARAM2_*)
 *   node scripts/build_index.mjs --stub    # hashed words, no model, for UI work
 *
 * Every section contributes three kinds of passage:
 *   t  its short title ("Snatching")
 *   f  the full section text
 *   s  each sentence, so a section is scored by its closest passage, not its average
 *
 * Embeddings are cached in data/emb_cache.jsonl, so an interrupted run resumes
 * instead of paying for the same text twice.
 *
 * Output: public/data/index.json (metadata + one scale per vector)
 *         public/data/vectors.bin (int8, row major, dims from index.json)
 */
import { readFile, writeFile, appendFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { embed, normalise, QUERY_INSTRUCTION } from "../lib/param2.mjs";
import { hashVector } from "../lib/hashvec.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const dataDir = existsSync(path.join(root, "data"))
  ? path.join(root, "data")
  : path.resolve(root, "..", "data");
const stub = process.argv.includes("--stub");
const DIMS = Number(process.env.PARAM2_DIMENSIONS || 1024);
const BATCH = 16;
const CACHE = path.join(dataDir, "emb_cache.jsonl");

function passages(section) {
  // t  the bare title, embedded with no instruction (kept for the record)
  // ti the same title embedded with the query instruction, which is what ships:
  //    the query is instructed, so the title side should be too
  const out = [{ kind: "t", text: section.title }, { kind: "ti", text: section.title }];
  out.push({ kind: "f", text: `${section.title}. ${section.text}`.slice(0, 1800) });
  const parts = section.text.replace(/\s+/g, " ").split(/(?<=[.;])\s+/);
  let buf = "";
  let n = 0;
  for (const part of parts) {
    buf = (buf ? `${buf} ${part}` : part).trim();
    if (buf.length > 150) {
      out.push({ kind: "s", text: buf });
      buf = "";
      n += 1;
      if (n >= 6) break;
    }
  }
  if (buf && n < 6) out.push({ kind: "s", text: buf });
  return out;
}

/** Latin words in a title, stemmed and stripped of stopwords, for the exact-name rule. */
const STOP = new Set("a an the my our your his her their its this that these those is was were be been am are do did does have has had i we you he she they it me us them of to in on at for from with without and or but if then than so as by about into over after before out up down away off again very just not no yes someone somebody something man men person people".split());
function stemWord(w) {
  const t = w.toLowerCase();
  for (const suf of ["ing", "ed", "es", "s"]) {
    if (t.length > 4 && t.endsWith(suf)) return t.slice(0, -suf.length);
  }
  return t;
}
/**
 * The Act defines some offences as special cases of another:
 *   "304. (1) Theft is snatching if, in order to commit theft, ..."
 * so 304 is a species of Theft. Parsed here, used by the page to put the specific
 * offence first when the person names it. Exactly one section in the Act is drafted
 * this way.
 */
function speciesOf(section, allTitles) {
  const m = /^\s*\d+\.\s*\(1\)\s*([A-Z][A-Za-z ,'-]{2,60}?)\s+is\s+([a-z]+)\s+if\b/.exec(section.text || "");
  if (!m) return {};
  const genus = m[1].trim();
  const speciesWord = stemWord(m[2]);
  return allTitles.has(genus) ? { speciesOf: genus, speciesWord } : {};
}

function tokensFor(text) {
  return [...new Set((text.toLowerCase().match(/[a-z]+/g) || [])
    .filter((w) => w.length >= 4 && !STOP.has(w))
    .map(stemWord))];
}

async function loadCache() {
  if (!existsSync(CACHE)) return new Map();
  const map = new Map();
  const raw = await readFile(CACHE, "utf8");
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      map.set(row.k, row.v);
    } catch {}
  }
  return map;
}

function quantise(vec) {
  let max = 0;
  for (const x of vec) max = Math.max(max, Math.abs(x));
  const scale = max || 1;
  const q = new Int8Array(vec.length);
  for (let i = 0; i < vec.length; i += 1) {
    q[i] = Math.max(-127, Math.min(127, Math.round((vec[i] / scale) * 127)));
  }
  return { q, scale };
}

async function main() {
  const sections = JSON.parse(await readFile(path.join(dataDir, "bns.json"), "utf8"));
  let schedule = [];
  try {
    schedule = JSON.parse(await readFile(path.join(dataDir, "first_schedule.json"), "utf8"));
  } catch {}

  const bySection = new Map();
  for (const row of schedule) {
    if (!bySection.has(row.section)) bySection.set(row.section, []);
    bySection.get(row.section).push(row);
  }

  const chunks = [];
  for (const s of sections) {
    const rows = bySection.get(s.number) || [];
    const first = rows[0] || null;
    passages(s).forEach((p, i) => {
      chunks.push({
        id: `${s.number}-${p.kind}${p.kind === "s" ? i : ""}`,
        section: s.number,
        kind: p.kind,
        text: p.text,
        meta: {
          title: s.title,
          cognizable: first?.cognizable || "",
          bailable: first?.bailable || "",
          court: first?.court || "",
          punishment: first?.punishment || "",
          variants: rows.map((r) => ({ sub: r.sub, offence: r.offence, punishment: r.punishment, cognizable: r.cognizable, bailable: r.bailable, court: r.court })),
        },
      });
    });
  }
  const fullText = new Map(sections.map((s) => [s.number, s.text]));

  const cache = await loadCache();
  const todo = chunks.filter((c) => !cache.has(c.id));
  console.log(`chunks ${chunks.length}, cached ${chunks.length - todo.length}, to embed ${todo.length}`);

  if (stub) {
    for (const c of todo) {
      const v = hashVector(c.text, DIMS);
      cache.set(c.id, v);
      await appendFile(CACHE, JSON.stringify({ k: c.id, v }) + "\n");
    }
  } else {
    for (let i = 0; i < todo.length; i += BATCH) {
      const batch = todo.slice(i, i + BATCH);
      const instructed = batch.every((c) => c.kind === "ti");
      const vecs = await embed(batch.map((c) => c.text), instructed
        ? { instruction: QUERY_INSTRUCTION, dimensions: DIMS }
        : { dimensions: DIMS });
      for (let j = 0; j < batch.length; j += 1) {
        const v = normalise(vecs[j]).map((x) => Number(x.toFixed(6)));
        cache.set(batch[j].id, v);
        await appendFile(CACHE, JSON.stringify({ k: batch[j].id, v }) + "\n");
      }
      process.stdout.write(`\r embedded ${Math.min(i + BATCH, todo.length)}/${todo.length}`);
    }
    process.stdout.write("\n");
  }

  // Two passages per section are shipped: the full text, and the title on its own.
  // The title carries the offence name ("Snatching", "Cheating") and fusing it with
  // the full text lifted top-1 from 38% to 52% on the evaluation set; see
  // EVALUATION.md. Sentences are measured but not shipped, so the payload stays two
  // vectors per section.
  const shipped = chunks.filter((c) => c.kind === "f");
  const shippedTitles = chunks.filter((c) => c.kind === "ti");
  const dims = cache.get(shipped[0].id)?.length || DIMS;

  function pack(list) {
    const centre = new Float64Array(dims);
    for (const c of list) {
      const v = normalise(cache.get(c.id));
      for (let i = 0; i < dims; i += 1) centre[i] += v[i] / list.length;
    }
    const buf = new Int8Array(list.length * dims);
    const scales = new Float32Array(list.length);
    list.forEach((c, i) => {
      const v = cache.get(c.id);
      if (!v) throw new Error(`missing vector for ${c.id}`);
      const { q, scale } = quantise(v);
      buf.set(q, i * dims);
      scales[i] = scale;
    });
    return { centre, buf, scales };
  }

  const titleSet = new Set(sections.map((x) => x.title));
  const full = pack(shipped);
  const titles = pack(shippedTitles);

  const index = {
    model: stub ? "hash-bow-baseline" : process.env.PARAM2_MODEL || "param2-embedding",
    instruction: "Retrieve the statutory section that covers the situation described.",
    dims,
    builtAt: new Date().toISOString(),
    source: {
      act: "Bharatiya Nyaya Sanhita, 2023 (Act 45 of 2023)",
      actFrom: "Gazette of India, Extraordinary, Part II s.1, 25 December 2023",
      scheduleFrom: "First Schedule, classification of offences - National Crime Records Bureau, MHA",
    },
    vectors: "/data/vectors.bin",
    titleVectors: "/data/titles.bin",
    centre: Array.from(full.centre, (x) => Number(x.toFixed(6))),
    titleCentre: Array.from(titles.centre, (x) => Number(x.toFixed(6))),
    titleWeight: 0.8,
    titleLengthBeta: 0.3,
    sections: Object.fromEntries(
      sections.map((x) => {
        const rows = bySection.get(x.number) || [];
        const first = rows[0] || {};
        return [
          x.number,
          {
            title: x.title,
            titleTokens: tokensFor(x.title),
            ...speciesOf(x, titleSet),
            text: x.text,
            cognizable: first.cognizable || "",
            bailable: first.bailable || "",
            court: first.court || "",
            punishment: first.punishment || "",
            variants: rows.map((r) => ({ sub: r.sub, offence: r.offence, punishment: r.punishment, cognizable: r.cognizable, bailable: r.bailable, court: r.court })),
          },
        ];
      }),
    ),
    scales: Array.from(full.scales, (x) => Number(x.toFixed(6))),
    titleScales: Array.from(titles.scales, (x) => Number(x.toFixed(6))),
    chunks: shipped.map(({ id, section, kind }) => ({ id, section, kind })),
  };

  await mkdir(path.join(root, "public", "data"), { recursive: true });
  await writeFile(path.join(root, "public", "data", "index.json"), JSON.stringify(index));
  await writeFile(path.join(root, "public", "data", "vectors.bin"), Buffer.from(full.buf.buffer));
  await writeFile(path.join(root, "public", "data", "titles.bin"), Buffer.from(titles.buf.buffer));
  const mb = ((full.buf.byteLength + titles.buf.byteLength) / 1048576).toFixed(2);
  console.log(`wrote index.json + vectors.bin + titles.bin (${mb} MB, ${shipped.length} sections, ${dims} dims)`);
}

main().catch((e) => {
  console.error("\n" + e.message);
  process.exit(1);
});
