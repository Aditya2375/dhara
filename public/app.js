/* Dhara — the page. No framework, no build step.
   One network call to the model, through our own server, then arithmetic. */

const state = {
  index: null,
  loading: null,
  lastQuery: "",
  runId: 0,
};

const el = {
  form: document.getElementById("ask-form"),
  input: document.getElementById("situation"),
  submit: document.getElementById("submit"),
  hint: document.getElementById("hint"),
  examples: document.getElementById("examples"),
  results: document.getElementById("results"),
  next: document.getElementById("next"),
  modelNote: document.getElementById("model-note"),
  indexNote: document.getElementById("index-note"),
};

/* The Act's own name for an offence, if the person used it, is a precise signal:
   "he snatched my chain" names snatching, so 304 comes first even though the model
   reads the sentence as closer to theft in general. Same stemming as
   scripts/build_index.mjs, and only for words long enough to mean something. */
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

/* The gazette prints page headers, page references and rules inside the text flow.
   Six sections carry them. They are not part of the Act, so they are removed for
   display only: the index was built from the parsed text, and those six sections
   differ from the index by a few tokens. Nothing else is altered. */
function cleanStatute(text) {
  return String(text || "")
    .replace(/\b\d{1,3}\s+\d{0,2}\s*THE\s+GAZETTE\s+OF\s+INDIA\s+EXTRAORDINARY\b/gi, " ")
    .replace(/\b\d{1,3}\s+of\s+2000\b\.?/g, " ")
    .replace(/\d*\s*_{3,}\s*/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function loadIndex() {
  if (state.index) return Promise.resolve(state.index);
  if (state.loading) return state.loading;
  const bin = (url) => fetch(url).then((r) => {
    if (!r.ok) throw new Error("index unavailable");
    return r.arrayBuffer();
  });
  state.loading = Promise.all([
    fetch("/data/index.json").then((r) => {
      if (!r.ok) throw new Error("index unavailable");
      return r.json();
    }),
    bin("/data/vectors.bin"),
    bin("/data/titles.bin"),
  ]).then(([idx, buf, tbuf]) => {
    idx.q = new Int8Array(buf);
    idx.qt = new Int8Array(tbuf);
    // A short title is the offence's name ("Theft", "Snatching"); a long one is a
    // description ("Fraudulently suffering decree for sum not due"). Names are the
    // sharper signal, so the title component is tapered by title length.
    const beta = idx.titleLengthBeta ?? 0;
    idx.titleScale = new Float32Array(idx.chunks.length);
    idx.chunks.forEach((c, i) => {
      const len = (idx.sections[c.section]?.title || "").length;
      idx.titleScale[i] = 1 / (1 + (beta * len) / 40);
    });
    idx.sections = idx.sections || {};
    state.index = idx;
    el.modelNote.textContent = idx.model === "hash-bow-baseline" ? "Keyword baseline (no model)" : idx.model;
    const n = Object.keys(idx.sections).length || new Set(idx.chunks.map((c) => c.section)).size;
    el.indexNote.textContent = `${n} sections, ${idx.dims} dimensions`;
    return idx;
  }).catch((err) => {
    // A failed load must not poison every later search: clear it so the next try refetches.
    state.loading = null;
    throw err;
  });
  return state.loading;
}

/**
 * One vector per section, both sides centred on the Act's own average. Centring
 * costs nothing and measurably sharpens the ranking: every embedding model pulls
 * every text towards a common direction, and subtracting it separates neighbours.
 */
function rank(idx, q) {
  const dims = idx.dims;
  const centre = idx.centre;
  const tCentre = idx.titleCentre;
  const w = idx.titleWeight ?? 0.45;

  const qc = new Float32Array(dims);
  const qt = new Float32Array(dims);
  let qn = 0;
  let tn = 0;
  for (let d = 0; d < dims; d += 1) {
    qc[d] = q[d] - centre[d];
    qt[d] = q[d] - tCentre[d];
    qn += qc[d] * qc[d];
    tn += qt[d] * qt[d];
  }
  qn = Math.sqrt(qn) || 1;
  tn = Math.sqrt(tn) || 1;

  const out = [];
  const taper = idx.titleScale;
  for (let i = 0; i < idx.chunks.length; i += 1) {
    const off = i * dims;
    const scale = idx.scales[i] / 127;
    const tScale = idx.titleScales[i] / 127;
    let acc = 0;
    let dn = 0;
    let tacc = 0;
    let tdn = 0;
    for (let d = 0; d < dims; d += 1) {
      const v = idx.q[off + d] * scale - centre[d];
      acc += qc[d] * v;
      dn += v * v;
      const tv = idx.qt[off + d] * tScale - tCentre[d];
      tacc += qt[d] * tv;
      tdn += tv * tv;
    }
    const score =
      acc / ((Math.sqrt(dn) || 1) * qn) +
      w * taper[i] * (tacc / ((Math.sqrt(tdn) || 1) * tn));
    out.push({ chunk: idx.chunks[i], score, passage: "" });
  }
  out.sort((a, b) => b.score - a.score);

  // The Act sometimes defines a specific offence as a special case of a general one:
  // "Theft is snatching if, in order to commit theft, the offender suddenly or
  // quickly or forcibly seizes ...". When the sentence names the specific offence and
  // the general one is ranked above it, the specific one leads. Both facts come from
  // the statute: the species link is parsed at build time, the name from the person's
  // own words. Nothing else is reordered.
  const words = state.queryTokens;
  if (words && words.size) {
    for (let i = 1; i < Math.min(10, out.length); i += 1) {
      const sec = idx.sections[out[i].chunk.section] || {};
      if (sec.speciesOf && sec.speciesWord && words.has(sec.speciesWord)) {
        const genusTitle = sec.speciesOf;
        const above = out.slice(0, i).some((r) => (idx.sections[r.chunk.section]?.title || "") === genusTitle);
        if (above) {
          const [hit] = out.splice(i, 1);
          hit.specific = true;
          out.unshift(hit);
        }
        break;
      }
    }
  }
  return out;
}

async function search(text) {
  // The index and the model call are independent, so they run together: on a cold
  // page that is one second saved, and it is the whole of the wait on a warm one.
  const embedCall = fetch("/api/embed", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout ? AbortSignal.timeout(25000) : undefined,
  });
  const [idx, res] = await Promise.all([loadIndex(), embedCall]);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || "The model could not be reached.");

  if (!Array.isArray(json.vector) || json.vector.length !== idx.dims) {
    throw new Error("The model answered in a shape this page does not expect. Reload and try again.");
  }
  const q = Float32Array.from(json.vector);
  const scored = rank(idx, q).map((r) => {
    const sec = idx.sections[r.chunk.section] || {};
    return {
      score: r.score,
      passage: r.passage,
      specific: Boolean(r.specific),
      chunk: {
        id: r.chunk.section,
        number: r.chunk.section,
        title: sec.title || "",
        text: cleanStatute(sec.text || r.passage),
        cognizable: sec.cognizable || "",
        bailable: sec.bailable || "",
        court: sec.court || "",
        punishment: sec.punishment || "",
        variants: sec.variants || [],
      },
    };
  });
  return { scored, ms: json.ms, dims: json.dims };
}

