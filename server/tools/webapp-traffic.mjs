// The log of requests and responses, the logins of test accounts, and the one function in
// this pack that sends requests. The log stays on this computer.
import net from "node:net";
import { No } from "../reach.mjs";
import { decodeBytes } from "./charset.mjs";

const LONGEST_BODY = 200_000; // max. characters of a response body in the log
const LOG_LIMIT = 150_000_000; // characters; above this, bodies are shortened so that the log stays readable
const AT_HAND = 10_000_000; // characters of the newest entries kept in memory
const MOST_COOKIES = 100;
const MOST_SESSIONS = 50;
const AT_ONCE = 6;
export const LONGEST_RUN = 100_000; // ms; after that a tool returns what it has so far
const REDIRECTS = [301, 302, 303, 307, 308];
const READING = ["GET", "HEAD", "OPTIONS"];
export const SIGNED_OUT = "none"; // stands for "no session"

const LOCAL = /^(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])$/;
export const isLocal = (host) => LOCAL.test(host);

// ----------------------------------------------------------------- log

const fileOf = (id) => `traffic/${id}.jsonl`;

/** Every request of an engagement, oldest first. */
export const traffic = (store, engagementId) => store.lines(fileOf(engagementId));

const weigh = ({ request, response }) => 1000 + (request.body?.length ?? 0) + response.body.length;

/** The part of the log that is in memory. Numbering continues where an earlier run of the app stopped. */
function logOf({ memory, app, engagement }) {
  if (!memory.has("traffic")) {
    const before = traffic(app.store, engagement.id);
    memory.set("traffic", {
      last: before.at(-1)?.n ?? 0,
      size: before.reduce((sum, entry) => sum + weigh(entry), 0),
      newest: new Map(),
      held: 0,
    });
  }
  return memory.get("traffic");
}

/** Writes a response of `send` to the log. -> its number */
export function record(
  ctx,
  tool,
  { method, url, status, type, length, ms, session: name, sent, headers, text },
) {
  const log = logOf(ctx);
  const session = name && name !== SIGNED_OUT ? name : null;
  const request = { headers: sent.headers, body: sent.body ?? "" };
  const response = { headers, body: text.slice(0, log.size > LOG_LIMIT ? 2000 : LONGEST_BODY) };
  const entry = {
    n: ++log.last,
    at: Date.now(),
    task: ctx.task.id,
    lane: ctx.lane.key,
    tool,
    method,
    url,
    status,
    type,
    length,
    ms,
    session,
    request,
    response,
  };
  ctx.app.store.append(fileOf(ctx.engagement.id), entry);
  log.newest.set(entry.n, entry);
  log.size += weigh(entry);
  log.held += weigh(entry);
  for (const [n, old] of log.newest) {
    if (log.held <= AT_HAND) break;
    log.newest.delete(n);
    log.held -= weigh(old);
  }
  return entry.n;
}

export function entryOf(ctx, n) {
  const entry =
    logOf(ctx).newest.get(n) ?? traffic(ctx.app.store, ctx.engagement.id).find((other) => other.n === n);
  if (!entry) throw new No(`There is no request #${n}. http_history lists them.`);
  return entry;
}

// ------------------------------------------------------------- addresses

/** Parses and normalizes an address from a model or a page. */
export function readAddress(text, base) {
  const url = URL.parse(text.trim(), base);
  if (!url || !["http:", "https:"].includes(url.protocol))
    throw new No(`"${text.slice(0, 100)}" is not a complete address. Start it with http:// or https://.`);
  if (url.username || url.password)
    throw new No(
      "Leave the login out of the address, because addresses are shown everywhere. Put it into a header or a session.",
    );
  if (url.href.length > 10_000) throw new No("That address is longer than 10,000 characters.");
  url.hash = "";
  return url;
}

function readMethod(given) {
  const method = (given ?? "GET").trim().toUpperCase();
  if (!/^[A-Z][A-Z\d_-]{0,19}$/.test(method) || method === "CONNECT")
    throw new No(`"${method.slice(0, 40)}" is not a method this tool can send.`);
  return method;
}

// The length of a request is calculated here. A wrong one could hide a second request in the
// body of the first (request smuggling).
const FRAMING = ["content-length", "transfer-encoding", "trailer"];

