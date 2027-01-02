// Tools that send many requests: crawling a site, finding paths that are not linked, and
// trying many values in one place.
import { randomBytes } from "node:crypto";
import { No } from "../reach.mjs";
import { DANGERS, LISTING, PATHS, isPasswordField, looksLikePasswords, valuesOf } from "./webapp-lists.mjs";
import { isApi, isAsset, mailsIn, readPage, readScript, visibleText, without } from "./webapp-page.mjs";
import {
  count,
  foldPath,
  gently,
  looksLikeChange,
  numbers,
  oneLine,
  readAddress,
  readPlace,
  record,
  requestOf,
  saysChange,
  send,
  techIn,
  trySend,
} from "./webapp-traffic.mjs";

const PATIENCE = 10_000; // ms per request when sending many

const rest = (list, most, what = "more") => (list.length > most ? [`… ${list.length - most} ${what}`] : []);
const some = (list, most, what) => [...list.slice(0, most), ...rest(list, most, what)];
/**
 * The set of words in a text. Words with digits are left out, because tokens and times
 * change by themselves.
 */
const plainWords = (text) =>
  new Set(
    text
      .slice(0, 50_000)
      .toLowerCase()
      .match(/(?<![a-z\d])[a-z]{3,30}(?![a-z\d])/g),
  );
const overlap = (a, b) => (a.size || b.size ? a.intersection(b).size / Math.max(a.size, b.size) : 1);
const section = (title, lines) => (lines.length ? `\n${title}\n${lines.join("\n")}` : "");
/**
 * Writes a single log entry for many requests, so that the log does not fill up. FUZZ marks
 * where they differ.
 */
const recordSummary = (ctx, tool, { method, url, headers = {}, body, session }, { status, length, text }) =>
  record(ctx, tool, {
    method,
    url,
    status,
    type: "",
    length,
    ms: 0,
    session,
    sent: { headers, body },
    headers: {},
    text,
  });

// --------------------------------------------------------------- crawl

const SAME_KIND = 3; // pages of the same kind, otherwise 1,000 products would use up the whole crawl
const MOST_LINKS = 5000;
const MOST_KEPT = 500; // max. entries of anything a page can list without limit
const LONGEST_PAGE = 2_000_000; // max. characters read per page

const paramsOn = (map, path, names) =>
  names.length && map.set(path, new Set([...(map.get(path) ?? []), ...names].slice(0, 60)));

/** One crawl of a site: what is still to visit, and what was found. */
class Walk {
  queue = [];
  later = []; // calls from scripts and other hosts in scope, visited after the links
  scripts = [];
  pages = [];
  calls = new Map(); // "POST /x" -> { method, path }
  forms = new Set();
  params = new Map(); // path -> parameter names
  comments = new Map(); // text -> page where it was found
  others = new Map(); // host out of scope -> number of links
  kinds = new Map(); // folded address -> number of pages
  skipped = new Set();
  named = []; // listed in robots.txt
  notes = new Set();
  sockets = new Set();
  tech = new Set();
  mails = new Set();
  #seen = new Set();

  constructor(ctx, start, session) {
    Object.assign(this, { ctx, start, session });
  }

  /** Shortens an address for display: without the host if it is the host of the crawl. */
  short(address) {
    return address.startsWith(`${this.start.origin}/`) ? address.slice(this.start.origin.length) : address;
  }

