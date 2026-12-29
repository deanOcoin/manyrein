import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { startPractice } from "../server/practice.mjs";
import { No } from "../server/reach.mjs";
import { parseYaml } from "../server/tools/webapp-docs.mjs";
import { weakSpots } from "../server/tools/webapp-headers.mjs";
import { PATHS, VALUES, looksLikePasswords, valuesOf } from "../server/tools/webapp-lists.mjs";
import { mailsIn, placeOf, readPage, readScript } from "../server/tools/webapp-page.mjs";
import { takeFrames } from "../server/tools/webapp-raw.mjs";
import {
  foldPath,
  looksLikeChange,
  readHeaders,
  takeCookie,
  withLogin,
} from "../server/tools/webapp-traffic.mjs";
import webapp, { surface, traffic } from "../server/tools/webapp.mjs";
import { toolBench } from "./helpers.mjs";

/** Starts the practice target and sets up the tools with an engagement for it. */
async function bench(t, options) {
  const lab = await startPractice();
  t.after(() => lab.close());
  const kit = await toolBench(t, options?.files, { packs: [webapp], ...options });
  const log = () => traffic(kit.app.store, kit.engagementId);
  /** Calls a tool like a model in a conversation, so that every risky request goes to the check. */
  const asModel = (id, args) => {
    const lane = { key: "main", model: "one/mock-1", cwd: kit.cwd };
    return kit.app.tools
      .call(
        {
          id: "task-1",
          cwd: kit.cwd,
          access: "internet",
          mode: "solo",
          engagementId: kit.engagementId,
          lanes: [lane],
        },
        lane,
        id,
        args,
      )
      .then(({ text }) => text);
  };
  return { ...kit, lab, log, asModel, url: lab.url };
}

// A self-signed certificate for "localhost". The key does not give access to anything.
const pem = (kind, text) => `-----BEGIN ${kind}-----\n${text}\n-----END ${kind}-----\n`;
const TLS = {
  key: pem(
    "PRIVATE KEY",
    "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgRXHfSdOxnoyTdLSMX96+UdcoT1b8IxCmHDZ0w945y9ihRANCAAQYCNIc0T9dEzAS/hiCcHuH2S529jrf+fBnHtKdmsahZDvZkFHNYxH7xo69DnRkEkUTnOCSY+gxu5sF9G+G9XoF",
  ),
  cert: pem(
    "CERTIFICATE",
    "MIIBXTCCAQSgAwIBAgIUaSOEL1Uh51mIncxXTOCcCOfSHKowCgYIKoZIzj0EAwIwFDESMBAGA1UEAwwJbG9jYWxob3N0MCAXDTI2MTIyOTE0MTMzMFoYDzIxMjYxMjA1MTQxMzMwWjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAQYCNIc0T9dEzAS/hiCcHuH2S529jrf+fBnHtKdmsahZDvZkFHNYxH7xo69DnRkEkUTnOCSY+gxu5sF9G+G9XoFozIwMDAdBgNVHQ4EFgQU6cGQN0vDJ5HCXvc9q2OGIuR1pxcwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNHADBEAiBOYUdLE18lmz+H14mFolABSWQEc9rppb40RQqBJ4u+2QIgWX+2QJT0GlunnccccdpSA0RDsKjvqzxHyg1WaAnLPdA=",
  ),
};

/**
 * A small server. `answer({ path, q, body, req, res })` returns text, { json }, { status,
 * headers, body }, or undefined if it has responded itself.
 */