/**
 * Validates headers from a model and converts their names to lower case. None of them can
 * inject a second header or request.
 */
export function readHeaders(given) {
  if (given == null) return {};
  if (typeof given !== "object" || Array.isArray(given))
    throw new No('Write headers as an object, for example {"accept": "application/json"}.');
  return Object.fromEntries(
    Object.entries(given).map(([name, value]) => {
      if (!/^[\w!#$%&'*+.^`|~-]{1,100}$/.test(name.trim()))
        throw new No(`"${name.slice(0, 60)}" is not a header name.`);
      if (FRAMING.includes(name.trim().toLowerCase()))
        throw new No(`"${name}" cannot be set, because the length of a request is worked out here.`);
      const text = String(value ?? "");
      if (/[^\t\x20-\x7e\x80-\xff]/.test(text))
        throw new No(
          `The header "${name}" holds a line break or another character that a header cannot have.`,
        );
      return [name.trim().toLowerCase(), text];
    }),
  );
}

/**
 * One server can host many sites and picks one by the Host header, so this name has to be in
 * scope as well.
 */
export function checkHost(host, target) {
  const [, name = ""] = host.match(/^(\[[\da-f:.]{2,45}\]|[\w.-]{1,253})(?::\d{1,5})?$/i) ?? [];
  if (/(?:^|\.)(?:example|invalid|test)$/i.test(name) || target.includes(name)) return;
  throw new No(
    `The Host header names "${host.slice(0, 100)}", which is not in scope. To see how the target treats a wrong name, use a made-up one such as check.example.`,
  );
}

const CHANGES = new RegExp(
  `(?:^|[^a-z])(?:${[
    "(?:log|sign)[-_ +]?(?:out|off)|unsubscribe|deactivate|disable|cancel|revoke|reset",
    "delete|destroy|remove|erase|purge|wipe|uninstall|terminate|shut-?down|reboot|restart",
    "mutation(?=[\\s+({%])", // GraphQL in a URL
    "abmelden|ausloggen|l(?:oe|ö|%c3%b6)sch|d(?:e|é|%c3%a9)connexion|supprimer|cerrar[-_ +]?sesi|eliminar|borrar", // the same words in other languages
  ].join("|")})(?!d\\b|led\\b|lation)`,
  "i",
);
/** Whether a URL or button text contains a word that suggests a change. */
export const saysChange = (text) => CHANGES.test(text.replace(/([a-z])([A-Z])/g, "$1-$2"));
/** A link that probably changes something when it is opened, such as /logout or ?action=delete. */
export function looksLikeChange(address) {
  const { pathname, search } = URL.parse(address) ?? { pathname: address, search: "" };
  return saysChange(pathname + search);
}
/** Parses an address that a tool opens without asking, so it must not look like it changes something. */
export function readPlace(text) {
  const url = readAddress(text);
  if (looksLikeChange(url.href))
    throw new No(
      "That address looks like it changes something when it is opened. Choose an ordinary page, or use http_request.",
    );
  return url;
}

/** Whether a header overrides the method. Some servers follow it. */
const hidesMethod = (headers) =>
  Object.entries(headers).some(
    ([name, value]) =>
      /^x-(?:http-)?method(?:-override)?$/i.test(name) &&
      !READING.includes(String(value).trim().toUpperCase()),
  );
/**
 * Whether a request can be sent without asking. A GET with a body needs a question, because
 * some servers read the body as a separate request.
 */
export const onlyReads = ({ method, url, headers = {}, body }) =>
  READING.includes(method) && !body && !looksLikeChange(url) && !hidesMethod(headers);

const ID =
  /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?=[a-f]*\d)[0-9a-f]{16,}|(?=[a-z]*\d[a-z]*\d)[a-z\d]{20,}|FUZZ)$/i;
/** Replaces ids in a path, so that /notes/12 and /notes/13 are the same. */
export const foldPath = (path) =>
  path
    .split("/")
    .map((part) => (ID.test(part) ? "{id}" : part))
    .join("/");

// --------------------------------------------------------------- secrets

const LOGIN =
  /^(?!(?:www|proxy)-authenticate$)(?:cookie|set-cookie|[\w-]{0,60}(?:auth|token|api-?key|secret|session|jwt|csrf|xsrf|password)[\w-]{0,60})$/i;