/* ---------- rendering ---------- */

function tagsFor(chunk) {
  const parts = [];
  const cog = chunk.cognizable || "";
  const bail = chunk.bailable || "";
  if (cog) parts.push(cog.replace(/\.$/, ""));
  if (bail) parts.push(bail.replace(/\.$/, ""));
  if (chunk.court) parts.push(chunk.court.replace(/\.$/, ""));
  return parts;
}

function variantTable(chunk) {
  if (!chunk.variants || chunk.variants.length < 2) return "";
  const rows = chunk.variants
    .map(
      (v) => `<tr>
        <td class="vt-sub">${esc(v.sub ? `${chunk.number}(${v.sub})` : chunk.number)}</td>
        <td>${esc(v.offence)}</td>
        <td>${esc(v.punishment)}</td>
        <td>${esc(v.cognizable)} ${esc(v.bailable)}</td>
      </tr>`,
    )
    .join("");
  return `<details class="variants"><summary>${chunk.variants.length} entries under this section</summary>
    <table><thead><tr><th>Section</th><th>Offence</th><th>Punishment</th><th>Police / bail</th></tr></thead>
    <tbody>${rows}</tbody></table></details>`;
}

function hitHTML(chunk, score, rank) {
  const tagParts = tagsFor(chunk);
  const tags = tagParts.length
    ? tagParts.map((t, i) => `${i ? '<span class="dot"></span>' : ""}<span>${esc(t)}</span>`).join("")
    : '<span class="quiet">This copy of the First Schedule has no entry for this section</span>';
  const punish = chunk.punishment
    ? `<p class="punish"><span class="label">Punishment</span> ${esc(chunk.punishment)}</p>`
    : "";
  return `<article class="hit" data-section="${esc(chunk.number)}">
    <div class="hit-num">${esc(chunk.number)}<small>BNS</small></div>
    <div class="hit-body">
      <h3>${esc(chunk.title || "Offence")}</h3>
      <div class="tags">${tags}</div>
      ${punish}
      <p class="hit-text clamped" id="text-${esc(chunk.id)}">${esc(chunk.text)}</p>
      <div class="hit-actions">
        <button class="linkish" data-toggle="${esc(chunk.id)}" aria-expanded="false" aria-controls="text-${esc(chunk.id)}">Read the full section</button>
        <button class="linkish" data-copy="${esc(chunk.number)}">Copy this section</button>
        <span class="score">${score.toFixed(3)}</span>
      </div>
      ${variantTable(chunk)}
    </div>
  </article>`;
}

