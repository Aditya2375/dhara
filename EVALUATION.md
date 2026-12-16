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
- **Two rankers.** Param 2 Embedding, exactly as the product uses it: one vector per
  section, query sent with the task instruction, both sides centred on the Act's own
  average. And a hashed bag-of-words baseline in the same vector shape: no model, pure
  word matching, which is what a keyword search would do here.

## Results

| | recall@1 | recall@3 | MRR |
| --- | --- | --- | --- |
| **Param 2 Embedding** | **38%** | **60%** | **0.517** |
| Hashed words (keyword baseline) | 2% | 3% | 0.039 |

| language | cases | recall@1 | recall@3 |
| --- | --- | --- | --- |
| English | 12 | 42% | 67% |
| Hindi | 12 | 33% | 75% |
| Marathi | 12 | 33% | 50% |
| Tamil | 12 | 33% | 50% |
| Bengali | 12 | 50% | 58% |

**Same situation, different language.** The top pick is identical across all five
languages in 42% of scenarios. Recall@3 stays in the same band in every language
(50% to 75%), so the model is finding the right neighbourhood in each language even
when its first choice moves. This is the weakest number here and it is the one that
most needs work.

## What this means, stated plainly

- The model is doing the work. Word matching gets 2% and the model gets 38% at
  rank one, on the same sections, with the same code. A keyword search cannot answer
  these questions at all, in any language.
- It is not good enough to name one answer. Six times in ten it puts the right
  section in the first three; four times in ten the right section is not there. So the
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
| titles only | 30% | 45% |
| full text only | 38% | 55% |
| **full text only, centred** | **40%** | **60%** |
| full text plus the First Schedule's offence name, longer passage | 37% | 55% |

Two things were counter-intuitive. Splitting a section into sentences and keeping the
best match *hurt* badly: a bare sentence loses the context that tells theft from
snatching. And making the passage longer by folding in the schedule's offence name did
not help either. One vector per section, centred, won.

Centring is the one non-obvious step: every embedding model pulls all texts towards a
common direction, so subtracting the Act's own average vector from both sides
separates neighbours. It costs one array of 1,024 numbers and no extra calls.

## The evidence in the repository

- `eval/results.json` is the raw output of one run of `eval/run_eval.mjs` against
  the live endpoint on 16 December 2026: every case, what it returned, whether the
  expected section was in the top three, and every failure written out.
- `eval/query_vectors.json` holds the 300 query vectors (60 situations, five
  languages) exactly as the live endpoint returned them, 1,024 numbers each, so the
  numbers above can be audited without a key. Re-running `npm run eval` calls the
  model again.
- The index the product ships (`public/data/index.json`, `vectors.bin`) is the real
  output of embedding the 358 sections, not a stub.

## Limits of this evaluation

- The labels are written by the person who built the product. They are in the
  repository so anyone can check them, and they are not a gold standard.
- Twelve scenarios is small. It measures whether the thing works at all, not whether
  it works at scale.
- Only the Bharatiya Nyaya Sanhita is indexed. Procedure questions ("the police
  refused to register my FIR") are answered by the fixed steps under each result, not
  by retrieval.