  /** Whether an address may be requested. If not, only its host is counted. */
  #isInside(url) {
    const isInside = this.ctx.target.includes(url.hostname);
    if (!isInside && (this.others.has(url.host) || this.others.size < MOST_KEPT))
      this.others.set(url.host, (this.others.get(url.host) ?? 0) + 1);
    return isInside;
  }

  /** Adds an address to a list, once. `label`: the text of the link. */
  add(address, { list = this.queue, label = "" } = {}) {
    const url = address && URL.parse(address, this.start);
    if (!url || !/^https?:$/.test(url.protocol) || url.username || !this.#isInside(url)) return;
    url.hash = "";
    if (this.#seen.has(url.href) || this.#seen.size > MOST_LINKS) return;
    this.#seen.add(url.href);
    paramsOn(this.params, this.short(url.origin + url.pathname), [...url.searchParams.keys()]);
    if (looksLikeChange(url.href) || saysChange(label)) this.skipped.add(this.short(url.href));
    else if (list === this.scripts) list.push(url.href);
    else if (!isAsset(url.href)) {
      const kind = `${url.host}${foldPath(url.pathname)}?${[...new Set(url.searchParams.keys())].sort()}`;
      this.kinds.set(kind, (this.kinds.get(kind) ?? 0) + 1);
      if (this.kinds.get(kind) <= SAME_KIND)
        (url.host === this.start.host ? list : this.later).push(url.href);
    }
  }

  async visit(address) {
    const answer = await trySend(
      this.ctx,
      "crawl_site",
      { url: address, session: this.session },
      { max: 4_000_000, timeout: PATIENCE, home: this.start.origin },
    );
    const { status, headers, type, text } = answer;
    const place = status >= 300 && status < 400 && headers.location;
    const isScript = /javascript|ecmascript/i.test(type) || /\.m?js$/i.test(address.split("?")[0]);
    const page =
      /html/i.test(type) || (!type && /^\s*</.test(text))
        ? readPage(text.slice(0, LONGEST_PAGE), address)
        : undefined;
    this.pages.push({
      address,
      n: answer.n,
      status,
      error: answer.error,
      title: page?.title ?? "",
      to: place,
      isScript,
    });
    if (!answer.error) for (const name of techIn({ headers, body: text })) this.tech.add(name);
    if (place) this.add(URL.parse(place, address)?.href);
    if (page && LISTING[3].test(text.slice(0, 5000)))
      this.notes.add(`${this.short(address)} lists the files of its folder.`);
    if (page) this.#readPage(page, address);
    else if (isScript && status < 400) this.#readScript(text, address);
    else this.#readData(text, address, answer.n);
    for (const mail of mailsIn(text)) if (this.mails.size < MOST_LINKS) this.mails.add(mail);
    return answer;
  }

  /** Reads files that are neither page nor script: a sitemap, an API description, or a source map. */
  #readData(text, address, n) {
    const start = text.slice(0, 2000);
    if (/<(?:urlset|sitemapindex)\b/i.test(start))
      for (const [, place] of text.matchAll(/<loc>\s{0,50}([^<\s]{1,2000})/gi)) this.add(place);
    if (/^\s*\{[^]*"(?:openapi|swagger)"\s{0,5}:/.test(start))
      this.notes.add(`${this.short(address)} describes an API. Read it with read_api_docs.`);
    const [, sources] =
      (/\.map$/.test(address) && text.match(/"sources"\s{0,5}:\s{0,5}\[([^\]]{1,200000})/)) || [];
    if (sources)
      this.notes.add(
        `${this.short(address)} (#${n}) is a source map, so the original source can be read: ${count(sources.split(",").length, "file")}.`,
      );
  }

  #readPage(page, address) {
    if (page.generator) this.tech.add(page.generator);
    for (const [link, label] of page.links) this.add(link, { label });
    for (const script of page.scripts) this.add(script, { list: this.scripts });
    for (const code of page.code) this.#readScript(code, address);
    for (const { method, path } of page.calls) this.#call(method, path, address);
    for (const text of page.comments)
      if (!this.comments.has(text) && this.comments.size < MOST_KEPT)
        this.comments.set(text, this.short(address));
    for (const { method, action, fields } of page.forms) {
      if (!action || this.forms.size >= MOST_KEPT) continue;
      const path = this.short(action);
      const inputs = fields
        .slice(0, 40)
        .map(({ name, type }) => (["text", "search"].includes(type) ? name : `${name} (${type})`));
      this.forms.add(`${method} ${path}: ${inputs.join(", ") || "no named fields"}`);
      paramsOn(
        this.params,
        path.split("?")[0],
        fields.map(({ name }) => name),
      );
      // Without its fields this is an ordinary page view. A form without fields would be submitted
      // by it, so it is skipped.
      if (method === "GET" && fields.length) this.add(action);
    }
  }

  #readScript(code, address) {
    const { calls, sockets, map } = readScript(code);
    for (const { method, path } of calls) this.#call(method, path, address);
    for (const socket of sockets) if (this.sockets.size < MOST_KEPT) this.sockets.add(socket);
    if (map && !map.startsWith("data:")) this.add(URL.parse(map, address)?.href, { list: this.scripts });
  }

  #call(method, path, address) {
    const url = URL.parse(path, address);
    if (!url || this.calls.size >= MOST_KEPT || !this.#isInside(url)) return;
    const shown = this.short(url.href.replace(/%7b/gi, "{").replace(/%7d/gi, "}"));
    this.calls.set(`${method} ${shown}`, { method, path: shown });
    paramsOn(this.params, shown.split("?")[0], [...url.searchParams.keys()]);
    if (!/[{}]|%7b/i.test(path) && (method === "GET" || (!method && isApi(path))))
      this.add(url.href, { list: this.later });
  }

  /** Reads the paths that robots.txt asks crawlers to avoid. */
  robots({ status, text }) {
    if (status !== 200 || /^\s*</.test(text)) return;
    for (const [, key, value] of text
      .slice(0, 200_000)
      .matchAll(/^[ \t]{0,20}(disallow|allow|sitemap)[ \t]{0,20}:[ \t]{0,20}(\S{1,500})/gim)) {
      if (key.toLowerCase() !== "sitemap") this.named.push(value);
      if (this.named.length < 200 && !/[*$]/.test(value)) this.add(value);
    }
  }
}

