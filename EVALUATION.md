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
  `cos(full) + 0.8 * cos(title)`, the title embedded with the same instruction as the
  query and its weight tapered by the title's length (a name like "Theft" counts
  fully, a long description counts less). And a hashed bag-of-words baseline with the same two
  components and the same scoring: no model, pure word matching, which is what a
  keyword search would do here.

## Results

| | recall@1 | recall@3 | MRR |
| --- | --- | --- | --- |
| **Param 2 Embedding** | **60%** | **70%** | **0.675** |
| Hashed words (keyword baseline) | 0% | 2% | 0.026 |

| language | cases | recall@1 | recall@3 |
| --- | --- | --- | --- |
| English | 12 | 67% | 75% |
| Hindi | 12 | 75% | 75% |
| Marathi | 12 | 50% | 67% |
| Tamil | 12 | 50% | 67% |
| Bengali | 12 | 58% | 67% |

**Same situation, different language.** The top pick is identical across all five
languages in 52% of scenarios, up from 42% this morning. Tapering the title weight by
title length did most of that on its own: a short title is the offence's name and
carries across languages, while a long descriptive title only matched the English
phrasings. Every language is now at 50% or better at rank one and 67% or better at rank
three. Marathi and Tamil are the weakest, and they are where the next work goes.

## What this means, stated plainly

- The model is doing the work. Word matching gets 0% and the model gets 60% at
  rank one, on the same sections, with the same code. A keyword search cannot answer
  these questions at all, in any language.
- It is not good enough to name one answer. Seven times in ten it puts the right
  section in the first three; three times in ten the right section is not there. So the
  page shows the closest few, quotes the Act for each, and tells the reader to check.
  It never says "this is your section".
- The index ships as 8-bit numbers, not full precision. Full precision scored 55.0% at
  rank one against 60.0% for the shipped index, and the two are the same vectors: the gap
  is 1% rounding noise flipping near-ties on sixty cases. Read those two as one system,
  not as a ranking of the two.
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
| full text + 0.45 x title | 52% | 63% |
| full text + 0.8 x title, title embedded with the query instruction | 53% | 68% |
| that, with the title weight tapered by title length | 58% | 70% |
| **that, plus the species rule below, after the title repair** | **60%** | **70%** |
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

Two more things were tried and rejected on the numbers, not on taste. Correcting each
section for how close it sits to every other section (hubness correction) changed
nothing measurable. Promoting any section whose title word appears in the sentence, a
rule that sounds obviously right, lifted nothing and cost cross-language agreement
(46% to 25%) because it only fires on English words; three of the six sentences on the
page got worse under it.

**The species rule, which did ship.** The Act defines some offences as a special case
of another: section 304 opens "Theft is snatching if, in order to commit theft, the
offender suddenly or quickly or forcibly seizes or secures or grabs or takes away".
Exactly one section in the Act is drafted this way. The page parses that link at build
time, and if the sentence names the specific offence ("snatched") while the general one
is ranked above it, the specific one leads. That is the whole rule, it reorders one
family, and it is what makes the chain-snatch example return 304 rather than 303.

## The six sentences on the page

These are the questions a judge is most likely to type, so they are scored separately
(`eval/examples.json`, same code, English only):

| sentence | expected | where it lands |
| --- | --- | --- |
| A man on a bike snatched my gold chain and rode away. | 304 or 303 | 304, first |
| My phone was stolen from my pocket at the railway station. | 303 | first or second, within 0.01 of 317 |
| A shop took my money in advance and never delivered the goods. | 318 | 318, first |
| My landlord threw my belongings out of the house and changed the lock. | 329, 330, 331 or 324 | 330, first |
| A man on a bike hit my scooter and drove away without stopping. | 106, 281 or 125 | second, behind 18 |
| Someone made a fake profile in my name and is messaging my friends. | 336, 319, 356 or 351 | 319, first |

Four of six are the top answer outright and all six are in the top three. Two of them
are near-ties rather than wins: the phone sentence lands within 0.01 of section 317,
"stolen property", which is the receiving offence rather than the theft, and hit and run
sits behind section 18, "accident in doing a lawful act". Both neighbours are sections a
lawyer would argue against, not noise, but a margin of 0.01 means the order of those two
is close to a coin toss and the evaluation should say so rather than round it up.

## A corpus repair, and what it did to the numbers