export const isLogin = (header) => LOGIN.test(header);

/**
 * Shows just enough of a secret to tell it from others. If the app has a placeholder for it,
 * that is added, so it can be used in calls.
 */
function hide(value, shield) {
  if (!value) return "(empty)";
  const name = shield.mask(value);
  return `${value.length > 12 ? value.slice(0, 4) : ""}… (${count(value.length, "character")})${name.startsWith("[[masked-") ? ` ${name}` : ""}`;
}

export function hidePair(pair, shield) {
  const at = pair.indexOf("=") + 1;
  return at ? `${pair.slice(0, at)}${hide(pair.slice(at), shield)}` : hide(pair, shield);
}

function hideHeader(name, line, shield) {
  if (name === "cookie")
    return line
      .split(/;\s*/)
      .map((pair) => hidePair(pair, shield))
      .join("; ");
  if (name === "set-cookie")
    return line
      .split(";")
      .map((part, i) => (i ? part : hidePair(part, shield)))
      .join(";");
  const [, scheme = "", value] = line.match(/^((?:Basic|Bearer|Digest|Token|JWT)\s+)?([^]*)$/i);
  return scheme + hide(value, shield);
}

/** One line per header, with logins masked. */
export const headerLines = (headers, shield) =>
  Object.entries(headers).flatMap(([name, value]) =>
    [value].flat().map((line) => `${name}: ${LOGIN.test(name) ? hideHeader(name, line, shield) : line}`),
  );

// -------------------------------------------------------------- sessions

/** Returns a named test account: { headers, cookies }. A new name starts empty. */
export function sessionOf({ memory }, name) {
  const id = (name ?? "").trim().slice(0, 60);
  if (!id || id === SIGNED_OUT) return undefined;
  if (!memory.has("sessions")) memory.set("sessions", new Map());
  const sessions = memory.get("sessions");
  if (!sessions.has(id)) {
    if (sessions.size >= MOST_SESSIONS)
      throw new No(`There are ${MOST_SESSIONS} sessions already. Use one of them.`);
    sessions.set(id, { headers: {}, cookies: [] });
  }
  return sessions.get(id);
}

export const isEmpty = (session) => !session?.cookies.length && !Object.keys(session?.headers ?? {}).length;

/**
 * Adds cookies written as "a=1; b=2". Their host is unknown, so they are sent to every host
 * the session is used with.
 */
export function addCookies(session, text) {
  for (const pair of text.replace(/^cookie:/i, "").split(";")) {
    const at = pair.indexOf("=");
    if (!pair.trim()) continue;
    if (at < 1 || /[^\x20-\x7e]/.test(pair)) throw new No(`Write cookies as "name=value; other=value".`);
    const cookie = {
      name: pair.slice(0, at).trim(),
      value: pair.slice(at + 1).trim(),
      domain: "",
      path: "/",
    };
    session.cookies = [...session.cookies.filter(({ name }) => name !== cookie.name), cookie].slice(
      -MOST_COOKIES,
    );
  }
}