export async function crawl(ctx, { url, max_pages: wanted = 40, session }) {
  const most = Math.min(200, Math.max(1, wanted));
  const start = readPlace(url);
  const walk = new Walk(ctx, start, session);
  const run = gently(ctx);
  walk.robots(
    await send(ctx, "crawl_site", { url: new URL("/robots.txt", start).href, session }, { max: 500_000 }),
  );
  walk.add(start.href);
  walk.add(new URL("/sitemap.xml", start).href, { list: walk.later });
  let [pages, scripts] = [most, most];
  while (!run.why) {
    const next = walk.scripts.splice(0, Math.min(6, scripts));
    scripts -= next.length;
    for (const list of [walk.queue, walk.later]) {
      const links = list.splice(0, Math.min(6 - next.length, pages));
      pages -= links.length;
      next.push(...links);
    }
    if (!next.length) break;
    await run.each(next, (address) => walk.visit(address));
  }
  return describeWalk(walk, run.why, most);
}

function describeWalk(walk, why, most) {
  const {
    pages,
    calls,
    forms,
    params,
    comments,
    others,
    kinds,
    skipped,
    named,
    notes,
    sockets,
    tech,
    mails,
    queue,
    later,
    start,
  } = walk;
  const isGuess = ({ address, status }) => status === 404 && address === `${start.origin}/sitemap.xml`;
  const [scripts, visited] = [
    pages.filter(({ isScript }) => isScript),
    pages.filter((page) => !page.isScript && !isGuess(page)),
  ];
  const left = queue.length + later.length;
  const line = ({ address, status, title, to, error }) =>
    [
      status || "---",
      walk.short(address),
      title && `"${oneLine(title, 60)}"`,
      to && `-> ${oneLine(to, 120)}`,
      error,
    ]
      .filter(Boolean)
      .join(" ");
  const known = [...calls.values()]
    .filter(({ method, path }) => method || !calls.has(`GET ${path}`))
    .sort((a, b) => isApi(b.path) - isApi(a.path));
  const more = [...kinds]
    .filter(([, times]) => times > SAME_KIND)
    .map(
      ([kind, times]) => `${times - SAME_KIND} more like ${kind.replace(/\?$/, "").replace(start.host, "")}`,
    );
  const head = [
    `Walked through ${start.href}: ${count(visited.length, "page")} and ${count(scripts.length, "script")} (${numbers(pages.map(({ n }) => n))}).`,
    left && `${count(left, "link")} left${most < 200 ? "; raise max_pages to go on" : ""}.`,
    why && `${why}, so this is not all.`,
  ];
  return [
    head.filter(Boolean).join(" "),
    section("Pages", some(visited.map(line), 60)),
    section("Scripts", some(scripts.map(line), 15)),
    section(
      "Calls in scripts and tags (without a method: only the address was seen)",
      some(
        known.map(({ method, path }) => oneLine(`${method} ${path}`, 200)),
        60,
      ),
    ),
    section(
      "Forms (never sent)",
      some(
        [...forms].map((form) => oneLine(form, 300)),
        30,
      ),
    ),
    section(
      "Parameters",
      some(
        [...params].map(([path, names]) => oneLine(`${path}: ${[...names].join(", ")}`, 300)),
        40,
      ),
    ),
    section("WebSockets", some([...sockets], 10)),
    section("Named in robots.txt", some([...new Set(named)], 20)),
    section("Worth a look", [...notes]),
    section(
      "Comments in pages",
      some(
        [...comments].map(([text, page]) => `${page}: ${oneLine(text, 200)}`),
        12,
      ),
    ),
    section("Not opened, because they look like they change something", some([...skipped], 15)),
    section("Not opened, more of the same", some(more, 10)),
    section(
      "Named hosts out of scope",
      some(
        [...others].sort((a, b) => b[1] - a[1]).map(([host, times]) => `${host} (${times})`),
        15,
      ),
    ),
    `\nTechnology: ${[...tech].slice(0, 12).join(", ") || "nothing named itself"}`,
    `Mail addresses: ${mails.size}`,
  ]
    .filter(Boolean)
    .join("\n");
}

