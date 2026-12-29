// What the app's own tools may touch. They run in this process, outside the
// sandbox, so every file they open and every connection they make goes through
// here. Nothing in here believes what a model, a file or a web page says.
import dns from "node:dns/promises";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os, { homedir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import tls from "node:tls";
import zlib from "node:zlib";
import { PRIVATE_PATHS, inScope, isExcluded, parseScope } from "./policy.mjs";

/** The call was wrong, not the tool: it goes back to the model, and the tool does not count as broken. */
export class No extends Error {}

const LONGEST_SHOWN = 6000; // characters that somebody can still read before saying yes
/** A text that somebody has to agree to is shown in full, or refused. */
export function assertReadable(text, what) {
  if (text.length > LONGEST_SHOWN)
    throw new No(
      `${what} is ${text.length.toLocaleString("en")} characters long. The user has to be able to read it before saying yes, so make it shorter than ${LONGEST_SHOWN.toLocaleString("en")}, or do it in several steps.`,
    );
  return text;
}

/** Lets everything else in this process go on during a long job: `await breathe()` in its loop. */
export function breather(ms = 12) {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < ms) return;
    await new Promise(setImmediate);
    since = performance.now();
  };
}

// ----------------------------------------------------------------- files

const SKIPPED = new Set([
  "node_modules",
  "bower_components",
  ".git",
  ".hg",
  ".svn",
  ".venv",
  "venv",
  "__pycache__",
  ".tox",
  ".mypy_cache",
  ".next",
  ".nuxt",
  ".turbo",
  ".gradle",
  ".terraform",
  "Pods",
  "DerivedData",
]);
const MAX_READ = 8 * 1024 * 1024;

// A Mac can refuse every link on the way while it opens a file; elsewhere only the last one, and the comparison afterwards has to do.
const NO_LINKS = process.platform === "darwin" ? 0x20000000 : (fs.constants.O_NOFOLLOW ?? 0);
/** On a Mac and on Windows, "Tests" and "tests" are the same folder. */
const fold = ["darwin", "win32"].includes(process.platform)
  ? (name) => name.normalize("NFC").toLowerCase()
  : (name) => name;
export const sameName = (a, b) => fold(a) === fold(b);

const expand = (place) => place.replace(/^~(?=\/)/, homedir());
const isIn = (place, dir) => place === dir || place.startsWith(dir + path.sep);

/** One project folder. Links may not lead out of it, and folders that hold credentials stay closed. */
export class Folder {
  #denied;

  constructor(root, { denied = [] } = {}) {
    this.root = fs.realpathSync.native(root);
    this.#denied = [...PRIVATE_PATHS, ...denied].map(expand);
  }

  /** The path as the user knows it, with "/" on every system. */
  relative(file) {
    return path.relative(this.root, file).split(path.sep).join("/");
  }

