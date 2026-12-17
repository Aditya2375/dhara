#!/usr/bin/env node
/**
 * The evaluation behind EVALUATION.md.
 *
 *   node eval/run_eval.mjs
 *
 * Runs the same 60 situations (12 scenarios x en/hi/mr/ta/bn) through two rankers
 * over the same 358 sections:
 *   - Param 2 Embedding, query instruction, full-text vector fused with the title vector
 *     (what the product does)
 *   - a hashed bag-of-words baseline in the same vector shape (what keyword search does)
 * and reports recall@1, recall@3 and MRR for each, per language, plus how consistent
 * the model's answers are across languages for the same situation.
 */
import { readFile, writeFile } from "node:fs/promises";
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

const idx = JSON.parse(await readFile(path.join(root, "public", "data", "index.json"), "utf8"));
const vecBuf = await readFile(path.join(root, "public", "data", "vectors.bin"));
const q8 = new Int8Array(vecBuf.buffer, vecBuf.byteOffset, vecBuf.byteLength);
const tBuf = await readFile(path.join(root, "public", "data", "titles.bin"));
const t8 = new Int8Array(tBuf.buffer, tBuf.byteOffset, tBuf.byteLength);
const TITLE_WEIGHT = idx.titleWeight ?? 0.45;

/** dequantised vectors, exactly as the page scores them: centred, one per section */
function dequantise(buf, scales, centre) {
  const { dims, chunks } = idx;
  return chunks.map((c, i) => {
    const raw = new Float64Array(dims);
    const off = i * dims;
    for (let d = 0; d < dims; d += 1) raw[d] = (buf[off + d] / 127) * scales[i];
    const v = new Float64Array(dims);
    for (let d = 0; d < dims; d += 1) v[d] = raw[d] - centre[d];
    return { section: c.section, v: normalise(Array.from(v)) };
  });
}

const centreQuery = (q, centre) => normalise(Array.from(q, (x, d) => x - centre[d]));

const TITLE_BETA = idx.titleLengthBeta ?? 0;
const titleTaper = idx.chunks.map((c) => 1 / (1 + (TITLE_BETA * (idx.sections[c.section]?.title || "").length) / 40));

function rankAll(passages, titlePassages, qvec, qtitle) {
  const scored = passages.map((p, i) => ({
    section: p.section,
    s: p.v.reduce((acc, x, d) => acc + x * qvec[d], 0) +
      TITLE_WEIGHT * titleTaper[i] * titlePassages[i].v.reduce((acc, x, d) => acc + x * qtitle[d], 0),
  }));
  scored.sort((a, b) => b.s - a.s);
  return scored.map((r) => r.section);
}

const modelPassages = dequantise(q8, idx.scales, idx.centre);
const modelTitles = dequantise(t8, idx.titleScales, idx.titleCentre);
// The baseline gets the same two components, hashed instead of embedded, so the
// only difference between the two rankers stays the vectors.
const baselinePassages = idx.chunks.map((c) => ({
  section: c.section,
  v: hashVector(idx.sections[c.section]?.text || "", idx.dims),
}));
const baselineTitles = idx.chunks.map((c) => ({
  section: c.section,
  v: hashVector(idx.sections[c.section]?.title || "", idx.dims),
}));

const STOP = new Set("a an the my our your his her their its this that these those is was were be been am are do did does have has had i we you he she they it me us them of to in on at for from with without and or but if then than so as by about into over after before out up down away off again very just not no yes someone somebody something man men person people".split());
function stemWord(w) {
  const t = w.toLowerCase();
  for (const suf of ["ing", "ed", "es", "s"]) {
    if (t.length > 4 && t.endsWith(suf)) return t.slice(0, -suf.length);
  }
  return t;
}
function queryTokens(text) {
  return new Set((String(text).toLowerCase().match(/[a-z]+/g) || [])
    .filter((w) => w.length >= 4 && !STOP.has(w))
    .map(stemWord));
}
/** The same species rule the page applies, so the numbers describe the product. */
function applyNamed(ranked, text) {
  const words = queryTokens(text);
  if (!words.size) return ranked;
  for (let i = 1; i < Math.min(10, ranked.length); i += 1) {
    const sec = idx.sections[ranked[i]] || {};
    if (sec.speciesOf && sec.speciesWord && words.has(sec.speciesWord)) {
      const above = ranked.slice(0, i).some((r) => (idx.sections[r]?.title || "") === sec.speciesOf);
      if (above) {
        const [hit] = ranked.splice(i, 1);
        ranked.unshift(hit);
      }
      break;
    }
  }
  return ranked;
}

const cases = JSON.parse(await readFile(path.join(here, "cases.json"), "utf8")).scenarios;
const flat = [];
for (const s of cases) for (const [lang, q] of Object.entries(s.q)) flat.push({ id: s.id, expect: s.expect, lang, q });

// Query vectors are cached next to this file, so the table below reproduces
// without the model's API key. Delete eval/q_cache.json and run again to
// re-embed every query from scratch; the script fills the cache back in.
const cachePath = path.join(here, "q_cache.json");
const qc = existsSync(cachePath) ? JSON.parse(await readFile(cachePath, "utf8")) : {};
const missing = flat.filter((c) => !qc[c.q]);
if (missing.length) {
  for (let i = 0; i < missing.length; i += 16) {
    const batch = missing.slice(i, i + 16).map((c) => c.q);
    const out = await embed(batch, { instruction: QUERY_INSTRUCTION, dimensions: idx.dims });
    out.forEach((v, j) => (qc[missing[i + j].q] = v));
    process.stdout.write(`\r embedded ${Math.min(i + 16, missing.length)}/${missing.length}`);
  }
  process.stdout.write("\n");
  await writeFile(cachePath, JSON.stringify(qc));
}
const modelQ = flat.map((c) => normalise(Float64Array.from(qc[c.q])));