async function serve(t, answer, { tls } = {}) {
  const hits = [];
  const server = (tls ? https : http).createServer(tls ?? {}, async (req, res) => {
    let body = "";
    for await (const chunk of req.setEncoding("utf8")) body += chunk;
    const url = new URL(req.url, "http://localhost");
    hits.push(`${req.method} ${req.url}`);
    const given = await answer({
      path: url.pathname,
      q: (name) => url.searchParams.get(name) ?? "",
      body,
      req,
      res,
    });
    if (given === undefined) return;
    const {
      status = 200,
      headers = {},
      json,
      body: text = json === undefined ? given : JSON.stringify(json),
    } = typeof given === "string" ? {} : given;
    res.writeHead(status, {
      "content-type": json === undefined ? "text/html" : "application/json",
      ...headers,
    });
    res.end(req.method === "HEAD" ? undefined : text);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => (server.closeAllConnections(), server.close()));
  return { url: `http${tls ? "s" : ""}://127.0.0.1:${server.address().port}`, hits, server };
}

const escape = (text) => text.replace(/[&<>"'`]/g, (c) => `&#${c.charCodeAt(0)};`);
const numbersIn = (text) => [...text.matchAll(/#(\d+)/g)].map(([, n]) => +n);

// --------------------------------------------------------------- the pack

test("every tool explains itself and does not trip over odd arguments", async (t) => {
  const { app, use } = await bench(t);
  const [{ tools }] = app.tools.view();
  const ids =
    "http_request http_history set_session crawl_site check_headers find_paths fuzz_request probe_input compare_access read_api_docs race_requests websocket_chat attack_surface";
  assert.equal(tools.map(({ id }) => id).join(" "), ids);
  for (const { id, name, about, sample, checks, input, required } of tools) {
    const tool = app.tools.get(id);
    assert.ok(name.split(" ").length <= 5 && about.length > 20 && about.endsWith("."), id);
    assert.ok(tool.description.length <= 480, `${id}: ${tool.description.length}`);
    assert.ok(
      sample &&
        checks &&
        Object.keys(sample).every((key) => input[key]) &&
        required.every((key) => input[key]),
      id,
    );
    assert.ok(
      Object.entries(input).every(
        ([key, { type, description, enum: choices }]) => type && (description || choices || key === "search"),
      ),
      id,
    );
    assert.equal(typeof tool.shown(sample), "string", id);
    for (const args of [
      {},
      {
        url: 5,
        headers: "x",
        body: { a: 1 },
        sessions: 3,
        urls: "x",
        payloads: 7,
        messages: "x",
        method: {},
        count: "x",
        name: " ",
      },
      { url: "x", from: 1e9, param: "x", sessions: [""], payloads: [], set: "sql", max_pages: -1 },
    ]) {
      await use(id, args).catch((error) => assert.ok(error instanceof No, `${id}: ${error.stack}`));
    }
  }
  assert.equal(webapp.when({ engagement: {} }), "always");
  assert.equal(webapp.when({}), "off");
  for (const words of Object.values(PATHS))
    assert.ok(
      words.length >= 80 && words.length <= 250 && !words.some((word) => looksLikeChange(`http://h/${word}`)),
    );
});

test("every tool gives the right answer to its own sample", async (t) => {
  const { app, cwd, engagementId, url } = await bench(t);
  for (const { id } of webapp.tools)
    assert.deepEqual(
      [id, await app.tools.check(id, { practice: url, cwd, engagementId })],
      [id, { ok: true, why: undefined }],
    );
});

test("risky requests are put to the check, and a no is a no", async (t) => {
  const { app, asModel, url, log } = await bench(t);
  const asked = [];
  let decision = "allow";
  app.tasks.mayRun = async (_task, command) => (
    asked.push(command),
    { decision, by: "you", reason: "Said the test." }
  );

  await asModel("http_request", { url: `${url}/api/me` });
  await asModel("find_paths", { url, words: ["login"] });
  await asModel("probe_input", { url: `${url}/hello?name=x`, param: "name" });
  assert.deepEqual(asked, [], "reading needs no answer");
  await asModel("http_request", {
    url: `${url}/api/login`,
    body: '{"name":"bob","password":"it\'s"}',
    headers: { authorization: "Bearer abcdefghijklmnop" },
    session: "bob",
  });
  assert.equal(
    asked.pop(),
    `curl -X POST '${url}/api/login' -H 'authorization: (hidden)' --data-raw '{"name":"bob","password":"it'\\''s"}' # signed in as the test account "bob"`,
  );
  await asModel("http_request", { url: `${url}/api/reset` });
  assert.match(asked.pop(), /^curl '.*\/api\/reset'$/, "a GET that changes something counts, too");
  await asModel("fuzz_request", { url: `${url}/api/notes/FUZZ`, range: "1-5" });
  assert.match(
    asked.pop(),
    /^5 requests with the numbers 1 to 5 in place of FUZZ: curl '.*\/api\/notes\/FUZZ'$/,
  );
  await asModel("race_requests", { url: `${url}/api/me`, count: 3 });
  assert.match(asked.pop(), /^3 times at the same moment, then once more: curl /);

  // If only a number is given, the tool shows the whole request to the check.
  const n = log().findLast(({ url: address }) => address.endsWith("/api/login")).n;
  asked.length = 0;
  await asModel("http_request", { from: n });
  assert.match(
    asked[0],
    /^curl -X POST '.*\/api\/login' -H 'authorization: Bearer abcd… \(16 characters\)' -H 'content-type: application\/json' --data-raw/,
  );
  await asModel("race_requests", { from: n, count: 2 });
  await asModel("compare_access", { requests: [n], sessions: ["none"] });
  assert.deepEqual(
    [asked.length, asked[1].split(":")[0], asked[2].split(":")[0]],
    [3, "2 times at the same moment, then once more", "once as each of bob, none"],
  );

  decision = "deny";
  const before = log().length;
  const risky = [
    ["http_request", { from: n }],
    ["http_request", { url, method: "DELETE" }],
    ["race_requests", { from: n }],
    ["fuzz_request", { from: n, body: "a=FUZZ", set: "sql" }],
    ["probe_input", { from: n, param: "name" }],
    ["compare_access", { requests: [n], sessions: ["none"] }],
    ["compare_access", { urls: [`${url}/logout`], sessions: ["none"] }],
    ["websocket_chat", { url, messages: ["x"] }],
  ];
  for (const [id, args] of risky)
    await assert.rejects(asModel(id, args), /did not do that: Said the test\./, id);
  assert.equal(log().length, before, "nothing was sent");
});

test("a look-only engagement gets the tools that look, and nothing is sent there", async (t) => {
  const { use, url, log } = await bench(t, { passive: true });
  const { token } = await (
    await fetch(`${url}/api/login`, { method: "POST", body: '{"name":"alice","password":"alice123"}' })
  ).json();
  assert.match(
    await use("set_session", { name: "alice", headers: { authorization: `Bearer ${token}` } }),
    /1 header/,
  );
  assert.match(await use("http_request", { url: `${url}/api/me`, session: "alice" }), /"name":"alice"/);
  assert.match(await use("crawl_site", { url }), /GET \/api\/me/);
  assert.match(await use("check_headers", { url }), /No Content-Security-Policy/);
  assert.match(
    await use("read_api_docs", { url: `${url}/graphql` }),
    /Mutation[^]*deleteNote\(id: ID\): Boolean/,
  );
  assert.match(
    await use("compare_access", { urls: [`${url}/api/users`], sessions: ["alice", "none"] }),
    /none: 401/,
  );
  assert.match(await use("attack_surface"), /\/api\/users/);
  await assert.rejects(use("http_request", { url: `${url}/api/redeem`, method: "POST" }), /look-only/);
  const trying = {
    fuzz_request: { url: `${url}/FUZZ` },
    probe_input: { url: `${url}/hello?name=x`, param: "name" },
    race_requests: { url },
    websocket_chat: { url },
  };
  for (const [id, args] of Object.entries(trying)) await assert.rejects(use(id, args), /look-only/, id);
  assert.ok(log().every(({ method }) => ["GET", "HEAD", "OPTIONS"].includes(method)));
});

// --------------------------------------------------- requests and sessions

test("requests can be sent, repeated and changed, and every one is kept", async (t) => {
  const { use, url, log, app, cwd, engagementId } = await bench(t);
  const login = await use("http_request", {
    url: `${url}/api/login`,
    body: { name: "alice", password: "alice123" },
    session: "alice",
  });
  assert.match(
    login,
    /^#1 POST \S+\/api\/login -> 200 OK, \d+ ms, \d+ bytes\nThe session "alice" keeps its cookies\.\n/,
  );
  const { token } = JSON.parse(login.split("\n").at(-1));
  assert.match(
    await use("http_request", { url: `${url}/api/me`, session: "alice" }),
    /^#2 GET[^]*"email":"alice@practice\.example"/,
  );
  assert.match(await use("http_request", { url: `${url}/api/me` }), /-> 401 Unauthorized/);
  assert.match(
    await use("http_request", { from: 2, url: "/api/notes/2" }),
    /Alice's private note/,
    "a path is enough, and the session stays",
  );
  assert.match(
    await use("http_request", { from: 2, session: "none" }),
    /-> 401/,
    "signed out means signed out",
  );
  assert.match(
    await use("http_request", { from: 1, body: '{"name":"alice","password":"x"}' }),
    /^#6 POST[^]*Wrong password/,
  );
  assert.match(await use("http_request", { from: 1, method: "GET" }), /^#7 GET[^]*<form method="post"/);
  assert.match(
    await use("http_request", { url: `${url}/api/me`, headers: { Authorization: `Bearer ${token}` } }),
    /"name":"alice"/,
  );
  assert.match(
    await use("http_request", { from: 8, session: "none" }),
    /-> 401/,
    "a login written by hand goes with the account, too",
  );
  assert.match(await use("http_request", { from: 8, headers: { authorization: "" } }), /-> 401/);

  const { at, ms, task, request, response, ...entry } = log()[1];
  assert.ok(Date.now() - at < 20_000 && ms >= 0 && task);
  assert.deepEqual(entry, {
    n: 2,
    lane: "main",
    tool: "http_request",
    method: "GET",
    url: `${url}/api/me`,
    status: 200,
    type: "application/json",
    length: response.body.length,
    session: "alice",
  });
  assert.deepEqual(
    [Object.keys(request), Object.keys(request.headers), request.body],
    [["headers", "body"], ["cookie"], ""],
  );
  assert.deepEqual(
    [response.headers["content-type"], response.body],
    ["application/json", '{"id":1,"name":"alice","role":"user","email":"alice@practice.example"}'],
  );

  // After a restart nothing is in memory: the numbers continue, and the login is still known
  // from the log.
  const again = new app.tools.constructor(app, [webapp]);
  const later = (id, args) => again.tryOut(id, args, { cwd, engagementId }).then(({ text }) => text);
  assert.match(await later("http_request", { from: 2 }), /^#11 GET[^]*"name":"alice"/);
  assert.deepEqual(
    log().map(({ n }) => n),
    Array.from({ length: 11 }, (_, i) => i + 1),
  );
  await assert.rejects(use("http_request", { from: 99 }), /no request #99/);
  await assert.rejects(use("http_request", {}), /Give a url, or "from"/);
});

test("earlier requests can be found by words and read completely", async (t) => {
  const { use } = await bench(t);
  const long = Array.from({ length: 3000 }, (_, i) => `line ${i} of a long page`).join("\n");
  const picture = {
    headers: { "content-type": "image/png" },
    body: Buffer.from("\x89PNG\r\n\x1a\n\0\0", "latin1"),
  };
  const { url } = await serve(
    t,
    ({ path }) => ({ "/long": long, "/picture": picture })[path] ?? { status: 404, body: "gone" },
  );
  assert.equal(await use("http_history"), "Nothing was sent yet in this engagement.");
  const first = await use("http_request", { url: `${url}/long` });
  const [, start] = first.match(/more characters: http_history with n 1, part response, start (\d+)\)$/);
  await use("http_request", { url: `${url}/x`, method: "PUT", body: "needle in the request" });
  await use("http_request", { url: `${url}/picture` });

  // The parts must fit together without a gap.
  let whole = first.slice(first.indexOf("\n") + 1, first.lastIndexOf("\n\n("));
  for (let at = start; at;) {
    const part = await use("http_history", { n: 1, part: "response", start: Number(at) });
    const more = part.match(/\n\n\(\d+ more characters: [^\n]*start (\d+)\)$/);
    whole += part.slice(part.indexOf("\n") + 1, more ? part.lastIndexOf("\n\n(") : undefined);
    at = more?.[1];
  }
  assert.ok(whole.endsWith(`\n\n${long}`));

  assert.match(await use("http_history", { n: 3 }), /^#3 GET[^]*\(binary, 10 bytes\)$/);
  const list = await use("http_history");
  assert.deepEqual(numbersIn(list), [3, 2, 1], "newest first");
  assert.deepEqual(numbersIn(await use("http_history", { search: "PUT 4xx" })), [2]);
  assert.match(
    await use("http_history", { search: "needle" }),
    /^1 request, newest first:\n#2 404 PUT[^]*needle in the request/,
  );
  assert.match(await use("http_history", { search: "nothing-like-this" }), /No request fits/);
  assert.match(
    await use("http_history", { n: 2, part: "request" }),
    /content-type: text\/plain\n\nneedle in the request$/,
  );
  await assert.rejects(use("http_history", { n: 1, start: 10_000_000 }), /only \d+ characters/);
});

test("cookies are kept and sent the way a browser does", () => {
  const session = { headers: {}, cookies: [] };
  const take = (line, address = "http://app.shop.example/shop/cart") =>
    takeCookie(session, line, new URL(address));
  const sent = (address) => withLogin(session, new URL(address), {}).cookie ?? "";
  take("a=1; Path=/");
  take("b=2");
  take("c=3; Path=/other");
  take("d=4; Domain=.shop.example; Path=/");
  take("e=5; Path=/; Secure");
  take("f=6; Path=/; Max-Age=0");
  take("g=7; Path=/; Expires=Thu, 01-Jan-1970 00:00:00 GMT");
  take("h=8; Path=/; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  for (const other of [
    "i=9; Domain=other.example",
    "i=9; Domain=example",
    "i=9; Domain=app.shop.example.evil.example",
    "=9",
    "i=a\u0001b",
  ])
    take(other);
  assert.equal(sent("http://app.shop.example/shop/x"), "b=2; a=1; d=4; h=8");
  assert.equal(sent("http://app.shop.example/shopping"), "a=1; d=4; h=8", "a path is no prefix of letters");
  assert.equal(sent("https://app.shop.example/other/"), "c=3; a=1; d=4; e=5; h=8");
  assert.equal(sent("http://shop.example/"), "d=4");
  assert.equal(sent("http://notshop.example/"), "");
  take("a=new; Path=/");
  take("d=; Domain=shop.example; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  assert.equal(sent("http://app.shop.example/"), "h=8; a=new");
  for (let i = 0; i < 500; i++) take(`x${i}=1; Path=/`);
  assert.equal(session.cookies.length, 100);
});

test("a session keeps the login, and never shows it in full", async (t) => {
  const { use, app, engagementId, log } = await bench(t);
  const value = "s3cr3t-cookie-value-0123456789";
  const { url } = await serve(t, ({ path, req }) => {
    if (path === "/in")
      return {
        status: 302,
        headers: { location: "/me", "set-cookie": [`sid=${value}; Path=/; HttpOnly`, "theme=dark; Path=/"] },
        body: "",
      };
    if (path === "/out") return { headers: { "set-cookie": "sid=; Path=/; Max-Age=0" }, body: "bye" };
    return { json: { cookie: req.headers.cookie ?? "", key: req.headers["x-api-key"] ?? "" } };
  });
  const seen = [];
  const say = async (id, args) => (seen.push(await use(id, args)), seen.at(-1));
  await say("set_session", {
    name: "carol",
    cookies: "hand=made-by-hand-0123456789",
    headers: { "X-Api-Key": "key-0123456789abcdef", "accept-language": "de" },
  });
  assert.match(
    seen[0],
    /1 cookie and 2 headers\.\ncookie hand=made… \(23 characters\) for every host\/\nheader x-api-key: key-… \(20 characters\)[^\n]*\nheader accept-language: de/,
  );
  assert.match(
    await say("http_request", { url: `${url}/in`, session: "carol", follow: true }),
    /^#1 GET \S+\/in -> 302[^\n]*, to \/me\n#2 GET \S+\/me -> 200/,
  );
  assert.equal(
    JSON.parse(log()[1].response.body).cookie,
    `hand=made-by-hand-0123456789; sid=${value}; theme=dark`,
    "every stop of a redirect may set cookies",
  );
  await say("set_session", { name: "carol" });
  await say("http_history", { n: 2, part: "request" });
  assert.match(
    seen.at(-1),
    /cookie: hand=made… \(23 characters\); sid=s3cr… \(30 characters\)[^;]*; theme=… \(4 characters\)/,
  );
  await say("http_request", { url: `${url}/out`, session: "carol" });
  assert.match(await say("set_session", { name: "carol" }), /2 cookies/, "a deleted cookie is gone");
  assert.match(await say("set_session", { name: "carol", clear: true }), /empty, so it is signed out/);
  const shown =
    seen.filter((_, i) => i !== 1).join("\n") +
    app.security
      .evidence(engagementId)
      .map(({ command }) => command)
      .join("\n");
  assert.ok(!shown.includes(value) && !shown.includes("key-0123456789abcdef"));
  await assert.rejects(use("set_session", { name: "none" }), No);
  for (const args of [
    { cookies: "nonsense" },
    { headers: "a: b" },
    { headers: { host: "a" } },
    { headers: { "a b": "1" } },
    { headers: { a: "1\r\nb: 2" } },
  ])
    await assert.rejects(use("set_session", { name: "x", ...args }), No);
});

test("nothing leaves the scope, neither by redirect nor by a header", async (t) => {
  const { use, log } = await bench(t, { scope: ["127.0.0.1"] });
  const other = await serve(t, () => "you should not be here");
  const places = {
    "/away": other.url.replace("127.0.0.1", "localhost"),
    "/loop": "/loop",
    "/odd": "javascript:alert(1)",
    "/port": `${other.url}/x`,
  };
  const { url, hits } = await serve(t, ({ path, req }) =>
    places[path] ? { status: 307, headers: { location: places[path] }, body: "" } : { json: req.headers },
  );
  assert.match(
    await use("http_request", { url: `${url}/away`, follow: true }),
    /-> 307[^]*Not followed: localhost is not in scope\./,
  );
  assert.match(
    await use("http_request", { url: `${url}/odd`, follow: true }),
    /Not followed: "javascript:alert\(1\)" is not an address/,
  );
  assert.equal(
    numbersIn(await use("http_request", { url: `${url}/loop`, follow: true })).length,
    6,
    "five redirects are enough",
  );
  assert.deepEqual(other.hits, []);
  await assert.rejects(use("http_request", { url: "http://example.com/" }), /example\.com is not in scope/);
  await assert.rejects(use("http_request", { url: "file:///etc/passwd" }), /not a complete address/);
  await assert.rejects(use("http_request", { url: `http://user:pass@127.0.0.1/` }), /Leave the login out/);
  await assert.rejects(use("http_request", { url, method: "CONNECT" }), /not a method/);
  await assert.rejects(use("http_request", { url, method: "GET / HTTP/1.1\r\nX: y" }), /not a method/);
  // One server can hold many sites, so the Host header is part of the address.
  for (const Host of ["example.com", "127.0.0.1?.example.com", "127.0.0.1#evil.org", " ", "a b"])
    await assert.rejects(use("http_request", { url, headers: { Host } }), /Host header names/, Host);
  assert.match(
    await use("http_request", { url, headers: { host: "check.example" } }),
    /"host":"check\.example"/,
  );
  // A login is for the site it was given to.
  await use("set_session", { name: "a", cookies: "hand=1", headers: { "x-token": "t" } });
  await use("http_request", {
    url: `${url}/port`,
    session: "a",
    headers: { authorization: "x", accept: "text/plain" },
    follow: true,
  });
  assert.deepEqual(Object.keys(log().at(-1).request.headers), ["accept"]);
  assert.ok(hits.length < 20);
  assert.throws(() => readHeaders({ "x\r\ny": "1" }), No);
});

test("nothing hides behind a request that only looks", async (t) => {
  const { use, asModel, app } = await bench(t, { passive: true });
  const { url, hits } = await serve(t, () => "ok");
  const hidden = "DELETE /notes/1 HTTP/1.1\r\nHost: x\r\n\r\n";
  for (const args of [
    { headers: { "Content-Length": "0" }, body: hidden },
    { headers: { "transfer-encoding": "chunked" }, body: `0\r\n\r\n${hidden}` },
  ])
    await assert.rejects(use("http_request", { url, method: "GET", ...args }), /cannot be set/);
  await assert.rejects(use("http_request", { url, method: "GET", body: hidden }), /look-only: no body/);
  await assert.rejects(
    use("http_request", { url, headers: { "X-HTTP-Method-Override": "DELETE" } }),
    /asks for another method/,
  );
  for (const [id, args] of [
    ["check_headers", { url: `${url}/api/reset` }],
    ["read_api_docs", { url: `${url}/logout` }],
    ["crawl_site", { url: `${url}/item/delete` }],
  ])
    await assert.rejects(use(id, args), /looks like it changes something/);
  assert.deepEqual(hits, []);

  const asked = [];
  app.tasks.mayRun = async (_task, command) => (asked.push(command), { decision: "deny", reason: "No." });
  for (const args of [
    { url: `${url}/graphql?query=mutation{add(name:"x"){id}}` },
    { url, headers: { "x-method-override": "put" } },
    { url, method: "GET", body: "x" },
  ])
    await assert.rejects(asModel("http_request", args), /did not do that/);
  assert.equal(asked.length, 3);
  assert.deepEqual(hits, []);
});

test("hostile servers cannot hang a tool or fill the memory", async (t) => {
  const { use, app, cwd, engagementId, log } = await bench(t);
  const { url } = await serve(t, ({ path, req, res }) => {
    if (path === "/endless") {
      const more = () => req.socket.destroyed || res.write("x".repeat(65_536), more);
      return void more();
    }
    if (path === "/bomb")
      return { headers: { "content-encoding": "gzip" }, body: gzipSync(Buffer.alloc(300_000_000)) };
    if (path === "/huge")
      return {
        headers: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`x-${i}`, "y".repeat(1000)])),
        body: "",
      };
    if (path === "/slow") return void res.write("started");
    if (path === "/silent") return undefined;
    if (path === "/cut")
      return void (
        res.writeHead(200, { "content-length": 1000 }),
        res.write("half"),
        setTimeout(() => res.destroy(), 20)
      );
    if (path === "/broken") return void (res.socket.write("HTTP/1.1 abc\r\n\r\n"), res.socket.end());
    return "ok";
  });
  const read = (path) => use("http_request", { url: url + path });
  assert.match(await read("/endless"), /more characters[^]*Not the whole answer: it was too long/);
  assert.match(await read("/bomb"), /-> 200 OK, \d+ ms, 2,000,000 bytes[^]*Not the whole answer/);
  assert.ok(log().every(({ response }) => response.body.length <= 200_000));
  await assert.rejects(read("/huge"), /headers of its answer are larger than 16 KB/);
  await assert.rejects(read("/broken"), /not proper HTTP|closed before/);
  assert.match(await read("/cut"), /half\n\(Not the whole answer: .* broke off after 4 bytes/);
  await assert.rejects(use("http_request", { url: "http://127.0.0.1:1/" }), /nothing listens there/);
  assert.equal(log().at(-1).status, 0, "a request without an answer is in the log, too");
  for (const path of ["/slow", "/silent"]) {
    const started = Date.now();
    await assert.rejects(
      app.tools.tryOut(
        "http_request",
        { url: url + path },
        { cwd, engagementId, signal: AbortSignal.timeout(200) },
      ),
      /timeout/i,
    );
    assert.ok(Date.now() - started < 1500);
  }
});

test("encrypted connections work, also with a certificate that nobody trusts", async (t) => {
  const { use, log } = await bench(t);
  const cookie = { "set-cookie": "sid=0123456789abcdef; Path=/; HttpOnly; SameSite=Lax" };
  const strict = { "strict-transport-security": "max-age=3600" };
  const { url } = await serve(
    t,
    ({ path, body }) => ({
      headers: { ...cookie, ...(path === "/strict" && strict) },
      body: `<title>Safe</title>${body}`,
    }),
    { tls: TLS },
  );
  assert.match(
    await use("http_request", { url }),
    /-> 200 OK[^]*The certificate is not trusted: DEPTH_ZERO_SELF_SIGNED_CERT/,
  );
  const headers = await use("check_headers", { url });
  assert.match(headers, /low: No Strict-Transport-Security/);
  assert.match(headers, /low: Cookie "sid" without Secure \(it also goes over http:\/\/\)/);
  assert.match(
    await use("check_headers", { url: `${url}/strict` }),
    /low: Strict-Transport-Security for 0 days[^]*info: Strict-Transport-Security without includeSubDomains/,
  );
  assert.match(await use("race_requests", { url, body: "x=1", count: 3 }), /3 x 200 <title>Safe<\/title>x=1/);
  await assert.rejects(
    use("http_request", { url: url.replace("https", "http") }),
    /closed before|not proper HTTP/,
  );
  const plain = await serve(t, () => "x");
  await assert.rejects(
    use("http_request", { url: plain.url.replace("http", "https") }),
    /perhaps it speaks http:\/\//,
  );
  const socket = await serveSocket(t, (one) => one.write(frame(1, "over TLS")), { tls: TLS });
  assert.match(
    await use("websocket_chat", { url: socket.url, wait_ms: 100 }),
    /^WebSocket wss:[^]*< over TLS$/,
  );
  assert.equal(log().at(-1).url, `${socket.url}/`);
});

// --------------------------------------------------- pages and scripts

test("a page is read like a browser does it", () => {
  const page = readPage(
    `<!doctype html><title>Hi &amp; bye</title><base href="/app/"><meta name=generator content="WordPress 6.1"><script src=/a.js></script><script>fetch('/api/x', {method:'PUT'})</script>
    <a href="b?x=1&amp;y=2#z">b</a><a href='javascript:alert(1)'>n</a><a href=//evil.example/z>e</a><a href="http://u:p@h.example/">p</a><img src="/thumb?f=1.png"><img src="/plain.png">
    <form action=go method=POST><input name=a><input type=password name=b><select name=c></select></form><form><input name=q></form>
    <!-- TODO: remove /backup.sql --><!-- a nice day --><!--[if IE]>x /y<![endif]--><div hx-delete="/x/1"><link rel=stylesheet href=/s.css><link rel=next href=/p2>`,
    "http://h.example/x/y",
  );
  assert.deepEqual([page.title, page.generator], ["Hi & bye", "WordPress 6.1"]);
  assert.deepEqual(
    [...page.links.keys()],
    [
      "http://h.example/app/b?x=1&y=2",
      "http://evil.example/z",
      "http://h.example/thumb?f=1.png",
      "http://h.example/p2",
    ],
  );
  assert.deepEqual(
    [[...page.scripts], page.comments, page.calls],
    [["http://h.example/a.js"], ["TODO: remove /backup.sql"], [{ method: "DELETE", path: "/x/1" }]],
  );
  const forms = page.forms.map(
    ({ method, action, fields }) =>
      `${method} ${action} ${fields.map(({ name, type }) => `${name}:${type}`)}`,
  );
  assert.deepEqual(forms, [
    "POST http://h.example/app/go a:text,b:password,c:select",
    "GET http://h.example/app/ q:text",
  ]);
  assert.equal(mailsIn("a.b+c@mail.example.org, x@y, @here.com, me@site.io! Me@Site.io").size, 2);

  const { calls, sockets, map } =
    readScript(`fetch("/api/me"); fetch("/g", { method: "POST" }); axios.post(\`/n/\${note.id}/x\`); x.open("DELETE", "/gone"); $.ajax({url: "/a", type: "PATCH"});
    m.get("key"); i = "/i/a.png"; "/api/v1/e?f=1"; "</div>"; new WebSocket("wss://h/live")\n//# sourceMappingURL=a.js.map`);
  assert.deepEqual(
    calls.map(({ method, path }) => `${method} ${path}`),
    ["GET /api/me", "POST /g", "POST /n/{id}/x", "DELETE /gone", "PATCH /a", " /api/v1/e?f=1"],
  );
  assert.deepEqual([sockets, map], [["wss://h/live"], "a.js.map"]);
});

test("the place of a value in a page is found, and no page can make that slow", () => {
  const places = [
    ["<p>MARK</p>", "text"],
    ["a < b MARK", "text"],
    ["<title>MARK</title>", "title"],
    ["<!-- MARK -->", "comment"],
    ["<img x MARK>", "tag"],
    ['<input value="MARK">', 'attribute input.value "'],
    ["<input value='a MARK'>", "attribute input.value '"],
    ["<input value=MARK>", "attribute input.value"],
    ['<a href="MARK">', 'attribute a.href " address'],
    ['<a href="/x?MARK">', 'attribute a.href "'],
    ["<b onclick=\"go('MARK')\">", "attribute b.onclick \" js'"],
    ["<script>a = MARK</script>", "script"],
    ["<script>a = 'MARK'</script>", "script '"],
    ['<script>s.replace(/"/g, \'\'); a = "MARK"</script>', 'script "'],
    ["<script>// MARK\n</script>", "script comment"],
  ];
  for (const [html, expected] of places) {
    const { where, tag, attribute, quote, isAddress, inner } = placeOf(html, html.indexOf("MARK"));
    assert.equal(
      [
        where,
        attribute && `${tag}.${attribute}`,
        quote,
        isAddress && "address",
        inner !== undefined && `js${inner}`,
      ]
        .filter(Boolean)
        .join(" "),
      expected,
      html,
    );
  }

  const started = performance.now();
  const pieces = [
    "<a ",
    '<a href="',
    "<a '\"",
    "<!--",
    "<script>",
    "<script></script>",
    "<",
    "<a =",
    "<title>",
    "a.",
    "a@",
    "&#",
    '"/',
    '"/{a',
    'fetch("',
    "url:",
    '.open("GET", ',
    "=/[",
    "=/a",
    "\\'",
  ];
  for (const piece of pieces) {
    const text = piece.repeat(Math.ceil(200_000 / piece.length));
    (readPage(text, "http://h/"),
      readScript(text),
      mailsIn(text),
      placeOf(text, text.length - 1),
      placeOf(`<script>${text}`, text.length));
  }
  assert.ok(performance.now() - started < 6000);
});

test("a walk maps the site, sends no form and presses no button", async (t) => {
  const { use, url: practice } = await bench(t, { scope: ["127.0.0.1"] });
  const map = await use("crawl_site", { url: practice });
  const lines = [
    '200 / "Practice notes"',
    '403 /admin "Forbidden"',
    "GET /api/me",
    "POST /graphql",
    "/api/notes/",
    "GET /search: q",
    "POST /login: name, password (password)",
    "/file: name",
    "/: TODO: remove /backup.sql before launch",
    "/openapi.json describes an API. Read it with read_api_docs.",
    "Technology: PracticeServer/1.2.0, PHP/7.4.3",
  ];
  for (const line of lines) assert.ok(map.split("\n").includes(line), line);

  const links = Array.from({ length: 30 }, (_, i) => `<a href="/item/${i}">${i}</a>`).join("");
  const { url, hits } = await serve(t, ({ path }) => {
    if (path === "/robots.txt")
      return {
        headers: { "content-type": "text/plain" },
        body: "User-agent: *\nDisallow: /hidden\nDisallow: /*.bak$\nSitemap: http://example.com/s.xml",
      };
    if (path === "/app.js")
      return {
        headers: { "content-type": "text/javascript" },
        body: 'axios.delete("/api/item/1"); fetch("/api/list");\n//# sourceMappingURL=app.js.map',
      };
    if (path === "/app.js.map") return { json: { version: 3, sources: ["a.ts", "b.ts"], mappings: "" } };
    if (path === "/sitemap.xml") return { status: 404, body: "" };
    return `<title>${path}</title><script src="/app.js"></script><script src="https://cdn.example.com/x.js"></script>${links}<a href="https://example.com/">x</a><a href="//localhost:1/">x</a>
      <a href="/logout">x</a><a href="/item?do=delete">x</a><a href="/act/7">Delete</a><a href="/act/8" onclick="return confirm('Sure?')">x</a><a href="/act/9" title="Sign out"><i></i></a>
      <a href="/act/how-to-delete">How to delete a file that you no longer need</a>
      <form action="/send" method="post"><input name="text"></form><form action="/ping"><button>Go</button></form>me@site.io`;
  });
  const walk = await use("crawl_site", { url, max_pages: 10 });
  assert.ok(
    hits.every((hit) => hit.startsWith("GET ")) &&
      !hits.some((hit) => /logout|do=delete|send|ping|act\/\d/.test(hit)),
    hits.join(" "),
  );
  assert.equal(hits.filter((hit) => /\/item\/\d/.test(hit)).length, 3, "three of a kind are enough");
  assert.ok(hits.includes("GET /hidden") && hits.includes("GET /api/list"));
  const parts = [
    "DELETE /api/item/1",
    "/logout",
    "/item?do=delete",
    "/act/7",
    "/act/8",
    "/act/9",
    "27 more like /item/{id}",
    "/app.js.map (#",
    "cdn.example.com (",
    "localhost:1 (",
    "/*.bak$",
    "GET /ping: no named fields",
  ];
  for (const part of parts) assert.ok(walk.includes(part), part);
  assert.match(walk, /Mail addresses: 1$/);
  await assert.rejects(use("crawl_site", { url: `${url}/logout` }), /looks like it changes something/);
  await assert.rejects(use("crawl_site", { url: "http://127.0.0.1:1/" }), /nothing listens there/);
});

test("a walk goes to other hosts in scope without the login of the first", async (t) => {
  const { use } = await bench(t);
  const tokens = [];
  const keep = ({ req, path }) => void (path === "/page" && tokens.push(req.headers["x-token"] ?? "none"));
  const other = await serve(t, (one) => (keep(one), "<p>other"));
  const { url } = await serve(
    t,
    (one) => (
      keep(one),
      `<a href="/page">x</a><a href="${other.url.replace("127.0.0.1", "localhost")}/page">x</a>`
    ),
  );
  await use("set_session", { name: "alice", headers: { "x-token": "secret" } });
  await use("crawl_site", { url, session: "alice" });
  assert.deepEqual(tokens.sort(), ["none", "secret"]);
});

// ------------------------------------------------------------- headers

test("a policy for scripts is judged by what it still lets through", () => {
  const gaps = (policy) =>
    weakSpots(policy)
      .map(({ how, what }) => `${how} ${what}`)
      .join("; ");
  assert.equal(
    gaps(
      "default-src 'none'; script-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    ),
    "",
  );
  assert.equal(
    gaps(
      "script-src 'nonce-abc' 'strict-dynamic' https: 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'",
    ),
    "",
    "with a nonce, browsers ignore the old parts",
  );
  assert.match(gaps("default-src 'self' 'unsafe-inline'"), /^medium CSP: script-src allows 'unsafe-inline'/);
  assert.match(
    gaps("script-src https: data:"),
    /medium CSP: scripts may come from https: data:.*low CSP: no object-src/,
  );
  assert.match(
    gaps("script-src 'self' https://cdn.jsdelivr.net *.googleapis.com 'unsafe-eval'"),
    /low CSP: scripts may come from https:\/\/cdn\.jsdelivr\.net \*\.googleapis\.com; low CSP: script-src allows 'unsafe-eval'/,
  );
  assert.match(
    gaps("img-src *; scrip-src 'self'"),
    /low CSP: "scrip-src" is no directive; medium CSP: no script-src and no default-src/,
  );
  assert.match(
    gaps("script-src 'nonce-abc'; object-src 'none'; form-action 'self'"),
    /^low CSP: no base-uri$/,
  );
  assert.doesNotMatch(
    gaps("script-src 'unsafe-inline'; form-action 'self', script-src 'self'"),
    /unsafe-inline/,
    "a second policy closes the gap",
  );
});

test("headers: what is missing, what is told, and who may read along", async (t) => {
  const { use, url: practice, app, asModel } = await bench(t);
  await asModel("http_request", {
    url: `${practice}/api/login`,
    body: '{"name":"alice","password":"alice123"}',
    session: "alice",
  });
  const mine = await use("check_headers", { url: `${practice}/api/me`, session: "alice" });
  assert.match(
    mine,
    /^#\d+ GET \S+\/api\/me -> 200[^]*\n- high: CORS allows a site that nobody knows \(#\d+, status 200, Access-Control-Allow-Credentials: true\)/,
  );
  assert.match(mine, /- low: No Cache-Control on an answer for a signed-in user/);
  const home = await use("check_headers", { url: practice });
  for (const point of [
    "low: No Content-Security-Policy",
    "low: No X-Frame-Options and no frame-ancestors",
    "low: x-powered-by: PHP/7.4.3",
    "low: OPTIONS offers TRACE",
    'info: Cookie "visitor" without HttpOnly',
  ])
    assert.ok(home.includes(point), point);

  const { url } = await serve(t, ({ path, req }) => {
    if (path === "/start") return { status: 302, headers: { location: "/weak" }, body: "" };
    const { origin = "" } = req.headers;
    const headers = {
      "set-cookie": [
        "sessionid=0123456789abcdef; Path=/",
        "__Host-x=1; Path=/a; Secure; HttpOnly; SameSite=None",
        "gone=; Max-Age=0",
      ],
      "x-frame-options": "ALLOW-FROM https://a.example",
      "cache-control": "public, max-age=60",
      "content-security-policy":
        "default-src 'self'; script-src 'nonce-fixed'; base-uri 'none'; form-action 'self'",
      ...(/^(?:null|http:\/\/127\.0\.0\.1\..*)$/.test(origin) && {
        "access-control-allow-origin": origin,
        "access-control-allow-credentials": "true",
        vary: "Origin",
      }),
    };
    return { headers, body: "<p>x" };
  });
  const weak = await use("check_headers", { url: `${url}/start` });
  assert.match(weak, /^#\d+ GET \S+\/start -> 302[^]*\/weak -> 200/);
  const points = [
    'high: CORS allows the origin "null"',
    "high: CORS allows http://127.0.0.1.manyrein-check.example, which only starts like the real one",
    'medium: Cookie "sessionid" without HttpOnly',
    "medium: Cache-Control: public, max-age=60, although the answer sets a cookie",
    "medium: CSP: the nonce is the same in several answers",
    'low: Cookie "__Host-x" breaks the rules',
    "low: X-Frame-Options: ALLOW-FROM",
  ];
  for (const point of points) assert.ok(weak.includes(point), point);
  assert.doesNotMatch(weak, /"gone"|0123456789abcdef/);
  assert.equal(app.tools.status().check_headers.ok, true);
});

// ---------------------------------------------------------- find paths

test("well-known paths are found, and pages for everything do not fool it", async (t) => {
  const { use, url: practice, log } = await bench(t);
  const some = (list, wanted) => [...wanted, ...PATHS[list].filter((_, i) => i % 5 === 0)]; // only every fifth path, because the tool's own sample covers a whole list
  const found = await use("find_paths", {
    url: practice,
    words: some("files", [".env", ".git/HEAD", "backup.sql"]),
  });
  assert.match(
    found,
    /- high: 200 \/\.env \(#\d+, 48 bytes\)[^\n]*passwords and keys[^]*- high: 200 \/\.git\/HEAD[^]*- high: 200 \/backup\.sql/,
  );
  assert.ok(!found.includes("Practice0Password1"), "it says where secrets are, not what they are");

  // Every path exists, with a slightly different page each time. Dot files are always refused,
  // and one path is real.
  const page = (title, text) =>
    `<title>${title}</title><nav>Home Products Prices Contact About Support</nav><p>${text}</p><i>${randomBytes(16).toString("hex")}</i>`;
  const soft = await serve(t, ({ path }) => {
    if (path.split("/").some((part) => part.startsWith(".")))
      return { status: 403, body: "<title>403 Forbidden</title>" };
    if (path === "/backup.sql")
      return { headers: { "content-type": "text/plain" }, body: "CREATE TABLE users (id int);" };
    if (path === "/files/") return `<title>Index of /files</title>${"x".repeat(200_000)}`;
    if (path === "/admin") return page("Administration", "Name and code, please");
    return page("Sorry", `We could not find ${escape(path)}. Try the search.`);
  });
  const result = await use("find_paths", {
    url: `${soft.url}/index.html`,
    words: some("common", ["files/", "logout", "backup.sql", "admin", ".env", "search"]),
  });
  assert.match(
    result,
    /: 3 of \d+ paths are there[^]*- high: 200 \/backup\.sql[^]*- medium: 200 \/files\/ \(#\d+, over 100,000 bytes\)[^\n]*lists the files[^]*Also there\n- 200 \/admin \([^)]*\) "Administration"\n\n/,
  );
  assert.ok(soft.hits.length <= 400 && !soft.hits.some((hit) => hit.includes("logout")));

  // There is nothing to report for an app that answers every path with its start page, or one
  // that redirects every path.
  const words = ["login", ...PATHS.admin.slice(0, 39)];
  const single = await serve(t, () => "<title>App</title><div id=root></div>");
  assert.match(await use("find_paths", { url: single.url, words }), /: 0 of 40 paths are there/);
  const gate = await serve(t, ({ path }) =>
    path === "/login"
      ? "Sign in"
      : { status: 302, headers: { location: `/login?next=${encodeURIComponent(path)}` }, body: "" },
  );
  assert.match(await use("find_paths", { url: gate.url, words }), /: 1 of 40 paths are there[^]*200 \/login/);

  const before = log().length;
  const own = await use("find_paths", {
    url: practice,
    words: ["login", "/admin", "//example.com/x", "http://example.com/", "nope"],
    extensions: ["php", "../x"],
  });
  assert.match(own, /2 of 9 paths are there[^]*words of its own/);
  const summary = log().at(-1);
  assert.ok(
    log().length - before === 3 &&
      summary.url.endsWith("/FUZZ") &&
      summary.response.body.includes("nope.php"),
    "what was not there is one line in the log",
  );
  for (const args of [{ list: "x" }, { words: ["delete"] }])
    await assert.rejects(use("find_paths", { url: practice, ...args }), No);
  // Every response is new and so is every folder, but it still stops at 400 requests.
  const wild = await serve(t, () => randomBytes(300).toString("base64"));
  await use("find_paths", { url: wild.url, words: Array.from({ length: 900 }, (_, i) => `folder${i}/x`) });
  assert.equal(wild.hits.length, 400);
});

test("a target that breaks down is left alone", async (t) => {
  const { use } = await bench(t);
  let left = 20;
  const { url, server, hits } = await serve(t, () =>
    left-- > 0 ? { status: 404, body: "no" } : void server.closeAllConnections(),
  );
  assert.match(
    await use("find_paths", { url }),
    /The target stopped answering \([^)]*\) after \d+ of them, so this is not all/,
  );
  assert.ok(hits.length < 45, String(hits.length));
  const busy = await serve(t, () => ({ status: 429, body: "slow down" }));
  assert.match(
    await use("fuzz_request", { url: `${busy.url}/FUZZ`, range: "1-300" }),
    /asks for a pause \(status 429\) after \d+ of 300/,
  );
  assert.ok(busy.hits.length < 20);
});

// ---------------------------------------------------------------- fuzz

test("many values: odd answers stand out, and the log stays small", async (t) => {
  const { use, url: practice, log } = await bench(t);
  const { url, hits } = await serve(t, ({ path, q, body, req }) => {
    if (path === "/item")
      return +q("id") === 77
        ? "a hidden item with much more to say than any of the others here"
        : `item ${q("id")}`;
    if (path === "/json") return { json: { got: JSON.parse(body) } };
    return {
      json: {
        path: req.url,
        method: req.method,
        type: req.headers["content-type"] ?? "",
        x: req.headers["x-a"] ?? "",
        body,
      },
    };
  });
  const text = await use("fuzz_request", { url: `${url}/item?id=FUZZ`, range: "1-100" });
  assert.match(
    text,
    /^100 requests with the numbers 1 to 100[^\n]*2 kinds of answers[^]*1\. 99 x 200[^]*2\. 1 x 200[^\n]*"77"\n {3}"77" is #\d+: a hidden item/,
  );
  assert.equal(log().length, 3, "one example of each kind and the summary");
  assert.match(await use("http_history", { n: 3 }), /100 requests with the numbers/);
  assert.deepEqual(
    [valuesOf({ range: "1-1000" }).values.length, valuesOf({ range: "1-1000" }).left],
    [300, 700],
  );
  await use("fuzz_request", { url: `${url}/json`, body: '{"a":"FUZZ","n":FUZZ}', payloads: ["7", "8"] });
  assert.deepEqual(
    log()
      .slice(3)
      .map(({ request }) => request.body),
    ['{"a":"7","n":7}', '{"a":"FUZZ","n":FUZZ}'],
    "an example, and what was asked for",
  );
  // Each position needs its own escaping.
  const echo = async (args) => (
    await use("fuzz_request", { payloads: ['a"b\\&=é/..'], ...args }),
    JSON.parse(log().at(-2).response.body)
  );
  assert.equal(JSON.parse((await echo({ url: `${url}/e`, body: '{"a":"xFUZZ"}' })).body).a, 'xa"b\\&=é/..');
  assert.equal(
    new URLSearchParams((await echo({ url: `${url}/e`, body: "a=FUZZ&b=1" })).body).get("a"),
    'a"b\\&=é/..',
  );
  assert.equal(
    new URL((await echo({ url: `${url}/e?a=FUZZ&b=1` })).path, "http://h").searchParams.get("a"),
    'a"b\\&=é/..',
  );
  assert.match(
    (await echo({ url: `${url}/d/FUZZ`, payloads: ["../etc/passwd"] })).path,
    /^\/d\/\.\.%2fetc%2fpasswd$/,
    "a path is not tidied up before it is sent",
  );
  assert.equal((await echo({ url: `${url}/e`, headers: { "x-a": "1-FUZZ" }, payloads: ["b c"] })).x, "1-b c");
  hits.length = 0;
  assert.match(
    await use("fuzz_request", { url: `${url}/m`, method: "FUZZ", payloads: ["CONNECT", "GET"] }),
    /1 x no answer \("CONNECT" is not a method this tool can send\.\)/,
  );
  assert.match(
    await use("fuzz_request", { url: `${url}/m`, set: "methods" }),
    /^7 requests with the set "methods" \(GET, HEAD, OPTIONS, POST, TRACE, PROPFIND, MADEUP\)/,
  );
  assert.ok(!hits.some((hit) => /^(?:DELETE|PUT|PATCH)/.test(hit)));
  await assert.rejects(
    use("fuzz_request", { url: `${url}/FUZZ`, set: "methods" }),
    /the method is what changes/,
  );
  assert.match(
    await use("fuzz_request", { url: `${url}/t`, body: "x", set: "content types" }),
    /the set "content types"/,
  );
  for (const set of Object.keys(VALUES)) assert.ok(valuesOf({ set }).values.length >= 7, set);

  await assert.rejects(use("fuzz_request", { url: practice }), /Write FUZZ/);
  await assert.rejects(use("fuzz_request", { url: `${practice}/FUZZ` }), /one of these sets/);
  await assert.rejects(use("fuzz_request", { url: `${practice}/FUZZ`, range: "9-1" }), /"1-200"/);
  await assert.rejects(
    use("fuzz_request", { url: `${practice}/FUZZ`, body: "FUZZ".repeat(50) }),
    /more than 20 places/,
  );
});

test("it does not guess passwords", async (t) => {
  const { use, url, log } = await bench(t);
  const login = `${url}/api/login`;
  const guess = (args) =>
    assert.rejects(
      use("fuzz_request", { url: login, payloads: ["a", "b"], ...args }),
      /does not guess|one password on many accounts/,
      JSON.stringify(args),
    );
  await guess({ body: '{"name":"alice","password":"FUZZ"}' });
  await guess({ body: '{"name":"alice","newPassword": FUZZ}' });
  await guess({ body: "user=alice&pwd=FUZZ" });
  await guess({ url: `${login}?user=a&pass=FUZZ` });
  await guess({ url: `${login}?user[password]=FUZZ` });
  await guess({ body: "<login><password>FUZZ</password></login>" });
  await guess({ body: '{"query":"mutation { login(name: \\"a\\", password: \\"FUZZ\\") }"}' });
  await guess({ body: 'x\r\ncontent-disposition: form-data; name="otp"\r\n\r\nFUZZ\r\nx' });
  await guess({ headers: { authorization: "Basic FUZZ" } });
  await guess({ body: '{"name":"FUZZ","password":"Winter2026"}' });
  await guess({ body: '{"name":"alice","x":"FUZZ"}', payloads: ["123456", "password", "qwerty", "letmein"] });
  assert.ok(
    looksLikePasswords(["Summer2024!", "Winter2025"]) && !looksLikePasswords(["alice", "bob", "carol"]),
  );
  assert.equal(log().length, 0);
  // Testing which names exist is allowed, as long as the password cannot be right.
  const names = await use("fuzz_request", {
    url: login,
    body: '{"name":"FUZZ","password":"q8Zk2LmP0xTr5VnB7wYs"}',
    payloads: ["alice", "bob", "nobody", "x"],
  });
  assert.match(
    names,
    /2 kinds of answers[^]*Unknown user[^]*Wrong password|2 kinds of answers[^]*Wrong password[^]*Unknown user/,
  );
});

// ------------------------------------------------------------- one input

const probed = (use, url, param, more) => use("probe_input", { url, param, ...more });

test("the mistakes of the practice target are found by probing its inputs", async (t) => {
  const { use, url, log } = await bench(t);
  const search = await probed(use, `${url}/search?q=Shop`, "q");
  assert.match(
    search,
    /1\. high: SQL injection \(SQLite\)\.\n {3}Seen: With ' added, #\d+ shows an error of SQLite: ".*unrecognized token[^]*stands between single quotes, in a LIKE/,
  );
  assert.match(
    search,
    /2\. medium: Reflected XSS: the value comes back in the text of the page, with < > unchanged\.[^]*To confirm: Send "<img src=x onerror=alert\(1\)>"/,
  );
  for (const n of numbersIn(search))
    assert.ok(
      log().some((entry) => entry.n === n),
      `#${n} is in the log`,
    );
  const quote = search.match(/shows an error of SQLite: "(.+?)"\. The ordinary/)[1];
  const shown = log().find(({ n }) => n === +search.match(/With ' added, #(\d+)/)[1]);
  assert.ok(shown.response.body.replace(/\s+/g, " ").includes(quote), "the quote is really in that answer");
  const hello = await probed(use, `${url}/hello?name=you`, "name");
  assert.match(
    hello,
    /1\. high: Template injection[^]*\{\{\d+\*\d+\}\} comes back as \d+[^]*2\. medium: Reflected XSS/,
  );
  const file = await probed(use, `${url}/file?name=help.txt`, "name");
  assert.match(
    file,
    /1 lead:\n1\. high: Files of the server can be read \(\/etc\/passwd\)[^]*root:x:0:0:root:[^]*comes back in text\/plain, which a browser does not run/,
  );
  const go = await probed(use, `${url}/go?to=/`, "to");
  assert.match(
    go,
    /1 lead:\n1\. medium: Open redirect[^]*"https:\/\/example\.com\/" gives Location: https:\/\/example\.com\/ \(#\d+, status 302\)/,
  );
  assert.match(
    go,
    /It trips over "\/ X-Manyrein-Check[^]*\(no answer\)/,
    "the practice target drops a request whose line break would go into a header",
  );
  assert.ok([search, hello, file, go].every((text) => text.length < 6000));
});

/** An app without vulnerabilities. The same tools must find nothing here. */
const cleanApp = (t) => {
  const HEADERS = {
    "content-security-policy":
      "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "permissions-policy": "camera=()",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-origin",
    "cache-control": "no-store",
  };
  const items = ["Shoes", "Shop window", "Shirt", "Socks"];
  const notes = { 1: ["alice", "Milk"], 2: ["bob", "Bread"] };
  let vouchers = 1;
  return serve(t, async ({ path, q, body, req }) => {
    const me = req.headers.cookie?.match(/who=(\w+)/)?.[1];
    const page = (title, text) => ({
      headers: HEADERS,
      body: `<!doctype html><title>${title}</title><p>${text}</p><time>${new Date().toISOString()}</time>`,
    });
    const json = (value, status = 200) => ({ status, headers: HEADERS, json: value });
    const data = () => {
      try {
        return JSON.parse(body);
      } catch {
        return {};
      }
    };
    const [value, script] = [escape(q("v")), JSON.stringify(q("v")).replaceAll("<", "\\u003c")];
    const sum = /^[\d*+ {}$#<%=>]+$/.test(q("sum"))
      ? q("sum")
          .replace(/[^\d*]/g, "")
          .split("*")
          .reduce((a, b) => a * b, 1)
      : "?";
    switch (path) {
      case "/":
        return page("Shop", `<a href="/search?q=Shop">Search</a>`);
      case "/search":
        return page(
          "Search",
          `Results for ${escape(q("q"))}: ${items.filter((item) => item.toLowerCase().includes(q("q").toLowerCase())).join(", ") || "nothing"}`,
        );
      case "/quoted":
        return page(
          "Quoted",
          `<input value="${value}"><input value='${value}'><a title="${value}">x</a><script>const v = ${script};</script><!-- ${value} --><textarea>${value}</textarea>`,
        );
      case "/calc":
        return page("Calculator", `${escape(q("sum"))} = ${sum}`);
      case "/file":
        return q("name") === "help.txt" ? page("Help", "Ask us") : json({ error: "no such file" }, 404);
      case "/go":
        return /^\/(?![/\\])[\w/?=&.-]*$/.test(q("to"))
          ? { status: 302, headers: { ...HEADERS, location: q("to") }, body: "" }
          : json({ error: "bad address" }, 400);
      case "/number":
        return /^\d+$/.test(q("id"))
          ? page("Item", items[+q("id")] ?? "none")
          : { ...page("Oops", "Something went wrong"), status: 500 };
      case "/api/find":
        return typeof data().name === "string"
          ? json({ found: items.includes(data().name) })
          : json({ error: "name must be a text" }, 400);
      case "/api/login":
        return data().name in { alice: 1, bob: 1 }
          ? {
              headers: { ...HEADERS, "set-cookie": `who=${data().name}; Path=/; HttpOnly; SameSite=Lax` },
              json: { ok: true },
            }
          : json({ error: "no" }, 401);
      case "/api/redeem":
        return vouchers > 0
          ? (vouchers--, await sleep(20), json({ ok: true }))
          : json({ error: "used" }, 409);
      case "/api/like":
        return json({ ok: true, at: Date.now() });
      default: {
        const note = notes[path.match(/^\/api\/notes\/(\d+)$/)?.[1]];
        if (!note) return { ...page("Not found", "Nothing here"), status: 404 };
        return !me
          ? json({ error: "sign in" }, 401)
          : note[0] === me
            ? json({ text: note[1] })
            : json({ error: "not yours" }, 403);
      }
    }
  });
};

test("on a clean app there are no leads", async (t) => {
  const { use } = await bench(t);
  const { url } = await cleanApp(t);
  const inputs = {
    "/search?q=Shop": "q",
    "/search?q=": "q",
    "/search?q=x&unused=1": "unused",
    "/quoted?v=x": "v",
    "/calc?sum=1": "sum",
    "/file?name=help.txt": "name",
    "/go?to=/": "to",
    "/number?id=1": "id",
  };
  await Promise.all(
    Object.entries(inputs).map(async ([path, param]) =>
      assert.match(await probed(use, url + path, param), /\nNo leads\.\n/, path),
    ),
  );
  const [found] = numbersIn(
    await use("http_request", { url: `${url}/api/find`, body: '{"name":"Shoes","deep":{"x":1}}' }),
  );
  await Promise.all(
    ["name", "deep.x", "missing"].map(async (param) =>
      assert.match(await use("probe_input", { from: found, param }), /\nNo leads\./, param),
    ),
  );
  assert.match(await use("check_headers", { url }), /\nNo leads\.\n/);
  assert.doesNotMatch(
    await use("find_paths", { url, words: PATHS.files.slice(0, 60) }),
    /Should not be open/,
  );

  for (const name of ["alice", "bob"])
    await use("http_request", { url: `${url}/api/login`, body: { name }, session: name });
  assert.match(await use("check_headers", { url: `${url}/api/notes/1`, session: "alice" }), /\nNo leads\.\n/);
  const text = await use("http_request", { url: `${url}/api/notes/1`, session: "alice" });
  const access = await use("compare_access", { requests: [numbersIn(text)[0]], sessions: ["bob", "none"] });
  assert.match(access, /alice: 200[^]*bob: 403[^]*none: 401/);
  assert.ok(!access.includes("LEAD"));
  assert.match(
    await use("race_requests", { url: `${url}/api/redeem`, method: "POST" }),
    /10 requests[^]*9 x 409[^]*1 x 200[^]*Exactly one got through/,
  );
  assert.match(
    await use("race_requests", { url: `${url}/api/like`, method: "POST" }),
    /10 x 200[^]*That shows no race/,
  );
});

test("where a value ends up decides whether it can break out", async (t) => {
  const { use } = await bench(t);
  const entities = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const pages = {
    attribute: (v) => `<input value="${entities(v)}">`, // does not escape quotes
    single: (v) => `<input value='${entities(v).replaceAll('"', "&quot;")}'>`, // only escapes double quotes
    bare: (v) => `<input value=${escape(v)}>`,
    link: (v) => `<a href="${escape(v)}">x</a>`,
    script: (v) => `<script>var v = "${v.replaceAll("<", "\\u003c")}";</script>`,
    slashes: (v) => `<script>var v = "${v.replaceAll("<", "\\u003c").replaceAll('"', '\\"')}";</script>`,
    handler: (v) => `<b onclick="go('${escape(v)}')">x</b>`,
    title: (v) => `<title>${v.toUpperCase()}</title>`,
    comment: (v) => `<!-- ${v} -->`,
    json: (v) => v,
    safelink: (v) => `<a href="${/^https?:/.test(v) ? escape(v) : ""}">${escape(v)}</a>`,
  };
  const { url } = await serve(t, ({ path, q }) => ({
    headers: { "content-type": path === "/json" ? "application/json" : "text/html" },
    body: `<!doctype html><p>hello</p>${pages[path.slice(1)](q("v"))}`,
  }));
  const expected = {
    attribute: /^in the attribute value of <input>, with " ' ` unchanged$/,
    single: /^in the attribute value of <input>, with ' ` unchanged$/,
    bare: /no quotes around it, so a space ends the value/,
    link: /in the attribute href of <a>, as a whole address, and javascript: is allowed/,
    script: /inside a script, between " quotes, with > " ' ` unchanged/,
    slashes: /inside a script, between " quotes, where quotes get a backslash but a backslash does not/,
    handler: /in the attribute onclick of <b>, where the browser turns entities back into quotes/,
    title: /inside <title>/,
    comment: /inside a comment/,
    json: /^nothing$/,
    safelink: /^nothing$/,
  };
  const check = async ([path, pattern]) =>
    assert.match(
      (await probed(use, `${url}/${path}?v=1`, "v")).match(
        /Reflected XSS: the value comes back (.+)\.\n/,
      )?.[1] ?? "nothing",
      pattern,
      path,
    );
  await Promise.all(Object.entries(expected).map(check));
});

test("a query behind the page shows by what comes back, not only by its errors", async (t) => {
  const { use } = await bench(t);
  // A minimal database: conditions joined by AND, on texts and numbers. An unmatched quote is
  // a syntax error.
  const holds = (where) =>
    where.split(" AND ").every((part) => {
      const sides = part.split("=").map((side) => side.trim().replace(/^'(.*)'$/s, "$1"));
      if ((part.match(/'/g)?.length ?? 0) % 2) throw new Error("syntax");
      return sides[0] === "id" || sides[0] === "name"
        ? sides[1] === "7" || sides[1] === "anna"
        : sides[0] === sides[1];
    });
  let [calls, turns] = [0, 0];
  const { url } = await serve(t, async ({ path, q, body }) => {
    const v = body ? JSON.parse(body).user.id : q("v");
    const token = `<i>${randomBytes(16).toString("hex")} ${++calls}</i>`; // changes with every response
    if (path === "/slow" && /SLEEP\(2\)/.test(v)) await sleep(2000);
    if (path === "/fuzzy") return ++turns % 2 ? "one page" : "another page"; // alternates, whatever the input is
    if (path === "/slow" || path === "/pair")
      return (v.match(/'/g)?.length ?? 0) % 2 ? { status: 500, body: "Oops" } : `<p>All fine</p>${token}`;
    if (path === "/always") return `<p>Tutorial: You have an error in your SQL syntax</p>`;
    try {
      return `<p>${holds(path === "/number" || body ? `id=${v}` : `name='${v}'`) ? "Anna, a customer since the first day" : "Nobody"}</p>${path === "/text" ? "" : token}`;
    } catch {
      return `<p>Nobody</p>${path === "/text" ? "" : token}`;
    }
  });
  const [deep] = numbersIn(await use("http_request", { url: `${url}/number`, body: { user: { id: "7" } } }));
  const paths = ["/number?v=7", "/text?v=anna", "/pair?v=x", "/slow?v=x", "/fuzzy?v=x", "/always?v=x"];
  const [inJson, ...answers] = await Promise.all([
    use("probe_input", { from: deep, param: "user.id" }),
    ...paths.map((path) => probed(use, url + path, "v")),
  ]);
  const [number, text, pair, slow, fuzzy, always] = answers;
  assert.match(
    number,
    /1\. high: SQL injection\.\n {3}Seen: A condition in the value decides what comes back \(it stands as a number\)\. With "7 AND (\d+)=\1"/,
  );
  assert.match(text, /high: SQL injection\.[^]*stands between single quotes\)/);
  assert.match(inJson, /"user\.id" \(JSON, now "7"\)[^]*high: SQL injection/);
  assert.match(
    pair,
    /medium: Perhaps SQL injection: only quotes that do not pair up break it[^]*with one ' added, #\d+ answers 500; with two of them, #\d+ answers 200/i,
  );
  assert.match(
    slow,
    /high: SQL injection[^]*Told to wait two seconds, the database did: #\d+ took 2\d\d\d ms/,
  );
  for (const nothing of [fuzzy, always]) assert.match(nothing, /\nNo leads\./);
});

test("objects in JSON, headers with line breaks, and other ways to example.com", async (t) => {
  const { use } = await bench(t);
  const matches = (rule, value) =>
    typeof rule === "object" && rule
      ? "$ne" in rule
        ? value !== rule.$ne
        : "$eq" in rule
          ? value === rule.$eq
          : false
      : rule === value;
  const { url, server } = await serve(t, ({ path, q, body, res }) => {
    if (path === "/mongo")
      return matches(JSON.parse(body).password, "right")
        ? { json: { token: "abc" } }
        : { status: 401, json: { error: "wrong" } };
    if (path === "/raw")
      return void res.socket.end(`HTTP/1.1 200 OK\r\nX-Lang: ${q("v")}\r\nConnection: close\r\n\r\nok`);
    const v = q("v");
    if (path === "/slash" && v.startsWith("/"))
      return { status: 302, headers: { location: encodeURI(v) }, body: "" };
    if (path === "/start" && v.startsWith("http://127.0.0.1"))
      return { status: 302, headers: { location: v }, body: "" };
    if (path === "/start" && v.startsWith(`https://127.0.0.1`))
      return { status: 302, headers: { location: v }, body: "" };
    if (path === "/meta") return `<meta http-equiv="refresh" content="0;url=${escape(v)}">`;
    return { status: 400, body: "no" };
  });
  await use("http_request", { url: `${url}/mongo`, body: { name: "test", password: "wrong" } });
  assert.match(
    await use("probe_input", { from: 1, param: "password" }),
    /high: NoSQL injection[^]*gives 200 and 15 bytes \(#\d+\), while[^]*give 401 and 17 bytes/,
  );
  assert.match(
    await probed(use, `${url}/raw?v=de`, "v"),
    /medium: Header injection: a line break in the value ends the header x-lang/,
  );
  assert.match(
    await probed(use, `${url}/slash?v=/home`, "v"),
    /medium: Open redirect[^]*"\/\/example\.com\/" gives Location: \/\/example\.com\//,
  );
  assert.match(
    await probed(use, `${url}/start?v=${encodeURIComponent(`${url}/x`)}`, "v"),
    /medium: Open redirect[^]*"https:\/\/127\.0\.0\.1\.example\.com\/"/,
  );
  assert.match(
    await probed(use, `${url}/meta?v=x`, "v"),
    /medium: Open redirect[^]*a page that moves on by itself/,
  );
  const [xml] = numbersIn(await use("http_request", { url: `${url}/x`, body: "<a>1</a>" }));
  await assert.rejects(use("probe_input", { from: xml, param: "a" }), /use fuzz_request/);
  // A target that dies half-way is reported, and not treated as a fault of the tool.
  let left = 6;
  const weak = await serve(t, () => (left-- > 0 ? "<p>fine" : void weak.server.closeAllConnections()));
  assert.match(
    await probed(use, `${weak.url}/?v=1`, "v"),
    /The target gives no answer any more\. It started after the value/,
  );
  let polite = 5;
  const busy = await serve(t, () => (polite-- > 0 ? "<p>fine" : { status: 429, body: "slow down" }));
  assert.match(
    await probed(use, `${busy.url}/?v=1`, "v"),
    /The target asks for a pause \(status 429\)[^]*No leads/,
  );
  assert.equal(busy.hits.length, 8, "it takes a no for an answer");
  assert.ok(server.listening);
});

// ------------------------------------------------------------ accounts

test("somebody else's notes show when accounts are compared", async (t) => {
  const { use, url, log } = await bench(t);
  for (const name of ["alice", "bob"])
    await use("http_request", {
      url: `${url}/api/login`,
      body: { name, password: `${name}123` },
      session: name,
    });
  await use("http_request", { url: `${url}/api/notes/2`, session: "alice" });
  await use("http_request", { url: `${url}/api/me`, session: "alice" });
  const text = await use("compare_access", { requests: [3, 4], sessions: ["bob", "none"] });
  assert.match(
    text,
    /\/api\/notes\/2 \(#3\)\n {2}alice: 200, \d+ bytes \(#5\)\n {2}bob: 200, \d+ bytes, the same body \(#6\)\n {2}none: 401, \d+ bytes, another status \(#7\)\n {2}LEAD: bob gets the same 200 as alice\./,
  );
  assert.match(
    text,
    /\/api\/me \(#4\)\n {2}alice: 200[^\n]*\n {2}bob: 200, \d+ bytes, \d+% of the words are the same/,
  );
  assert.equal(text.match(/LEAD/g).length, 1, "everybody sees their own profile");
  assert.deepEqual(
    log()
      .slice(4, 7)
      .map(({ session }) => session),
    ["alice", "bob", null],
  );
  assert.ok(
    !log()[6].request.headers.cookie,
    "signed out goes without the cookies of the request it repeats",
  );

  // A login that was only sent in a header also counts as the owner.
  const token = JSON.parse(log()[0].response.body).token;
  await use("http_request", { url: `${url}/api/notes/2`, headers: { authorization: `Bearer ${token}` } });
  const byHand = await use("compare_access", { requests: [log().at(-1).n], sessions: ["bob"] });
  assert.match(byHand, /the original login: 200[^]*LEAD: bob gets the same 200 as the original login\./);
  assert.match(
    await use("compare_access", {
      urls: [`${url}/login`, `${url}/api/users`],
      sessions: ["alice", "carol", "none"],
    }),
    /Not signed in, so it counts as signed out: carol[^]*Without signing in, the answer is the same as for alice/,
  );
  for (const args of [
    { sessions: ["a"] },
    { sessions: [], urls: [url] },
    { sessions: ["a", "b", "c", "d", "e", "f", "g"], urls: [url] },
    { sessions: ["a"], requests: [999] },
  ])
    await assert.rejects(use("compare_access", args), No);
});

test("a voucher that works once is used ten times at the same moment", async (t) => {
  const { use, url, log } = await bench(t);
  const text = await use("race_requests", { url: `${url}/api/redeem`, method: "POST" });
  assert.match(
    text,
    /^10 requests at the same moment[^]*10 x 200[^]*One alone afterwards: 409[^]*Lead \(high\): 10 of 10 got through together/,
  );
  assert.equal(log().length, 11);

  const arrivals = [];
  const { url: slow } = await serve(
    t,
    ({ body }) => (arrivals.push([performance.now(), body]), { json: { ok: true } }),
  );
  await use("race_requests", { url: slow, body: '{"a":"é"}', count: 20 });
  const times = arrivals.slice(0, 20).map(([at]) => at);
  assert.ok(arrivals.length === 21 && arrivals.every(([, body]) => body === '{"a":"é"}'));
  assert.ok(Math.max(...times) - Math.min(...times) < 100, "they arrive together");
  await assert.rejects(
    use("race_requests", { url: "http://127.0.0.1:1/", count: 2 }),
    /accepted only 0 of 2 connections/,
  );
  await assert.rejects(use("race_requests", { url: "http://example.com/" }), /not in scope/);
  const { url: silent } = await serve(t, ({ res }) => void res.destroy());
  assert.match(await use("race_requests", { url: silent, count: 2 }), /2 x no answer/);
});

// ----------------------------------------------------------- websocket

/** A server that switches to WebSocket and passes the raw socket to `talk(socket)`. */
async function serveSocket(
  t,
  talk,
  {
    tls,
    key = (value) =>
      createHash("sha1").update(`${value}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64"),
  } = {},
) {
  const { url, server } = await serve(t, () => "plain", { tls });
  const seen = [];
  server.on("upgrade", (req, socket) => {
    seen.push(req.headers);
    t.after(() => socket.destroy());
    socket.on("error", () => {});
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key(req.headers["sec-websocket-key"])}\r\n\r\n`,
    );
    talk(socket);
  });
  return { url: url.replace("http", "ws"), seen };
}
function frame(kind, text, isLast = true) {
  const data = Buffer.from(text, kind === 8 ? "latin1" : "utf8");
  return Buffer.concat([
    Buffer.from([
      (isLast ? 0x80 : 0) | kind,
      ...(data.length < 126 ? [data.length] : [126, data.length >> 8, data.length & 255]),
    ]),
    data,
  ]);
}

test("a WebSocket is opened, spoken to and listened to", async (t) => {
  const { use, log } = await bench(t);
  const heard = [];
  const { url, seen } = await serveSocket(t, (socket) => {
    socket.write(Buffer.concat([frame(9, "ping"), frame(1, "hel", false), frame(0, "lo")]));
    socket.on("data", (bytes) => {
      for (const { kind, data } of takeFrames(bytes).frames) {
        heard.push([kind, data.toString()]);
        if (kind === 1) socket.write(frame(1, `you said ${data}`));
      }
    });
  });
  await use("set_session", { name: "alice", cookies: "sid=1" });
  const text = await use("websocket_chat", {
    url: `${url}/live?x=1`,
    messages: ["one", '{"two":2}', "é".repeat(100)],
    wait_ms: 200,
    session: "alice",
  });
  assert.match(text, /^WebSocket ws:\S+\/live\?x=1 open \(#1\): 3 messages sent, 4 received in 200 ms\.\n/);
  for (const line of [
    "< hello",
    "> one",
    '> {"two":2}',
    "< you said one",
    '< you said {"two":2}',
    `< you said ${"é".repeat(100)}`,
  ])
    assert.ok(text.split("\n").includes(line), line);
  await sleep(50);
  assert.ok(
    heard.some(([kind, data]) => kind === 10 && data === "ping") && heard.at(-1)[0] === 8,
    "it answers a ping and says goodbye",
  );
  assert.deepEqual([seen[0].cookie, seen[0].origin], ["sid=1", url.replace("ws", "http")]);
  const [entry] = log();
  assert.deepEqual(
    [entry.status, entry.type, entry.request.body.split("\n")[0], entry.response.body.split("\n")[0]],
    [101, "websocket", "one", "hello"],
  );
  assert.match(
    await use("websocket_chat", { url, headers: { origin: "https://other.example" }, wait_ms: 100 }),
    /Lead \(medium\): it takes a connection with the foreign origin https:\/\/other\.example/,
  );
  await assert.rejects(use("websocket_chat", { url: "ftp://127.0.0.1/" }), /ws:\/\/ or wss:\/\//);
  await assert.rejects(use("websocket_chat", { url: "wss://example.com/" }), /not in scope/);
  await assert.rejects(use("websocket_chat", { url, messages: Array(21).fill("x") }), /At most 20 messages/);
});

test("a hostile WebSocket ends early", async (t) => {
  const { use } = await bench(t);
  const talkTo = async (talk, options) =>
    use("websocket_chat", { url: (await serveSocket(t, talk, options)).url, wait_ms: 1500 });
  const started = Date.now();
  assert.match(
    await talkTo((socket) => socket.write(Buffer.from([0x81, 127, 0x7f, 255, 255, 255, 255, 255, 255, 255]))),
    /announced a message larger than 1 MB/,
  );
  assert.match(
    await talkTo((socket) =>
      socket.write(Buffer.concat(Array.from({ length: 40_000 }, () => frame(1, "x")))),
    ),
    /50 received\. It ended because 50 messages came/,
  );
  assert.match(
    await talkTo(
      (socket) => (
        socket.write(
          Buffer.concat([frame(1, "", false), ...Array.from({ length: 300_000 }, () => frame(0, "", false))]),
        ),
        socket.write(frame(8, "\x03\xe9bye"))
      ),
    ),
    /0 received/,
  );
  assert.match(await talkTo((socket) => socket.end(), { key: () => "wrong" }), /answer to the key is wrong/);
  assert.ok(Date.now() - started < 4000);
  assert.deepEqual(takeFrames(Buffer.from([0x81])).frames, []);
  assert.equal(takeFrames(Buffer.from([0x81, 126, 1])).rest.length, 3);
});

// ---------------------------------------------------------------- docs

const YAML = `# Orders
openapi: "3.0.3"
info: {title: Orders, version: 2.1}
servers:
  - url: https://api.example.com/v1
security:
  - key: []
paths:
  /orders/{id}:
    parameters:
    - $ref: '#/components/parameters/Id'
    get:
      summary: Read an order
    delete:
      description: |
        Removes it
        for good
      security: []
  /webhooks:
    post:
      requestBody:
        content:
          application/json:
            schema:
              allOf:
                - $ref: "#/components/schemas/Hook"
                - properties: { secret: {type: string} }
components:
  parameters:
    Id: {name: id, in: path, required: true}
  schemas:
    Hook:
      properties:
        url:
          type: string
        next:
          $ref: "#/components/schemas/Hook"
`;

const POSTMAN = {
  info: { name: "Shop", _postman_id: "1" },
  auth: { type: "bearer" },
  item: [
    {
      name: "Admin",
      item: [
        {
          name: "Ban",
          request: {
            method: "POST",
            url: { raw: "{{base}}/admin/ban?reason=x" },
            body: { mode: "urlencoded", urlencoded: [{ key: "user" }] },
          },
        },
      ],
    },
    { name: "Open", request: { auth: { type: "noauth" }, url: "https://api.example.com/ping" } },
  ],
};
const LOOP = {
  openapi: "3.0.0",
  paths: { "/a": { $ref: "#/paths/~1a" }, "/b": { post: { requestBody: { $ref: "#/x" } } } },
  x: { $ref: "#/x" },
};

test("API descriptions are read, from the target and from the project", async (t) => {
  const { use, url } = await bench(t, {
    files: {
      "api.yaml": YAML,
      "shop.json": JSON.stringify(POSTMAN),
      "loop.json": JSON.stringify(LOOP),
      "readme.md": "# hello",
    },
  });
  const orders = (await use("read_api_docs", { file: "api.yaml" })).split("\n");
  assert.deepEqual(orders.slice(0, 4), [
    "Orders 2.1, OpenAPI 3.0.3, served at https://api.example.com/v1 (api.yaml): 3 endpoints.",
    'GET /orders/{id}: id (path). Login: yes. "Read an order"',
    'DELETE /orders/{id}: id (path). Login: no. "Removes it for good"',
    "POST /webhooks: url, next, secret (body). Login: yes",
  ]);
  assert.ok(orders.includes("- changes something and states no login: DELETE /orders/{id}"));
  assert.ok(orders.includes("- an address that the server may open: POST /webhooks"));
  const shop = (await use("read_api_docs", { file: "shop.json" })).split("\n");
  assert.deepEqual(shop.slice(0, 3), [
    "Shop, Postman collection (shop.json): 2 endpoints.",
    'POST /admin/ban: reason (query), user (body). Login: yes. "Ban"',
    'GET /ping. "Open"',
  ]);
  assert.match(await use("read_api_docs", { file: "readme.md" }), /no OpenAPI/);
  assert.match(
    await use("read_api_docs", { file: "loop.json" }),
    /1 endpoint\./,
    "a description that points at itself ends",
  );
  await assert.rejects(use("read_api_docs", { file: "../x" }), No);
  await assert.rejects(use("read_api_docs", {}), /Give a url, or a file/);

  const graph = await use("read_api_docs", { url: `${url}/graphql` });
  assert.match(
    graph,
    /it shows its whole schema[^]*Queries\nnote\(id: ID\): Note\nusers: \[User\][^]*Mutations[^\n]*\ndeleteNote\(id: ID\): Boolean/,
  );
  assert.match(graph, /should not reach everybody: User\.password/);
  assert.match(await use("read_api_docs", { url: `${url}/login` }), /That is no API description/);
  const { url: other } = await serve(t, ({ path, body }) => {
    if (path === "/docs")
      return '<div id="swagger-ui"></div><script>SwaggerUIBundle({ url: "/v1/api.yaml" })</script>';
    if (path === "/v1/api.yaml") return { headers: { "content-type": "text/yaml" }, body: YAML };
    return {
      status: body ? 200 : 400,
      json: { errors: [{ message: body ? "introspection is off" : "Must provide query string." }] },
    };
  });
  assert.match(
    await use("read_api_docs", { url: `${other}/docs` }),
    /^Orders 2\.1/,
    "it goes on from the page to the description",
  );
  assert.match(
    await use("read_api_docs", { url: `${other}/query` }),
    /does not show its schema: "introspection is off"/,
  );
});

test("YAML is read or refused, never unfolded", () => {
  const text = `a:
- 1
- b: x: y
  c: "q: \\"z\\" #"   # note
d: >-
  two
  lines
e: [1, {f: "g,h"}, 'i''j',
  k, don't]
"l:": ~
m: goes
  on
n:
  - - true
`;
  assert.deepEqual(parseYaml(text), {
    a: [1, { b: "x: y", c: 'q: "z" #' }],
    d: "two lines",
    e: [1, { f: "g,h" }, "i'j", "k", "don't"],
    "l:": null,
    m: "goes on",
    n: [[true]],
  });
  assert.equal(parseYaml("__proto__:\n  x: 1").x, undefined);

  const deep = Array.from({ length: 300 }, (_, i) => `${" ".repeat(i)}a:`).join("\n");
  const refused = [
    "a: &x 1\nb: *x",
    "a: !!binary x",
    "a:\n  <<: *x",
    "a:\n\tb: 1",
    'a: "never',
    "a: [1, 2",
    "a: 1\n  b: 2",
    `a: ${"[".repeat(9000)}`,
    `${"- ".repeat(9000)}x`,
    deep,
  ];
  for (const bad of refused) assert.throws(() => parseYaml(bad), /cannot be read here/, bad.slice(0, 30));

  const [more, keys] = [
    "  y\n".repeat(100_000),
    Array.from({ length: 50_000 }, (_, i) => `k${i}: v`).join("\n"),
  ];
  const large = [
    `a: ${"x ".repeat(500_000)}`,
    `a: "${"\\".repeat(300_001)}`,
    `a: "x\n${more}`,
    `a: [x\n${more}`,
    `a: x\n${more}`,
    ":".repeat(500_000),
    `a: ${" #".repeat(300_000)}`,
    keys,
  ];
  const started = performance.now();
  for (const one of large) {
    try {
      parseYaml(one);
    } catch (error) {
      assert.ok(error instanceof No, error.stack);
    }
  }
  assert.ok(performance.now() - started < 3000);
});

// ------------------------------------------------------------- overview

test("the overview says what is known and what nobody tried", async (t) => {
  const { use, url, app, engagementId, log } = await bench(t);
  assert.match(await use("attack_surface"), /Nothing is known yet/);
  for (const path of [
    "/api/notes/1",
    "/api/notes/2",
    "/hello?name=a&x=1",
    "/search?q=1",
    "/nothing-here",
    "/login",
  ])
    await use("http_request", { url: url + path });
  await use("http_request", { url: `${url}/login`, body: "name=a&password=b" });
  await use("fuzz_request", { url: `${url}/api/notes/FUZZ`, range: "1-9" });
  await use("probe_input", { url: `${url}/search?q=1`, param: "q" });
  const [host] = surface(app.store, engagementId);
  assert.equal(host.host, new URL(url).host);
  assert.deepEqual(host.tech, ["PracticeServer/1.2.0", "PHP/7.4.3"]);
  const count = (pattern) =>
    log().filter(({ url: address }) => pattern.test(address) && !address.includes("FUZZ")).length;
  assert.deepEqual(
    host.paths.filter(({ path }) => path !== "/search"),
    [
      { path: "/api/notes/{id}", methods: ["GET"], params: [], statuses: [401], count: count(/notes/) },
      { path: "/hello", methods: ["GET"], params: ["name", "x"], statuses: [200], count: 1 },
      {
        path: "/login",
        methods: ["GET", "POST"],
        params: ["name", "password"],
        statuses: [200, 401],
        count: 2,
      },
    ],
  );
  const text = await use("attack_surface", { host: "127.0.0.1" });
  assert.match(text, /GET \/search \?q -> 200, 500 \(\d+x, tried: q\)/);
  assert.match(
    text,
    /Never tried with other values or accounts: \/hello \(name, x\); \/login \(name, password\)\.$/,
  );
  assert.match(
    await use("attack_surface", { host: "other.example" }),
    /Nothing is known about other\.example\. Known hosts: 127/,
  );
  assert.equal(foldPath("/a/550e8400-e29b-41d4-a716-446655440000/7/x"), "/a/{id}/{id}/x");
  assert.deepEqual(surface(app.store, "nobody"), []);
});

test("a page that only looks alike is no missing check, the owner's data on it is", async (t) => {
  const menu =
    "Home Shop Offers New arrivals Shoes Coats Hats Help Contact Imprint Privacy Returns Shipping Careers Press ".repeat(
      12,
    );
  const server = http.createServer((request, response) => {
    const who = /user=(\w+)/.exec(request.headers.cookie ?? "")?.[1] ?? "nobody";
    const own = "Order 1001: blue shoes for Alice Miller, Garden Street 5";
    const text = request.url === "/safe" ? (who === "alice" ? own : "You may not see this order") : own;
    response.setHeader("content-type", "text/html");
    response.end(`<p>Hello ${who}</p><nav>${menu}</nav><main>${text}</main>`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { app, cwd, engagementId } = await toolBench(t);
  const use = async (id, args) => (await app.tools.tryOut(id, args, { cwd, engagementId })).text;
  for (const name of ["alice", "bob"]) await use("set_session", { name, cookies: `user=${name}` });
  const at = `http://127.0.0.1:${server.address().port}`;
  const safe = await use("compare_access", { urls: [`${at}/safe`], sessions: ["alice", "bob"] });
  assert.doesNotMatch(safe, /LEAD/);
  assert.match(
    safe,
    /bob gets mostly the same page\. Only alice: "Order blue shoes for[^"]*"\. Only bob: "You may not see this order"/,
  );
  assert.match(
    await use("compare_access", { urls: [`${at}/open`], sessions: ["alice", "bob"] }),
    /LEAD: bob gets the same 200 as alice/,
  );
});