  /**
   * Where a name leads, spelled as on the disk: { file, inside, exists }. It can be new,
   * but no link may be on the way, and it may not lead out or to a private place.
   */
  place(name) {
    if (typeof name !== "string" || !name || name.includes("\0")) throw new No("Say which file.");
    const wanted = path.resolve(this.root, name);
    if (!isIn(wanted, this.root)) throw new No(`"${name}" is outside the project folder.`);
    let there = wanted;
    while (!fs.lstatSync(there, { throwIfNoEntry: false })) there = path.dirname(there);
    let real;
    try {
      real = fs.realpathSync.native(there);
    } catch {
      throw new No(`"${name}" is a link that leads nowhere.`);
    }
    if (!sameName(real, there)) throw new No(`"${name}" is reached through a link. Use its real path.`);
    const file = path.join(real, path.relative(there, wanted));
    if (this.#denied.some((dir) => isIn(file, dir))) throw new No(`"${name}" is outside the project folder.`);
    return { file, inside: this.relative(file), exists: there === wanted };
  }

  /**
   * Writes a whole file. What is open is compared with what lies there before
   * anything is written, so a link that is swapped in meanwhile does not help.
   */
  write(name, content, { isNew } = {}) {
    const { file } = this.place(name);
    const { O_RDWR, O_CREAT, O_EXCL, O_NONBLOCK = 0 } = fs.constants;
    let handle;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      handle = fs.openSync(file, O_RDWR | O_CREAT | O_NONBLOCK | NO_LINKS | (isNew ? O_EXCL : 0), 0o644);
    } catch (error) {
      throw new No(
        {
          EEXIST: `"${name}" exists already.`,
          ELOOP: `"${name}" is reached through a link. Use its real path.`,
          EISDIR: `"${name}" is a folder.`,
        }[error.code] ?? `"${name}" cannot be written (${error.code}).`,
      );
    }
    try {
      const [opened, there] = [fs.fstatSync(handle), fs.lstatSync(file, { throwIfNoEntry: false })];
      if (!opened.isFile()) throw new No(`"${name}" is not a file.`);
      if (
        opened.ino !== there?.ino ||
        opened.dev !== there.dev ||
        !sameName(fs.realpathSync.native(file), file)
      )
        throw new No(`"${name}" changed while it was opened. Try again.`);
      if (opened.nlink > 1)
        throw new No(
          `"${name}" is one file with several names (hard links), and all of them would change. Copy it first.`,
        );
      const put = (bytes) => {
        for (let at = 0; at < bytes.length;) at += fs.writeSync(handle, bytes, at, bytes.length - at, at);
        fs.ftruncateSync(handle, bytes.length);
      };
      const before = Buffer.alloc(Math.min(opened.size, 64 * 1024 * 1024));
      if (before.length) fs.readSync(handle, before, 0, before.length, 0);
      try {
        put(Buffer.from(content));
      } catch (error) {
        if (before.length === opened.size) put(before); // a full disk must not cost the file
        throw error;
      }
    } finally {
      fs.closeSync(handle);
    }
  }

  /** An open, ordinary file. Comparing what is open with what lies there defeats a link that is swapped meanwhile. */
  #open(name) {
    if (typeof name !== "string" || !name || name.includes("\0")) throw new No("Say which file.");
    const file = path.resolve(this.root, name);
    let handle;
    try {
      handle = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0)); // a pipe would block
    } catch (error) {
      throw new No(
        error.code === "ENOENT" ? `There is no file "${name}".` : `"${name}" cannot be read (${error.code}).`,
      );
    }
    try {
      const place = fs.realpathSync(file);
      if (!isIn(place, this.root) || this.#denied.some((dir) => isIn(place, dir)))
        throw new No(`"${name}" is outside the project folder.`);
      const [opened, there] = [fs.fstatSync(handle), fs.lstatSync(place)];
      if (!opened.isFile()) throw new No(`"${name}" is not a file.`);
      if (opened.ino !== there.ino || opened.dev !== there.dev)
        throw new No(`"${name}" changed while it was opened. Try again.`);
      return { handle, size: opened.size };
    } catch (error) {
      fs.closeSync(handle);
      throw error;
    }
  }

  /** -> { bytes, size }: at most `max` bytes from `start` on, and how large the whole file is. */
  read(name, { start = 0, max = MAX_READ } = {}) {
    const { handle, size } = this.#open(name);
    try {
      const bytes = Buffer.alloc(Math.max(0, Math.min(max, size - start)));
      const got = bytes.length ? fs.readSync(handle, bytes, 0, bytes.length, start) : 0;
      return { bytes: bytes.subarray(0, got), size };
    } finally {
      fs.closeSync(handle);
    }
  }

  text(name, options) {
    return this.read(name, options).bytes.toString("utf8");
  }

  /** For files that may or may not be there. */
  textOr(name, fallback = "") {
    try {
      return this.text(name);
    } catch (error) {
      if (error instanceof No) return fallback;
      throw error;
    }
  }

  has(name) {
    try {
      return Boolean(this.read(name, { max: 1 }));
    } catch (error) {
      if (error instanceof No) return false;
      throw error;
    }
  }

  isFolder(name = ".") {
    try {
      return Boolean(fs.lstatSync(this.place(name || ".").file, { throwIfNoEntry: false })?.isDirectory());
    } catch (error) {
      if (error instanceof No) return false;
      throw error;
    }
  }

  /** Every ordinary file below `from`, without links and without installed packages: { name, size }. */
  async *files({ from = ".", max = 50_000, skip = SKIPPED } = {}) {
    const start = this.place(from).file;
    if (fs.lstatSync(start, { throwIfNoEntry: false })?.isFile())
      return yield { name: this.relative(start), size: fs.lstatSync(start).size };
    if (!this.isFolder(start)) throw new No(`There is no folder "${from}".`);
    const breathe = breather();
    const open = [start];
    let count = 0;
    while (open.length) {
      const dir = open.shift();
      if (this.#denied.some((denied) => isIn(dir, denied))) continue;
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
      } catch {
        // Nobody may look into it, so there is nothing to list.
      }
      for (const entry of entries) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory() && !skip.has(entry.name) && !fs.existsSync(path.join(file, "CACHEDIR.TAG")))
          open.push(file);
        if (!entry.isFile()) continue;
        if (++count > max) return;
        yield { name: this.relative(file), size: fs.lstatSync(file, { throwIfNoEntry: false })?.size ?? 0 };
        await breathe();
      }
    }
  }
}