const rows = flat.map((c, i) => {
  const qv = modelQ[i];
  const m = applyNamed(rankAll(modelPassages, modelTitles, centreQuery(qv, idx.centre), centreQuery(qv, idx.titleCentre)), c.q);
  const bq = hashVector(c.q, idx.dims);
  const b = rankAll(baselinePassages, baselineTitles, bq, bq);
  const hit = (ranked) => {
    const pos = ranked.findIndex((s) => c.expect.includes(s));
    return { r1: pos === 0 ? 1 : 0, r3: pos >= 0 && pos < 3 ? 1 : 0, rr: pos >= 0 ? 1 / (pos + 1) : 0, top: ranked.slice(0, 3) };
  };
  return { ...c, model: hit(m), baseline: hit(b) };
});

const langs = ["en", "hi", "mr", "ta", "bn"];
const pct = (x) => `${(100 * x).toFixed(0)}%`;
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);

function summary(kind) {
  const all = rows.map((r) => r[kind]);
  return {
    r1: mean(all.map((x) => x.r1)),
    r3: mean(all.map((x) => x.r3)),
    mrr: mean(all.map((x) => x.rr)),
  };
}

// cross-language consistency: does each language's top-1 match English's top-1?
const byScenario = new Map();
for (const r of rows) {
  if (!byScenario.has(r.id)) byScenario.set(r.id, []);
  byScenario.get(r.id).push(r);
}
let agree = 0;
let agreeN = 0;
const inconsistent = [];
for (const [id, list] of byScenario) {
  const en = list.find((r) => r.lang === "en");
  if (!en) continue;
  for (const r of list) {
    if (r.lang === "en") continue;
    agreeN += 1;
    if (r.model.top[0] === en.model.top[0]) agree += 1;
    else inconsistent.push(`${id}/${r.lang}: ${r.model.top[0]} vs en ${en.model.top[0]}`);
  }
}

const m = summary("model");
const b = summary("baseline");
const lines = [];
lines.push(`| | recall@1 | recall@3 | MRR |`);
lines.push(`| --- | --- | --- | --- |`);
lines.push(`| Param 2 Embedding | ${pct(m.r1)} | ${pct(m.r3)} | ${m.mrr.toFixed(3)} |`);
lines.push(`| Hashed words (keyword baseline) | ${pct(b.r1)} | ${pct(b.r3)} | ${b.mrr.toFixed(3)} |`);
lines.push("");
lines.push(`| language | cases | recall@1 | recall@3 |`);
lines.push(`| --- | --- | --- | --- |`);
for (const lang of langs) {
  const sub = rows.filter((r) => r.lang === lang).map((r) => r.model);
  lines.push(`| ${lang} | ${sub.length} | ${pct(mean(sub.map((x) => x.r1)))} | ${pct(mean(sub.map((x) => x.r3)))} |`);
}

const out = {
  generatedAt: new Date().toISOString(),
  model: idx.model,
  dims: idx.dims,
  sections: Object.keys(idx.sections).length,
  cases: rows.length,
  summary: { model: m, baseline: b },
  perLanguage: Object.fromEntries(langs.map((lang) => {
    const sub = rows.filter((r) => r.lang === lang).map((r) => r.model);
    return [lang, { n: sub.length, r1: mean(sub.map((x) => x.r1)), r3: mean(sub.map((x) => x.r3)) }];
  })),
  crossLanguageTop1Agreement: agree / (agreeN || 1),
  disagreements: inconsistent.slice(0, 20),
  failures: rows.filter((r) => !r.model.r3).map((r) => ({ id: r.id, lang: r.lang, expect: r.expect, got: r.model.top })),
  rows,
};
// The six sentences on the page, measured on their own: these are the questions a
// judge will actually type, so they get their own row rather than hiding in the 60.
let examples = [];
try {
  const ex = JSON.parse(await readFile(path.join(here, "examples.json"), "utf8")).cases;
  const exMissing = ex.filter((c) => !qc[c.q]);
  if (exMissing.length) {
    for (let i = 0; i < exMissing.length; i += 8) {
      const batch = exMissing.slice(i, i + 8);
      const vs = await embed(batch.map((c) => c.q), { instruction: QUERY_INSTRUCTION, dimensions: idx.dims });
      vs.forEach((v, j) => (qc[exMissing[i + j].q] = v));
    }
    await writeFile(cachePath, JSON.stringify(qc));
  }
  const exVecs = ex.map((c) => normalise(Float64Array.from(qc[c.q])));
  examples = ex.map((c, i) => {
    const qv = exVecs[i];
    const ranked = applyNamed(rankAll(modelPassages, modelTitles, centreQuery(qv, idx.centre), centreQuery(qv, idx.titleCentre)), c.q);
    const pos = ranked.findIndex((s) => c.expect.includes(s));
    return { id: c.id, q: c.q, expect: c.expect, rank: pos >= 0 ? pos + 1 : null, top: ranked.slice(0, 5) };
  });
  out.examples = examples;
} catch (err) {
  console.log("\nexamples.json not scored:", err.message);
}

await writeFile(path.join(here, "results.json"), JSON.stringify(out, null, 1));
await writeFile(path.join(here, "table.md"), lines.join("\n") + "\n");
console.log(lines.join("\n"));
console.log(`\ncross-language top-1 agreement: ${pct(out.crossLanguageTop1Agreement)}`);
console.log(`top-3 failures: ${out.failures.length} of ${rows.length}`);