function stepsFor(chunk) {
  const cog = (chunk.cognizable || "").toLowerCase();
  const nonCog = cog.includes("non-cognizable");
  const steps = [];

  if (nonCog) {
    steps.push(
      `The police cannot register an FIR on this on their own. It is <strong>non-cognizable</strong>, so you file a complaint before the Magistrate, who can then order an investigation. <span class="cite">BNSS 175(3)</span>`,
    );
    steps.push(
      `You can still go to the police station and ask them to record your complaint. They must give you a receipt, and they will send it to the Magistrate. <span class="cite">BNSS 173(1)</span>`,
    );
  } else if (cog) {
    steps.push(
      `This is <strong>cognizable</strong>: go to any police station and they must register an FIR, whatever the area. <span class="cite">BNSS 173</span>`,
    );
    steps.push(
      `If they refuse, ask for the refusal in writing. You can then send your complaint to the Superintendent of Police, who can investigate or direct a subordinate to. <span class="cite">BNSS 173(4)</span>`,
    );
  }

  steps.push(
    `Write down the date, time and place, and what was taken or done, before you forget a detail. Keep copies of everything you hand over.`,
  );
  steps.push(
    cog
      ? `Ask for the FIR number and a copy of the FIR. It is free. <span class="cite">BNSS 173(2)</span>`
      : `Ask for a receipt for your complaint, and for the FIR number and a copy if one is registered. <span class="cite">BNSS 173(1), 173(2)</span>`,
  );
  return steps;
}

/* The clause of a section that shares the most words with the sentence. Used only
   to show the reader which of the Act's sentences their words landed on; the
   ranking itself never uses it. */
