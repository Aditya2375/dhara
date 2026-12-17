#!/usr/bin/env node
/** Local stand-in for Vercel: static files from public/, /api/embed from api/. */
import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import handler from "../api/embed.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const pub = path.resolve(here, "..", "public");
const PORT = Number(process.env.PORT || 4173);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/embed") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      // Hand the raw string to the route when it is not JSON, exactly as a
      // platform runtime does, so a bad body gets a 400 instead of a crash.
      let body = raw;
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = raw;
      }
      const fake = {
        method: req.method,
        headers: req.headers,
        socket: req.socket,
        body,
      };
      const out = {
        statusCode: 200,
        headers: {},
        setHeader(k, v) { this.headers[k] = v; },
        status(c) { this.statusCode = c; return this; },
        json(obj) {
          res.writeHead(this.statusCode, { "content-type": "application/json" });
          res.end(JSON.stringify(obj));
        },
      };
      await handler(fake, out);
      return;
    }
    const rel = url.pathname === "/" ? "/index.html" : url.pathname;
    const file = path.join(pub, path.normalize(rel).replace(/^(\.\.[/\\])+/, ""));
    try {
      const buf = await readFile(file);
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
      res.end(buf);
    } catch {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    }
  })
  .listen(PORT, () => console.log(`dhara dev on http://localhost:${PORT}`));
