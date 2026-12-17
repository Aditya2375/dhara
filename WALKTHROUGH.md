# Dhara, end to end, in the order I would explain it

Written so it can be explained without notes. If a judge asks "how did you build
this", the answer is below in the order it actually happened.

## 1. What it does, in one line

You type what happened, in your own language. It finds the sections of the
Bharatiya Nyaya Sanhita that cover it and quotes them.

## 2. The problem it solves

Since 1 July 2024 the three new criminal codes replaced every IPC section number.
A person who has just been robbed or cheated does not know the section, and they
cannot search for a section they cannot name. They also do not speak the Act's
language: they say "he snatched my chain and ran", the Act says "dishonestly takes
movable property". Not one word in common, and often not even the same script.

## 3. The stack, and why each part is there

- **The page**: plain HTML, CSS and JavaScript. No framework, no build step. It is
  one screen: a text box, the results, and the steps under them.
- **One serverless function**, `api/embed.js`. It holds the API key and does exactly
  one thing: takes the sentence, calls the model, returns 1,024 numbers. The key is
  never in the page, so it cannot be stolen from the browser.
- **The index**: two vectors per section, computed once at build time and shipped as
  two small binaries: the full text, and the title on its own. 716 vectors of 1,024
  dimensions, quantised to 8 bits with a per-vector scale, 733 KB together.
- **The ranking**: two dot products in the browser, added. No second model, no
  database.

## 4. The two decisions that make it work

**One vector per section, not per sentence.** The obvious design is to split each
section into sentences and score a section by its best-matching sentence. I built
that first and measured it: recall@3 fell from 60% to 32%. A bare sentence loses the
context that separates theft from snatching. One vector for the whole section won.

**Fusing the title with the full text.** A section's title is the offence in the
words people use ("Snatching", "Cheating"), while its text is the definition that
separates one offence from its neighbours. Scoring `cos(full) + 0.8 * cos(title)`, with
the title embedded using the same instruction as the query, lifted top-1 from 38% to
53% and top-3 from 60% to 68%. The weight was swept from 0.2 to 1.0 on the same 60
cases, and so was the choice of embedding the title with or without the instruction.

**Tapering the title by its length.** A title like "Theft" is the offence's name; a
title like "Fraudulently suffering decree for sum not due" is a description, and at the
same weight it pulled money questions towards sections about decrees. Weighting each
title by `1 / (1 + 0.3 * length / 40)` lifted top-1 to 58%, top-3 to 70%, and
cross-language agreement from 38% to 54%: names survive translation, descriptions do
not. (Repairing 25 corrupted section titles afterwards, described in EVALUATION.md, took
top-1 to 60% and agreement to 52%.)

**The species rule.** The Act defines snatching as a species of theft in its own
words: "Theft is snatching if, in order to commit theft, the offender suddenly or
quickly or forcibly seizes...". Parsing that at build time lets the page put 304 first
when someone says "snatched", instead of 303, which is what the model prefers on its
own. One section in the Act is drafted this way; the rule touches that family and
nothing else.

**Centring both sides on the Act's own average.** Every embedding model pulls all
texts towards a common direction, which squashes the differences between sections.
Subtracting the average section vector from both the query and the section vectors
separates neighbours. It costs one array of 1,024 numbers and no extra calls.

**The query instruction matters too.** The model takes an instruction for the query
and none for documents. "Find the offence in the Bharatiya Nyaya Sanhita that the
person described has committed" behaves the same in English and Hindi; a
retrieval-style instruction drifted between languages.

## 5. What is not a model

The classification (cognizable, bailable, which court) is a table parsed from the
First Schedule. The steps under each result are rules over that table: a cognizable
offence means an FIR at any station under BNSS 173, a non-cognizable one means a
complaint to the Magistrate under BNSS 175(3). The copy button, the language
handling and the page are code. There is exactly one model call in the product.

## 6. The numbers, and what they mean

60 situations, written in five languages, each with the sections that cover it:

- Param 2 Embedding, on the scoring that ships: right section first 60% of the time,
  in the top three 70%.
- Keyword matching on the same sections: 2% and 3%.

These are tuning-set numbers, not held-out accuracy: the weights were chosen on these
same 60 cases. EVALUATION.md says what that means and where the earlier, lower figures
in this walkthrough came from.

So it is doing real work, and it is not good enough to name one answer. That is why
the page shows the closest few and says to read the Act.

## 7. If a judge asks

**"Why not just use an LLM?"** The event allows one model, and an embedding model is
the honest fit for a finder: it cannot invent a section that does not exist. Every
result is a real section, quoted.

**"What happens to my question?"** It goes to one endpoint, becomes 1,024 numbers,
and is compared with the sections. Nothing is stored, nothing is logged.

**"Why should I trust the answer?"** You should not, and the page says so. It shows
the Act's own words for every result, so the reader checks the law, not me.

**"What would you do next?"** Index the procedure code as well, so a question about
the police refusing an FIR is answered by retrieval rather than a fixed rule; and
raise recall@3 from 70% by testing the model at 2,048 dimensions and with the First
Schedule's offence names folded into each section, and measure it on situations nobody
tuned on.
