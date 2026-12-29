// The practice target: a small notes app with deliberate mistakes, for trying the security
// tools and sweeps on something that belongs to you. It listens only on localhost, keeps
// everything in memory, and its files are made up.
import { createHmac, timingSafeEqual } from "node:crypto";
import http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

const KEY = "secret"; // deliberate: a signing key found in every tutorial
const FILES = {
  "help.txt": "Write to help@practice.example",
  "etc/passwd": "root:x:0:0:root:/root:/bin/sh\nnotes:x:1000:1000::/home/notes:/bin/sh\n",
};

const sign = (text) => createHmac("sha256", KEY).update(text).digest("base64url");
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
export function practiceToken(claims) {
  const text = `${encode({ alg: "HS256", typ: "JWT" })}.${encode(claims)}`;
  return `${text}.${sign(text)}`;
}

function readToken(token = "") {
  const [head, body, signature = ""] = token.split(".");
  try {
    const { alg } = JSON.parse(Buffer.from(head, "base64url"));
    const claims = JSON.parse(Buffer.from(body, "base64url"));
    if (alg === "none") return claims; // deliberate
    const [given, good] = [Buffer.from(signature), Buffer.from(sign(`${head}.${body}`))];
    return given.length === good.length && timingSafeEqual(given, good) ? claims : undefined;
  } catch {
    return undefined;
  }
}

/** Loads node:sqlite on first use, without Node's warning that it is experimental. */
function sqlite() {
  const { emitWarning } = process;
  process.emitWarning = () => {};
  try {
    return process.getBuiltinModule("node:sqlite");
  } finally {
    process.emitWarning = emitWarning;
  }
}

function makeDatabase() {
  const db = new (sqlite().DatabaseSync)(":memory:");
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, password TEXT, role TEXT, email TEXT);
    CREATE TABLE notes (id INTEGER PRIMARY KEY, owner INTEGER, title TEXT, body TEXT, public INTEGER);
    INSERT INTO users VALUES (1,'alice','alice123','user','alice@practice.example'),(2,'bob','bob123','user','bob@practice.example'),(3,'admin','practice-admin-7','admin','admin@practice.example');
    INSERT INTO notes VALUES (1,1,'Shopping','Milk and bread',1),(2,1,'Diary','Alice''s private note',0),(3,2,'Plans','Bob''s private note',0),(4,3,'Admin notes','The flag is practice{you-read-the-admin-note}',0);
  `);
  return db;
}

const page = (title, body) =>
  `<!doctype html><html><head><title>${title}</title><link rel="stylesheet" href="/main.css"><script src="/app.js"></script></head><body><nav><a href="/">Home</a> <a href="/search?q=Shop">Search</a> <a href="/hello?name=you">Hello</a> <a href="/file?name=help.txt">Help</a> <a href="/login">Sign in</a></nav><h1>${title}</h1>${body}</body></html>`;
const SCRIPT = `// Notes, version 1.2.0
const api = "/api/notes/"; const old = "/api/v1/export?format=csv";
fetch("/api/me").then((r) => r.json()); fetch("/graphql", { method: "POST" });
const mapsKey = "AIza" + "SyPractice0Practice0Practice0Practi"; // deliberate
//# sourceMappingURL=app.js.map`;
const API = {
  openapi: "3.0.0",
  info: { title: "Practice notes", version: "1.2.0" },
  servers: [{ url: "/" }],
  paths: {
    "/api/login": {
      post: {
        summary: "Sign in",
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { name: { type: "string" }, password: { type: "string" } },
              },
            },
          },
        },
      },
    },
    "/api/me": { get: { summary: "Who am I", security: [{ bearer: [] }] } },
    "/api/notes/{id}": {
      get: {
        summary: "Read a note",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
        security: [{ bearer: [] }],
      },
      delete: {
        summary: "Delete a note",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
      },
    },
    "/api/users": { get: { summary: "All users (admins only)", security: [{ bearer: [] }] } },
    "/api/redeem": { post: { summary: "Use a voucher once" } },
  },
  components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
};
const GRAPH = {
  __schema: {
    queryType: { name: "Query" },
    mutationType: { name: "Mutation" },
    types: [
      {
        kind: "OBJECT",
        name: "Query",
        fields: [
          {
            name: "note",
            args: [{ name: "id", type: { kind: "SCALAR", name: "ID", ofType: null } }],
            type: { kind: "OBJECT", name: "Note", ofType: null },
          },
          {
            name: "users",
            args: [],
            type: { kind: "LIST", name: null, ofType: { kind: "OBJECT", name: "User", ofType: null } },
          },
        ],
      },
      {
        kind: "OBJECT",
        name: "Mutation",
        fields: [
          {
            name: "deleteNote",
            args: [{ name: "id", type: { kind: "SCALAR", name: "ID", ofType: null } }],
            type: { kind: "SCALAR", name: "Boolean", ofType: null },
          },
        ],
      },
      {
        kind: "OBJECT",
        name: "User",
        fields: [
          { name: "name", args: [], type: { kind: "SCALAR", name: "String", ofType: null } },
          { name: "password", args: [], type: { kind: "SCALAR", name: "String", ofType: null } },
        ],
      },
      {
        kind: "OBJECT",
        name: "Note",
        fields: [{ name: "body", args: [], type: { kind: "SCALAR", name: "String", ofType: null } }],
      },
    ],
  },
};