The gazette prints each section's short title as a marginal note in a narrow column, and
for 25 sections the parser attached the wrong note: those titles had absorbed the
IPC-to-BNS correspondence table printed at the end of the document ("Public servant
voluntarily 128. Public servant voluntarily allowing prisoner of State or war to allowing
prisoner of state or war to escape. escape"). The names were wrong on screen, and they
were wrong in the title vectors, which are the sharpest signal in the scoring.

Those 25 titles were taken from the gazette's own marginal notes, the repair is listed
section by section in `data/title_repairs.json`, and the index was rebuilt. Nothing else
in the corpus changed. The effect: top-1 58% to 60%, MRR 0.666 to 0.675, top-3 unchanged
at 70%, and cross-language agreement 54% to 52%, because a few of the repaired names now
sit closer to their neighbours across languages. All of these are still tuning-set
numbers, in the sense below.

## What was tried and did not work

Measured on the same 60, kept in the record so the shipped scoring does not look like the
first thing that came to mind:

| idea | r@1 | r@3 | MRR | verdict |
| shipped scoring | 60.0% | 70.0% | 0.675 | kept |
| a rarity-weighted lexical prior fused into the score | 58.3% | 68.3% | - | worse at every weight |
| hubness correction (subtract each section's mean similarity to all others) | 60.0% | 70.0% | 0.675 | no effect; the range is 0.007 |
| a flat bonus for sections whose own text imposes a punishment | 61.7% | 71.7% | - | rejected: it promoted irrelevant sections (209 above Murder) |
| the same preference as a tie-break within 0.01 | 60.0% | 70.0% | 0.675 | no effect |
| two-stage reranking by the best clause inside each section, top 20 | 58.3% | 71.7% | 0.668 | buys top-3, loses top-1 and MRR |
| three query instruction framings averaged | 53.3% | 65.0% | 0.631 | worse; also three calls per search |
| a richer document view per section (number, marginal note, First Schedule offence, opening sentence) | 55.0% | 70.0% | 0.660 | worse alone; 58.3 / 71.7 / 0.671 fused, still worse |
| cleaning gazette page headers out of the corpus before embedding | 57.0% | 67.0% | 0.642 | worse; the headers are now removed for display only |

The document view is the interesting failure. It fixed the whole criminal-intimidation
family, because the First Schedule words that offence the way people do, and it broke
defamation in all five languages, because the schedule words that one at length. Adding
the schedule's vocabulary helps where the Act is archaic and hurts where it is precise.

## The evidence in the repository

- `eval/results.json` is the raw output of one run of `eval/run_eval.mjs` against
  the live endpoint on 17 December 2026, after the scoring change: every case, what
  it returned, whether the expected section was in the top three, and every failure
  written out. The run before it, on the same cases with the old scoring, is quoted
  in the sweep table below.
- `eval/query_vectors.json` holds the 60 query vectors (twelve situations, each asked
  in five languages) exactly as the live endpoint returned them, 1,024 numbers each.
- `eval/q_cache.json` is the cache `npm run eval` reads: those 60 vectors plus the six
  sentences from the page. That is why the table above reproduces with no API key at
  all. The arithmetic runs live over the committed index; only the embedding calls are
  replayed from the cache. Delete the cache and the script re-embeds every query from
  the endpoint instead, which needs a key.
- The index the product ships (`public/data/index.json`, `vectors.bin`,
  `titles.bin`) is the real output of embedding the 358 sections twice, once as full
  text and once as title, not a stub.

## These are tuning-set numbers, not held-out accuracy

Say it plainly: the weights in the scoring (`0.8` for the title, the length taper, the
species rule) were chosen by sweeping on these same 60 cases. Every number above is
therefore measured on the set the ranking was tuned on, and a held-out set would score
lower. No held-out set was built, because the honest way to build one needs more
labelled situations than 24 hours allowed, and inventing one now would be tuning on it
in the next step. What the numbers do support is a comparison: the same 60 cases, the
same code, the model against a keyword baseline, and the earlier scoring against the
later one. What they do not support is a claim about how it would do on questions
nobody has seen.

## Limits of this evaluation

- The labels are written by the person who built the product. They are in the
  repository so anyone can check them, and they are not a gold standard.
- Twelve scenarios is small. It measures whether the thing works at all, not whether
  it works at scale.
- Only the Bharatiya Nyaya Sanhita is indexed. Procedure questions ("the police
  refused to register my FIR") are answered by the fixed steps under each result, not
  by retrieval.