/** Processes a Set-Cookie header the way a browser does. */
export function takeCookie(session, line, url) {
  const [pair, ...rest] = line.slice(0, 8000).split(";");
  const at = pair.indexOf("=");
  const [name, value] = [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
  if (at < 1 || /[^\x20-\x7e]/.test(name + value)) return;
  const has = new Map(
    rest
      .map((part) => part.split("="))
      .map(([key, ...more]) => [key.trim().toLowerCase(), more.join("=").trim()]),
  );
  const wide = has.get("domain")?.replace(/^\./, "").toLowerCase();
  // A site may set cookies for its parent domain, but not for other sites or a whole top-level
  // domain.
  if (
    wide &&
    wide !== url.hostname &&
    (!url.hostname.endsWith(`.${wide}`) || !wide.includes(".") || net.isIP(url.hostname))
  )
    return;
  const domain = wide || url.hostname;
  const path = has.get("path")?.startsWith("/")
    ? has.get("path")
    : url.pathname.replace(/\/[^/]*$/, "") || "/";
  const age = has.get("max-age");
  const when = /^-?\d{1,12}$/.test(age ?? "")
    ? Date.now() + age * 1000
    : Date.parse(has.get("expires") ?? "");
  const until = Number.isNaN(when) ? Infinity : when;
  const isOver = until <= Date.now();
  session.cookies = session.cookies.filter(
    (other) =>
      other.name !== name || (other.domain ? other.domain !== domain || other.path !== path : !isOver),
  );
  if (!isOver)
    session.cookies = [
      ...session.cookies,
      { name, value, domain, path, until, isWide: Boolean(wide), isSecure: has.has("secure") },
    ].slice(-MOST_COOKIES);
}

const fits = ({ domain, path, until = Infinity, isWide, isSecure }, { hostname, pathname, protocol }) =>
  until > Date.now() &&
  (!domain || hostname === domain || (isWide && hostname.endsWith(`.${domain}`))) &&
  (pathname === path ||
    (pathname.startsWith(path) && (path.endsWith("/") || pathname[path.length] === "/"))) &&
  (!isSecure || protocol === "https:" || isLocal(hostname));

/**
 * The cookies a browser would send to this address. Cookies set by the site take precedence
 * over those added by hand.
 */
function cookieFor({ cookies }, url) {
  const all = cookies.filter((cookie) => fits(cookie, url)).sort((a, b) => b.path.length - a.path.length);
  const set = new Set(all.flatMap(({ name, domain }) => (domain ? [name] : [])));
  return all
    .filter(({ name, domain }) => domain || !set.has(name))
    .map(({ name, value }) => `${name}=${value}`)
    .join("; ");
}

/** Merges the headers and cookies of the account with those of the request, which take precedence. */
export function withLogin(session, url, headers) {
  const cookie = session && cookieFor(session, url);
  return { ...session?.headers, ...(cookie && { cookie }), ...headers };
}

// ----------------------------------------------------- what a call describes

/** The headers of an earlier request, without its login if a different account sends it now. */
function headersAgain(ctx, before, session) {
  const { headers } = before.request;
  const account = before.session && sessionOf(ctx, before.session);
  const isSame = session == null || session === before.session;
  // After a restart of the app the account is empty, and its login is only in the log.
  if (isSame && isEmpty(account)) return { ...headers };
  const own = ["cookie", ...Object.keys(account?.headers ?? {})]; // replaced by the current login of the account
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !own.includes(name) && (isSame || !LOGIN.test(name))),
  );
}