/** Starts the practice target, by default on a free port. -> { url, port, close } */
export async function startPractice(port = 0) {
  const db = makeDatabase();
  let vouchers = 1;
  let used = 0;

  const answer = async (req, res) => {
    const url = URL.parse(req.url, `http://${req.headers.host ?? "localhost"}`);
    if (!url) return res.writeHead(400).end("Bad request"); // such as "//", which scanners send
    const q = (name) => url.searchParams.get(name) ?? "";
    let raw = "";
    for await (const chunk of req.setEncoding("utf8"))
      if ((raw += chunk).length > 100_000) return res.destroy();
    const fields = () => {
      try {
        return raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
      } catch {
        return {};
      }
    };
    const cookie = req.headers.cookie?.match(/session=([^;]+)/)?.[1];
    const me = readToken(req.headers.authorization?.replace(/^Bearer /, "") ?? cookie);
    const send = (status, body, headers = {}) => {
      const isText = typeof body === "string";
      res.writeHead(status, {
        server: "PracticeServer/1.2.0",
        "x-powered-by": "PHP/7.4.3",
        "content-type": isText ? "text/html; charset=utf-8" : "application/json",
        ...headers,
      });
      res.end(req.method === "HEAD" ? undefined : isText ? body : JSON.stringify(body));
    };
    const plain = { "content-type": "text/plain; charset=utf-8" };
    // Deliberate: any website can read the responses of a signed-in user.
    const open = req.headers.origin
      ? { "access-control-allow-origin": req.headers.origin, "access-control-allow-credentials": "true" }
      : {};
    if (req.method === "OPTIONS") return send(204, "", { allow: "GET, HEAD, POST, OPTIONS, TRACE", ...open });

    const note = url.pathname.match(/^\/api\/notes\/(\d+)$/)?.[1];
    if (note) {
      if (!me) return send(401, { error: "Sign in first" });
      const found = db.prepare("SELECT * FROM notes WHERE id = ?").get(+note); // deliberate: does not check who owns the note
      return found ? send(200, found, open) : send(404, { error: "No such note" });
    }
    switch (url.pathname) {
      case "/":
        return send(
          200,
          page(
            "Practice notes",
            `<p>A target with deliberate mistakes.</p><form action="/search"><input name="q"><button>Search</button></form><!-- TODO: remove /backup.sql before launch -->`,
          ),
          { "set-cookie": "visitor=1; Path=/" },
        );
      case "/search":
        try {
          const rows = db
            .prepare(`SELECT title FROM notes WHERE public = 1 AND title LIKE '%${q("q")}%'`)
            .all(); // deliberate
          return send(
            200,
            page(
              "Search",
              `<p>Results for ${q("q")}</p><ul>${rows.map((row) => `<li>${row.title}</li>`).join("")}</ul>`,
            ),
          );
        } catch (error) {
          return send(
            500,
            page(
              "Error",
              `<pre>SQLite error: ${error.message}\n    at search (/srv/notes/app.js:42:11)</pre>`,
            ),
          );
        }
      case "/login":
      case "/api/login": {
        if (req.method !== "POST")
          return send(
            200,
            page(
              "Sign in",
              '<form method="post" action="/login"><input name="name"><input name="password" type="password"><button>Sign in</button></form>',
            ),
          );
        const { name = "", password = "" } = fields();
        const user = db.prepare("SELECT * FROM users WHERE name = ?").get(String(name));
        if (!user) return send(401, { error: "Unknown user" }); // deliberate: reveals which names exist
        if (user.password !== password) return send(401, { error: "Wrong password" });
        const token = practiceToken({ sub: user.id, name: user.name, role: user.role });
        return send(200, { token }, { "set-cookie": `session=${token}; Path=/` });
      }
      case "/api/me":
        return me
          ? send(
              200,
              db.prepare("SELECT id, name, role, email FROM users WHERE id = ?").get(+me.sub) ?? me,
              open,
            )
          : send(401, { error: "Sign in first" }, open);
      case "/api/users":
        return me
          ? send(200, db.prepare("SELECT id, name, email, role FROM users").all())
          : send(401, { error: "Sign in first" }); // deliberate: does not check the role
      case "/api/redeem": {
        if (req.method !== "POST") return send(405, { error: "Use POST" });
        if (vouchers < 1) return send(409, { error: "Already used", used });
        await sleep(40); // deliberate: a race condition between check and use
        vouchers--;
        return send(200, { ok: true, used: ++used });
      }
      case "/api/reset":
        [vouchers, used] = [1, 0];
        return send(200, { ok: true });
      case "/hello":
        // Deliberate: the name becomes part of the template. Only multiplications are evaluated
        // here.
        return send(
          200,
          page(
            "Hello",
            `<p>Hello ${q("name").replace(/\{\{\s*(\d{1,6})\s*\*\s*(\d{1,6})\s*\}\}/g, (_, a, b) => a * b)}</p>`,
          ),
        );
      case "/file": {
        const name = q("name").replace(/^(?:\.\.?\/)+|^\/+/, "");
        return FILES[name] ? send(200, FILES[name], plain) : send(404, `No such file: ${q("name")}`, plain);
      }
      case "/go":
        return send(302, "", { location: q("to") || "/" });
      case "/admin":
        return me?.role === "admin"
          ? send(200, page("Admin", "<p>practice{you-became-admin}</p>"))
          : send(403, page("Forbidden", "<p>Admins only</p>"));
      case "/graphql":
        return raw.includes("__schema") || q("query").includes("__schema")
          ? send(200, { data: GRAPH })
          : send(200, { data: { note: null } });
      case "/openapi.json":
        return send(200, API);
      case "/app.js":
        return send(200, SCRIPT, { "content-type": "text/javascript" });
      case "/main.css":
        return send(200, "body{font:16px sans-serif}", { "content-type": "text/css" });
      case "/robots.txt":
        return send(200, "User-agent: *\nDisallow: /admin\nDisallow: /backup.sql\n", plain);
      case "/sitemap.xml":
        return send(
          200,
          `<?xml version="1.0"?><urlset><url><loc>http://${req.headers.host}/search</loc></url><url><loc>http://${req.headers.host}/openapi.json</loc></url></urlset>`,
          { "content-type": "application/xml" },
        );
      case "/.env":
        return send(200, "APP_ENV=practice\nDB_PASSWORD=Practice0Password1\n", plain);
      case "/.git/HEAD":
        return send(200, "ref: refs/heads/main\n", plain);
      case "/backup.sql":
        return send(200, "-- practice dump\nINSERT INTO users VALUES (1,'alice','alice123');\n", plain);
      default:
        return send(404, page("Not found", `<p>Nothing at ${url.pathname.replace(/[<>&"]/g, "")}</p>`));
    }
  };
  const server = http.createServer((req, res) => answer(req, res).catch(() => res.destroy())); // the app keeps running, whatever a scanner sends
  await new Promise((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
  const at = server.address().port;
  return {
    port: at,
    url: `http://127.0.0.1:${at}`,
    close() {
      server.closeAllConnections();
      server.close();
      db.close();
    },
  };
}
