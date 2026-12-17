# Dhara

**Say what happened, in your own language. Get the section of the criminal law that covers it.**

Dhara is a search that understands meaning across Indian languages, built on
Param 2 Embedding, BharatGen's model, and nothing else. You describe what
happened in the words you would actually use. It finds the sections of the
Bharatiya Nyaya Sanhita, 2023 that cover it, quotes the Act, tells you the
punishment and whether the offence is cognizable and bailable, and then what to
do in the first hour.

Built for the BharatGen Embeddathon, Techfest 2026. Runs locally in two commands (see
[Running it](#running-it)). The event's key is a launch-day key: the event page says API
access ends at 6 pm IST on 17 December, which is before the extended submission deadline,
and it makes a live demo optional. It was still answering at 6:05 pm when this was last
checked, but it is not ours to rely on, so this repository is the record: clone it, put
any working key for the same model in `.env`, and it runs again. The evaluation runs with
no key at all.

---

## The problem

On 1 July 2024 the three new criminal codes replaced every section number of the
Indian Penal Code. A person who has just been robbed, cheated or threatened does
not know the section that covers what happened to them, and searching for a
section you cannot name does not work: you do not know its number, and the Act
does not use your words. You say *"someone snatched my chain and ran"*. The Act
says *"dishonestly takes movable property"*. Those two sentences share no words,
and if you are typing in Marathi or Tamil while the Act is in English, they do
not even share a script.

Matching words cannot cross that gap. Matching meaning can.

## What it does

- **Find.** You write a sentence, in any of the 22 scheduled languages or English.
  Dhara returns the sections whose meaning sits closest to your sentence.
- **Show the law.** Each result carries the Act's own words, the punishment, and
  the entry for that offence in the First Schedule: cognizable or not, bailable or
  not, and which court tries it.
- **Prefer the specific offence.** The Act defines some offences as a special case of
  another ("Theft is snatching if..."). When your sentence names the specific one, that
  section leads, so "he snatched my chain" returns 304 Snatching rather than 303 Theft.
- **Tell you the next step.** The classification decides the procedure, and the
  procedure is ordinary code: a cognizable offence means an FIR at any police
  station (BNSS 173), a non-cognizable one means a complaint to the Magistrate
  (BNSS 175(3)). One button copies the section list to hand to a policeman or a
  lawyer.
- **Say why, not just what.** Under the results, the nearest section and the one
  below it are set side by side in the Act's own words, and the page names the words
  your sentence and the Act share, or, where the Act defines one offence as a kind of
  another, quotes the sentence that does it. A ranked list becomes a reason you can
  check against the statute.
- **Give you the sentence to say.** A short script for the counter, assembled from
  the section and its First Schedule entry: what you are reporting, which section,
  what you are asking them to do, and the BNSS provision behind each request. Nothing
  in it is written by a model.
- **Travel with the question.** "Copy a link to this result" puts your sentence in
  the URL, so the link opens the same answer for whoever you send it to.
- **Answer while you type.** Once the sentence is long enough, the search runs on its
  own after a pause, through the same single call the button makes.

## Every model call in the product

The Embeddathon rule is that Param 2 Embedding is the only AI model in the
product. This is the complete list:

1. **Build time.** Each of the 358 sections of the Act is embedded twice: the full
   text with no instruction, and the title with the same instruction the query uses. That produces the index
   shipped in `public/data/index.json`, `public/data/vectors.bin` and
   `public/data/titles.bin`. Run by `scripts/build_index.mjs`, which caches every
   embedding in `data/emb_cache.jsonl` so a rebuild resumes instead of starting over.
   That cache is 23 MB of vectors and is not committed, so a rebuild from a clone makes
   the 2,024 calls again and needs a working key; the index in this repository is the
   output of that build.
2. **Run time.** Your sentence is embedded once, with the query instruction
   `Find the offence in the Bharatiya Nyaya Sanhita that the person described has committed.`,
   through `POST /api/embed`. That route is the only thing in the product that talks to a
   model, and the key lives only in its environment. Typing and pressing the button
   make the same call: one per finished sentence, never per keystroke.

There is no other model anywhere in Dhara: no LLM, no re-ranker, no classifier, no
translation model, no OCR. The ranking is a dot product in the browser. The
classification, the procedure steps, the language handling and the page are code
and the Act's tables.

## Languages

Tested in the evaluation: English, Hindi, Marathi, Tamil and Bengali, twelve
situations in each. The model covers English and the 22 scheduled languages, and
nothing in the code assumes a script or a language, so the same page answers in
Assamese, Telugu or Urdu; only those five have measured numbers.

## Repository layout

Judges look for the same files in every repo, so here is where each one lives.

- `README.md` this file.
- `.env.example` the variable names only. The real `.env` is gitignored and never
  committed; the key is given in the submission form.
- `package.json` the three scripts: `index`, `dev`, `eval`.
- `api/`, `lib/`, `public/`, `scripts/` all the code, where the brief says `src/`:
  the one serverless route, the model client, the page, the index builder. The page
  ships `public/data/index.json`, `vectors.bin` (full-text vectors) and `titles.bin`
  (title vectors).
- `eval/` the evaluation, where the brief says `evaluation/`: `cases.json` the 60
  test queries with the sections that cover them, `results.json` what the model and
  the keyword baseline returned for every one of them, `table.md` the numbers,
  `run_eval.mjs` the runner, `q_cache.json` the query vectors it replays so the
  table reproduces with no key, `query_vectors.json` the same vectors as the live
  endpoint returned them, `examples.json` the six sentences printed on the page,
  scored the same way.
- `extra/` the product running from this repository: a desktop screenshot, a phone
  screenshot, and notes on what each one shows.
- `LICENSE` MIT.
- `data/`, `build_corpus.py`, `parse_schedule.py` how the Act and the First
  Schedule became JSON. The raw gazette text those two scripts read is not committed;
  their output, `data/bns.json` and `data/first_schedule.json`, is, and that is what the
  index is built from. `data/title_repairs.json` lists, section by section, the 25 short
  titles corrected from the gazette's own marginal notes.
- `EVALUATION.md` the evaluation written up; `WALKTHROUGH.md` the build explained
  end to end, in the order it happened.

## Why an embedding model and not keyword search

The repository ships a keyword baseline (a hashed bag of words in the same vector
shape) so the claim can be checked rather than believed. `eval/` holds the
question set and the script; the numbers are in [EVALUATION.md](EVALUATION.md).

On 60 situations written in five languages, asked in the words a person would use:

| | recall@1 | recall@3 | MRR |
| --- | --- | --- | --- |
| Param 2 Embedding | 60% | 70% | 0.675 |
| Hashed words (keyword baseline) | 0% | 2% | 0.026 |

These are tuning-set numbers, not held-out accuracy: the scoring weights were chosen
on these same 60 cases, so a set nobody tuned on would score lower. [EVALUATION.md](EVALUATION.md)
says the same in its own section, and the raw per-case output is in the repository.

Same sections, same scoring, only the vectors differ. Keyword search cannot answer
these questions at all; the model puts the right section in the first three seven times
out of ten, and first six times in ten. Per language, top-1 runs from 50% (Marathi and
Tamil) to 75% (Hindi); English is 67% and Bengali 58%. The gaps are the model's, not the
page's, and the per-language table is in EVALUATION.md. The full method, the sweep that chose the
scoring, the per-language breakdown and the failures are in
[EVALUATION.md](EVALUATION.md).

## How it works

```
your sentence
     │
     ▼
POST /api/embed ──► Param 2 Embedding (one call) ──► 1024 numbers
                                                        │
        cos(full text) + 0.8 x cos(title, tapered by title length)
                                                        │
                                                        ▼
                                     top sections + the First Schedule row
                                                        │
                                                        ▼
                                       what happened · what the law says
                                              · what to do next
```

- `data/bns.json` — the Act, 358 sections, parsed from the Gazette by
  `build_corpus.py`.
- `data/first_schedule.json` — the classification table, parsed by
  `parse_schedule.py`.
- `scripts/build_index.mjs` — embeds the sections and writes the index.
- `api/embed.js` — the one serverless route, holds the key.
- `public/` — the page. No framework, no build step.

## Running it

```bash
# 1. the index (needs the model)
export PARAM2_BASE_URL=...      # the embeddings host
export PARAM2_API_KEY=...       # the team's key
npm run index

# 2. the page, locally
export PARAM2_BASE_URL=... PARAM2_API_KEY=...
npm run dev                     # http://localhost:4173

# or, with no key at all, to click through the page:
npm run index -- --stub && PARAM2_STUB=1 npm run dev

# 3. the evaluation, which needs no key: the query vectors are cached in
#    eval/q_cache.json and the arithmetic runs over the committed index
npm run eval
```

## Sources

- **The Act.** Bharatiya Nyaya Sanhita, 2023 (Act 45 of 2023), Gazette of India,
  Extraordinary, Part II Section 1, 25 December 2023. Section text and titles are
  parsed from the gazette; the copy is the one India Code publishes.
- **The classification.** First Schedule, classification of offences, from the
  National Crime Records Bureau, Ministry of Home Affairs.
- **The model.** Param 2 Embedding 1.4B, BharatGen
  (<https://huggingface.co/bharatgenai/Param2-Embedding-1.4B>).

Both datasets are Government of India publications, used under the Government
Open Data Licence - India.

The gazette prints page headers, page references and rule lines inside the text flow, and
six sections carry them. They are removed when the text is displayed; the index was built
from the parsed text as it came out of the gazette, so those six sections differ from
their vectors by a few tokens and nothing else.

## What it is not

A finder, not a lawyer. It shows the sections that read closest to your situation
and the Act's own words for them, so you can check them. It does not decide a
case, and a section that fits is not a guarantee that a court will agree. For
anything that matters, take the list to a lawyer, or to your District Legal
Services Authority, where advice is free.

The classification is the First Schedule as the National Crime Records Bureau publishes
it. That copy has no row for 93 of the 358 sections, so those results carry the Act's own
text and a line saying the entry is missing, rather than a guessed punishment or court.

## What comes next

- **Voice input.** Someone who does not type comfortably should be able to speak their
  sentence. A speech-to-text model would be a second model inside the product, which the
  Embeddathon rules do not allow, so the page says to use the keyboard's own dictation
  instead. If that rule ever changed, a speech front end is the first thing to add.
- **The other two codes.** The BNSS and the BSA indexed the same way, so a question
  about the police refusing an FIR is answered by retrieval rather than a fixed rule.
- **A held-out set.** The numbers here are tuning-set numbers. Situations written by
  someone who never saw the scoring, scored once, would be the honest next measurement.

## Licence

MIT. See [LICENSE](LICENSE).
