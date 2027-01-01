// The local web server: static files, a JSON API, a live event stream and the model gateway.
// This process can run commands and holds API keys, so every route assumes that a hostile
// web page is trying to reach it.
import { timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const WEB = path.join(import.meta.dirname, "../web");
const MAX_BODY = 40 * 1024 * 1024; // large enough for pasted screenshots
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".webmanifest": "application/manifest+json",
};
const HEADERS = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
  "cross-origin-opener-policy": "same-origin",
  "cache-control": "no-store",
};

const same = (given, expected) => {
  const a = Buffer.from(given ?? "");
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("That is too large to send.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString() || "{}");
}

/**
 * `uiKey` unlocks the app for the browser; `gatewayKey` is only for the engine. `code` can
 * be exchanged for the `uiKey` only once, because it is on the browser's command line, which
 * every program on this computer can read.
 *
 * Neither key is a cookie: cookies ignore ports, so every other server on localhost would
 * receive them, and browsers attach them to forged requests.
 *
 * `api` maps names to async functions. Returns the server and an `emit` function.
 */
export function createWeb({ port, uiKey, code, gatewayKey, api, gateway }) {
  const listeners = new Set();
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  const emit = (type, data) => {
    const line = `data: ${JSON.stringify({ type, ...data })}\n\n`;
    for (const res of listeners) {
      // Disconnect a tab that has stopped reading. It reconnects and reloads its state later.
      if (res.writableLength > 8 * 1024 * 1024) res.destroy();
      else res.write(line);
    }
  };

  const server = http.createServer(async (req, res) => {
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { ...HEADERS, ...headers });
      res.end(body);
    };
    const json = (status, value) =>
      send(status, JSON.stringify(value ?? {}), {
        "content-type": "application/json",
      });
    try {
      // DNS rebinding: a page that points its own domain at 127.0.0.1 still sends that domain as
      // the Host.
      if (!hosts.has(req.headers.host)) return send(421, "Wrong address.");
      const url = new URL(req.url, `http://${req.headers.host}`);
      const { origin, authorization } = req.headers;

      if (url.pathname.startsWith("/gw/")) {
        // The engine is not a browser, so it never sends an Origin.
        if (origin || !same(authorization, `Bearer ${gatewayKey}`)) {
          return send(403, "Not allowed.");
        }
        return await gateway(req, res);
      }

      if (origin && origin !== url.origin) return send(403, "Not allowed.");
      const isPrivate = url.pathname === "/events" || url.pathname.startsWith("/api/");
      if (isPrivate && !same(authorization, `Bearer ${uiKey}`)) {
        return json(401, { error: "This page is locked. Open the app with its start command." });
      }

      if (url.pathname === "/enter" && req.method === "POST") {
        const given = (await readBody(req)).code;
        const once = code && same(given, code);
        if (once) code = undefined;
        return once || same(given, uiKey) ? json(200, { key: uiKey }) : json(401);
      }

      if (url.pathname === "/events") {
        res.writeHead(200, { ...HEADERS, "content-type": "text/event-stream" });
        res.write(": connected\n\n");
        listeners.add(res);
        const beat = setInterval(() => res.write(": still here\n\n"), 25_000);
        res.on("close", () => {
          clearInterval(beat);
          listeners.delete(res);
        });
        return;
      }

      if (url.pathname.startsWith("/api/")) {
        const isJson = req.headers["content-type"]?.startsWith("application/json");
        if (req.method !== "POST" || !isJson) return send(405, "Use POST.");
        const name = url.pathname.slice(5);
        if (!Object.hasOwn(api, name)) return json(404, { error: `No such action: ${name}` });
        try {
          return json(200, await api[name](await readBody(req)));
        } catch (error) {
          return json(400, { error: error.message });
        }
      }

      const file = path.join(WEB, path.normalize(url.pathname === "/" ? "/index.html" : url.pathname));
      const type = TYPES[path.extname(file)];
      if (!file.startsWith(WEB + path.sep) || !type) return send(404, "Not found.");
      return send(200, await fs.promises.readFile(file), { "content-type": type });
    } catch (error) {
      if (res.headersSent) return res.end();
      return send(
        error.code === "ENOENT" ? 404 : 500,
        error.code === "ENOENT" ? "Not found." : "Something went wrong.",
      );
    }
  });
  // Reasoning models can keep a request open for many minutes.
  server.requestTimeout = 0;
  return { server, emit };
}