// ------------------------------------------------------------- addresses

// A public name can point at the user's own network.
const PRIVATE = new net.BlockList();
for (const [address, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
])
  PRIVATE.addSubnet(address, bits, "ipv4");
for (const [address, bits] of [
  ["::", 127],
  ["64:ff9b::", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
])
  PRIVATE.addSubnet(address, bits, "ipv6");

// With IPv6, the devices at home have public addresses as well. So whatever this computer is connected to directly counts as private.
let near;
let nearAt = 0;
function nearby() {
  if (near && Date.now() - nearAt < 5000) return near;
  near = new net.BlockList();
  nearAt = Date.now();
  for (const { address, cidr, family, internal } of Object.values(os.networkInterfaces()).flat()) {
    const bits = Number(cidr?.split("/")[1]);
    if (!internal && bits >= (family === "IPv6" ? 32 : 16))
      near.addSubnet(address.split("%")[0], bits, family.toLowerCase());
  }
  return near;
}
export const isPrivate = (address) =>
  [PRIVATE, nearby()].some((list) => list.check(address, net.isIPv6(address) ? "ipv6" : "ipv4"));

const HERE = new net.BlockList();
for (const [address, bits] of [
  ["127.0.0.0", 8],
  ["0.0.0.0", 8],
])
  HERE.addSubnet(address, bits, "ipv4");
HERE.addSubnet("::", 127, "ipv6");
/** Whether an address leads to a program on this computer that listens only here. */
export const isHere = (address) => HERE.check(address, net.isIPv6(address) ? "ipv6" : "ipv4");

const bare = (host) => host.replace(/^\[|\]$/g, "").toLowerCase();

/** The addresses of a name on the public internet. One private address among them is enough to refuse it. */
export async function publicAddresses(host) {
  const name = bare(host);
  const list = net.isIP(name)
    ? [{ address: name, family: net.isIP(name) }]
    : await dns.lookup(name, { all: true }).catch(() => []);
  if (!list.length) throw new No(`${name} has no address. Check the spelling.`);
  if (list.some(({ address }) => isPrivate(address)))
    throw new No(`${name} is on this computer or in a private network, which this tool may not reach.`);
  return list;
}

/** Connects to exactly these addresses: asked again, a name could give another answer. */
export const pinned = (addresses) => (_host, options, callback) =>
  options.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family);

// ------------------------------------------------------------------ http

const UNPACK = {
  gzip: () => zlib.createGunzip(),
  "x-gzip": () => zlib.createGunzip(),
  deflate: () => zlib.createInflate(),
  br: () => zlib.createBrotliDecompress(),
  ...(zlib.createZstdDecompress && { zstd: () => zlib.createZstdDecompress() }),
};