function clausePick(text, tokens) {
  if (!text) return { clause: "", shared: [] };
  const clauses = String(text).replace(/\s+/g, " ").split(/(?<=[.;])\s+/);
  const scored = clauses.map((c) => {
    const words = new Set((c.toLowerCase().match(/[a-z]+/g) || [])
      .filter((w) => w.length >= 4 && !STOP.has(w))
      .map(stemWord));
    return { clause: c.trim().replace(/^\(\d+\)\s*/, ""), shared: [...(tokens || [])].filter((t) => words.has(t)) };
  }).filter((c) => c.clause.length > 24);
  // The quote shown is the clause the section opens with, which is the operative
  // definition. Overlap is reported separately, in the sentence under the pair; it
  // never chooses the quote, because overlap alone once landed on an illustration
  // ("runs away with the plate") for "rode away".
  const first = scored[0] || { clause: "", shared: [] };
  const withWords = scored.reduce(
    (best, c) => (c.shared.length > best.shared.length ? c : best),
    { clause: "", shared: [] },
  );
  return { clause: first.clause, shared: withWords.shared };
}

function clip(s, n) {
  const t = String(s).trim();
  return t.length > n ? `${t.slice(0, n - 1).replace(/[,;:\s]+$/, "")}…` : t;
}

/* Why the first section and not the second. Two facts only: the Act's own name for
   each offence, and, where the statute defines one offence as a kind of another, the
   sentence that does it. No model writes this. */
function whyHTML(best, next, idx) {
  if (!next) return "";
  const tokens = state.queryTokens;
  const a = clausePick(best.chunk.text, tokens);
  const b = clausePick(next.chunk.text, tokens);
  const bestSec = idx.sections[best.chunk.number] || {};
  let verdict;
  if (best.specific && bestSec.speciesOf) {
    verdict = `The Act itself makes ${esc(best.chunk.title)} a kind of ${esc(bestSec.speciesOf)},
      in the sentence quoted above, and your sentence names the specific offence. That is why it
      leads, though ${esc(next.chunk.title)} scores a shade closer on meaning alone.`;
  } else {
    // No "because your sentence says X" here: on a case where the ranking is wrong, a
    // confident reason would be worse than none. The two definitions are quoted above;
    // the reader decides which of them describes what happened.
    verdict = `Both are close in meaning. The Act's words for ${esc(best.chunk.title)} read
      ${Math.abs(best.score - next.score).toFixed(3)} nearer your sentence than its words for
      ${esc(next.chunk.title)}. Read both, and take the one that matches what happened.`;
  }
  return `<div class="why">
    <h3>Why this one, and not the next</h3>
    <div class="why-pair">
      <div class="why-col">
        <span class="why-num">${esc(best.chunk.number)}</span>
        <span class="why-title">${esc(best.chunk.title)}</span>
        <p class="why-quote">“${esc(clip(a.clause || best.chunk.text, 260))}”</p>
      </div>
      <div class="why-col why-col-next">
        <span class="why-num">${esc(next.chunk.number)}</span>
        <span class="why-title">${esc(next.chunk.title)}</span>
        <p class="why-quote">“${esc(clip(b.clause || next.chunk.text, 260))}”</p>
      </div>
    </div>
    <p class="why-say">${verdict}</p>
  </div>`;
}

/* The sentence to say at a counter, assembled from the section and the First
   Schedule entry: no model writes it, and every claim in it is cited. */
function scriptFor(chunk) {
  const nonCog = (chunk.cognizable || "").toLowerCase().includes("non-cognizable");
  const parts = [
    `I want to report ${chunk.title || "this offence"}, section ${chunk.number} of the Bharatiya Nyaya Sanhita, 2023.`,
  ];
  if (nonCog) {
    parts.push(
      "It is a non-cognizable offence, so I am filing a complaint here and asking for a receipt. I will file it before the Magistrate, who can order an investigation under BNSS 175(3).",
    );
  } else if ((chunk.cognizable || "").toLowerCase().includes("cognizable")) {
    parts.push(
      "It is a cognizable offence, so I am asking you to register an FIR under BNSS 173, and to give me the FIR number and a copy of the FIR, which is free under BNSS 173(2).",
    );
    parts.push(
      "If you will not register it, please give me the refusal in writing, and I will send my complaint to the Superintendent of Police under BNSS 173(4).",
    );
  } else {
    // The First Schedule copy this product carries has no row for this section, so it
    // cannot say whether the offence is cognizable. The script asks instead of asserting.
    parts.push(
      "I am asking you to record my complaint and give me a receipt under BNSS 173(1), and to tell me whether this offence is cognizable, because that decides whether an FIR must be registered under BNSS 173.",
    );
    parts.push(
      "If an FIR is registered, please give me the FIR number and a copy, which is free under BNSS 173(2). If you will not register it, please give me the refusal in writing, and I will send my complaint to the Superintendent of Police under BNSS 173(4).",
    );
  }
  parts.push(`What happened: ${state.lastQuery}`);
  return parts.join(" ");
}

