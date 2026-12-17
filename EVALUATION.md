# Evaluation

The brief asks for a short evaluation of how well the product works. This is it,
including the parts that do not flatter the build.

Everything below is produced by `eval/run_eval.mjs` from `eval/cases.json`; the raw
per-case output is in `eval/results.json`, and the numbers regenerate with one command.

## What was measured

- **60 situations.** Twelve scenarios written in the words a person would actually
  use, each asked in English, Hindi, Marathi, Tamil and Bengali. Each carries the
  section or sections that cover it (`expect` in `cases.json`), so a case counts as a
  hit if the right section appears in the top k.
- **The same 358 sections** and the same scoring for both rankers, so the only
  difference is the vectors.
- **Two rankers.** Param 2 Embedding, exactly as the product uses it: two vectors per
  section (the full text, and the title on its own), the query sent once with the task
  instruction, every side centred on its own average, and the score being
  `cos(full) + 0.45 * cos(title)`. And a hashed bag-of-words baseline with the same two
  components and the same scoring: no model, pure word matching, which is what a
  keyword search would do here.

## Results

| | recall@1 | recall@3 | MRR |
| --- | --- | --- | --- |
| **Param 2 Embedding** | **52%** | **63%** | **0.607** |
| Hashed words (keyword baseline) | 2% | 2% | 0.036 |

| language | cases | recall@1 | recall@3 |
| --- | --- | --- | --- |
| English | 12 | 50% | 67% |
| Hindi | 12 | 58% | 75% |
| Marathi | 12 | 50% | 50% |
| Tamil | 12 | 42% | 58% |
| Bengali | 12 | 58% | 67% |

**Same situation, different language.** The top pick is identical across all five
languages in 38% of scenarios, down from 42% before the title vector was added. That
is the trade this change makes: every language got better on its own (English 42 to
50 at rank one, Hindi 33 to 58, Marathi 33 to 50, Tamil 33 to 42, Bengali 50 to 58)
while the five languages agree with each other slightly less often. Recall@3 stays in
the same band in every language (50% to 75%), so the model is finding the right
neighbourhood in each language even when its first choice moves. This is the weakest
number here and it is the one that
most needs work.

## What this means, stated plainly

- The model is doing the work. Word matching gets 2% and the model gets 52% at
  rank one, on the same sections, with the same code. A keyword search cannot answer
  these questions at all, in any language.
- It is not good enough to name one answer. Six times in ten it puts the right
  section in the first three; nearly four times in ten the right section is not there. So the
  page shows the closest few, quotes the Act for each, and tells the reader to check.
  It never says "this is your section".
- The failures are the honest kind: sections that read alike. Theft (303) and
  Snatching (304), cheating (318) and criminal breach of trust (316), house-trespass
  (329/330) and lurking house-trespass (331). When a person describes a chain snatch,
  all three of those are defensible reading; the model picks within that family and
  sometimes picks the wrong member.

## What was tried and what won

Measured on the same 60 cases, in order:

| approach | recall@1 | recall@3 |
| --- | --- | --- |
| every passage (title, full text, six sentences) scored by its best | 18% | 32% |
| sentences only, best per section | 5% | 7% |
| titles only, centred | 33% | 45% |
| full text only | 38% | 55% |
| full text only, centred | 38% | 60% |
| full text + title, equal weight | 40% | 62% |
| rank fusion of full text and title | 45% | 52% |
| full text + 0.45 x title + 0.05 x best sentence | 52% | 63% |
| **full text + 0.45 x title (shipped)** | **52%** | **63%** |
| full text + title + the First Schedule's offence names as a third component | 42% | 58% |

The sweep was run on the same 60 cases with the same scoring code, over the cached
full-precision vectors; the shipped numbers above come from the quantised index the
page actually loads, which is why they differ in the second decimal.

Three things were counter-intuitive. Splitting a section into sentences and keeping
the best match *hurt* badly: a bare sentence loses the context that tells theft from
snatching. Folding the First Schedule's offence names into the text did not help
either, and neither did using the offence names as their own vector, which scored
worse than the title alone. What did help was fusing the full text with the title on
its own, at a weight of 0.45: the title carries the offence name ("Snatching",
"Cheating") in the words people use, while the full text carries the definition that
separates neighbours.

Centring is the other non-obvious step: every embedding model pulls all texts towards
a common direction, so subtracting the Act's own average vector from both sides
separates neighbours. It costs one array of 1,024 numbers per component and no extra
calls.

The query instruction was measured too, and the one the product uses won: 52% at rank
one, against 40% for a plain "retrieve the statutory section" phrasing, 32% for
"represent the situation described", 28% for "find the statutory provision", and 25%
for no instruction at all.

## The evidence in the repository

- `eval/results.json` is the raw output of one run of `eval/run_eval.mjs` against
  the live endpoint on 17 December 2026, after the scoring change: every case, what
  it returned, whether the expected section was in the top three, and every failure
  written out. The run before it, on the same cases with the old scoring, is quoted
  in the sweep table below.
- `eval/query_vectors.json` holds the 60 query vectors (twelve situations, each asked
  in five languages) exactly as the live endpoint returned them, 1,024 numbers each,
  so the numbers above can be audited without a key. Re-running `npm run eval` calls
  the model again.
- The index the product ships (`public/data/index.json`, `vectors.bin`,
  `titles.bin`) is the real output of embedding the 358 sections twice, once as full
  text and once as title, not a stub.

## Limits of this evaluation

- The labels are written by the person who built the product. They are in the
  repository so anyone can check them, and they are not a gold standard.
- Twelve scenarios is small. It measures whether the thing works at all, not whether
  it works at scale.
- Only the Bharatiya Nyaya Sanhita is indexed. Procedure questions ("the police
  refused to register my FIR") are answered by the fixed steps under each result, not
  by retrieval.