// ---------------------------------------------------------- find paths

const MARK = "FUZZ";
// At most 400 requests, together with the first two.
const MOST_PATHS = 360;
const MOST_TWINS = 38;
const madeUp = () => `mr${randomBytes(6).toString("hex")}`;

function namesOf({ list: name, words = [], extensions = [] }) {
  const own = words.map((word) => word.trim().replace(/^\/+/, "").slice(0, 300)).filter(Boolean);
  if (!own.length) name ??= "common";
  const endings = extensions
    .map((ending) => ending.replace(/^\./, ""))
    .filter((ending) => /^[\w~]{1,12}$/.test(ending));
  const withEndings = (word) => [
    word,
    ...(/[./]$|\.\w{1,12}$/.test(word) ? [] : endings.map((ending) => `${word}.${ending}`)),
  ];
  return {
    names: [...new Set([...own, ...(PATHS[name] ?? [])].flatMap(withEndings))],
    from: [name && `the list "${name}"`, own.length && "words of its own"].filter(Boolean).join(" and "),
  };
}

/**
 * Builds a similar path that cannot exist, in the same folder and with the same extension,
 * because servers treat .x, x.php and x/ differently.
 */
function twinOf(name) {
  const folders = name.replace(/\/$/, "").split("/");
  const last = folders.pop();
  const like = last.startsWith(".") ? `.${MARK}` : `${MARK}${last.match(/\..*$/s)?.[0] ?? ""}`;
  return [...folders, like].join("/") + (name.endsWith("/") ? "/" : "");
}

/** What identifies a page. `own` holds the words of its address, which the page may repeat. */
const gistOf = ({ status, text, headers, length, error }, name) => ({
  status,
  length,
  own: plainWords(name),
  words: plainWords(text),
  title: plainWords(/<title[^>]{0,100}>([^<]{0,300})/i.exec(text)?.[1] ?? ""),
  place: String(headers.location ?? "")
    .split("?")[0]
    .replaceAll(name, ""),
  isGone: Boolean(error) || status === 404 || status === 410,
});
/**
 * Whether two paths returned the same page, ignoring their own names in it. `least`: the
 * share of words that has to match.
 */
function isAlike(a, b, least) {
  if (a.status !== b.status || a.place !== b.place) return false;
  const own = a.own.union(b.own);
  if (overlap(a.title.difference(own), b.title.difference(own)) < 1) return false;
  const [one, two] = [a.words.difference(own), b.words.difference(own)];
  const gap = one.size ? 200 + 0.2 * Math.max(a.length, b.length) : 64; // without words, only the length can be compared
  return Math.abs(a.length - b.length) <= gap && overlap(one, two) >= least;
}

