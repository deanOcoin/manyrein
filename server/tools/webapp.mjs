// Tools for testing web apps and APIs: sending and repeating requests as test accounts,
// crawling a site, and harmless probes for common mistakes. Every request stays in the scope
// of an engagement and is written to its traffic log.
import { No, breather } from "../reach.mjs";
import { readDocs } from "./webapp-docs.mjs";
import { checkHeaders } from "./webapp-headers.mjs";
import { PATHS, VALUES, valuesOf } from "./webapp-lists.mjs";
import { probe } from "./webapp-probe.mjs";
import { chat, race } from "./webapp-raw.mjs";
import { crawl, findPaths, fuzz, fuzzRequest } from "./webapp-scan.mjs";
import {
  SIGNED_OUT,
  addCookies,
  entryOf,
  foldPath,
  headerLines,
  hidePair,
  isEmpty,
  isLogin,
  onlyReads,
  pairsOf,
  sessionOf,
  surface,
  traffic,
} from "./webapp-traffic.mjs";
import {
  LONGEST_RUN,
  askFirst,
  count,
  curl,
  line,
  oneLine,
  readHeaders,
  requestOf,
  send,
  trySend,
} from "./webapp-traffic.mjs";

export { surface, traffic };

const FIRST_PART = 6000; // max. characters of a body in the first answer of http_request
const PART = 12_000;
const LISTED = 40;

const text = (description) => ({ type: "string", description });
const number = (description) => ({ type: "integer", description });
const list = (description, items = { type: "string" }) => ({ type: "array", items, description });
const URL_FIELD = text("Whole address, for example https://app.example.com/search?q=x");
const SESSION = text('Name of a test account from set_session, or "none" for signed out');
const FROM = number("Number of an earlier request to start from. The other arguments replace its parts");

// ------------------------------------------------------ what is about to happen

/** The request of a call without `from`, as far as its arguments show. */
const planned = ({ url = "", method, headers = {}, body, session }) => ({
  method: (method ?? (body ? "POST" : "GET")).toUpperCase(),
  url,
  headers,
  body,
  session,
});
const place = ({ from, url, method, session }) =>
  [from != null && `like #${from}`, method?.toUpperCase(), url, session && `as ${session}`]
    .filter(Boolean)
    .join(" ");

/**
 * For `risky`: the call as a curl command, unless it only reads. If the call only has the
 * number of an earlier request, that is not enough information, so its `run` asks instead.
 */
const asCommand = (args, words = "", isAlways = false) => {
  const request = planned(args);
  return args.from == null && (isAlways || !onlyReads(request)) ? words + curl(request) : undefined;
};
const askAbout = async (ctx, { from }, request, words = "", isAlways = false) => {
  if (from != null && (isAlways || !onlyReads(request)))
    await askFirst(ctx, words + curl(request, ctx.app.shield));
};

const fuzzWords = (args) => {
  try {
    const { values, name } = valuesOf(args);
    return `${count(values.length, "request")} with ${name} in place of FUZZ: `;
  } catch {
    return "many requests with different values in place of FUZZ: "; // `run` reports the error
  }
};
const timesOf = ({ count: wanted = 10 }) => Math.min(20, Math.max(2, wanted));
const PROBE_WORDS =
  'about 35 requests with harmless test values (quotes, <>, sums, "../", an address, a line break) in one input: ';

// ----------------------------------------------------------- reading the log

const requestPart = ({ request }, shield) =>
  [...headerLines(request.headers, shield), "", request.body].join("\n");
const responsePart = ({ headers, body }, shield) => [...headerLines(headers, shield), "", body].join("\n");

/** Returns one part of a long text, and how to get the next one. */
function partOf(whole, start, how) {
  const from = Math.max(0, start);
  if (from && from >= whole.length) throw new No(`It has only ${whole.length} characters.`);
  const left = whole.length - from - PART;
  return `${whole.slice(from, from + PART)}${left > 0 ? `\n\n(${left} more characters: ${how}, start ${from + PART})` : ""}`;
}