function renderResults({ scored, ms }, focusResults = true) {
  // Every query returns the nearest sections. There is no "nothing found" state on
  // purpose: embedding similarity is not calibrated (a real question can score 0.31,
  // and a keyboard mash can score higher by landing near the Act's average), so a
  // threshold would either hide good answers or bless bad ones. The page shows the
  // nearest sections, quotes the Act, and never claims a section is "the" answer.
  const top = scored.slice(0, 5);
  el.results.hidden = false;

  const best = top[0].chunk;
  el.results.innerHTML = `
    <div class="results-head">
      <h2>Sections that fit</h2>
      <span class="meta">${ms} ms · ${top.length} of ${scored.length}</span>
      <button class="linkish share" data-share="1">Copy a link to this result</button>
    </div>
    <p class="verdict">The closest is <strong>${esc(best.title)}</strong>, section ${esc(best.number)}.
    Read the Act's own words before you rely on it.</p>
    <p class="scale">The number beside each section is closeness, not confidence: 1.000 would
    mean the Act's words for that section are your sentence.</p>
    ${whyHTML(top[0], top[1], state.index)}
    ${top.map((s, i) => hitHTML(s.chunk, s.score, i)).join("")}`;

  const steps = stepsFor(best);
  el.next.hidden = false;
  el.next.innerHTML = `<h2>What to do in the first hour</h2>
    <ol class="steps">${steps.map((s) => `<li>${s}</li>`).join("")}</ol>
    <div class="station">
      <h3>What to say at the station</h3>
      <p class="station-body" id="station-body">${esc(scriptFor(best))}</p>
      <button class="linkish" data-copy-script="1">Copy the script</button>
    </div>`;

  const head = el.results.querySelector("h2");
  if (head) {
    head.setAttribute("tabindex", "-1");
    if (focusResults) head.focus({ preventScroll: false });
  }
}

function messageFor(err) {
  if (err && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return "The model took too long to answer. Try again, or shorten the description.";
  }
  if (err instanceof TypeError) {
    return "No connection to the model. Check your network and try again.";
  }
  return err.message || "Something went wrong.";
}

function renderError(message) {
  // If the model itself is the problem, say what the model is: the event's key, and
  // when the event says it ends. Someone opening this after that hour should not be
  // left guessing whether the product is broken or the key is.
  const modelProblem = /model/i.test(message);
  const note = modelProblem
    ? `<p class="state state-note">Dhara runs on the Embeddathon's launch-day API key, which
       the event page says ends at 6 pm IST on 17 December. If you are reading this after
       that hour, the screenshots in <code>extra/</code> and the evaluation in
       <code>EVALUATION.md</code> are the record of it working.</p>`
    : "";
  el.results.hidden = false;
  el.results.innerHTML = `<div class="results-head"><h2>Could not search</h2></div>
    <p class="state">${esc(message)}</p>${note}`;
  el.next.hidden = true;
}

/* ---------- wiring ---------- */