/** Reads at most `max` bytes, unpacked, so a small answer cannot grow into gigabytes. */
function readBody(response, max) {
  return new Promise((resolve) => {
    const unpack = UNPACK[response.headers["content-encoding"]?.trim().toLowerCase()]?.();
    const stream = unpack ? response.pipe(unpack) : response;
    const chunks = [];
    let size = 0;
    const done = (cut) => {
      response.destroy();
      unpack?.destroy(); // or it goes on unpacking what it already has: a small answer can hold gigabytes
      resolve({ body: Buffer.concat(chunks).subarray(0, max), cut });
    };
    stream.on("data", (chunk) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > max) done(true);
    });
    stream.on("end", () => done(false));
    stream.on("error", () => done(true)); // what came until then still counts
    response.on("error", () => done(true));
    response.on("aborted", () => done(true));
  });
}

/**
 * One request to addresses that were checked before. -> { status, reason,
 * headers, raw, body, cut, ms, wait, address, tls }
 */
function exchange(
  url,
  {
    addresses,
    method = "GET",
    headers = {},
    body,
    timeout = 20_000,
    max = 5_000_000,
    signal,
    trust = true,
    agents = WEB,
  },
) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const isTls = url.protocol === "https:";
    const request = (isTls ? https : http).request(url, {
      method,
      headers: {
        "accept-encoding": "gzip, deflate, br",
        ...headers,
        ...(body != null &&
          !hasHeader(headers, "content-length") && { "content-length": Buffer.byteLength(body) }),
      },
      lookup: pinned(addresses),
      rejectUnauthorized: trust,
      timeout,
      signal,
      agent: agents[Number(isTls)],
    });
    const limit = setTimeout(
      () => request.destroy(new Error(`no complete answer within ${timeout / 1000} seconds`)),
      timeout,
    );
    request.on("timeout", () => request.destroy(new Error(`no answer within ${timeout / 1000} seconds`)));
    request.on("error", (error) => (clearTimeout(limit), reject(error)));
    // Some answers switch to another protocol. There is no body then, and nothing else would ever be heard of it.
    request.on("upgrade", (response, socket) => {
      const { remoteAddress: address } = socket;
      clearTimeout(limit);
      socket.destroy();
      const ms = Math.round(performance.now() - started);
      resolve({
        status: response.statusCode,
        reason: response.statusMessage,
        headers: response.headers,
        raw: response.rawHeaders,
        body: Buffer.alloc(0),
        cut: false,
        wait: ms,
        ms,
        address,
      });
    });
    let hasAnswer = false;
    request.on(
      "close",
      () =>
        hasAnswer || (clearTimeout(limit), reject(new Error("the connection was closed without an answer"))),
    );
    request.on("response", async (response) => {
      hasAnswer = true;
      const wait = Math.round(performance.now() - started);
      const { socket } = response;
      const seen = {
        address: socket.remoteAddress,
        ...(isTls && {
          tls: {
            version: socket.getProtocol?.(),
            trusted: socket.authorized,
            why: socket.authorizationError ? String(socket.authorizationError) : undefined,
          },
        }),
      };
      const { body: content, cut } = await readBody(response, max);
      clearTimeout(limit);
      resolve({
        status: response.statusCode,
        reason: response.statusMessage,
        headers: response.headers,
        raw: response.rawHeaders,
        body: content,
        cut,
        wait,
        ms: Math.round(performance.now() - started),
        ...seen,
      });
    });
    request.end(body);
  });
}

/** Connections that stay open for a while, so the next question to the same place is quick. */
const newAgents = () => [
  new http.Agent({ keepAlive: true, maxSockets: 6, timeout: 30_000 }),
  new https.Agent({ keepAlive: true, maxSockets: 6, timeout: 30_000 }),
];
const WEB = newAgents();

const hasHeader = (headers, name) => Object.keys(headers).some((key) => key.toLowerCase() === name);
/** These say where a request ends. Set by hand, they could hide a second request in the first one. */
const FRAMING = ["content-length", "transfer-encoding"];

const readUrl = (text) => {
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new No(`"${text}" is not a complete address. Start it with https:// or http://.`);
  }
  if (!["http:", "https:"].includes(url.protocol))
    throw new No("Only http:// and https:// addresses work here.");
  return url;
};