function showEntry({ app }, entry, { part = "both", start = 0 }) {
  const { n, at, method, url, status, tool, session, ms, length, response } = entry;
  const ask = `#${n} ${method} ${url} (${tool}${session ? `, as ${session}` : ""}, ${new Date(at).toLocaleString("sv")})`;
  const answer = `#${n} ${method} ${url} -> ${status || "no answer"}, ${ms} ms, ${count(length, "byte")}`;
  const how = `http_history with n ${n}, part ${part}`;
  if (part === "request") return `${ask}\n${partOf(requestPart(entry, app.shield), start, how)}`;
  if (part === "response") return `${answer}\n${partOf(responsePart(response, app.shield), start, how)}`;
  return partOf(
    `${ask}\n${requestPart(entry, app.shield)}\n\n${answer}\n${responsePart(response, app.shield)}`,
    start,
    how,
  );
}

/**
 * Finds the entries that contain all of these words, newest first. "4xx" matches every
 * status that starts with 4.
 */
async function searchLog(entries, { search = "", start = 0 }) {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 10);
  const breathe = breather();
  const found = [];
  for (const entry of entries.toReversed()) {
    await breathe();
    const { n, method, url, status, type, length, session, tool, request, response } = entry;
    const head = `${method} ${url} ${status} ${type} ${session ?? ""} ${tool}`.toLowerCase();
    const inside = words.filter(
      (word) => !(/^[1-5]xx$/.test(word) ? String(status)[0] === word[0] : head.includes(word)),
    );
    let quote = "";
    if (inside.length) {
      const body = `${request.body}\n${response.body}`;
      const low = body.toLowerCase();
      const places = inside.map((word) => low.indexOf(word));
      if (places.includes(-1)) continue;
      quote = `\n   …${oneLine(body.slice(Math.max(0, places[0] - 60), places[0] + 100), 160)}…`;
    }
    found.push(
      `#${n} ${status || "---"} ${method} ${oneLine(url, 200)} (${count(length, "byte")}${session ? `, as ${session}` : ""}, ${tool})${quote}`,
    );
  }
  const from = Math.max(0, start);
  if (!found.length)
    return entries.length
      ? "No request fits. The words have to be in the address, status, method or body."
      : "Nothing was sent yet in this engagement.";
  const left = found.length - from - LISTED;
  return [
    `${count(found.length, "request")}, newest first:`,
    ...found.slice(from, from + LISTED),
    ...(left > 0 ? [`(${left} more: start ${from + LISTED})`] : []),
  ].join("\n");
}

// ------------------------------------------------------------- the tools' work

async function sendOne(args, ctx) {
  const request = requestOf(ctx, args);
  await askAbout(ctx, args, request);
  const answer = await send(ctx, "http_request", request, { follow: args.follow ? 5 : 0 });
  const headers = headerLines(answer.headers, ctx.app.shield).join("\n");
  const whole = responsePart({ headers: answer.headers, body: answer.text }, ctx.app.shield);
  const shown = headers.length + 2 + FIRST_PART;
  const isKept = request.session && request.session !== SIGNED_OUT;
  const cookies = isKept
    ? `The session "${request.session}" keeps its cookies.`
    : 'It sets cookies, which are not kept. Give a session, for example "alice", to stay signed in.';
  return [
    ...answer.hops.map((hop) => `${line(hop)}, to ${oneLine(hop.headers.location, 200)}`),
    line(answer),
    ...(answer.stopped ? [`Not followed: ${answer.stopped}`] : []),
    ...(answer.tls && !answer.tls.trusted
      ? [`The certificate is not trusted: ${oneLine(answer.tls.why ?? "unknown reason", 100)}`]
      : []),
    ...(answer.headers["set-cookie"] ? [cookies] : []),
    whole.slice(0, shown),
    ...(whole.length > shown
      ? [
          `\n(${whole.length - shown} more characters: http_history with n ${answer.n}, part response, start ${shown})`,
        ]
      : []),
    ...(answer.cut
      ? [`(Not the whole answer: it was too long, or it broke off after ${count(answer.length, "byte")}.)`]
      : []),
  ].join("\n");
}