async function run(text, opts = {}) {
  const q = text.trim();
  if (q.length < 3) {
    el.input.focus();
    return;
  }
  state.lastQuery = q;
  state.queryTokens = queryTokens(q);
  const runId = (state.runId += 1);
  el.submit.disabled = true;
  el.results.hidden = false;
  el.results.innerHTML = `<div class="results-head"><h2>Reading the Act</h2></div>
    <p class="state">Looking for the sections that read closest to what you described<span class="loading-line"></span></p>`;
  el.next.hidden = true;
  try {
    const out = await search(q);
    if (runId !== state.runId) return; // a newer search already took over
    state.modelDown = false;
    renderResults(out, !opts.auto);
  } catch (err) {
    if (runId !== state.runId) return;
    if (opts.auto) state.modelDown = true; // do not keep calling a model that is not answering
    renderError(messageFor(err));
  } finally {
    if (runId === state.runId) el.submit.disabled = false;
  }
}

el.form.addEventListener("submit", (e) => {
  e.preventDefault();
  run(el.input.value);
});

/* Results arrive as you type, once the sentence is long enough to mean something.
   Each pause is still exactly one call to the same route the button uses, and the
   button stays. If the model stops answering, auto-search stops asking. */
let typing = null;
el.input.addEventListener("input", () => {
  clearTimeout(typing);
  if (state.modelDown) return;
  const v = el.input.value.trim();
  if (v.length < 12 || v === state.lastQuery) return;
  typing = setTimeout(() => run(v, { auto: true }), 700);
});

el.examples.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-q]");
  if (!btn) return;
  el.input.value = btn.dataset.q;
  run(btn.dataset.q);
});

el.results.addEventListener("click", async (e) => {
  const toggle = e.target.closest("[data-toggle]");
  if (toggle) {
    const p = document.getElementById(`text-${toggle.dataset.toggle}`);
    const clamped = p.classList.toggle("clamped");
    toggle.textContent = clamped ? "Read the full section" : "Show less";
    toggle.setAttribute("aria-expanded", String(!clamped));
    return;
  }
  const share = e.target.closest("[data-share]");
  if (share) {
    const url = `${location.origin}${location.pathname}?q=${encodeURIComponent(state.lastQuery)}`;
    try {
      await navigator.clipboard.writeText(url);
      share.textContent = "Link copied";
    } catch {
      share.textContent = url;
    }
    setTimeout(() => (share.textContent = "Copy a link to this result"), 2200);
    return;
  }
  const copy = e.target.closest("[data-copy]");
  if (copy) {
    const idx = state.index;
    const number = copy.dataset.copy;
    const chunk = idx.chunks.find((c) => c.section === number);
    const sec = (chunk && idx.sections[number]) || {};
    if (!chunk) return;
    const text = [
      `Bharatiya Nyaya Sanhita, 2023 — Section ${number}: ${sec.title || ""}`.trim(),
      cleanStatute(sec.text || chunk.text),
      sec.cognizable ? `${sec.cognizable} ${sec.bailable} ${sec.court}`.replace(/\s+/g, " ").trim() : "",
      "",
      `What I described: ${state.lastQuery}`,
      "Source: Gazette of India, 25 December 2023.",
    ]
      .filter(Boolean)
      .join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      copy.textContent = "Copied";
      setTimeout(() => (copy.textContent = "Copy this section"), 1600);
    } catch {
      copy.textContent = "Copy failed";
    }
  }
});

el.next.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-copy-script]");
  if (!btn) return;
  const body = document.getElementById("station-body");
  try {
    await navigator.clipboard.writeText(body ? body.textContent : "");
    btn.textContent = "Copied";
  } catch {
    btn.textContent = "Copy failed";
  }
  setTimeout(() => (btn.textContent = "Copy the script"), 1800);
});

// A question can arrive in the link: /?q=...
const initial = new URLSearchParams(location.search).get("q");
if (initial) {
  el.input.value = initial;
  run(initial);
}

// Warm the index once the page is idle, so the first search feels instant.
if ("requestIdleCallback" in window) {
  requestIdleCallback(() => loadIndex().catch(() => {}), { timeout: 2500 });
} else {
  setTimeout(() => loadIndex().catch(() => {}), 1200);
}