const AGENT = "Mozilla/5.0 (compatible; Manyrein/1.0)";
const REDIRECTS = [301, 302, 303, 307, 308];

/** Follows redirects, each checked like the first address. `addressesOf(url)` throws where it may not go. */
async function travel(start, { addressesOf, follow, ...options }) {
  let url = readUrl(start);
  const via = [];
  for (;;) {
    const answer = await exchange(url, { ...options, addresses: await addressesOf(url) });
    const next = REDIRECTS.includes(answer.status) && answer.headers.location;
    if (!next || via.length >= follow) return { ...answer, url: url.href, via };
    via.push({ status: answer.status, from: url.href, to: next });
    const from = url;
    url = readUrl(URL.parse(next, url)?.href ?? next);
    if (url.origin !== from.origin) options.headers = withoutLogin(options.headers); // a login is for the site it was given to
    if (
      answer.status === 303 ||
      (answer.status !== 307 && answer.status !== 308 && options.method === "POST")
    )
      Object.assign(options, { method: "GET", body: undefined });
  }
}

const withoutLogin = (headers = {}) =>
  Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) => !/^(?:authorization|cookie|x-api-key|proxy-authorization)$/i.test(name),
    ),
  );

/** The public internet. Never this computer or a private network. `check(host)` can refuse more, at every redirect. */
export const openWeb = (url, { headers, follow = 5, check, ...options } = {}) =>
  travel(url, {
    ...options,
    follow,
    headers: { "user-agent": AGENT, accept: "*/*", ...headers },
    addressesOf: (next) => (check?.(next.hostname), publicAddresses(next.hostname)),
  });