function changeSession({ name, headers, cookies, clear }, ctx) {
  const id = name.trim().slice(0, 60);
  if (!id) throw new No("Give the account a name, for example alice.");
  if (id === SIGNED_OUT) throw new No(`"${SIGNED_OUT}" always means signed out. Choose another name.`);
  const { cookie, host, ...others } = readHeaders(headers);
  if (host !== undefined)
    throw new No(
      "A session cannot have a Host header, because it is used with several hosts. Give it to http_request.",
    );
  const session = sessionOf(ctx, id);
  if (clear) Object.assign(session, { headers: {}, cookies: [] });
  for (const given of [cookie, cookies]) if (given) addCookies(session, given);
  for (const [key, value] of Object.entries(others))
    value ? (session.headers[key] = value) : delete session.headers[key];
  const { shield } = ctx.app;
  const more = [...ctx.memory.get("sessions").keys()].filter((other) => other !== id);
  return [
    `Session "${id}": ${isEmpty(session) ? "empty, so it is signed out." : `${count(session.cookies.length, "cookie")} and ${count(Object.keys(session.headers).length, "header")}.`}`,
    ...session.cookies.map(
      ({ name: key, value, domain, path }) =>
        `cookie ${hidePair(`${key}=${value}`, shield)} for ${domain || "every host"}${path}`,
    ),
    ...headerLines(session.headers, shield).map((header) => `header ${header}`),
    ...(more.length ? [`Other sessions: ${more.join(", ")}`] : []),
  ].join("\n");
}

const wordsIn = (value) => {
  const counts = new Map();
  for (const [word] of value.matchAll(/[\p{L}\p{N}_]{1,60}/gu)) counts.set(word, (counts.get(word) ?? 0) + 1);
  return counts;
};
/** Similarity of two texts, from 0 to 1. */
function likeness(a, b) {
  if (a === b) return 1;
  const [one, two] = [wordsIn(a), wordsIn(b)];
  const sum = (counts) => [...counts.values()].reduce((total, times) => total + times, 0);
  const both = [...one].reduce((total, [word, times]) => total + Math.min(times, two.get(word) ?? 0), 0);
  return both / Math.max(1, sum(one), sum(two));
}

/**
 * The words of `a` that are not in `b`, in order. Tokens, numbers and account names are left
 * out, because they differ for every account.
 */
function onlyIn(a, b, names) {
  const known = wordsIn(b);
  const isOwn = (word) => names.some((name) => word.toLowerCase().includes(name.toLowerCase()));
  return [...wordsIn(a).keys()].filter(
    (word) =>
      !known.has(word) && !isOwn(word) && !/^\d+$/.test(word) && !(word.length > 14 && /\d/.test(word)),
  );
}
const quoted = (words) =>
  words.length ? `"${words.slice(0, 12).join(" ")}${words.length > 12 ? " …" : ""}"` : "nothing of its own";

const AS_SENT = "the original login"; // a request that has a login in its headers but no named account
const isGood = ({ status }) => status >= 200 && status < 300;