/** Returns the entry of DANGERS for a path that answered, if its content confirms it. */
function dangerOf(name, { status, bytes }) {
  if (status !== 200 && status !== 206) return undefined;
  const content = bytes.subarray(0, 5000).toString("latin1");
  const [, how, why] =
    [...DANGERS, LISTING].find(([pattern, , , proof]) => pattern.test(name) && proof.test(content)) ?? [];
  return how && { how, why };
}

export async function findPaths(ctx, { url, list, words, extensions, session }) {
  const base = readAddress(url);
  base.search = "";
  const folder = base.pathname.slice(0, base.pathname.lastIndexOf("/") + 1);
  if (base.pathname.slice(folder.length).includes(".")) base.pathname = folder; // the path is a file, such as /app/index.php
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  const { names, from } = namesOf({ list, words, extensions });
  const address = (name) => new URL(`./${name}`, base).href;
  const isFine = (name) => address(name).startsWith(base.origin) && !looksLikeChange(address(name));
  const wanted = names.filter(isFine).slice(0, MOST_PATHS);
  if (!wanted.length)
    throw new No(
      "There is no path left to look for. Words that change something, such as logout or delete, are left out.",
    );

  let asked = 0;
  const ask = (name, how = trySend) => {
    asked++;
    return how(
      ctx,
      "find_paths",
      { url: address(name), session },
      { max: 100_000, timeout: PATIENCE, keep: false, learn: false },
    );
  };
  const missing = [];
  for (const name of [madeUp(), madeUp() + madeUp()]) missing.push(gistOf(await ask(name, send), name)); // throws if the target is out of scope or down
  // Pages with random parts differ between requests. Allow at least that much difference.
  const least = Math.max(0.5, Math.min(0.95, overlap(missing[0].words, missing[1].words) - 0.03));
  const twins = new Map();
  const isMissing = async (gist, name) => {
    if (gist.isGone || missing.some((other) => isAlike(gist, other, least))) return true;
    const twin = twinOf(name);
    if (!twins.has(twin) && twins.size < MOST_TWINS) {
      const other = twin.replace(MARK, madeUp());
      twins.set(
        twin,
        ask(other).then((answer) => gistOf(answer, other)),
      );
    }
    return isAlike(gist, (await twins.get(twin)) ?? missing[0], least);
  };

  const run = gently(ctx);
  const [found, absent] = [[], []];
  await run.each(wanted, async (name) => {
    const answer = await ask(name);
    const gist = gistOf(answer, name);
    if (answer.error) return answer;
    if (await isMissing(gist, name)) absent.push(name);
    else found.push({ name, answer, gist, danger: dangerOf(name, answer) });
    return answer;
  });
  found.sort((a, b) => wanted.indexOf(a.name) - wanted.indexOf(b.name));

  // Many paths with the same page are a catch-all route, not separate results.
  const groups = [];
  for (const one of found) {
    const group =
      !one.danger && groups.find(([first]) => !first.danger && isAlike(first.gist, one.gist, least));
    group ? group.push(one) : groups.push([one]);
  }
  const crowds = groups.filter((group) => group.length > 5);
  const single = groups.filter((group) => group.length <= 5).flat();
  for (const { answer } of [...single, ...crowds.map(([first]) => first)])
    answer.n = record(ctx, "find_paths", { ...answer, text: answer.text.slice(0, 20_000) });
  const usual = missing[0];
  const text = `${asked} requests. These ${absent.length} paths answered like one that does not exist: ${absent.join(" ")}`;
  recordSummary(ctx, "find_paths", { method: "GET", url: base.href + MARK, session }, { ...usual, text });
  const left = names.length - wanted.length;
  const head = [
    `${base.href}: ${found.length} of ${wanted.length} paths are there. ${asked} requests with ${from}. A path that does not exist gets ${usual.status}${usual.place ? ` to ${oneLine(usual.place, 100)}` : ""}, ${count(usual.length, "byte")}.`,
    ...(left
      ? [`${count(left, "word")} left out (at most ${MOST_PATHS} at once, and none that changes something).`]
      : []),
    ...(run.why ? [`${run.why} after ${absent.length + found.length} of them, so this is not all.`] : []),
  ].join(" ");
  return describePaths(head, single, crowds, base.pathname);
}