/** A fixed public service that answers in JSON. `hosts` are the only ones this tool may ask. */
export async function lookUp(hosts, url, { json, headers, ...options } = {}) {
  const { hostname } = readUrl(url);
  if (!hosts.includes(hostname)) throw new No(`This tool does not ask ${hostname}.`);
  const answer = await openWeb(url, {
    timeout: 25_000,
    max: 30_000_000,
    ...options,
    ...(json && { method: "POST", body: JSON.stringify(json) }),
    headers: { accept: "application/json", ...(json && { "content-type": "application/json" }), ...headers },
    follow: 2,
  });
  if (answer.status === 404) return undefined;
  if (answer.status === 429)
    throw new Error(`${hostname} asks for a pause because of too many questions. Try again in a minute.`);
  if (answer.status >= 400) throw new Error(`${hostname} answered ${answer.status}.`);
  const text = answer.body.toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// --------------------------------------------------------------- targets

/** Spreads requests out, so a test never becomes a load test. */
class Pace {
  #next = 0;
  #running = 0;
  #waiting = [];

  constructor(perSecond, together = 6) {
    Object.assign(this, { perSecond, together });
  }

  async run(job, signal) {
    if (this.#running >= this.together) await new Promise((resolve) => this.#waiting.push(resolve));
    this.#running++;
    try {
      const at = Math.max(Date.now(), this.#next);
      this.#next = at + 1000 / this.perSecond;
      await sleep(Math.max(0, at - Date.now()), undefined, { signal });
      return await job();
    } finally {
      this.#running--;
      this.#waiting.shift()?.();
    }
  }
}

/** Requests per second that an engagement allows. What runs on this computer can take more than somebody's server. */
export const rateOf = ({ rate, scope }) =>
  rate ||
  (scope.every((line) => /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1)\/?$/.test(line.trim())) ? 100 : 10);

const READING = ["GET", "HEAD", "OPTIONS"];
const paces = new Map(); // engagement id -> Pace, shared by everything that works on it

/**
 * The hosts of one engagement and nothing else. The sandbox enforces the same
 * scope for commands; this is for tools that run in this process.
 */
export class Target {
  #domains;
  #agents = newAgents();
  #ownPort;

  /** `ownPort`: where this app itself listens. It is never part of a test, even if this computer is. */
  constructor(engagement, { signal, ownPort } = {}) {
    this.#ownPort = ownPort;
    this.engagement = engagement;
    this.signal = signal;
    this.#domains = parseScope(engagement.scope, engagement.exclude);
    const perSecond = rateOf(engagement);
    if (paces.get(engagement.id)?.perSecond !== perSecond) paces.set(engagement.id, new Pace(perSecond));
    this.pace = paces.get(engagement.id);
  }

  includes(host) {
    return /^[\w.:-]+$/.test(bare(host)) && inScope(this.#domains, bare(host));
  }
  excludes = (host) => isExcluded(this.#domains, bare(host));

  /** Where a name points, if it is in scope. A name in scope can still point somewhere that is not. */
  async addresses(host, port) {
    const name = bare(String(host));
    // A resolver may stop at a NUL byte or fold look-alike letters, and then ask for another host.
    if (!this.includes(name)) throw new No(`${name} is not in scope.`);
    const list = net.isIP(name)
      ? [{ address: name, family: net.isIP(name) }]
      : await dns.lookup(name, { all: true }).catch(() => []);
    if (!list.length) throw new No(`${name} has no address right now.`);
    for (const { address } of list) {
      if (Number(port) === this.#ownPort && isHere(address))
        throw new No(`Port ${port} is this app itself, which is never part of a test.`);
      if (this.#domains[address] === "deny")
        throw new No(`${name} points at ${address}, which is out of scope.`);
      if (isPrivate(address) && name !== "localhost" && this.#domains[address] !== "allow")
        throw new No(`${name} points at ${address}, a private address that the scope does not list.`);
    }
    return list;
  }

  /** One HTTP request, in scope at every redirect, at the engagement's pace. */
  request(url, { method = "GET", headers, follow = 0, signal = this.signal, ...options } = {}) {
    if (this.engagement.passive && !READING.includes(method.toUpperCase()))
      throw new No("This engagement is look-only: only GET, HEAD and OPTIONS are allowed.");
    const framing = FRAMING.find((name) => hasHeader(headers ?? {}, name));
    if (framing)
      throw new No(`The header ${framing} is set by the app, because it decides where a request ends.`);
    const send = () =>
      travel(url, {
        ...options,
        method: method.toUpperCase(),
        follow,
        signal,
        trust: false,
        agents: this.#agents,
        headers: {
          ...(!hasHeader(headers ?? {}, "user-agent") && {
            "user-agent": "Manyrein/1.0 (authorized security test)",
          }),
          accept: "*/*",
          ...headers,
        },
        addressesOf: (next) => this.addresses(next.hostname, next.port),
      });
    return this.pace.run(send, signal);
  }

  /** A plain or encrypted connection to one port. The caller closes it. */
  async connect(host, port, { secure = false, servername, timeout = 4000, ...options } = {}) {
    if (this.engagement.passive)
      throw new No("This engagement is look-only. Connections other than web requests are not allowed.");
    const addresses = await this.addresses(host, port);
    const open = (address) =>
      new Promise((resolve, reject) => {
        const name = servername ?? (net.isIP(bare(host)) ? undefined : bare(host));
        const socket = secure
          ? tls.connect({
              host: address,
              port,
              servername: name,
              rejectUnauthorized: false,
              timeout,
              ...options,
            })
          : net.connect({ host: address, port, timeout });
        const fail = (error) => (socket.destroy(), reject(error));
        socket.once(
          secure ? "secureConnect" : "connect",
          () => (socket.off("error", fail), socket.on("error", () => {}), resolve(socket)),
        );
        socket.once("timeout", () => fail(new Error("no answer in time")));
        socket.once("error", fail);
        this.signal?.addEventListener("abort", () => fail(this.signal.reason), { once: true });
      });
    // A name often leads to two addresses, and what you test may listen on only one of them.
    for (const [n, { address }] of addresses.slice(0, 4).entries()) {
      try {
        return await this.pace.run(() => open(address), this.signal);
      } catch (error) {
        this.signal?.throwIfAborted();
        if (n === Math.min(addresses.length, 4) - 1) throw error;
      }
    }
  }

  close() {
    for (const agent of this.#agents) agent.destroy();
  }
}