async function compareOne(ctx, { from, url }, names) {
  const request = requestOf(ctx, { from, url });
  const before = from == null ? undefined : entryOf(ctx, from);
  const owner =
    before?.session ?? (before && Object.keys(before.request.headers).some(isLogin) ? AS_SENT : names[0]);
  const accounts = [...new Set([owner, ...names])];
  await askAbout(ctx, { from }, request, `once as each of ${accounts.join(", ")}: `);
  const answers = [];
  for (const account of accounts)
    answers.push(
      await trySend(
        ctx,
        "compare_access",
        requestOf(ctx, { from, url, ...(account !== AS_SENT && { session: account }) }),
        { learn: false },
      ),
    );
  const [first] = answers;
  const rows = answers.map((answer, i) => ({
    account: accounts[i],
    answer,
    share: i ? likeness(first.text, answer.text) : 1,
  }));
  // Menus and footers are the same for everybody, so check whether the owner's own words are
  // there.
  const own = accounts.filter((account) => account !== AS_SENT && account !== SIGNED_OUT);
  const close = isGood(first)
    ? rows
        .slice(1)
        .filter(({ answer }) => isGood(answer))
        .map((row) => ({
          ...row,
          missing: onlyIn(first.text, row.answer.text, own),
          extra: onlyIn(row.answer.text, first.text, own),
        }))
    : [];
  const same = close.filter(({ missing, share }) => !missing.length && share >= 0.8);
  const near = close
    .filter(({ missing, share }) => missing.length && share >= 0.8)
    .map(
      ({ account, missing, extra }) =>
        `${account} gets mostly the same page. Only ${owner}: ${quoted(missing)}. Only ${account}: ${quoted(extra)}. It is a finding only if ${owner}'s own data reached ${account} anyway.`,
    );
  const isOpen = owner === SIGNED_OUT || same.some(({ account }) => account === SIGNED_OUT);
  const leads = isOpen
    ? owner !== SIGNED_OUT
      ? [
          `Without signing in, the answer is the same as for ${owner}. Fine if this is public, a missing login check if it is not.`,
        ]
      : []
    : same.map(
        ({ account, answer }) =>
          `LEAD: ${account} gets the same ${answer.status} as ${owner}. If this belongs to ${owner} alone, nobody checks whose it is.`,
      );
  const small =
    same.length && first.length < 40 ? ["The answer is so short that being the same says little."] : [];
  const describe = ({ account, answer: { n, error, status, length }, share }, i) => {
    if (error) return `  ${account}: ${error}`;
    const likeOwner =
      status !== first.status
        ? "another status"
        : share === 1
          ? "the same body"
          : `${Math.floor(share * 100)}% of the words are the same`;
    return `  ${account}: ${[status, count(length, "byte"), i && likeOwner].filter(Boolean).join(", ")} (#${n})`;
  };
  return [
    `${request.method} ${request.url}${before ? ` (#${before.n})` : ""}`,
    ...rows.map(describe),
    ...[...leads, ...near, ...small].map((one) => `  ${one}`),
  ].join("\n");
}

async function compare({ requests = [], urls = [], sessions }, ctx) {
  const names = [...new Set(sessions.map((name) => name.trim()).filter(Boolean))];
  const items = [...requests.map((from) => ({ from })), ...urls.map((url) => ({ url }))];
  if (!items.length) throw new No("Give the numbers of earlier requests, or urls.");
  if (names.length < 1 || names.length > 6)
    throw new No('Name one to six accounts in sessions, for example ["alice", "bob", "none"].');
  if (items.length > 20) throw new No("At most 20 requests at once.");
  const owners = items.map(({ from }) => from != null && entryOf(ctx, from).session); // their login is in the log, even after a restart
  const empty = names.filter(
    (name) => name !== SIGNED_OUT && !owners.includes(name) && isEmpty(sessionOf(ctx, name)),
  );
  const until = Date.now() + LONGEST_RUN;
  const blocks = [];
  for (const item of items) if (Date.now() < until) blocks.push(await compareOne(ctx, item, names));
  return [
    ...(empty.length
      ? [
          `Not signed in, so ${empty.length === 1 ? "it counts" : "they count"} as signed out: ${empty.join(", ")}. Sign in with http_request and that session first.\n`,
        ]
      : []),
    blocks.join("\n\n"),
    ...(blocks.length < items.length
      ? [`\nThe time was over, so the last ${items.length - blocks.length} are missing.`]
      : []),
    `\nEach row was sent just now. The first account is the owner that the others are compared with.${names.includes(SIGNED_OUT) ? "" : ' Add "none" to see what a visitor without a login gets.'}`,
  ].join("\n");
}

const TRYING = ["fuzz_request", "probe_input", "compare_access", "race_requests"];

/** Which paths and parameters were tested with other values, according to the log. */
function triedIn(entries) {
  const tried = new Map(); // "host /path" -> parameter -> values
  for (const { tool, url: address, request } of entries) {
    const url = TRYING.includes(tool) && URL.parse(address);
    if (!url) continue;
    const key = `${url.host} ${foldPath(url.pathname)}`;
    if (!tried.has(key)) tried.set(key, new Map());
    const values = tried.get(key);
    for (const [name, value] of pairsOf(address, request.body)) {
      if (!values.has(name) && values.size >= 100) break;
      const seen = values.get(name) ?? new Set();
      values.set(name, seen.size < 5 ? seen.add(value.slice(0, 200)) : seen);
    }
  }
  return tried;
}

function showSurface({ host: wanted = "" }, { app, engagement }) {
  const entries = traffic(app.store, engagement.id);
  const all = surface(app.store, engagement.id, entries);
  const name = wanted
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  const hosts = all.filter(({ host }) => !name || host === name || host.replace(/:\d+$/, "") === name);
  if (!hosts.length)
    return all.length
      ? `Nothing is known about ${name}. Known hosts: ${all.map(({ host }) => host).join(", ")}.`
      : "Nothing is known yet. Start with crawl_site.";
  const tried = triedIn(entries);
  return hosts
    .map(({ host, tech, paths }) => {
      const rows = paths.map((path) => {
        const values = tried.get(`${host} ${path.path}`);
        const params = path.params.filter((param) =>
          [...(values?.get(param) ?? [])].some((value, i, list) => list.length > 2 || value.includes("FUZZ")),
        );
        return {
          ...path,
          isTried: Boolean(values),
          done: params,
          open: path.params.filter((param) => !params.includes(param)),
        };
      });
      const describe = ({ path, methods, params, statuses, count: times, done }) =>
        oneLine(
          `${methods.join(",")} ${path}${params.length ? ` ?${params.join(", ")}` : ""} -> ${statuses.join(", ")} (${times}x${done.length ? `, tried: ${done.join(", ")}` : ""})`,
          400,
        );
      const untouched = rows
        .filter(({ isTried, open, path }) => (path.includes("{id}") && !isTried) || open.length)
        .map(({ path, open }) =>
          oneLine(`${path}${open.length ? ` (${open.slice(0, 10).join(", ")})` : ""}`, 300),
        );
      return [
        `${host}: ${count(paths.length, "path")}. Technology: ${tech.join(", ") || "nothing named itself"}.`,
        ...rows.slice(0, 120).map(describe),
        ...(rows.length > 120
          ? [`… ${rows.length - 120} more. http_history finds them by words of the address.`]
          : []),
        untouched.length
          ? `Never tried with other values or accounts: ${untouched.slice(0, 40).join("; ")}${untouched.length > 40 ? ` and ${untouched.length - 40} more` : ""}.`
          : "Every known parameter and id was tried at least once.",
      ].join("\n");
    })
    .join("\n\n");
}

// --------------------------------------------------------------------- tools

const REQUEST = {
  from: FROM,
  url: URL_FIELD,
  method: text("GET by default, or POST if there is a body"),
  headers: {
    type: "object",
    additionalProperties: { type: "string" },
    description: 'For example {"accept": "application/json"}. An empty value removes a header',
  },
  body: text("The body as text. JSON and forms are recognized"),
  session: SESSION,
};
const without = (names) =>
  Object.fromEntries(Object.entries(REQUEST).filter(([name]) => !names.includes(name)));

export default {
  id: "webapp",
  name: "Test web apps and APIs",
  icon: "globe",
  about:
    "Sends requests to a site under test, walks through it, and looks for the usual mistakes with harmless probes. Only hosts in the scope of an engagement.",
  when: ({ engagement }) => (engagement ? "always" : "off"),
  tools: [
    {
      id: "http_request",
      name: "Send a request",
      about:
        "Sends one request to a target in scope, or an earlier one again with changes, and shows the answer.",
      description:
        "Send one HTTP request to an in-scope host, or repeat an earlier one with changes (from). Returns its number, status, time, headers and the first part of the body. Use this instead of curl: it keeps every request, so others can be built on it. With a session, cookies are kept between requests.",
      input: { ...REQUEST, follow: { type: "boolean", description: "Follow redirects that stay in scope" } },
      reach: "target",
      passive: true,
      sample: { url: "PRACTICE/" },
      expect: /-> 200 OK[^]*Practice notes/,
      shown: place,
      risky: (args) => asCommand(args),
      run: sendOne,
    },
    {
      id: "http_history",
      name: "Look at earlier requests",
      about:
        "Finds requests that were sent in this engagement and shows any of them completely, with the answer.",
      description:
        "List earlier requests of this engagement, newest first, filtered by words in the address, status, method or body; or show one completely with n. Long ones come in parts.",
      input: {
        search: text('Words that all have to appear, for example "POST /login" or "5xx"'),
        n: number("Show the request with this number"),
        part: { type: "string", enum: ["request", "response", "both"] },
        start: number("Go on from here: a character of the one shown, or a line of the list"),
      },
      reach: "target",
      after: ["http_request", "crawl_site"],
      passive: true,
      sample: {},
      expect: /^\d[\d,]* requests?, newest first:|^Nothing was sent yet/,
      shown: ({ n, search, part }) =>
        n == null ? `search ${search ?? "all"}` : `#${n}${part ? ` ${part}` : ""}`,
      run: (args, ctx) =>
        args.n == null
          ? searchLog(traffic(ctx.app.store, ctx.engagement.id), args)
          : showEntry(ctx, entryOf(ctx, args.n), args),
    },
    {
      id: "set_session",
      name: "Set up a test account",
      about:
        "Gives a test account a name, with its cookies and headers, so requests can be sent as this account.",
      description:
        'Name a test account and give it cookies or headers such as an API token. Then pass session: "name" to the other tools. Signing in works without this: send the login with http_request and a session, and its cookies are kept. Shows what a session holds, with values shortened.',
      input: {
        name: text("For example alice"),
        headers: {
          type: "object",
          additionalProperties: { type: "string" },
          description: 'Sent with every request, for example {"authorization": "Bearer …"}',
        },
        cookies: text('"name=value; other=value"'),
        clear: { type: "boolean", description: "Forget what it had before" },
      },
      required: ["name"],
      reach: "none",
      after: ["http_request", "crawl_site"],
      only: ({ task }) => Boolean(task.engagementId),
      sample: { name: "practice", headers: { "x-practice": "yes" } },
      expect: /Session "practice": .*1 header/,
      shown: ({ name, clear }) => `${name}${clear ? ", cleared first" : ""}`,
      run: changeSession,
    },
    {
      id: "crawl_site",
      name: "Walk through a site",
      about:
        "Follows the links of a site in scope and lists its pages, forms, parameters and the calls in its scripts.",
      description:
        "Map a site: follows links, scripts, robots.txt and the sitemap inside the scope, and returns pages, forms with their fields, parameters, calls found in JavaScript, telling comments and technology. Never sends a form and skips links such as logout or delete. A good first step.",
      input: { url: URL_FIELD, max_pages: number("40 by default, at most 200"), session: SESSION },
      required: ["url"],
      reach: "target",
      passive: true,
      sample: { url: "PRACTICE/", max_pages: 20 },
      expect: /GET \/api\/me[^]*POST \/login: name, password \(password\)/,
      shown: place,
      run: (args, ctx) => crawl(ctx, args),
    },
    {
      id: "check_headers",
      name: "Check security headers",
      about:
        "Looks at what the headers of a page protect from and what they give away: scripts, frames, cookies, access from other sites.",
      description:
        "Check one address: Content-Security-Policy and its weak spots, HSTS, framing, nosniff, cookie flags, version leaks, CORS (tries made-up origins), methods, and caching of signed-in answers. Returns leads with a severity. Check a page and an API address, because they often differ.",
      input: { url: URL_FIELD, session: SESSION },
      required: ["url"],
      reach: "target",
      passive: true,
      sample: { url: "PRACTICE/api/me" },
      expect: /high: CORS allows/,
      shown: place,
      run: (args, ctx) => checkHeaders(ctx, args),
    },
    {
      id: "find_paths",
      name: "Find hidden paths",
      about:
        "Tries a few hundred well-known paths, such as backups, admin pages and API descriptions, and marks what should not be open.",
      description:
        "Look for paths that no link names. Lists: common (default), files (backups, configuration, keys, logs), api, admin; or your own words. Learns first what a missing page looks like, so catch-all pages do not count. Marks what is dangerous to leave open. At most 400 requests.",
      input: {
        url: text("The folder to look in, for example https://app.example.com/"),
        list: { type: "string", enum: Object.keys(PATHS) },
        words: list("Your own paths, for example from the names you saw"),
        extensions: list('Also try every word with these, for example ["php", "bak"]'),
        session: SESSION,
      },
      required: ["url"],
      reach: "target",
      passive: true,
      sample: { url: "PRACTICE/" },
      expect: /high: 200 \/\.git\/HEAD/,
      shown: ({ list: name, words, ...args }) =>
        `${place(args)} (${[name, words && "own words"].filter(Boolean).join(", ") || "common"})`,
      run: (args, ctx) => findPaths(ctx, args),
    },
    {
      id: "fuzz_request",
      name: "Try many values",
      about:
        "Sends one request many times with another value in one place, and shows which answers are different.",
      description: `Write FUZZ in the url, a header or the body, and choose a set of values or give your own. Groups the answers and shows the odd ones, with an example of each. Sets: numbers (with range), ${Object.keys(VALUES).join(", ")}. At most 300 requests. Not for passwords or codes.`,
      input: {
        ...REQUEST,
        payloads: list("Your own values"),
        set: { type: "string", enum: ["numbers", ...Object.keys(VALUES)] },
        range: text('For numbers, for example "1-200"'),
      },
      reach: "target",
      after: ["http_request", "crawl_site"],
      sample: { url: "PRACTICE/file?name=FUZZ", payloads: ["help.txt", "a.txt", "b.txt", "c.txt"] },
      expect: /4 requests[^]*1 x 200[^]*help\.txt/,
      shown: ({ set, range, payloads, ...args }) =>
        `${place(args)} (${set ?? (payloads ? "own values" : "numbers")}${range ? ` ${range}` : ""})`,
      risky: (args) => asCommand(args, fuzzWords(args), true),
      async run(args, ctx) {
        const job = fuzzRequest(ctx, args);
        await askAbout(ctx, args, job.request, fuzzWords(args), true);
        return fuzz(ctx, job);
      },
    },
    {
      id: "probe_input",
      name: "Test one input",
      about:
        "Tries harmless values in one parameter to see whether it leads to script or SQL injection, open files or redirects to other sites.",
      description:
        "Probe ONE parameter (query, form or JSON field) with about 35 harmless requests: reflection and its place in the page, SQL injection, template injection, reading files, open redirect, header injection, NoSQL operators. Reports only what the answers show, with request numbers, a quote and how to confirm it. For a form or JSON field, start from a request that has it.",
      input: {
        from: FROM,
        url: URL_FIELD,
        param: text("Name of the parameter or field, for example q or user.name"),
        session: SESSION,
        method: REQUEST.method,
      },
      required: ["param"],
      reach: "target",
      after: ["http_request", "crawl_site"],
      sample: { url: "PRACTICE/search?q=Shop", param: "q" },
      expect: /high: SQL injection \(SQLite\)[^]*Reflected XSS/,
      shown: ({ param, ...args }) => `${place(args)}, parameter ${param}`,
      risky: (args) => asCommand(args, PROBE_WORDS),
      async run({ param, ...args }, ctx) {
        const request = requestOf(ctx, args);
        await askAbout(ctx, args, request, PROBE_WORDS);
        return probe(ctx, request, param);
      },
    },
    {
      id: "compare_access",
      name: "Compare accounts",
      about:
        "Sends the same requests as several test accounts and shows who gets to see what belongs to somebody else.",
      description:
        'Find missing access checks: sends requests as each account and compares status and body with the owner (the account that sent it first). Sign in at least two accounts, open something private as one, then give its number here. "none" is a visitor without a login. Only requests that read, unless the user agrees.',
      input: {
        requests: list("Numbers of earlier requests", { type: "integer" }),
        urls: list("Or addresses to open"),
        sessions: list('Accounts, for example ["alice", "bob", "none"]'),
      },
      required: ["sessions"],
      reach: "target",
      after: ["http_request", "crawl_site"],
      passive: true,
      sample: { urls: ["PRACTICE/", "PRACTICE/api/me"], sessions: ["none", "visitor"] },
      expect: /\/api\/me\n {2}none: 401/,
      shown: ({ requests = [], urls = [], sessions }) =>
        `${[...requests.map((n) => `#${n}`), ...urls].join(" ")} as ${sessions.join(", ")}`,
      risky({ urls = [], sessions }) {
        const changing = urls.filter((url) => !onlyReads({ method: "GET", url }));
        return changing.length
          ? `once as each of ${sessions.join(", ")}: ${changing.map((url) => curl({ method: "GET", url })).join("; ")}`
          : undefined;
      },
      run: compare,
    },
    {
      id: "read_api_docs",
      name: "Read API docs",
      about:
        "Reads the description of an API and lists its endpoints, their inputs, and which ones deserve a closer look.",
      description:
        "Read OpenAPI or Swagger (JSON or YAML), a Postman collection, or the schema of a GraphQL endpoint, from an address in scope or a file of the project. Lists each endpoint with method, path, inputs and login, and points out the sensitive ones.",
      input: { url: URL_FIELD, file: text("A path in the project, instead of url"), session: SESSION },
      reach: "target",
      after: ["http_request", "crawl_site"],
      passive: true, // reading a file and GET are; for GraphQL it uses GET in a look-only engagement
      sample: { url: "PRACTICE/openapi.json" },
      expect: /GET \/api\/notes\/\{id\}: id \(path\)/,
      shown: ({ file, ...args }) => file ?? place(args),
      run: (args, ctx) => readDocs(ctx, args),
    },
    {
      id: "race_requests",
      name: "Test for races",
      about:
        "Sends the same request several times at exactly the same moment, to see whether something that works once can be used twice.",
      description:
        "Find missing locks, for example a voucher that can be redeemed twice: opens all connections first, holds back the last byte and releases them together, then compares the answers and one request sent alone afterwards. Use a test account and something you may use up.",
      input: { ...without(["headers"]), count: number("2 to 20, 10 by default") },
      reach: "target",
      after: ["http_request", "crawl_site"],
      sample: { url: "PRACTICE/api/redeem", method: "POST", count: 5 },
      expect: /5 requests at the same moment[^]*One alone afterwards: 409/,
      shown: (args) => `${place(args)} x ${timesOf(args)}`,
      risky: (args) => asCommand(args, `${timesOf(args)} times at the same moment, then once more: `, true),
      async run(args, ctx) {
        const request = requestOf(ctx, args);
        await askAbout(
          ctx,
          args,
          request,
          `${timesOf(args)} times at the same moment, then once more: `,
          true,
        );
        return race(ctx, request, timesOf(args));
      },
    },
    {
      id: "websocket_chat",
      name: "Talk to a WebSocket",
      about: "Opens a WebSocket of a target in scope, sends messages, and shows what comes back.",
      description:
        "Connect to a WebSocket (ws:// or wss://), send messages, and collect at most 50 that come back. Give a foreign origin header to see whether any website could connect as the visitor.",
      input: {
        url: text("For example wss://app.example.com/live"),
        messages: list("Texts to send, in order"),
        wait_ms: number("How long to listen, 2000 by default, at most 20000"),
        session: SESSION,
        headers: REQUEST.headers,
      },
      required: ["url"],
      reach: "target",
      rare: true,
      sample: { url: "PRACTICE/" },
      expect: /No WebSocket at ws:.*answered 200|WebSocket ws:\S+ open/,
      shown: ({ messages = [], ...args }) =>
        `${place(args)}${messages.length ? `, ${count(messages.length, "message")}` : ""}`,
      risky({ url, messages = [], session }) {
        const texts = messages.map((message) => JSON.stringify(message)).join(" ");
        return texts
          ? `websocat ${JSON.stringify(url)}${session ? ` as the test account ${JSON.stringify(session)}` : ""}, and send: ${texts.slice(0, 3000)}`
          : undefined;
      },
      run: (args, ctx) => chat(ctx, args),
    },
    {
      id: "attack_surface",
      name: "What is known so far",
      about:
        "Sums up what was seen of each host: paths, parameters, technology, and which of them nobody has tried yet.",
      description:
        "Sum up the traffic of this engagement: hosts, paths, parameters, technology, and which paths and parameters were never tried with other values or accounts. Sends nothing. Look here to decide what to test next, and at the end to say what was left out.",
      input: { host: text("Only this host") },
      reach: "target",
      after: ["http_request", "crawl_site"],
      passive: true,
      sample: {},
      expect: /\d+ paths?\. Technology:|^Nothing is known yet/,
      shown: ({ host }) => host ?? "all hosts",
      run: showSurface,
    },
  ],
};
