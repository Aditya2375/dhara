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
      chunk: {
        id: r.chunk.section,
        number: r.chunk.section,
        title: sec.title || "",
        text: sec.text || r.passage,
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
    : '<span class="quiet">The First Schedule does not list this section on its own</span>';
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
    `Ask for the FIR number and a copy of the FIR. It is free. <span class="cite">BNSS 173(2)</span>`,
  );
  return steps;
}

function renderResults({ scored, ms }) {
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
    </div>
    <p class="verdict">The closest is <strong>${esc(best.title)}</strong>, section ${esc(best.number)}.
    Read the Act's own words before you rely on it.</p>
    ${top.map((s, i) => hitHTML(s.chunk, s.score, i)).join("")}`;

  const steps = stepsFor(best);
  el.next.hidden = false;
  el.next.innerHTML = `<h2>What to do in the first hour</h2>
    <ol class="steps">${steps.map((s) => `<li>${s}</li>`).join("")}</ol>`;

  const head = el.results.querySelector("h2");
  if (head) {
    head.setAttribute("tabindex", "-1");
    head.focus({ preventScroll: false });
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
  el.results.hidden = false;
  el.results.innerHTML = `<div class="results-head"><h2>Could not search</h2></div>
    <p class="state">${esc(message)}</p>`;
  el.next.hidden = true;
}

/* ---------- wiring ---------- */

async function run(text) {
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
    renderResults(out);
  } catch (err) {
    if (runId !== state.runId) return;
    renderError(messageFor(err));
  } finally {
    if (runId === state.runId) el.submit.disabled = false;
  }
}

el.form.addEventListener("submit", (e) => {
  e.preventDefault();
  run(el.input.value);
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
  const copy = e.target.closest("[data-copy]");
  if (copy) {
    const idx = state.index;
    const number = copy.dataset.copy;
    const chunk = idx.chunks.find((c) => c.section === number);
    const sec = (chunk && idx.sections[number]) || {};
    if (!chunk) return;
    const text = [
      `Bharatiya Nyaya Sanhita, 2023 — Section ${number}: ${sec.title || ""}`.trim(),
      sec.text || chunk.text,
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
