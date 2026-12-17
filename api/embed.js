/**
 * POST /api/embed  { text }
 * -> { vector: number[], dims: number, ms: number, model: string }
 *
 * The API key never leaves the server. This is the only route in the product that
 * calls a model, and it calls exactly one: Param 2 Embedding.
 */

import { embed, normalise, QUERY_INSTRUCTION, Param2Error } from "../lib/param2.mjs";
import { hashVector } from "../lib/hashvec.mjs";

const MAX_CHARS = 2000;

// Small in-process guard so one client cannot hammer the team's event key.
const hits = new Map();
const WINDOW_MS = 60_000;
const LIMIT = 40;

function rateLimited(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > LIMIT;
}

export default async function handler(req, res) {
  res.setHeader("cache-control", "no-store");

  if (req.method !== "POST") {
    res.status(405).json({ error: "POST only" });
    return;
  }

  const ip =
    (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    req.socket?.remoteAddress ||
    "unknown";
  if (rateLimited(ip)) {
    res.status(429).json({ error: "Too many searches from here. Try again in a minute." });
    return;
  }

  // Same-origin only: without this the route is a free embedding proxy for any site
  // that learns the URL, paid for out of the team's event quota.
  const origin = req.headers.origin;
  if (origin) {
    let originHost = "";
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = "";
    }
    const selfHost = (req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
    if (!originHost || originHost !== selfHost) {
      res.status(403).json({ error: "This endpoint only answers its own page." });
      return;
    }
  }

  const declared = Number(req.headers["content-length"] || 0);
  if (declared > 32 * 1024) {
    res.status(413).json({ error: "That is too long. Keep it under 2000 characters." });
    return;
  }
  const type = String(req.headers["content-type"] || "");
  if (type && !type.includes("application/json")) {
    res.status(415).json({ error: "Send JSON: {\"text\": \"...\"}" });
    return;
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      res.status(400).json({ error: "body must be JSON" });
      return;
    }
  }
  // strip control characters, keep the text the person actually typed
  const text = typeof body?.text === "string"
    ? body.text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim()
    : "";
  if (text.length < 3) {
    res.status(400).json({ error: "Say a little more about what happened." });
    return;
  }
  if (text.length > MAX_CHARS) {
    res.status(400).json({ error: `Keep it under ${MAX_CHARS} characters.` });
    return;
  }

  const started = Date.now();
  // PARAM2_STUB=1 runs the whole page without the model, for local work only.
  if (process.env.PARAM2_STUB === "1") {
    const vec = hashVector(text);
    res.status(200).json({ vector: vec, dims: vec.length, ms: Date.now() - started, model: "hash-bow-baseline" });
    return;
  }
  try {
    const [vec] = await embed([text], { instruction: QUERY_INSTRUCTION });
    res.status(200).json({
      vector: normalise(vec),
      dims: vec.length,
      ms: Date.now() - started,
      model: process.env.PARAM2_MODEL || "bharatgenai/Param2-Embedding-1.4B",
    });
  } catch (err) {
    const status = err instanceof Param2Error ? err.status : 500;
    const message =
      status === 429
        ? "The model is rate-limited right now. Try again in a moment."
        : "The model could not be reached. Try again.";
    console.error("[embed]", err.message);
    res.status(status).json({ error: message });
  }
}
