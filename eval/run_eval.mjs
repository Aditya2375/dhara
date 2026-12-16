#!/usr/bin/env node
/**
 * The evaluation behind EVALUATION.md.
 *
 *   node eval/run_eval.mjs
 *
 * Runs the same 60 situations (12 scenarios x en/hi/mr/ta/bn) through two rankers
 * over the same 358 sections:
 *   - Param 2 Embedding, query instruction, best-passage scoring (what the product does)
 *   - a hashed bag-of-words baseline in the same vector shape (what keyword search does)
 * and reports recall@1, recall@3 and MRR for each, per language, plus how consistent
 * the model's answers are across languages for the same situation.
 */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { embed, normalise, QUERY_INSTRUCTION } from "../lib/param2.mjs";
import { hashVector } from "../lib/hashvec.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const dataDir = path.resolve(root, "..", "data");

const idx = JSON.parse(await readFile(path.join(root, "public", "data", "index.json"), "utf8"));
const vecBuf = await readFile(path.join(root, "public", "data", "vectors.bin"));
const q8 = new Int8Array(vecBuf.buffer, vecBuf.byteOffset, vecBuf.byteLength);

/** dequantised vectors, exactly as the page scores them: centred, one per section */
function dequantise() {
  const { dims, chunks, scales, centre } = idx;
  return chunks.map((c, i) => {
    const raw = new Float64Array(dims);
    const off = i * dims;
    for (let d = 0; d < dims; d += 1) raw[d] = (q8[off + d] / 127) * scales[i];
    const v = new Float64Array(dims);
    for (let d = 0; d < dims; d += 1) v[d] = raw[d] - centre[d];
    return { section: c.section, kind: c.kind, v: normalise(Array.from(v)) };
  });
}

const centre = idx.centre;
const centreQuery = (q) => normalise(Array.from(q, (x, d) => x - centre[d]));

function rankAll(passages, qvec) {
  const ranked = passages
    .map((p) => ({ section: p.section, s: p.v.reduce((acc, x, i) => acc + x * qvec[i], 0) }))
    .sort((a, b) => b.s - a.s);
  return ranked.map((r) => r.section);
}

const modelPassages = dequantise();
const baselinePassages = idx.chunks.map((c) => ({
  section: c.section,
  v: hashVector(c.text || idx.sections[c.section]?.text || "", idx.dims),
}));

const cases = JSON.parse(await readFile(path.join(here, "cases.json"), "utf8")).scenarios;
const flat = [];
for (const s of cases) for (const [lang, q] of Object.entries(s.q)) flat.push({ id: s.id, expect: s.expect, lang, q });

const modelQ = [];
for (let i = 0; i < flat.length; i += 16) {
  const batch = flat.slice(i, i + 16).map((c) => c.q);
  const out = await embed(batch, { instruction: QUERY_INSTRUCTION, dimensions: idx.dims });
  out.forEach((v) => modelQ.push(normalise(v)));
  process.stdout.write(`\r embedded ${Math.min(i + 16, flat.length)}/${flat.length}`);
}
process.stdout.write("\n");

const rows = flat.map((c, i) => {
  const m = rankAll(modelPassages, centreQuery(modelQ[i]));
  const b = rankAll(baselinePassages, hashVector(c.q, idx.dims));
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
await writeFile(path.join(here, "results.json"), JSON.stringify(out, null, 1));
await writeFile(path.join(here, "table.md"), lines.join("\n") + "\n");
console.log(lines.join("\n"));
console.log(`\ncross-language top-1 agreement: ${pct(out.crossLanguageTop1Agreement)}`);
console.log(`top-3 failures: ${out.failures.length} of ${rows.length}`);