const typeOf = (body) =>
  /^\s*[{[]/.test(body)
    ? "application/json"
    : /^[^=&\s<]{1,200}=/.test(body)
      ? "application/x-www-form-urlencoded"
      : /^\s*</.test(body)
        ? "application/xml"
        : "text/plain";

/**
 * Builds the request for a call: an earlier one (`from`), one from the arguments, or an
 * earlier one with changes.
 */
export function requestOf(ctx, { from, url, method, headers, body, session }) {
  const before = from == null ? undefined : entryOf(ctx, from);
  if (!before && !url) throw new No('Give a url, or "from" with the number of an earlier request.');
  if (body?.length > LONGEST_BODY)
    throw new No(`The body is longer than ${LONGEST_BODY.toLocaleString("en")} characters.`);
  const request = {
    method: readMethod(method ?? before?.method ?? (body ? "POST" : "GET")),
    url: readAddress(url || before.url, before?.url).href,
    headers: before ? headersAgain(ctx, before, session) : {},
    body: body || undefined,
    session: session ?? before?.session ?? undefined,
  };
  if (body == null && before?.request.body && !(method && READING.includes(request.method)))
    request.body = before.request.body;
  for (const [name, value] of Object.entries(readHeaders(headers))) {
    if (value) request.headers[name] = value;
    else delete request.headers[name]; // an empty value removes a header
  }
  if (!request.body) delete request.headers["content-type"];
  else request.headers["content-type"] ??= typeOf(request.body);
  return request;
}

// --------------------------------------------------------------- sending

const TROUBLES = [
  [/ECONNREFUSED/, "nothing listens there (connection refused)"],
  [/ECONNRESET|EPIPE|socket hang up/, "the connection was closed before an answer came"],
  [/HEADER_OVERFLOW/, "the headers of its answer are larger than 16 KB"],
  [/HPE_/, "its answer is not proper HTTP"],
  [/EPROTO|_SSL_|_TLS_/, "the encrypted connection failed, so perhaps it speaks http:// and not https://"],
];
const plain = (error) =>
  TROUBLES.find(([pattern]) => pattern.test(`${error.code} ${error.message}`))?.[1] ?? error.message;

const TEXT =
  /^(?:text\/|application\/(?:[\w.+-]{0,80}(?:json|xml|javascript|ecmascript|yaml|graphql|sql)|x-www-form-urlencoded)|image\/svg)/i;
const BINARY =
  /^(?:image\/(?!svg)|audio\/|video\/|font\/|application\/(?:pdf|zip|gzip|wasm|x-(?:7z|rar|tar|bzip|gzip)|vnd\.(?:openxml|ms-)))/i;
/** The body as text, or a note with its size if it is binary. */
export function textOf(bytes, type) {
  const label = /charset=["']?([\w-]{1,40})/i.exec(type)?.[1] ?? "utf-8";
  const odd = bytes.subarray(0, 1000).filter((byte) => byte < 9 || (byte > 13 && byte < 27)).length;
  const isOdd = !/^utf-?16/i.test(label) && odd > (TEXT.test(type) ? 100 : 0);
  if (bytes.length && (isOdd || BINARY.test(type))) return `(binary, ${bytes.length} bytes)`;
  try {
    return decodeBytes(bytes, label);
  } catch {
    return bytes.toString("utf8"); // unknown charset
  }
}

/**
 * Sends one request as a test account and writes it to the log. Redirects are followed here
 * and not by Target, because each one may set cookies and is a request of its own. `keep:
 * false` skips the log, `learn: false` ignores new cookies. `home`: the origin that logins
 * added by hand belong to.
 * -> { n, status, reason, headers, text, bytes, type, length, ms, wait, cut, tls, hops,
 * stopped, … }
 */
export async function send(
  ctx,
  tool,
  { method: wanted, url: address, headers = {}, body, session: name },
  { follow = 0, max = 2_000_000, timeout = 20_000, keep = true, learn = true, home } = {},
) {
  const session = sessionOf(ctx, name);
  const start = readAddress(address);
  const hops = [];
  let method = readMethod(wanted);
  for (let url = start; ;) {
    // Do not send logins added by hand to another site. Cookies that the other site set itself
    // are fine.
    const isAway = url.origin !== (home ?? start.origin);
    const account =
      isAway && session ? { headers: {}, cookies: session.cookies.filter(({ domain }) => domain) } : session;
    const own = isAway
      ? Object.fromEntries(Object.entries(headers).filter(([key]) => key !== "host" && !LOGIN.test(key)))
      : headers;
    const sent = { headers: withLogin(account, url, own), body };
    const answer = { method, url: url.href, session: name, sent };
    try {
      if (sent.headers.host !== undefined) checkHost(sent.headers.host, ctx.target);
      if (ctx.engagement.passive && (body || hidesMethod(sent.headers)))
        throw new No("This engagement is look-only: no body, and no header that asks for another method.");
      const { body: bytes, ...rest } = await ctx.target.request(url.href, {
        method,
        headers: sent.headers,
        body,
        max,
        timeout,
      });
      const type = String(rest.headers["content-type"] ?? "");
      Object.assign(answer, rest, {
        url: url.href,
        bytes,
        type,
        text: textOf(bytes, type),
        length: method === "HEAD" ? Number(rest.headers["content-length"]) || 0 : bytes.length,
      });
    } catch (error) {
      ctx.signal?.throwIfAborted();
      const why = error instanceof No ? error.message : `${url.host}: ${plain(error)}.`;
      if (!(error instanceof No) && keep)
        record(ctx, tool, {
          ...answer,
          status: 0,
          type: "",
          length: 0,
          ms: 0,
          headers: {},
          text: `(no answer) ${why}`,
        });
      if (!hops.length) throw error instanceof No ? error : new Error(why);
      return Object.assign(hops.pop(), { hops, stopped: why });
    }
    if (learn && session)
      for (const cookie of answer.headers["set-cookie"] ?? []) takeCookie(session, cookie, url);
    if (keep) answer.n = record(ctx, tool, answer);
    const place = REDIRECTS.includes(answer.status) && answer.headers.location;
    if (!place || hops.length >= follow) return Object.assign(answer, { hops });
    const next = URL.parse(place, url);
    if (!/^https?:$/.test(next?.protocol))
      return Object.assign(answer, {
        hops,
        stopped: `"${place.slice(0, 200)}" is not an address to follow.`,
      });
    hops.push(answer);
    next.username = next.password = next.hash = "";
    url = next;
    if (answer.status === 303 || (answer.status < 303 && method === "POST")) {
      [method, body] = [method === "HEAD" ? "HEAD" : "GET", undefined];
      headers = Object.fromEntries(Object.entries(headers).filter(([key]) => !key.startsWith("content-")));
    }
  }
}

/** For tools that send many requests: a failed request is returned as a result instead of thrown. */
export const trySend = (ctx, tool, request, options) =>
  send(ctx, tool, request, options).catch((error) => {
    ctx.signal?.throwIfAborted();
    return {
      status: 0,
      error: error.message,
      headers: {},
      text: "",
      bytes: Buffer.alloc(0),
      type: "",
      length: 0,
      ms: 0,
      wait: 0,
      hops: [],
      url: request.url,
      sent: { headers: {} },
    };
  });

/**
 * Runs many requests, a few at a time. Stops when the target no longer responds, asks to
 * slow down, or the time is over.
 */
export function gently(ctx) {
  const until = Date.now() + LONGEST_RUN;
  let inARow = 0;
  return {
    why: undefined,
    /** `job(item)` returns a response of `trySend`, or undefined. */
    async each(items, job) {
      let next = 0;
      const work = async () => {
        while (next < items.length && !this.why) {
          ctx.signal?.throwIfAborted();
          const answer = await job(items[next++]);
          const isBad = answer && (answer.error || [429, 503].includes(answer.status));
          inARow = isBad ? inARow + 1 : 0;
          if (inARow >= 8)
            this.why ??= answer.error
              ? `The target stopped answering (${answer.error.replace(/\.$/, "")})`
              : `The target asks for a pause (status ${answer.status})`;
          if (Date.now() > until) this.why ??= "The time was over";
        }
      };
      await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, work));
    },
  };
}

// ----------------------------------------------------------------- words

export const oneLine = (text, most = 160) => {
  const line = String(text)
    .slice(0, most * 4)
    .replace(/\s+/g, " ")
    .trim();
  return line.length > most ? `${line.slice(0, most)}…` : line;
};
export const count = (n, one, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
export const line = ({ n, method, url, status, reason, ms, length }) =>
  `#${n} ${method} ${url} -> ${status}${reason ? ` ${oneLine(reason, 60)}` : ""}, ${ms} ms, ${count(length, "byte")}`;
/** The log numbers of one tool call as text. */
export const numbers = (list) => {
  const all = list.filter(Boolean).sort((a, b) => a - b);
  return all.length > 1 ? `#${all[0]} to #${all.at(-1)}` : all.length ? `#${all[0]}` : "none";
};

const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
/** Formats the request as a curl command, for whoever decides whether it may be sent. */
export function curl({ method, url, headers = {}, body: text = "", session }, shield) {
  const lines = shield
    ? headerLines(headers, shield)
    : Object.entries(headers).map(([name, value]) => `${name}: ${LOGIN.test(name) ? "(hidden)" : value}`);
  return [
    "curl",
    ...(method === "GET" && !text ? [] : ["-X", method.replace(/[^\w-]/g, "")]),
    quote(url),
    ...lines.flatMap((entry) => ["-H", quote(entry)]),
    ...(text ? ["--data-raw", quote(text.slice(0, 3000))] : []),
    ...(text.length > 3000 ? [`# ${text.length - 3000} more characters of the body are not shown`] : []),
    ...(session && session !== SIGNED_OUT
      ? [`# signed in as the test account ${JSON.stringify(session.slice(0, 60))}`]
      : []),
  ].join(" ");
}

/**
 * If a call only has the number of an earlier request, `risky` cannot know what will be
 * sent, so the tool asks from here.
 */
export async function askFirst({ mayRun }, command) {
  const { decision, reason } = await mayRun(command);
  if (decision !== "allow")
    throw new No(`The app did not do that: ${reason} Do not look for another way to do the same thing.`);
}

// --------------------------------------------------------------- surface

const TECH = [
  [/^set-cookie: PHPSESSID=/im, "PHP"],
  [/^set-cookie: JSESSIONID=/im, "Java"],
  [/^set-cookie: ASP\.NET_SessionId=|^set-cookie: \.AspNetCore\./im, "ASP.NET"],
  [/^set-cookie: laravel_session=/im, "Laravel"],
  [/^set-cookie: connect\.sid=/im, "Express"],
  [/^set-cookie: csrftoken=/im, "Django"],
  [/^set-cookie: _[\w-]{1,60}_session=/im, "Ruby on Rails"],
  [/\/wp-(?:content|includes)\//, "WordPress"],
  [/\bid="__NEXT_DATA__"|\/_next\/static\//, "Next.js"],
  [/\/_nuxt\/|\b__NUXT__\b/, "Nuxt"],
  [/\bng-version="/, "Angular"],
  [/\bdata-reactroot\b/, "React"],
  [/\bname="__VIEWSTATE"/, "ASP.NET Web Forms"],
  [/\bDrupal\.settings\b|\/sites\/default\/files\//, "Drupal"],
  [/\bname="csrfmiddlewaretoken"/, "Django"],
  [/\bcdn\.shopify\.com\b/, "Shopify"],
];
const TELLING = ["server", "x-powered-by", "x-generator", "x-aspnet-version", "x-aspnetmvc-version"];

/** Recognizes the software behind a response. */
export function techIn({ headers, body }) {
  const said = TELLING.flatMap((name) => (headers[name] ? [oneLine(headers[name], 80)] : []));
  const generator = /<meta[^>]{1,60}generator[^>]{1,20}content=["']([^"'<>\r\n]{2,80})/i.exec(
    body.slice(0, 20_000),
  )?.[1];
  const all = `${(headers["set-cookie"] ?? []).map((cookie) => `set-cookie: ${cookie.slice(0, 200)}`).join("\n")}\n${body.slice(0, 20_000)}`;
  return [
    ...said,
    ...(generator ? [generator] : []),
    ...TECH.filter(([pattern]) => pattern.test(all)).map(([, name]) => name),
  ];
}

/**
 * Yields the values of a request as [name, value]: from its URL, its form, or the first
 * level of its JSON.
 */
export function* pairsOf(url, body = "") {
  yield* URL.parse(url)?.searchParams ?? [];
  if (/^[^=&\s{[<]{1,100}=/.test(body)) yield* new URLSearchParams(body);
  if (!/^\s*[{[]/.test(body)) return;
  try {
    for (const [name, value] of Object.entries([JSON.parse(body)].flat()[0] ?? {}))
      yield [name, typeof value === "string" ? value : JSON.stringify(value)];
  } catch {
    // Not valid JSON.
  }
}

/**
 * Summarizes the log per host: paths with folded ids, methods, parameters, technologies.
 * Paths that only ever returned "not found" are left out.
 */
export function surface(store, engagementId, entries = traffic(store, engagementId)) {
  const hosts = new Map();
  for (const { url: address, method, status, request, response } of entries) {
    const url = URL.parse(address);
    if (!url || !status || `${method}${address}`.includes("FUZZ")) continue; // no response, or a summary of many requests
    if (!hosts.has(url.host)) hosts.set(url.host, { tech: new Set(), paths: new Map() });
    const host = hosts.get(url.host);
    const path = foldPath(url.pathname);
    if (!host.paths.has(path)) {
      host.paths.set(path, { methods: new Set(), params: new Set(), statuses: new Set(), count: 0 });
      if (host.tech.size < 30) for (const name of techIn(response)) host.tech.add(name); // checking one response per path is enough
    }
    const seen = host.paths.get(path);
    seen.count++;
    seen.methods.add(method);
    seen.statuses.add(status);
    for (const [name] of pairsOf(address, request.body)) if (seen.params.add(name).size >= 100) break;
  }
  return [...hosts].map(([host, { tech, paths }]) => ({
    host,
    tech: [...tech],
    paths: [...paths]
      .filter(([, { statuses }]) => [...statuses].some((status) => ![404, 410].includes(status)))
      .map(([path, { methods, params, statuses, count: times }]) => ({
        path,
        methods: [...methods],
        params: [...params],
        statuses: [...statuses].sort((a, b) => a - b),
        count: times,
      }))
      .sort((a, b) => (a.path < b.path ? -1 : 1)),
  }));
}