const RANK = ["critical", "high", "medium", "low"];

function describePaths(head, single, crowds, folder) {
  const about = ({ name, answer: { n, status, length, cut, text, headers } }) => {
    const title = /<title[^>]{0,100}>([^<]{1,300})/i.exec(text)?.[1];
    return [
      `${status} ${folder}${name} (#${n}, ${cut ? "over " : ""}${count(length, "byte")})`,
      title && `"${oneLine(title, 60)}"`,
      headers.location && `-> ${oneLine(headers.location, 120)}`,
    ]
      .filter(Boolean)
      .join(" ");
  };
  const open = single
    .filter(({ danger }) => danger)
    .sort((a, b) => RANK.indexOf(a.danger.how) - RANK.indexOf(b.danger.how));
  return [
    head,
    section(
      "Should not be open (leads; the content fits)",
      some(
        open.map((one) => `- ${one.danger.how}: ${about(one)}. ${one.danger.why}.`),
        50,
      ),
    ),
    section(
      "Also there",
      some(
        single.filter(({ danger }) => !danger).map((one) => `- ${about(one)}`),
        60,
      ),
    ),
    section(
      "The same page for many paths, so probably none of them is real",
      crowds.map(
        (group) =>
          `- ${about(group[0])}: ${group.length} paths, such as ${group
            .slice(0, 6)
            .map(({ name }) => name)
            .join(", ")}`,
      ),
    ),
    single.length || crowds.length ? "\nhttp_history shows each answer by its number." : "",
  ]
    .filter(Boolean)
    .join("\n");
}

// ---------------------------------------------------------------- fuzz

const MOST_EXAMPLES = 25;
const MOST_MARKS = 20;

/** Existing percent-encoding is kept as it is. */
const forUrl = (value, isPath) => {
  const text = value
    .toWellFormed()
    .replace(/%(?![\da-f]{2})/gi, "%25")
    .replace(/[^\w.~!*'()%,;:@/$-]/gu, encodeURIComponent);
  return isPath && text.includes("..") ? text.replaceAll("/", "%2f") : text; // otherwise URL normalization would remove the ".."
};

/** Whether a position in a JSON text is inside a string. */
function isQuoted(json, at) {
  let inside = false;
  for (let i = 0; i < at; i++) {
    if (json[i] === "\\") i++;
    else if (json[i] === '"') inside = !inside;
  }
  return inside;
}

function fillBody(body, type, value) {
  if (/json/i.test(type))
    return body.replaceAll(MARK, (_, at) =>
      isQuoted(body, at) ? JSON.stringify(value).slice(1, -1) : value,
    );
  return body.replaceAll(MARK, () => (/x-www-form-urlencoded/i.test(type) ? forUrl(value) : value));
}

/**
 * Puts one value in every marked place of the request, or returns undefined if the value is
 * not allowed there.
 */
function fill({ method, url, headers, body, session }, value) {
  const [before, query] = [url.split("?")[0], url.split("?").slice(1).join("?")];
  const inHeaders = method.includes(MARK) || Object.values(headers).some((text) => text.includes(MARK));
  if (inHeaders && /[^\t\x20-\x7e\x80-\xff]/.test(value)) return undefined;
  if (method.includes(MARK) && !/^[A-Z][A-Z\d_-]{0,19}$/i.test(value)) return undefined;
  return {
    method: method.replaceAll(MARK, () => value.toUpperCase()),
    url:
      before.replaceAll(MARK, () => forUrl(value, true)) +
      (query ? `?${query.replaceAll(MARK, () => forUrl(value))}` : ""),
    headers: Object.fromEntries(
      Object.entries(headers).map(([name, text]) => [name, text.replaceAll(MARK, () => value)]),
    ),
    body: body && fillBody(body, headers["content-type"] ?? "", value),
    session,
  };
}

const UPLOAD_FIELD = /name="([^"]{1,100})"[^\n]{0,200}\r?\n\r?\n([^\r\n]{0,200})/g;
const JSON_FIELD = /"([^"\\]{1,100})"\s{0,20}:\s{0,20}"?([^",}\]]{0,200})/g; // a regex, because an unquoted FUZZ makes the JSON invalid

/** Yields the fields of a body as [name, value], at any depth. */
function* fieldsIn(body) {
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    const pattern = /name="/.test(body) ? UPLOAD_FIELD : /^\s*[{[]/.test(body) ? JSON_FIELD : undefined;
    return yield* pattern
      ? Array.from(body.matchAll(pattern), ([, name, value]) => [name, value])
      : new URLSearchParams(body);
  }
  const open = [["", data]];
  while (open.length) {
    const [name, value] = open.pop();
    if (value && typeof value === "object")
      for (const [key, inner] of Object.entries(value)) open.push([Array.isArray(value) ? name : key, inner]);
    else yield [name, String(value)];
  }
}

function fieldsOf({ url, headers: { cookie = "", ...headers }, body = "" }) {
  const cookies = cookie.split(";").map((pair) => pair.trim().split("="));
  return [...new URL(url).searchParams, ...Object.entries(headers), ...cookies, ...fieldsIn(body)];
}
const BESIDE_PASSWORD =
  /(?:passw\w{0,10}|passphrase|passcode|pwd|\bpin|\botp)["'\]\\]{0,6}\s{0,5}[:=>]\s{0,5}["'\\]{0,4}FUZZ/i; // for GraphQL, XML and other formats

/**
 * Refuses password guessing. This tool finds weaknesses in how values are handled and is not
 * for getting into accounts.
 */
function assertNoGuessing(request, values) {
  const fields = fieldsOf(request);
  const marked = fields.filter(([, value = ""]) => value.includes(MARK)).map(([name]) => name);
  const isLoginPlace = marked.some(
    (name) => isPasswordField(name) || /^(?:proxy-)?authorization$/.test(name),
  );
  if (isLoginPlace || BESIDE_PASSWORD.test(`${request.url}\n${request.body ?? ""}`))
    throw new No("FUZZ stands where a password or code goes. This tool does not guess logins.");
  if (looksLikePasswords(values))
    throw new No("Those values look like a list of passwords. This tool does not guess logins.");
  const password = fields.find(([name, value]) => isPasswordField(name) && value && value.length < 20);
  if (password && marked.some((name) => /user|name|mail|login|account|phone|member|customer/i.test(name))) {
    throw new No(
      "That would try one password on many accounts. To see whether the answers tell which names exist, use a password that nobody has: a random one with 20 characters or more.",
    );
  }
}

/** Builds the request for a call, with FUZZ where the values go. */
export function fuzzRequest(ctx, args) {
  const request = requestOf(ctx, args);
  const marks = () =>
    [request.method, request.url, request.body ?? "", ...Object.values(request.headers)]
      .join("\n")
      .split(MARK).length - 1;
  if (args.set === "methods") {
    if (marks()) throw new No('With the set "methods", the method is what changes. Leave out FUZZ.');
    request.method = MARK;
  }
  if (!marks() && args.set === "content types") request.headers["content-type"] = MARK;
  if (!marks()) throw new No("Write FUZZ where the values should go: in the url, a header or the body.");
  if (marks() > MOST_MARKS) throw new No(`FUZZ stands in more than ${MOST_MARKS} places.`);
  const { values, name, left } = valuesOf(args);
  assertNoGuessing(request, values);
  return { request, values, name, left };
}

/** Returns the text of a response from the first word that differs from the usual one. */
function saysElse(text, usual) {
  const [words, known] = [visibleText(text), visibleText(usual)].map((one) =>
    one.slice(0, 20_000).split(/\s+/),
  );
  const at =
    text === usual
      ? 0
      : Math.max(
          0,
          words.findIndex((word, i) => word !== known[i]),
        );
  return `${at ? "… " : ""}${oneLine(words.slice(at).join(" ")) || "(empty)"}`;
}

const near = (a, b, least) => Math.abs(a - b) <= Math.max(least, 0.03 * Math.max(a, b));

function kindOf({ status, text, headers }, value) {
  const rest = without(text, value);
  const place = without(String(headers.location ?? ""), value).split("?")[0];
  return {
    status,
    place,
    size: rest.length,
    words: rest.match(/\S{1,1000}/g)?.length ?? 0,
    gist: plainWords(rest),
  };
}

/** "Unknown user" and "Wrong password" have almost the same length, so the words are compared as well. */
const isSameKind = (a, b) =>
  a.status === b.status &&
  a.place === b.place &&
  near(a.size, b.size, 20) &&
  near(a.words, b.words, 3) &&
  overlap(a.gist, b.gist) >= 0.5;

export async function fuzz(ctx, { request, values, name, left }) {
  const run = gently(ctx);
  const groups = [];
  const times = [];
  const requests = values.map((value) => [value, fill(request, value)]).filter(([, filled]) => filled);
  const order = new Map(requests.map(([value], n) => [value, n])); // answers arrive in any order
  const inOrder = (a, b) => order.get(a) - order.get(b);
  await run.each(requests, async ([value, filled]) => {
    const answer = await trySend(ctx, "fuzz_request", filled, {
      max: 200_000,
      timeout: PATIENCE,
      keep: false,
      learn: false,
    });
    const seen = kindOf(answer, value);
    let group = groups.find((other) => isSameKind(other, seen));
    if (!group)
      groups.push(
        (group = {
          ...seen,
          values: [],
          error: answer.error,
          example: groups.length < MOST_EXAMPLES ? answer : undefined,
          of: value,
        }),
      );
    else if (group.example && inOrder(value, group.of) < 0)
      Object.assign(group, { example: answer, of: value });
    group.values.push(value);
    times.push([answer.ms, value]);
    return answer;
  });
  for (const group of groups) group.values.sort(inOrder);
  groups.sort((a, b) => b.values.length - a.values.length || inOrder(a.values[0], b.values[0]));
  for (const { example } of groups)
    if (example && !example.error) example.n = record(ctx, "fuzz_request", example);

  const show = (value) => JSON.stringify(value.length > 60 ? `${value.slice(0, 60)}…` : value);
  const describe = ({ status, size, words, values: all, example, error, of, place }) => {
    const some = `${all.slice(0, 8).map(show).join(", ")}${all.length > 8 ? ", …" : ""}`;
    if (error) return `${all.length} x no answer (${error}): ${some}`;
    const looks = [
      `${all.length} x ${status}`,
      `about ${count(size, "character")}`,
      count(words, "word"),
      place && `to ${oneLine(place, 100)}`,
    ]
      .filter(Boolean)
      .join(", ");
    return `${looks}: ${some}${example ? `\n   ${show(of)} is #${example.n}: ${saysElse(example.text, groups[0].example?.text ?? "")}` : ""}`;
  };
  const sent = times.length;
  times.sort(([a], [b]) => a - b);
  const [[middle], [longest, slowest]] = [times[sent >> 1] ?? [0], times.at(-1) ?? [0]];
  const shy = values.length - requests.length;
  const report = [
    `${count(sent, "request")} with ${name} in place of FUZZ: ${request.method} ${request.url}. ${groups.length === 1 ? "All answers look the same." : `${groups.length} kinds of answers, the usual one first.`}`,
    ...groups.slice(0, 20).map((group, i) => `${i + 1}. ${describe(group)}`),
    ...rest(groups, 20, "more kinds. So many mean that the page changes by itself, or shows the value"),
    ...(longest > 1000 && longest > 5 * middle
      ? [`Slowest: ${show(slowest)} took ${longest} ms, the usual is ${middle} ms.`]
      : []),
    ...(left ? [`${left} values were left out: at most 300 at once.`] : []),
    ...(shy ? [`${shy} values were left out, because they cannot stand in a header or a method.`] : []),
    ...(run.why ? [`${run.why} after ${sent} of ${requests.length}, so this is not all.`] : []),
  ].join("\n");
  const n = recordSummary(ctx, "fuzz_request", request, {
    status: groups[0]?.status ?? 0,
    length: groups[0]?.size ?? 0,
    text: report,
  });
  return `${report}\nThe log keeps one example of each kind and this summary as #${n}.`;
}
