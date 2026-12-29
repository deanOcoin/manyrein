// What a target looks like from outside. Connections only go to hosts in the scope of an
// engagement. DNS servers and the public services in `asks` receive a name that is in scope
// and nothing else. All of their answers are untrusted input.
import { X509Certificate, createPublicKey, randomBytes } from "node:crypto";
import dgram from "node:dgram";
import { Resolver } from "node:dns/promises";
import net from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import tls from "node:tls";
import { No, breather, isPrivate } from "../reach.mjs";
import { describeCertificate } from "./decode.mjs";

// --------------------------------------------------------------- shared

/** Makes untrusted text safe for one line: it cannot start a new line, color a terminal or hide. */
export const tidy = (text, most = 160) => {
  const line = String(text ?? "")
    .slice(0, most * 4)
    .replace(/[\0-\x20\x7f-\xa0\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff\ufffd]+/g, " ")
    .trim();
  return line.length > most ? `${line.slice(0, most)}…` : line;
};
export const some = (list, most, glue = ", ") =>
  `${list.slice(0, most).join(glue)}${list.length > most ? `${glue}… and ${list.length - most} more` : ""}`;
export const count = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
/** Answers from other servers can have anything where a list is expected. */
export const list = (value) => (Array.isArray(value) ? value : []);
export const block = (title, lines) =>
  lines.length ? `\n${title}\n${lines.map((line) => `- ${line}`).join("\n")}` : "";

/** Runs `job` for every entry, a few at a time, and keeps the order. */
async function inTurn(list, together, signal, job) {
  const out = [];
  let next = 0;
  const work = async () => {
    while (next < list.length) {
      signal?.throwIfAborted();
      const n = next++;
      out[n] = await job(list[n]);
    }
  };
  await Promise.all(Array.from({ length: together }, work));
  return out;
}

const NAME =
  /^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.){0,40}[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;

/** "https://example.com:8443/x", "example.com." or an address -> { host, port } */
export function readPlace(text) {
  const given = String(text).trim();
  if (net.isIP(given)) return { host: given.toLowerCase() };
  const url = /[\0-\x20]/.test(given)
    ? undefined
    : URL.parse(`https://${given.replace(/^[a-z][a-z0-9+.-]{0,20}:\/\//i, "")}`); // URL.parse would silently drop a line break
  const host = url?.hostname.replace(/^\[|\]$|\.$/g, "") ?? "";
  if (!net.isIP(host) && !NAME.test(host))
    throw new No(`"${tidy(given, 80)}" is not a host name or an address.`);
  return { host, port: Number(url.port) || undefined };
}

/**
 * "*.example.com" in the scope covers every name below it, and a lookup of these has to
 * start at example.com itself.
 */
function scopedName(target, text) {
  const { host } = readPlace(text);
  if (!target.includes(host) && !target.includes(`any-name.${host}`))
    throw new No(`${host} is not in scope.`);
  return host;
}

function mayAskOthers({ engagement }) {
  if (engagement.private)
    throw new No(
      "This engagement keeps its data away from other services, so they cannot be asked about its names.",
    );
}

/**
 * The registered domain: example.co.uk for a.b.example.co.uk. This is a guess, because the
 * full list of public suffixes is long.
 */
export const registered = (host) =>
  host
    .split(".")
    .slice(
      /\.(?:ac|co|com|edu|gob|gouv|gov|go|ltd|mil|ne|net|nhs|nom|or|org|plc|sch)\.[a-z]{2}$/.test(`.${host}`)
        ? -3
        : -2,
    )
    .join(".");

/** Caches answers for an hour, because these services have rate limits. */
async function kept(memory, key, ask) {
  const before = memory.get(key);
  if (before && Date.now() - before.at < 3_600_000) return before.answer;
  const answer = await ask();
  memory.set(key, { at: Date.now(), answer });
  return answer;
}

/** Free services are often overloaded for a moment, so a request that failed quickly is retried once. */
async function askTwice(ask, signal) {
  const started = Date.now();
  try {
    return await ask();
  } catch (error) {
    if (error instanceof No || /pause/.test(error.message) || Date.now() - started > 10_000) throw error;
    await sleep(2000, undefined, { signal });
    return ask();
  }
}

// ---------------------------------------------------------------- ports

const MAX_PORTS = 1000;
const AT_ONCE = 25; // low enough for fragile targets
const INTRODUCED = 40; // max. open ports that are identified
const DATABASE = "a database that strangers should not reach";

// Service, its usual ports, and why it should not be public.
const SERVICES = [
  ["echo", [7]],
  ["chargen", [19], "it sends endless text and is misused for attacks on others"],
  ["SSH", [22, 2222]],
  ["DNS", [53]],
  ["Kerberos", [88]],
  ["BGP", [179]],
  ["NNTP", [119]],
  ["FTP", [21], "it sends passwords unencrypted, and some servers let everybody in as anonymous"],
  ["Telnet", [23], "it sends everything unencrypted, passwords included"],
  ["SMTP", [25, 587]],
  ["SMTP over TLS", [465]],
  ["POP3", [110]],
  ["POP3 over TLS", [995]],
  ["IMAP", [143]],
  ["IMAP over TLS", [993]],
  [
    "HTTP",
    [80, 81, 3000, 5000, 5601, 8000, 8001, 8008, 8080, 8081, 8082, 8088, 8090, 8888, 9000, 9090, 9091],
  ],
  ["HTTPS", [443, 4443, 8443, 9443, 10443]],
  ["finger", [79], "it tells who has an account"],
  ["rpcbind", [111], "it lists internal services"],
  ["Windows RPC", [135], "it belongs behind a firewall"],
  ["SMB", [139, 445], "Windows file sharing belongs behind a firewall"],
  ["LDAP", [389, 3268], "a directory of users, often readable without a password"],
  ["LDAP over TLS", [636, 3269]],
  ["rexec", [512], "an old remote login without encryption"],
  ["rlogin", [513], "an old remote login without encryption"],
  ["rsh", [514], "an old remote login without encryption"],
  ["LPD printer", [515]],
  ["IPP printer", [631]],
  ["AFP", [548], "file sharing belongs behind a firewall"],
  ["RTSP camera", [554, 8554], "cameras often show their picture without a password"],
  ["rsync", [873], "it often lets everybody copy files"],
  ["VMware", [902]],
  ["SOCKS proxy", [1080], "it may pass on traffic for everybody"],
  ["Squid", [3128], "it may pass on traffic for everybody"],
  ["Java RMI", [1099, 1098], "old versions run the code they are sent"],
  ["Java debugging (JDWP)", [5005, 8787], "whoever reaches it can run code"],
  ["PPTP", [1723], "a VPN whose encryption is broken"],
  ["SQL Server", [1433], DATABASE],
  ["Oracle database", [1521], DATABASE],
  ["MySQL", [3306, 33060], DATABASE],
  ["PostgreSQL", [5432, 5433], DATABASE],
  ["MongoDB", [27017, 27018], DATABASE],
  ["Redis", [6379, 6380], DATABASE],
  ["memcached", [11211], DATABASE],
  ["Cassandra", [9042], DATABASE],
  ["CouchDB", [5984], DATABASE],
  ["Elasticsearch", [9200, 9300], DATABASE],
  ["InfluxDB", [8086], DATABASE],
  ["Neo4j", [7474, 7687], DATABASE],
  ["ClickHouse", [8123], DATABASE],
  ["MQTT", [1883], "devices talk over it, often without a password"],
  ["RabbitMQ", [5672]],
  ["RabbitMQ management", [15672]],
  ["ActiveMQ", [61616], "old versions run the code they are sent"],
  ["Kafka", [9092], "it often has no login"],
  ["NFS", [2049], "file sharing belongs behind a firewall"],
  ["cPanel", [2082, 2083, 2086, 2087]],
  ["Webmin", [10000], "it controls the whole server"],
  ["ZooKeeper", [2181], "it holds settings of other services and rarely asks for a password"],
  ["Docker API", [2375, 2376], "whoever reaches it controls the computer"],
  ["etcd", [2379, 2380], "it holds the secrets of a Kubernetes cluster"],
  ["Kubernetes API", [6443]],
  ["kubelet", [10250, 10255], "it may show or control the containers of a Kubernetes node"],
  ["Consul", [8500], "it can hold passwords and run commands"],
  ["Vault", [8200]],
  ["RDP", [3389], "remote desktops are a common way in for ransomware"],
  ["VNC", [5900, 5901], "a remote screen, often with a weak password or none"],
  ["X11", [6000], "others may see the screen and type"],
  ["WinRM", [5985, 5986], "remote administration belongs behind a firewall"],
  ["Android debugging (ADB)", [5555], "whoever reaches it controls the device"],
  ["AJP", [8009], "old Tomcat versions give away files through it"],
  ["Hadoop", [50070, 9870], "it often has no login"],
  ["Splunk", [8089]],
  ["WebLogic", [7001, 7002], "old versions run the code they are sent"],
  ["Ollama", [11434], "everybody can use the model"],
  ["MikroTik Winbox", [8291], "it controls the router"],
  ["Salt", [4505, 4506], "old versions let strangers run commands"],
  ["SIP", [5060, 5061]],
  ["XMPP", [5222, 5269]],
  ["IRC", [6667]],
  ["Git", [9418]],
];
const BY_PORT = new Map(SERVICES.flatMap(([name, ports]) => ports.map((port) => [port, name])));
const RISKS = new Map(SERVICES.map(([name, , risk]) => [name, risk]));

// No data is sent to these ports: printers print whatever arrives, and industrial
// controllers may stop.
const NEVER_ASK = new Set([
  102, 502, 515, 789, 1911, 1962, 2404, 4911, 5006, 5007, 9100, 9101, 9102, 9103, 9104, 9105, 9106, 9107,
  9600, 18245, 20000, 20547, 44818,
]);
const TLS_FIRST = new Set([
  443, 465, 636, 993, 995, 2083, 2087, 2376, 3269, 4443, 5061, 5986, 6443, 8443, 9443, 10250, 10443,
]);

/** The first message for services that wait for the client. None of them changes anything. */
const QUESTIONS = {
  2181: "srvr\n",
  5432: Buffer.from("0000000804d2162f", "hex"),
  5433: Buffer.from("0000000804d2162f", "hex"),
  6379: "PING\r\n",
  6380: "PING\r\n",
  11211: "version\r\n",
};
const ask = (host) =>
  `HEAD / HTTP/1.1\r\nHost: ${net.isIPv6(host) ? `[${host}]` : host}\r\nUser-Agent: Manyrein/1.0 (authorized security test)\r\nAccept: */*\r\nConnection: close\r\n\r\n`;

// Recognizes services by their first bytes. A group captures what the service says about
// itself, a third entry is a lead.
const GREETINGS = [
  ["SSH", /^SSH-[\d.]{1,5}-([^\r\n]{1,120})/],
  ["FTP", /^220[ -]([^\r\n]{0,150}ftp[^\r\n]{0,100})/i],
  ["SMTP", /^220[ -]([^\r\n]{0,200})/],
  ["POP3", /^\+OK ?([^\r\n]{0,150})/],
  ["IMAP", /^\* (?:OK|PREAUTH) ?([^\r\n]{0,200})/],
  ["MySQL", /^[^]{3}\0\n([\w.+~:-]{1,60})\0/],
  ["MySQL", /^[^]{3}\0\xff[^]{2}([^\0]{1,150})/],
  ["VNC", /^RFB (\d{3}\.\d{3})/],
  ["Redis", /^\+PONG/, "it answers without a password"],
  ["Redis", /^-(?:NOAUTH|DENIED|ERR)([^\r\n]{0,100})/],
  [
    "memcached",
    /^VERSION ([\w.-]{1,40})/,
    "it has no passwords: whoever connects can read and change everything",
  ],
  ["ZooKeeper", /^Zookeeper version: ([\w.-]{1,40})/i, "it answers without a password"],
  ["PostgreSQL", /^[SN]$/],
  ["RabbitMQ", /^AMQP/],
  ["rsync", /^@RSYNCD: ([\d.]{1,10})/],
  ["Telnet", /^\xff[\xfb-\xfe]/],
];

export function parsePorts(text) {
  const ports = new Set();
  for (const part of String(text).split(",")) {
    const [, from, to = from] = part.trim().match(/^(\d+)(?:-(\d+))?$/) ?? [];
    if (!from || +from < 1 || +to > 65535 || +from > +to)
      throw new No(`"${part.trim()}" is not a port or range.`);
    for (let port = +from; port <= +to; port++) ports.add(port);
    if (ports.size > MAX_PORTS) throw new No(`At most ${MAX_PORTS} ports per check.`);
  }
  return [...ports];
}

/** [1, 2, 3, 7] -> ["1-3", "7"] */
function ranges(ports) {
  const out = [];
  for (const port of ports.toSorted((a, b) => a - b)) {
    if (out.at(-1)?.[1] === port - 1) out.at(-1)[1] = port;
    else out.push([port, port]);
  }
  return out.map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`));
}

/** -> "open", "closed" (the host refused) or "silent" (no answer, as behind a firewall) */
const knock = (address, port) =>
  new Promise((resolve) => {
    const socket = net.connect({ host: address, port, timeout: 2500 });
    const done = (state) => {
      socket.destroy();
      resolve(state);
    };
    socket.on("connect", () => done("open"));
    socket.on("timeout", () => done("silent"));
    socket.on("error", ({ code }) => done(code === "ECONNREFUSED" ? "closed" : "silent"));
  });

/**
 * Collects data from a socket until the other side pauses or closes, `most` bytes have
 * arrived, or the time is over.
 */
function hear(socket, ms, { most = 4096, isEnough = () => false } = {}) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let pause;
    const done = () => {
      clearTimeout(limit);
      clearTimeout(pause);
      socket.off("data", take).off("close", done).pause();
      resolve(Buffer.concat(chunks).subarray(0, most));
    };
    const take = (chunk) => {
      chunks.push(chunk);
      size += chunk.length;
      clearTimeout(pause);
      if (size >= most || isEnough(chunks)) return done();
      pause = setTimeout(done, 250);
    };
    const limit = setTimeout(done, ms);
    socket.on("data", take).on("close", done).resume(); // paused if there was a listener before
  });
}

/** Waits for a greeting, which most services send first. If there is none, sends the first message. */
async function converse(socket, host, port) {
  const waits = QUESTIONS[port] || /^HTTPS?$/.test(BY_PORT.get(port));
  const greeting = waits ? Buffer.alloc(0) : await hear(socket, 1200);
  if (greeting.length || socket.destroyed) return greeting;
  socket.write(QUESTIONS[port] ?? ask(host));
  return hear(socket, 2500);
}

function readHttp(text) {
  const header = (name) => tidy(new RegExp(`^${name}:([^\\r\\n]{1,200})`, "im").exec(text)?.[1], 100);
  const [server, powered, elastic] = [header("server"), header("x-powered-by"), header("x-elastic-product")];
  const status = text.slice(9, 12);
  const open = status === "200" && "it answers without a login";
  const facts = [`status ${status}`, server && `Server: ${server}`, powered && `X-Powered-By: ${powered}`]
    .filter(Boolean)
    .join(", ");
  if (elastic) return { name: "Elasticsearch", says: facts, lead: open };
  if (/^Docker\//i.test(server))
    return { name: "Docker API", says: facts, lead: "it answers without a login" };
  return { name: "HTTP", says: facts };
}

/** Identifies a service by its first bytes. -> { name, says, lead } */
export function recognize(bytes) {
  const text = bytes.subarray(0, 4096).toString("latin1");
  if (/^HTTP\/\d\.\d \d{3}/.test(text)) return readHttp(text);
  for (const [name, pattern, lead] of GREETINGS) {
    const found = pattern.exec(text);
    if (found) return { name, says: tidy(found[1]), lead };
  }
  const odd = text.match(/[^\t\r\n\x20-\x7e]/g)?.length ?? 0;
  return {
    says:
      odd > text.length / 4
        ? `${bytes.length} bytes that are not text: ${bytes.subarray(0, 24).toString("hex")}${bytes.length > 24 ? "…" : ""}`
        : tidy(text),
  };
}

const speaksTls = (bytes) =>
  (bytes[0] === 0x15 && bytes[1] === 3) ||
  /^HTTP\/1\.\d 400[^]{0,2000}(?:HTTPS|SSL|TLS)/i.test(bytes.toString("latin1"));

async function introduceTls(target, host, port) {
  const socket = await target.connect(host, port, { secure: true, timeout: 3000 });
  try {
    const [certificate, version] = [socket.getPeerX509Certificate(), socket.getProtocol()]; // read now, because both are gone once the server disconnects
    const said = await converse(socket, host, port);
    const { name, says, lead } = said.length ? recognize(said) : {};
    const names = tidy(certificate?.subjectAltName ?? certificate?.subject ?? "nobody", 120);
    return {
      name: name === "HTTP" ? "HTTPS" : name ? `${name} over TLS` : "TLS",
      says: [says, `${version}, certificate for ${names}`].filter(Boolean).join(", "),
      lead,
    };
  } finally {
    socket.destroy();
  }
}

/** Finds out which service runs on an open port. */
async function introduce(target, host, port) {
  if (NEVER_ASK.has(port))
    return { says: "not asked, because printers and controllers act on whatever they are sent" };
  if (TLS_FIRST.has(port)) {
    const found = await introduceTls(target, host, port).catch(() => undefined);
    if (found) return found;
  }
  const socket = await target.connect(host, port, { timeout: 5000 });
  try {
    const said = await converse(socket, host, port);
    if (said.length && !speaksTls(said)) return recognize(said);
    return await introduceTls(target, host, port).catch(() =>
      said.length ? recognize(said) : { says: "it connects, but says nothing" },
    );
  } finally {
    socket.destroy();
  }
}

/** One line about an open port, or undefined if there is nothing to say. */
function describePort(port, { name, says, lead } = {}) {
  const usual = BY_PORT.get(port);
  const what = name ?? (usual && `usually ${usual}`);
  const risk = [lead, RISKS.get(name?.replace(/ over TLS$/, "") ?? usual)].filter(Boolean).join("; ");
  if (!what && !says) return undefined;
  return `${port}: ${[what, says].filter(Boolean).join(", ")}${risk ? `. Lead: ${risk}` : ""}`;
}

// ------------------------------------------------------------------ dns

const RECORDS = ["A", "AAAA", "CNAME", "MX", "NS", "TXT", "SOA", "CAA", "SRV", "DS"];
const SRV_NAMES =
  "_autodiscover._tcp _sip._tls _sip._tcp _sip._udp _sips._tcp _sipfederationtls._tcp _xmpp-client._tcp _xmpp-server._tcp _ldap._tcp _ldap._tcp.dc._msdcs _gc._tcp _kerberos._tcp _kerberos._udp _kpasswd._tcp _caldav._tcp _caldavs._tcp _carddav._tcp _carddavs._tcp _imap._tcp _imaps._tcp _pop3s._tcp _submission._tcp _submissions._tcp _matrix._tcp _matrix-fed._tcp _stun._udp _turn._udp _h323cs._tcp _minecraft._tcp _mongodb._tcp _etcd-client._tcp _vlmcs._tcp _http._tcp _ftp._tcp".split(
    " ",
  );
const WRITTEN = {
  MX: ({ priority, exchange }) => `${priority} ${exchange || ". (it accepts no mail)"}`,
  TXT: (chunks) => `"${tidy(chunks.join(""), 300)}"`,
  SOA: ({ nsname, hostmaster, serial }) => `primary ${nsname}, contact ${hostmaster}, serial ${serial}`,
  // Newer versions of Node add the type to the record.
  CAA: ({ critical, type, ...rule }) =>
    Object.entries(rule)
      .map(([key, value]) => `${key} ${String(value).replace(/^\s{0,9};?\s{0,9}$/, "nobody")}`)
      .join(" "),
  SRV: ({ service, name, port }) => `${service} -> ${name}:${port}`,
};
const MANY = 25; // max. records shown per type

/** Tests can put their own resolver into the memory. */
const resolverOf = (memory) => memory.get("resolver") ?? new Resolver({ timeout: 2000, tries: 2 });

/** A single DNS query. -> { found, gone: the name does not exist, failed: no usable answer } */
async function dig(resolver, name, type) {
  try {
    return { found: [await resolver.resolve(name, type)].flat() };
  } catch ({ code }) {
    return {
      found: [],
      gone: code === "ENOTFOUND",
      failed: code !== "ENOTFOUND" && code !== "ENODATA" && (code ?? "no answer"),
    };
  }
}

/** Follows the CNAME records of a name in order. They can form a loop. */
async function aliasesOf(resolver, name) {
  const chain = [];
  for (let at = name; chain.length < 8;) {
    const [next] = (await dig(resolver, at, "CNAME")).found;
    if (!next || next === name || chain.includes(next)) break;
    chain.push((at = next));
  }
  return chain;
}

/** Resolves a name with its aliases. -> { name, addresses, chain, dead: its last alias does not exist } */
async function follow(resolver, name) {
  const [v4, chain] = await Promise.all([dig(resolver, name, "A"), aliasesOf(resolver, name)]);
  const v6 = v4.found.length || (v4.gone && !chain.length) ? [] : (await dig(resolver, name, "AAAA")).found;
  const addresses = [...v4.found, ...v6];
  const dead =
    !addresses.length && chain.length > 0 && Boolean((await dig(resolver, chain.at(-1), "A")).gone);
  return { name, addresses, chain, dead, failed: v4.failed };
}

/** Detects a wildcard record by resolving random names, which would otherwise not exist. */
async function wildcardOf(resolver, domain) {
  const probes = await Promise.all(
    [1, 2, 3].map(() => follow(resolver, `${randomBytes(8).toString("hex")}.${domain}`)),
  );
  const addresses = new Set(probes.flatMap((probe) => probe.addresses));
  const aliases = new Set(probes.flatMap((probe) => probe.chain.slice(-1)));
  return {
    unknown: probes.every((probe) => probe.failed),
    exists: addresses.size + aliases.size > 0,
    dead: probes.find((probe) => probe.dead)?.chain.at(-1),
    leadsTo: tidy([...aliases, ...addresses].slice(0, 3).join(", "), 200),
    explains: ({ addresses: own, chain }) =>
      (own.length > 0 && own.every((address) => addresses.has(address))) || aliases.has(chain.at(-1)),
  };
}

/**
 * Whether the parent zone has a DS record for this domain (DNSSEC). Node cannot query DS
 * records, so the packet is built here. -> true, false, or undefined without an answer
 */
function isSigned(domain, server) {
  if (!server) return undefined;
  const { hostname, port } = net.isIP(server) ? { hostname: server, port: 53 } : new URL(`udp://${server}`);
  const address = hostname.replace(/^\[|\]$/g, "");
  const id = randomBytes(2);
  const labels = domain.split(".").map((label) => Buffer.from([label.length, ...Buffer.from(label)]));
  const question = Buffer.concat([
    id,
    Buffer.from("01200001000000000000", "hex"),
    ...labels,
    Buffer.from("00002b0001", "hex"),
  ]);
  return new Promise((resolve) => {
    const socket = dgram.createSocket(net.isIPv6(address) ? "udp6" : "udp4");
    const done = (answer) => {
      clearTimeout(limit);
      socket
        .removeAllListeners()
        .on("error", () => {})
        .close();
      resolve(answer);
    };
    const limit = setTimeout(done, 2000);
    socket.on("error", () => done());
    socket.on("message", (answer) => {
      if (answer.length < 12 || !answer.subarray(0, 2).equals(id) || !(answer[2] & 0x80)) return;
      done((answer[3] & 15) === 0 ? answer.readUInt16BE(6) > 0 : undefined);
    });
    socket.send(question, Number(port) || 53, address, (error) => error && done());
  });
}

/** CAA records apply to all names below them, so the search goes up to the registered domain. */
async function caaOf(resolver, host) {
  const top = registered(host);
  for (let name = host; ; name = name.slice(name.indexOf(".") + 1)) {
    const { found, failed } = await dig(resolver, name, "CAA");
    if (found.length || failed || name === top) return { name, found, failed };
  }
}

// Services where anyone can claim a free name: its suffix, the service, and what an
// unclaimed page there says.
const CLAIMABLE = [
  [/\.github\.io$/, "GitHub Pages", "There isn't a GitHub Pages site here"],
  [/\.gitlab\.io$/, "GitLab Pages"],
  [/\.bitbucket\.io$/, "Bitbucket", "Repository not found"],
  [/\.s3[.-][\w.-]{0,40}amazonaws\.com$/, "Amazon S3", "NoSuchBucket"],
  [/\.elasticbeanstalk\.com$/, "AWS Elastic Beanstalk"],
  [
    /\.(?:azurewebsites|cloudapp|azure-api|azurehdinsight|azureedge|azurefd|trafficmanager|azurestaticapps)\.net$|\.(?:cloudapp\.azure|visualstudio)\.com$|\.azurecontainer\.io$|\.(?:blob\.core|database|redis\.cache|search|servicebus)\.windows\.net$/,
    "Microsoft Azure",
  ],
  [/^c\.storage\.googleapis\.com$/, "Google Cloud Storage", "The specified bucket does not exist"],
  [/\.(?:firebaseapp\.com|web\.app)$/, "Firebase", "Site Not Found"],
  [/\.(?:herokuapp|herokudns|herokussl)\.com$/, "Heroku", "No such app"],
  [/\.netlify\.(?:app|com)$/, "Netlify", "Not Found - Request ID"],
  [/\.vercel\.app$|\.vercel-dns(?:-\d{1,3})?\.com$/, "Vercel", "DEPLOYMENT_NOT_FOUND"],
  [/\.pages\.dev$/, "Cloudflare Pages"],
  [/\.fly\.dev$/, "Fly.io"],
  [/\.onrender\.com$/, "Render"],
  [/\.ondigitalocean\.app$|\.digitaloceanspaces\.com$/, "DigitalOcean", "NoSuchBucket"],
  [/\.myshopify\.com$/, "Shopify", "Sorry, this shop is currently unavailable"],
  [/\.fastly\.net$/, "Fastly", "Fastly error: unknown domain"],
  [/\.pantheonsite\.io$/, "Pantheon", "404 error unknown site"],
  [/\.kinsta\.(?:cloud|page)$/, "Kinsta", "No Site For Domain"],
  [/\.wpengine\.com$/, "WP Engine"],
  [/\.wordpress\.com$/, "WordPress.com", "Do you want to register"],
  [
    /^domains\.tumblr\.com$/,
    "Tumblr",
    "Whatever you were looking for doesn't currently exist at this address",
  ],
  [/\.ghost\.io$/, "Ghost"],
  [/\.surge\.sh$/, "Surge", "project not found"],
  [
    /^proxy(?:-ssl)?\.webflow\.com$/,
    "Webflow",
    "The page you are looking for doesn't exist or has been moved",
  ],
  [/\.strikinglydns\.com$/, "Strikingly", "PAGE NOT FOUND"],
  [/\.unbouncepages\.com$/, "Unbounce", "The requested URL was not found on this server"],
  [/\.zendesk\.com$/, "Zendesk", "Help Center Closed"],
  [/\.freshdesk\.com$/, "Freshdesk", "There is no helpdesk here"],
  [/\.helpscoutdocs\.com$/, "Help Scout", "No settings were found for this company"],
  [/\.helpjuice\.com$/, "Helpjuice", "We could not find what you're looking for"],
  [/\.uservoice\.com$/, "UserVoice", "This UserVoice subdomain is currently available"],
  [/\.readme\.io$/, "ReadMe", "Project doesnt exist"],
  [/\.readthedocs\.io$/, "Read the Docs", "unknown to Read the Docs"],
  [/\.statuspage\.io$/, "Statuspage"],
  [/^custom\.intercom\.help$/, "Intercom", "This page is reserved for artistic dogs"],
  [/^cname\.canny\.io$/, "Canny", "Company Not Found"],
  [/\.trydiscourse\.com$/, "Discourse"],
  [/\.ngrok(?:-free)?\.(?:io|app|dev)$/, "ngrok", "ngrok.io not found"],
  [/\.acquia-sites\.com$/, "Acquia", "Web Site Not Found"],
  [/\.agilecrm\.com$/, "Agile CRM", "Sorry, this page is no longer available"],
];
const claimable = (host) => CLAIMABLE.find(([ending]) => ending.test(host)) ?? [];

/**
 * Whether strangers could register a name that does not exist but is still referenced. They
 * could then answer in its place. -> { isFree, text }
 */
async function takeoverOf(resolver, name) {
  const [, service] = claimable(name);
  const parent = tidy(registered(name));
  if (service)
    return { isFree: true, text: `Lead, possible takeover: strangers can create that name at ${service}.` };
  if ((await dig(resolver, parent, "NS")).gone)
    return {
      isFree: true,
      text: `Lead, possible takeover: the domain ${parent} does not exist either, so strangers may be able to register it.`,
    };
  return { isFree: false, text: `Only the owner of ${parent} can create it, so it is probably a leftover.` };
}
async function deadAlias(resolver, name, alias) {
  const { isFree, text } = await takeoverOf(resolver, alias);
  return { isFree, text: `${name} is an alias of ${tidy(alias, 200)}, which does not exist. ${text}` };
}

/** The PTR name of an address, and whether that name resolves back to it. */
async function reverse(resolver, address) {
  const names = await resolver.reverse(address).catch(({ code }) => {
    if (code === "ENOTFOUND" || code === "ENODATA") return [];
    throw new Error(`No DNS server answered (${code}). Try again later.`);
  });
  if (!names.length) return `${address} has no name in DNS (PTR).`;
  const lines = await Promise.all(
    names.slice(0, 10).map(async (name) => {
      const { addresses } = NAME.test(name.toLowerCase()) ? await follow(resolver, name) : { addresses: [] };
      return `PTR: ${tidy(name)} (${addresses.includes(address) ? "leads back to the address" : "does not lead back to it, so the name proves nothing"})`;
    }),
  );
  return [address, ...lines].join("\n");
}

async function lookAtDns(resolver, host, wanted) {
  const simple = wanted.filter((type) => !["CAA", "SRV", "DS"].includes(type));
  const [answers, caa, services, signed, wildcard] = await Promise.all([
    Promise.all(simple.map(async (type) => [type, await dig(resolver, host, type)])).then(Object.fromEntries),
    wanted.includes("CAA") ? caaOf(resolver, host) : undefined,
    wanted.includes("SRV")
      ? inTurn(SRV_NAMES, 8, undefined, async (service) => ({
          service,
          ...(await dig(resolver, `${service}.${host}`, "SRV")),
        }))
      : [],
    wanted.includes("DS") ? isSigned(registered(host), resolver.getServers?.()[0]) : undefined,
    wildcardOf(resolver, host),
  ]);
  const chain = answers.CNAME?.found.length ? await aliasesOf(resolver, host) : [];
  if (chain.length && answers.SOA?.failed === "EBADRESP") answers.SOA.failed = false; // an alias has no SOA, which Node reports as a bad response
  const srv = services.length && {
    found: services.flatMap(({ service, found }) => found.map((entry) => ({ service, ...entry }))),
    failed: services.every(({ failed }) => failed) && services[0].failed,
  };
  return {
    answers: { ...answers, ...(caa && { CAA: caa }), ...(srv && { SRV: srv }) },
    chain,
    signed,
    wildcard,
  };
}

/** Findings in these records that need a closer look. */
async function dnsNotes(resolver, host, { answers, chain, wildcard }) {
  const notes = [];
  if (!host.includes(".")) return notes; // "localhost" is not a domain anybody owns
  const last = chain.at(-1);
  if (last && (await dig(resolver, last, "A")).gone) notes.push((await deadAlias(resolver, host, last)).text);
  const inside = [...(answers.A?.found ?? []), ...(answers.AAAA?.found ?? [])].filter(isPrivate);
  if (inside.length) notes.push(`Lead: public DNS gives away internal addresses: ${some(inside, 5)}.`);
  const servers = [
    ...(answers.MX?.found ?? []).map(({ exchange }) => ["mail server", exchange]),
    ...(answers.NS?.found ?? []).map((name) => ["name server", name]),
    ...(answers.SRV?.found ?? []).map(({ name }) => ["server", name]),
  ];
  for (const [what, name] of servers
    .filter(([, name]) => name && NAME.test(name.toLowerCase()))
    .slice(0, 15)) {
    if ((await dig(resolver, name, "A")).gone)
      notes.push(`The ${what} ${tidy(name)} does not exist. ${(await takeoverOf(resolver, name)).text}`);
  }
  if (answers.NS?.found.length === 1)
    notes.push("There is only one name server. If it fails, nobody finds the domain.");
  if (answers.CAA && !answers.CAA.found.length && !answers.CAA.failed)
    notes.push("No CAA record, so every certificate authority may issue certificates for it.");
  if (wildcard.dead)
    notes.push((await deadAlias(resolver, `every unknown name below ${host}`, wildcard.dead)).text);
  else if (wildcard.exists)
    notes.push(
      `Wildcard DNS: every name below ${host} leads to ${wildcard.leadsTo}, so a name that resolves proves nothing.`,
    );
  return notes;
}

// ----------------------------------------------------------------- mail

const SELECTORS =
  "default dkim dkim1 mail email smtp mx key key1 key2 s1 s2 s1024 s2048 k1 k2 k3 google selector1 selector2 mandrill mte1 mte2 everlytickey1 everlytickey2 fm1 fm2 fm3 protonmail protonmail2 protonmail3 zoho zmail sig1 cm pm turbo-smtp mailjet sendinblue brevo1 brevo2 kl kl2 zendesk1 zendesk2 ctct1 ctct2 scph0920 intercom hs1 hs2 resend ml litesrv mailo titan1 firebase1 mbo0001 amazonses 20230601 20210112".split(
    " ",
  );

/** The TXT records of a name that start with a word such as "v=spf1". */
async function textOf(resolver, name, start) {
  const { found, ...rest } = await dig(resolver, name, "TXT");
  return {
    ...rest,
    records: found.map((chunks) => chunks.join("")).filter((text) => text.toLowerCase().startsWith(start)),
  };
}

const tagsOf = (record) =>
  Object.fromEntries(
    record
      .split(";")
      .slice(0, 40)
      .filter((part) => part.includes("="))
      .map((part) => [
        part.slice(0, part.indexOf("=")).trim().toLowerCase(),
        part.slice(part.indexOf("=") + 1).trim(),
      ]),
  );

/**
 * SPF lists the allowed senders, and can include the records of others. Receivers give up
 * after ten DNS queries, and then the whole record is ignored.
 * -> { record, asks, ends: the sign before "all", open: everybody may send, notes }
 */
async function readSpf(resolver, domain) {
  const spf = { asks: 0, open: false, notes: [] };
  const seen = new Set();
  const read = async (name, from) => {
    seen.add(name);
    const { records, gone, failed } = await textOf(resolver, name, "v=spf1");
    if (!from) Object.assign(spf, { record: records[0], failed });
    if (from && failed)
      spf.notes.push(`It relies on ${name}, which gave no answer, so the count may be too low.`);
    if (from && !failed && !records.length)
      spf.notes.push(
        gone
          ? `It relies on ${name}, which does not exist. ${(await takeoverOf(resolver, name)).text}`
          : `It relies on ${name}, which has no SPF record. Receivers then ignore the whole list.`,
      );
    if (records.length > 1)
      spf.notes.push(`${name} has ${records.length} SPF records. Receivers then ignore them all.`);
    let ends;
    let other;
    for (const term of (records[0] ?? "").split(/\s+/).slice(1, 100)) {
      const [, sign = "", what = "", value = ""] =
        /^([+?~-]?)([a-z0-9]{1,12})(?:[:=/](.{0,300}))?$/i.exec(term) ?? [];
      const kind = what.toLowerCase();
      if (kind === "all") ends ??= sign || "+";
      else if (["include", "a", "mx", "ptr", "exists", "redirect"].includes(kind)) spf.asks++;
      else if (/^ip[46]$/.test(kind) && Number(/\/(\d{1,3})$/.exec(value)?.[1] ?? 32) < 8 && sign !== "-")
        spf.open = true;
      else if (term && !/^ip[46]$|^exp$/.test(kind) && !/^[\w.-]{1,30}=/.test(term))
        spf.notes.push(`"${tidy(term, 60)}" is not valid SPF. Receivers then ignore the whole list.`);
      const next = value.toLowerCase().replace(/\.$/, "");
      if (!["include", "redirect"].includes(kind) || !NAME.test(next) || seen.has(next) || spf.asks > 25)
        continue;
      const inner = await read(next, name);
      if (kind === "include" && inner === "+") spf.open = true;
      if (kind === "redirect") other = inner;
    }
    return ends ?? other;
  };
  spf.ends = await read(domain);
  if (spf.ends === "+") spf.open = true;
  if (spf.asks > 10)
    spf.notes.push(
      `It needs ${spf.asks > 25 ? "more than 25" : spf.asks} DNS questions, and receivers stop at 10. Then the whole list counts for nothing.`,
    );
  return spf;
}

/** The DMARC record of the domain itself, or the one it inherits from the registered domain. */
async function readDmarc(resolver, domain) {
  for (const name of new Set([domain, registered(domain)])) {
    const { records, failed } = await textOf(resolver, `_dmarc.${name}`, "v=dmarc1");
    if (failed) return { failed };
    if (records.length === 1)
      return { name, record: records[0], inherited: name !== domain, ...tagsOf(records[0]) };
    if (records.length > 1) return { name, many: records.length };
  }
  return {};
}

const SOFTER = { reject: "quarantine", quarantine: "none", none: "none" };

/** Whether others can send mail in the name of this domain. -> [answer, why] */
export function canForge(spf, dmarc, below = false) {
  const wish = String((below || dmarc.inherited ? dmarc.sp : undefined) ?? dmarc.p ?? "none").toLowerCase();
  const policy = dmarc.t === "y" ? (SOFTER[wish] ?? "none") : wish;
  const part = Number(dmarc.pct ?? 100);
  if (spf.open && !below) return ["Yes, and it even passes the checks", "SPF lets everybody send"];
  if (dmarc.failed) return ["Unknown", "the DMARC record gave no answer"];
  if (dmarc.many) return ["Yes", `there are ${dmarc.many} DMARC records, so receivers ignore them all`];
  if (!dmarc.record)
    return [
      "Yes",
      `there is no DMARC record, so nobody is told to refuse a forged sender${spf.record ? ". SPF alone does not help, because it checks a hidden address and not the one people see" : ""}`,
    ];
  if (!["reject", "quarantine"].includes(policy)) return ["Yes", "DMARC only asks for reports (policy none)"];
  const rest = part < 100 ? `, but only for ${part}% of it` : "";
  return policy === "reject"
    ? ["Hardly", `DMARC tells receivers to refuse forged mail${rest}`]
    : ["Partly", `DMARC tells receivers to put forged mail into the spam folder${rest}`];
}

/** One line about a DKIM key, or undefined if it is not one. */
export function describeDkim(selector, record) {
  const { p, k = "rsa", t = "" } = tagsOf(record);
  if (p === undefined) return undefined;
  if (!p) return `${selector}: withdrawn`;
  let bits;
  for (const type of ["spki", "pkcs1"]) {
    try {
      bits ??= createPublicKey({ key: Buffer.from(p, "base64"), format: "der", type }).asymmetricKeyDetails
        .modulusLength;
    } catch {
      // Try the other key format.
    }
  }
  const size = /^ed25519$/i.test(k) ? "Ed25519" : bits ? `RSA ${bits} bits` : "a key that cannot be read";
  return `${selector}: ${size}${bits < 1024 ? ". Lead: that is so short that others can work out the key and sign mail" : bits < 2048 ? ", which is short by today's standards" : ""}${/\by\b/.test(t) ? ", marked as a test" : ""}`;
}

/** Whether the domain requires encryption for incoming mail (MTA-STS). */
async function readMtaSts(resolver, target, domain) {
  const { records, failed } = await textOf(resolver, `_mta-sts.${domain}`, "v=stsv1");
  if (failed) return `no answer (${failed})`;
  if (!records.length)
    return "none. Without it (or DANE), an attacker in the network can switch off the encryption between mail servers";
  if (!target.includes(`mta-sts.${domain}`))
    return `announced. Its rules are at mta-sts.${domain}, which is not in scope, so they were not read`;
  const answer = await target
    .request(`https://mta-sts.${domain}/.well-known/mta-sts.txt`, { max: 64_000, timeout: 10_000 })
    .catch((error) => ({ error }));
  if (answer.status !== 200)
    return `announced, but its rules cannot be read (${tidy(answer.error?.message ?? `status ${answer.status}`, 100)}), so it does nothing`;
  const mode = /^\s{0,5}mode\s{0,5}:\s{0,5}(\w{1,20})/im.exec(answer.body.toString("utf8"))?.[1] ?? "missing";
  return `mode ${mode}${mode === "enforce" ? "" : ", so it does not protect yet"}${answer.tls?.trusted === false ? ". Its certificate is not trusted, so senders ignore it" : ""}`;
}

// ----------------------------------------------------------- subdomains

const WORDS =
  "www mail webmail smtp imap pop pop3 mx mx1 mx2 email ns ns1 ns2 ns3 dns ftp sftp ssh vpn remote rdp gateway gw proxy admin administrator portal login sso auth id idp accounts account my user users dashboard panel cpanel whm webdisk autodiscover autoconfig api api1 api2 graphql ws app apps m mobile dev develop development staging stage stg test testing uat qa sandbox demo preprod prod production beta alpha old new legacy backup db database mysql sql postgres mongo redis elastic kibana grafana prometheus monitor monitoring status nagios zabbix jenkins ci build git gitlab github svn repo registry docker k8s kubernetes rancher jira confluence wiki docs doc help support helpdesk ticket kb forum community blog news shop store cart checkout pay payment payments billing invoice crm erp hr intranet extranet internal corp office files file share cloud owncloud nextcloud drive cdn static assets img images media video download downloads upload uploads s3 storage search analytics stats metrics logs events calendar meet chat voip sip exchange owa partner partners client clients customer jobs careers go link links info secure web web1 web2 www1 www2 server host vps origin edge lb".split(
    " ",
  );
const LOOKED_UP = 600; // max. names that are looked up in DNS
const NAME_TIME = 60_000; // max. ms for that when DNS is slow

/**
 * Finds the names below a domain in a list of texts. A certificate can contain anything, so
 * only valid names count.
 */
export async function namesBelow(domain, texts) {
  const breathe = breather();
  const names = new Set();
  for (const text of texts) {
    await breathe();
    for (const [word] of String(text)
      .toLowerCase()
      .matchAll(/[\w.*-]{1,300}/g)) {
      const name = word.replace(/^\*\.|\.$/g, "");
      if ((name === domain || name.endsWith(`.${domain}`)) && NAME.test(name)) names.add(name);
    }
  }
  return [...names];
}

// Certificate transparency logs. -> the texts that may contain names
const CERTIFICATE_LISTS = {
  "crt.sh": async (lookUp, domain) => {
    const answer = await lookUp(`https://crt.sh/?q=${encodeURIComponent(`%.${domain}`)}&output=json`, {
      timeout: 30_000,
      max: 20_000_000,
    });
    if (Array.isArray(answer)) return answer.map((entry) => `${entry?.common_name}\n${entry?.name_value}`);
    // A truncated list is not valid JSON, but the names are still in it.
    if (!String(answer).includes('"name_value"')) throw new Error("it sent no list");
    return String(answer).replaceAll("\\n", "\n").split('"name_value"');
  },
  "api.certspotter.com": async (lookUp, domain) => {
    const answer = await lookUp(
      `https://api.certspotter.com/v1/issuances?domain=${domain}&include_subdomains=true&expand=dns_names`,
    );
    if (!Array.isArray(answer)) throw new Error("it sent no list");
    return answer.flatMap((entry) => list(entry?.dns_names));
  },
};

/** Names from certificate transparency logs. -> { names, said: what each list returned } */
async function fromCertificates({ lookUp, memory, signal, target }, domain) {
  if (target.engagement.private)
    return {
      names: new Set(),
      said: ["certificate lists not asked, because this engagement keeps its data away from other services"],
    };
  const lists = await Promise.all(
    Object.entries(CERTIFICATE_LISTS).map(async ([service, read]) => {
      try {
        const names = await kept(memory, `${service} ${domain}`, async () =>
          namesBelow(domain, await askTwice(() => read(lookUp, domain), signal)),
        );
        return { names, said: `${service}: ${count(names.length, "name")}` };
      } catch (error) {
        signal?.throwIfAborted();
        return {
          names: [],
          said: `${service} gave no answer (${tidy(error.message, 100)}), so names may be missing`,
        };
      }
    }),
  );
  return { names: new Set(lists.flatMap(({ names }) => names)), said: lists.map(({ said }) => said) };
}

/** One line that shows where a name points. */
function describeName({ name, addresses, chain }) {
  const alias = chain.at(-1);
  const [, service, unclaimed] = alias ? claimable(alias) : [];
  const via = alias
    ? ` via ${tidy(alias)}${service ? ` (${service}${unclaimed ? `; free to claim if its page says "${unclaimed}"` : ""})` : ""}`
    : "";
  return `${name} -> ${some(addresses, 3)}${via}${addresses.some(isPrivate) ? ". Lead: an internal address in public DNS" : ""}`;
}

// ------------------------------------------------------------------ tls

const suites = (text) =>
  text.split("|").map((entry) => [parseInt(entry.slice(0, 4), 16), `TLS_${entry.slice(5)}`]);
// TLS libraries refuse to offer weak ciphers and disagree on which ones are weak. So the
// ClientHello is built by hand, with the cipher numbers below.
const USUAL = suites(
  "c02b ECDHE_ECDSA_WITH_AES_128_GCM_SHA256|c02c ECDHE_ECDSA_WITH_AES_256_GCM_SHA384|c02f ECDHE_RSA_WITH_AES_128_GCM_SHA256|c030 ECDHE_RSA_WITH_AES_256_GCM_SHA384|cca8 ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256|cca9 ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256|ccaa DHE_RSA_WITH_CHACHA20_POLY1305_SHA256|009e DHE_RSA_WITH_AES_128_GCM_SHA256|009f DHE_RSA_WITH_AES_256_GCM_SHA384|c023 ECDHE_ECDSA_WITH_AES_128_CBC_SHA256|c024 ECDHE_ECDSA_WITH_AES_256_CBC_SHA384|c027 ECDHE_RSA_WITH_AES_128_CBC_SHA256|c028 ECDHE_RSA_WITH_AES_256_CBC_SHA384|c009 ECDHE_ECDSA_WITH_AES_128_CBC_SHA|c00a ECDHE_ECDSA_WITH_AES_256_CBC_SHA|c013 ECDHE_RSA_WITH_AES_128_CBC_SHA|c014 ECDHE_RSA_WITH_AES_256_CBC_SHA|0033 DHE_RSA_WITH_AES_128_CBC_SHA|0039 DHE_RSA_WITH_AES_256_CBC_SHA|0067 DHE_RSA_WITH_AES_128_CBC_SHA256|006b DHE_RSA_WITH_AES_256_CBC_SHA256",
);
const PLAIN_RSA = suites(
  "009c RSA_WITH_AES_128_GCM_SHA256|009d RSA_WITH_AES_256_GCM_SHA384|003c RSA_WITH_AES_128_CBC_SHA256|003d RSA_WITH_AES_256_CBC_SHA256|002f RSA_WITH_AES_128_CBC_SHA|0035 RSA_WITH_AES_256_CBC_SHA|0041 RSA_WITH_CAMELLIA_128_CBC_SHA|0084 RSA_WITH_CAMELLIA_256_CBC_SHA",
);
const TRIPLE_DES = suites(
  "000a RSA_WITH_3DES_EDE_CBC_SHA|0016 DHE_RSA_WITH_3DES_EDE_CBC_SHA|c008 ECDHE_ECDSA_WITH_3DES_EDE_CBC_SHA|c012 ECDHE_RSA_WITH_3DES_EDE_CBC_SHA",
);
const RC4 = suites(
  "0004 RSA_WITH_RC4_128_MD5|0005 RSA_WITH_RC4_128_SHA|c007 ECDHE_ECDSA_WITH_RC4_128_SHA|c011 ECDHE_RSA_WITH_RC4_128_SHA",
);
// Name, ciphers, and what it means.
const WEAK = [
  [
    "no encryption",
    suites(
      "0001 RSA_WITH_NULL_MD5|0002 RSA_WITH_NULL_SHA|003b RSA_WITH_NULL_SHA256|c006 ECDHE_ECDSA_WITH_NULL_SHA|c010 ECDHE_RSA_WITH_NULL_SHA|c015 ECDH_anon_WITH_NULL_SHA",
    ),
    "anybody on the way can read along",
  ],
  [
    "no certificate",
    suites(
      "0018 DH_anon_WITH_RC4_128_MD5|001b DH_anon_WITH_3DES_EDE_CBC_SHA|0034 DH_anon_WITH_AES_128_CBC_SHA|003a DH_anon_WITH_AES_256_CBC_SHA|006c DH_anon_WITH_AES_128_CBC_SHA256|006d DH_anon_WITH_AES_256_CBC_SHA256|00a6 DH_anon_WITH_AES_128_GCM_SHA256|00a7 DH_anon_WITH_AES_256_GCM_SHA384|c016 ECDH_anon_WITH_RC4_128_SHA|c017 ECDH_anon_WITH_3DES_EDE_CBC_SHA|c018 ECDH_anon_WITH_AES_128_CBC_SHA|c019 ECDH_anon_WITH_AES_256_CBC_SHA",
    ),
    "anybody on the way can pose as the server",
  ],
  [
    "export or DES",
    suites(
      "0003 RSA_EXPORT_WITH_RC4_40_MD5|0006 RSA_EXPORT_WITH_RC2_CBC_40_MD5|0008 RSA_EXPORT_WITH_DES40_CBC_SHA|0009 RSA_WITH_DES_CBC_SHA|0014 DHE_RSA_EXPORT_WITH_DES40_CBC_SHA|0015 DHE_RSA_WITH_DES_CBC_SHA|0062 RSA_EXPORT1024_WITH_DES_CBC_SHA|0064 RSA_EXPORT1024_WITH_RC4_56_SHA",
    ),
    "the key is short enough to be guessed",
  ],
  ["RC4", RC4, "it leaks parts of what it encrypts"],
  ["3DES", TRIPLE_DES, "long connections can be broken (Sweet32)"],
  [
    "plain RSA",
    PLAIN_RSA,
    "whoever gets the server's key later can read recorded traffic (no forward secrecy)",
  ],
];
const SUITE_NAMES = new Map([...USUAL, ...WEAK.flatMap(([, list]) => list)]);
const EVERYDAY = [...USUAL, ...PLAIN_RSA, ...TRIPLE_DES, ...RC4].map(([number]) => number);
const OLDER = [
  [0x0302, "TLS 1.1"],
  [0x0301, "TLS 1.0"],
  [0x0300, "SSL 3.0"],
];

const DISTRUST = {
  DEPTH_ZERO_SELF_SIGNED_CERT: "it signed itself, so nobody vouches for it",
  SELF_SIGNED_CERT_IN_CHAIN: "its chain ends in an authority that this computer does not know",
  CERT_HAS_EXPIRED: "it has expired",
  CERT_NOT_YET_VALID: "it is not valid yet",
  CERT_REVOKED: "it was revoked",
  CERT_SIGNATURE_FAILURE: "its signature is wrong",
};
const UNKNOWN_ISSUER =
  "its issuer is unknown here. Often the server forgets to send the certificate in between";

const two = (n) => [n >> 8, n & 255];

/** Builds a ClientHello for TLS up to version 1.2. */
function clientHello(version, numbers, host) {
  const extension = (type, body) => [...two(type), ...two(body.length), ...body];
  const name = net.isIP(host) ? [] : [...Buffer.from(host)];
  const extensions = [
    ...(name.length ? extension(0, [...two(name.length + 3), 0, ...two(name.length), ...name]) : []),
    ...extension(5, [1, 0, 0, 0, 0]), // request OCSP stapling
    ...extension(10, [0, 10, 0, 29, 0, 23, 0, 24, 0, 25, 1, 0]), // supported groups
    ...extension(11, [1, 0]),
    ...extension(13, [0, 24, 4, 3, 5, 3, 6, 3, 8, 4, 8, 5, 8, 6, 4, 1, 5, 1, 6, 1, 2, 3, 2, 1, 2, 2]), // signature algorithms, including old ones
    ...extension(0xff01, [0]),
  ];
  const body = [
    ...two(version),
    ...randomBytes(32),
    0,
    ...two(numbers.length * 2),
    ...numbers.flatMap(two),
    1,
    0,
    ...(version > 0x0300 ? [...two(extensions.length), ...extensions] : []),
  ];
  return Buffer.from([
    22,
    3,
    Math.min(version & 255, 1),
    ...two(body.length + 4),
    1,
    0,
    ...two(body.length),
    ...body,
  ]);
}

/**
 * Parses the unencrypted start of a server's answer. No length in it can be trusted.
 * -> { version, suite, certificates, stapled, done }
 */
export function readServerHello(bytes) {
  const parts = [];
  for (let at = 0; at + 5 <= bytes.length && bytes[at] === 22; at += 5 + bytes.readUInt16BE(at + 3))
    parts.push(bytes.subarray(at + 5, at + 5 + bytes.readUInt16BE(at + 3)));
  const talk = Buffer.concat(parts);
  const seen = { certificates: [], stapled: false, done: false };
  for (let at = 0; at + 4 <= talk.length; at += 4 + talk.readUIntBE(at + 1, 3)) {
    const body = talk.subarray(at + 4, at + 4 + talk.readUIntBE(at + 1, 3));
    if (talk[at] === 2 && body.length >= 38 + body[34])
      Object.assign(seen, { version: body.readUInt16BE(0), suite: body.readUInt16BE(35 + body[34]) });
    if (talk[at] === 11)
      for (let i = 3; i + 3 <= body.length && seen.certificates.length < 10; i += 3 + body.readUIntBE(i, 3))
        seen.certificates.push(body.subarray(i + 3, i + 3 + body.readUIntBE(i, 3)));
    if (talk[at] === 22) seen.stapled = true;
    if (talk[at] === 14) seen.done = true;
  }
  return seen;
}

/**
 * Offers one TLS version with some ciphers. -> what the server picked, { silent } or { alien
 * } if it did not answer properly, or {} if it refused
 */
async function offer(target, host, port, version, numbers) {
  const socket = await target.connect(host, port, { timeout: 6000 });
  try {
    socket.write(clientHello(version, numbers, host));
    const answer = await hear(socket, 3000, {
      most: 60_000,
      isEnough: (chunks) => readServerHello(Buffer.concat(chunks)).done,
    });
    if (answer.length && (answer[1] !== 3 || ![21, 22].includes(answer[0]))) return { alien: true };
    const seen = readServerHello(answer);
    if (numbers.includes(seen.suite)) return seen;
    return answer[0] === 21 || socket.destroyed ? {} : { silent: true };
  } finally {
    socket.destroy();
  }
}

/**
 * One after another, because small devices accept only one connection at a time. Stops when
 * the server no longer answers.
 */
async function offerAll(target, host, port, offers) {
  const seen = [];
  for (const { version, numbers, ...rest } of offers) {
    const hasStopped = seen.length > 1 && seen.slice(-2).every(({ silent }) => silent);
    seen.push({
      ...rest,
      asked: version,
      ...(hasStopped
        ? { silent: true }
        : await offer(target, host, port, version, numbers).catch(() => ({ silent: true }))),
    });
  }
  return seen;
}

/**
 * One full handshake with the local TLS library, which also validates the certificate. ->
 * the result, or { error }
 */
async function shake(target, host, port, options = {}) {
  const plain = await target.connect(host, port, { timeout: 6000 }).catch((error) => ({ error }));
  if (plain.error) return plain;
  return new Promise((resolve) => {
    let stapled = false;
    const done = (result) => {
      clearTimeout(limit);
      socket.destroy();
      plain.destroy();
      resolve(result);
    };
    const limit = setTimeout(() => done({ error: new Error("no answer in time") }), 4000);
    // The host name is checked separately, so a wrong name does not hide a wrong issuer.
    const socket = tls.connect({
      socket: plain,
      servername: net.isIP(host) ? undefined : host,
      rejectUnauthorized: false,
      requestOCSP: true,
      checkServerIdentity: () => undefined,
      ...options,
    });
    socket.on("OCSPResponse", (response) => (stapled = response?.length > 0));
    socket.on("error", (error) => done({ error }));
    socket.on("close", () => done({ error: new Error("the server hung up") }));
    socket.on("secureConnect", () =>
      done({
        version: socket.getProtocol(),
        cipher: socket.getCipher()?.standardName ?? socket.getCipher()?.name,
        certificate: socket.getPeerX509Certificate(),
        trusted: socket.authorized,
        why: String(socket.authorizationError ?? ""),
        stapled,
      }),
    );
  });
}

const readCertificate = (bytes) => {
  try {
    return new X509Certificate(bytes);
  } catch {
    return undefined;
  }
};

/** The certificate chain that the server sent, starting with its own certificate. */
function chainOf(certificate) {
  const chain = [];
  for (
    let next = certificate;
    next && chain.length < 10 && !chain.some(({ fingerprint256 }) => fingerprint256 === next.fingerprint256);
    next = next.issuerCertificate
  )
    chain.push(next);
  return chain;
}

function describeChain([own, ...rest]) {
  let text;
  try {
    text = describeCertificate(own);
  } catch (error) {
    text = `Subject: ${own.subject}\nNames: ${own.subjectAltName}\nValid: ${own.validFrom} to ${own.validTo}\nIts key cannot be read (${error.message})`;
  }
  const above = rest.map((certificate) =>
    tidy(/(?:^|\n)CN=([^\n]{1,200})/.exec(certificate.subject)?.[1] ?? certificate.subject, 80),
  );
  return [
    ...text.split("\n").map((line) => tidy(line, 600)),
    above.length
      ? `Sent with it: ${above.join(", ")}`
      : own.subject !== own.issuer && "Sent alone, without the certificate of its issuer",
  ].filter(Boolean);
}

const matches = (certificate, host) => {
  try {
    return Boolean(net.isIP(host) ? certificate.checkIP(host) : certificate.checkHost(host));
  } catch {
    return false;
  }
};

function describeHsts(answer) {
  if (!answer?.status) return ["HSTS: not checked, no web server answered here"];
  const header = tidy(answer.headers["strict-transport-security"]);
  const days = Math.round(Number(/max-age\s{0,3}=\s{0,3}"?(\d{1,12})/i.exec(header)?.[1] ?? 0) / 86_400);
  if (!header)
    return [
      "HSTS: no such header",
      "No HSTS header: a browser may still make its first visit without encryption.",
    ];
  return [
    `HSTS: ${header} (${days ? count(days, "day") : "less than a day"})`,
    days < 180 && "The HSTS time is short; half a year or more is usual.",
  ];
}

// ----------------------------------------------------------- technology

// Signs of a technology: name, kind, where to look, pattern. The first group that matches is
// its version.
// Where: the name of a header, "cookie" (names), "generator", "script" (addresses), "page",
// "robots" or "icon".
const SIGNS = [
  ["nginx", "web server", "server", /^nginx(?:\/([\d.]{1,12}))?/i],
  ["OpenResty", "web server", "server", /^openresty(?:\/([\d.]{1,12}))?/i],
  ["Apache", "web server", "server", /^Apache(?:\/([\d.]{1,12}))?(?![\w-])/i],
  ["Microsoft IIS", "web server", "server", /^Microsoft-IIS\/([\d.]{1,6})/i],
  ["LiteSpeed", "web server", "server", /^(?:Open)?LiteSpeed/i],
  ["Caddy", "web server", "server", /^Caddy/i],
  ["lighttpd", "web server", "server", /^lighttpd(?:\/([\d.]{1,12}))?/i],
  ["IBM HTTP Server", "web server", "server", /^IBM_HTTP_Server(?:\/([\d.]{1,12}))?/i],
  ["GoAhead", "web server of a device", "server", /^GoAhead(?:-Webs)?(?:\/([\d.]{1,10}))?/i],
  ["Boa", "web server of a device", "server", /^Boa\/([\w.]{1,15})/i],
  ["thttpd", "web server of a device", "server", /^(?:mini_|t)httpd\/([\w.]{1,12})/i],
  ["Hikvision", "camera", "server", /^(?:App-webs|DNVRS-Webs|Hikvision-Webs)/i],
  ["Apache Tomcat", "app server", "server", /^Apache-Coyote/i],
  ["Apache Tomcat", "app server", "page", /Apache Tomcat\/([\d.]{1,12}(?:-?M\d{1,3})?)/],
  ["Apache Tomcat", "app server", "icon", /^-297069493$/],
  ["Jetty", "app server", "server", /^Jetty\(([\w.-]{1,30})\)/i],
  ["Jetty", "app server", "icon", /^-629047854$/],
  ["Gunicorn", "app server", "server", /^gunicorn(?:\/([\d.]{1,12}))?/i],
  ["Uvicorn", "app server", "server", /^uvicorn/i],
  ["Werkzeug", "app server for development", "server", /Werkzeug\/([\d.]{1,12})/i],
  ["Django development server", "app server for development", "server", /^WSGIServer\/([\d.]{1,8})/i],
  ["Tornado", "app server", "server", /^TornadoServer\/([\d.]{1,12})/i],
  ["CherryPy", "app server", "server", /^CherryPy\/([\d.]{1,12})/i],
  ["Kestrel", "app server", "server", /^Kestrel/i],
  ["WEBrick", "app server for development", "server", /WEBrick\/([\d.]{1,12})/i],
  ["Phusion Passenger", "app server", "server", /Phusion[ _]Passenger(?:\(R\))?[ /]?([\d.]{1,12})?/i],
  ["Phusion Passenger", "app server", "x-powered-by", /Phusion Passenger(?:\(R\))?(?: ([\d.]{1,12}))?/i],
  ["Cowboy", "app server", "server", /^Cowboy/i],
  ["Oracle WebLogic", "app server", "page", /WebLogic Server(?: Version)?:? ([\d.]{4,15})/i],
  ["Oracle WebLogic", "app server", "cookie", /^ADMINCONSOLESESSION$/],
  ["IBM WebSphere", "app server", "server", /^WebSphere Application Server(?:\/([\d.]{1,12}))?/i],
  ["GlassFish", "app server", "server", /GlassFish Server(?: Open Source Edition)?\s{0,3}([\d.]{1,10})?/i],
  ["WildFly", "app server", "server", /^(?:WildFly|JBoss-EAP)\/([\d.]{1,10})/i],
  ["JBoss", "app server", "x-powered-by", /JBoss[-\w]{0,12}(?:\/([\d.]{1,12}))?/i],
  ["Undertow", "app server", "x-powered-by", /^Undertow/i],
  ["Zope", "app server", "server", /^Zope\/\(?(?:Zope )?([\d.]{1,12})/i],
  ["Envoy", "proxy", "server", /^(?:istio-)?envoy/i],
  ["Kong", "proxy", "server", /^kong(?:\/([\d.]{1,12}))?/i],
  ["Kong", "proxy", "via", /\bkong(?:\/([\d.]{1,12}))?/i],
  ["Squid", "proxy", "server", /^squid(?:\/([\d.]{1,12}))?/i],
  ["Squid", "proxy", "via", /\(squid(?:\/([\d.]{1,12}))?/i],
  ["Varnish", "cache", "via", /varnish(?: \(Varnish\/([\d.]{1,6})\))?/i],
  ["Varnish", "cache", "x-varnish", /./],
  ["PHP", "language", "x-powered-by", /PHP(?:\/([\d.]{1,12}))?/i],
  ["PHP", "language", "server", /\bPHP\/([\d.]{1,12})/i],
  ["PHP", "language", "cookie", /^PHPSESSID$/],
  ["Python", "language", "server", /\bPython\/([\d.]{1,12})/i],
  ["Perl", "language", "server", /\bPerl\/v?([\d.]{1,12})/i],
  ["OpenSSL", "library", "server", /\bOpenSSL\/([\w.-]{1,15})/i],
  ["ModSecurity", "firewall", "server", /mod_security(?:2)?(?:\/([\d.]{1,8}))?|ModSecurity/i],
  ["Java", "language", "cookie", /^JSESSIONID$/i],
  ["Java", "language", "x-powered-by", /\b(?:Servlet|JSP)\/[\d.]{1,5}/i],
  ["ASP.NET", "framework", "x-aspnet-version", /^([\d.]{1,15})/],
  ["ASP.NET", "framework", "x-powered-by", /^ASP\.NET/i],
  ["ASP.NET", "framework", "cookie", /^(?:ASP\.NET_SessionId|\.ASPXAUTH)$/],
  ["ASP.NET", "framework", "page", /\bid="__VIEWSTATE"/],
  ["ASP.NET MVC", "framework", "x-aspnetmvc-version", /^([\d.]{1,10})/],
  ["ASP.NET Core", "framework", "cookie", /^\.AspNetCore\./],
  ["Classic ASP", "language", "cookie", /^ASPSESSIONID/],
  ["Adobe ColdFusion", "language", "cookie", /^CF(?:ID|TOKEN)$/],
  ["JavaServer Faces", "framework", "page", /(?:javax|jakarta)\.faces\.ViewState/],
  ["Spring Boot", "framework", "page", /Whitelabel Error Page/],
  ["Spring Boot", "framework", "icon", /^116323821$/],
  ["Play Framework", "framework", "cookie", /^PLAY_SESSION$/],
  ["Express", "framework", "x-powered-by", /^Express$/i],
  ["Express", "framework", "cookie", /^connect\.sid$/],
  ["Next.js", "framework", "x-powered-by", /^Next\.js(?: ([\d.]{1,12}))?/i],
  ["Next.js", "framework", "page", /id="__NEXT_DATA__"|\/_next\/static\//],
  ["Nuxt", "framework", "page", /window\.__NUXT__|id="__nuxt"/],
  ["Gatsby", "framework", "generator", /^Gatsby ([\d.]{1,12})/i],
  ["Gatsby", "framework", "page", /id="___gatsby"/],
  ["Remix", "framework", "page", /window\.__remixContext/],
  ["SvelteKit", "framework", "page", /__sveltekit_|data-sveltekit-/],
  ["Astro", "framework", "generator", /^Astro v([\d.]{1,12})/i],
  ["Meteor", "framework", "page", /__meteor_runtime_config__/],
  ["Blazor", "framework", "script", /_framework\/blazor\.(?:server|web|webassembly)\.js/],
  ["Laravel", "framework", "cookie", /^laravel_session$/],
  ["Livewire", "framework", "page", /\bwire:(?:id|snapshot)=/],
  ["Symfony", "framework", "x-debug-token", /./],
  ["Symfony", "framework", "page", /\bsf-toolbar/],
  ["CodeIgniter", "framework", "cookie", /^ci_session$/],
  ["CakePHP", "framework", "cookie", /^CAKEPHP$/i],
  ["Yii", "framework", "script", /\/yii(?:\.validation|\.activeForm)?\.js/],
  ["Django", "framework", "page", /name=["']csrfmiddlewaretoken["']/],
  ["Django", "framework", "cookie", /^csrftoken$/],
  ["Ruby on Rails", "framework", "page", /name="csrf-param" content="authenticity_token"/],
  ["Phoenix", "framework", "page", /\bdata-phx-main|\bphx-track-static/],
  ["WordPress", "CMS", "generator", /^WordPress(?: ([\d.]{1,12}))?/i],
  ["WordPress", "CMS", "page", /\/wp-(?:content|includes)\//],
  ["WordPress", "CMS", "link", /rel="https:\/\/api\.w\.org\/"/],
  ["WordPress", "CMS", "robots", /\/wp-admin\//],
  ["WooCommerce", "shop", "generator", /^WooCommerce ([\d.]{1,12})/i],
  ["Elementor", "WordPress plugin", "generator", /^Elementor ([\d.]{1,12})/i],
  ["Joomla", "CMS", "generator", /^Joomla!/i],
  ["Joomla", "CMS", "page", /\/media\/(?:jui|system|vendor)\/js\//],
  ["Joomla", "CMS", "robots", /\/administrator\//],
  ["Joomla", "CMS", "icon", /^1627330242$/],
  ["Drupal", "CMS", "x-generator", /^Drupal(?: ([\d.]{1,8}))?/i],
  ["Drupal", "CMS", "generator", /^Drupal(?: ([\d.]{1,8}))?/i],
  [
    "Drupal",
    "CMS",
    "page",
    /data-drupal-|Drupal\.settings|\/sites\/(?:default|all)\/(?:files|modules|themes)\//,
  ],
  ["Drupal", "CMS", "x-drupal-cache", /./],
  ["Drupal", "CMS", "icon", /^1015329088$/],
  ["TYPO3", "CMS", "generator", /^TYPO3(?: CMS)?(?: ([\d.]{1,8}))?/i],
  ["TYPO3", "CMS", "page", /\/typo3(?:conf|temp)\//],
  ["Magento", "shop", "page", /\bMage\.Cookies|Magento_Ui|mage\/cookies|data-mage-init/],
  ["Magento", "shop", "cookie", /^(?:mage-|X-Magento-Vary$)/],
  ["Shopify", "shop", "x-shopid", /./],
  ["Shopify", "shop", "page", /cdn\.shopify\.com|Shopify\.theme/],
  ["PrestaShop", "shop", "generator", /^PrestaShop/i],
  ["PrestaShop", "shop", "cookie", /^PrestaShop-/],
  ["OpenCart", "shop", "cookie", /^OCSESSID$/],
  ["OpenCart", "shop", "page", /\/catalog\/view\/(?:theme|javascript)\//],
  ["BigCommerce", "shop", "page", /cdn\d{0,2}\.bigcommerce\.com/],
  ["Squarespace", "website builder", "server", /^Squarespace/i],
  ["Squarespace", "website builder", "page", /static1\.squarespace\.com/],
  ["Wix", "website builder", "x-wix-request-id", /./],
  ["Webflow", "website builder", "page", /\bdata-wf-(?:site|page)=/],
  ["Ghost", "CMS", "generator", /^Ghost ([\d.]{1,8})/i],
  ["Hugo", "site generator", "generator", /^Hugo ([\d.]{1,12})/i],
  ["Jekyll", "site generator", "generator", /^Jekyll v?([\d.]{1,12})/i],
  ["Docusaurus", "site generator", "generator", /^Docusaurus v?([\d.]{1,12})/i],
  ["MkDocs", "site generator", "generator", /^mkdocs-([\d.]{1,12})/i],
  ["VuePress", "site generator", "generator", /^VuePress ([\d.]{1,12})/i],
  ["VitePress", "site generator", "generator", /^VitePress v([\d.]{1,12})/i],
  ["Hexo", "site generator", "generator", /^Hexo ([\d.]{1,12})/i],
  ["Eleventy", "site generator", "generator", /^Eleventy v?([\d.]{1,12})/i],
  ["Umbraco", "CMS", "x-umbraco-version", /^([\d.]{1,12})/],
  ["Umbraco", "CMS", "cookie", /^UMB[-_]/],
  ["Sitecore", "CMS", "cookie", /^SC_ANALYTICS_GLOBAL_COOKIE$/],
  ["Kentico", "CMS", "cookie", /^CMS(?:PreferredCulture|CookieLevel)$/],
  ["DNN", "CMS", "cookie", /^(?:DotNetNukeAnonymous|\.DOTNETNUKE|dnn_IsMobile)$/],
  ["SharePoint", "CMS", "microsoftsharepointteamservices", /^([\d.]{1,20})/],
  ["Adobe Experience Manager", "CMS", "page", /\/etc\.clientlibs\/|\/content\/dam\//],
  ["Liferay", "CMS", "liferay-portal", /./],
  ["Liferay", "CMS", "cookie", /^GUEST_LANGUAGE_ID$/],
  ["Craft CMS", "CMS", "cookie", /^CraftSessionId$/],
  ["Craft CMS", "CMS", "x-powered-by", /Craft CMS/i],
  ["Strapi", "CMS", "x-powered-by", /^Strapi/i],
  ["Contao", "CMS", "generator", /^Contao/i],
  ["Concrete CMS", "CMS", "generator", /^concrete(?:5| CMS)(?: - ([\d.]{1,10}))?/i],
  ["Bitrix", "CMS", "cookie", /^BITRIX_SM_/],
  ["MediaWiki", "wiki", "generator", /^MediaWiki ([\d.]{1,12})/i],
  ["DokuWiki", "wiki", "generator", /^DokuWiki/i],
  ["DokuWiki", "wiki", "cookie", /^DokuWiki$/],
  ["Confluence", "wiki", "x-confluence-request-time", /./],
  ["Confluence", "wiki", "page", /name="ajs-version-number" content="([\d.]{1,12})"/],
  ["Discourse", "forum", "generator", /^Discourse ([\d.]{1,12})/i],
  ["phpBB", "forum", "cookie", /^phpbb3?_/],
  ["vBulletin", "forum", "generator", /^vBulletin ([\d.]{1,8})/i],
  ["XenForo", "forum", "cookie", /^xf_(?:csrf|session)$/],
  ["MyBB", "forum", "cookie", /^mybb\[/],
  ["Moodle", "learning platform", "cookie", /^MoodleSession/],
  ["Nextcloud", "file sharing", "cookie", /^(?:__Host-)?nc_sameSiteCookie/],
  ["Nextcloud", "file sharing", "icon", /^167837543$/],
  ["ownCloud", "file sharing", "icon", /^663892747$/],
  ["Roundcube", "mail", "cookie", /^roundcube_sessid$/],
  ["Roundcube", "mail", "icon", /^-1754690812$/],
  ["Zimbra", "mail", "cookie", /^ZM_(?:TEST|LOGIN_CSRF)$/],
  ["Zimbra", "mail", "icon", /^1624375939$/],
  ["Microsoft Exchange", "mail", "x-owa-version", /^([\d.]{1,20})/],
  ["Microsoft Exchange", "mail", "page", /\/owa\/auth\/([\d.]{5,20})\//],
  ["phpMyAdmin", "database tool", "cookie", /^(?:phpMyAdmin|pma_lang)/],
  ["phpMyAdmin", "database tool", "page", /<title>phpMyAdmin(?: ([\d.]{1,8}))?/i],
  ["phpMyAdmin", "database tool", "icon", /^-476231906$/],
  ["Adminer", "database tool", "page", /Adminer<\/a> ?<span class="version">([\d.]{1,8})/],
  ["Jenkins", "build server", "x-jenkins", /^([\d.]{1,12})/],
  ["Jenkins", "build server", "icon", /^81586312$/],
  ["GitLab", "code hosting", "cookie", /^_gitlab_session$/],
  ["GitLab", "code hosting", "page", /content="GitLab"/],
  ["Gitea", "code hosting", "cookie", /^i_like_gitea$/],
  ["Gitea", "code hosting", "page", /Powered by Gitea[^]{0,60}?Version: ?([\w.+-]{1,20})/],
  ["Gogs", "code hosting", "cookie", /^i_like_gogs$/],
  ["Bitbucket", "code hosting", "cookie", /^BITBUCKETSESSIONID$/],
  ["Jira", "ticket system", "page", /content="JIRA"[^>]{0,80}data-version="([\d.]{1,12})"/i],
  ["Jira", "ticket system", "cookie", /^atlassian\.xsrf\.token$/],
  ["GLPI", "ticket system", "icon", /^-1474875778$/],
  ["Sonatype Nexus", "package store", "server", /^Nexus\/([\d.-]{1,15})/i],
  ["Artifactory", "package store", "server", /^Artifactory\/([\d.]{1,12})/i],
  ["SonarQube", "code checker", "page", /<title>SonarQube/i],
  ["SonarQube", "code checker", "icon", /^1485257654$/],
  ["Grafana", "monitoring", "page", /grafanaBootData/],
  ["Grafana", "monitoring", "icon", /^2123863676$/],
  ["Prometheus", "monitoring", "page", /<title>Prometheus Time Series/i],
  ["Kibana", "monitoring", "kbn-name", /./],
  ["Kibana", "monitoring", "page", /<kbn-injected-metadata/],
  ["Zabbix", "monitoring", "cookie", /^zbx_session/],
  ["Zabbix", "monitoring", "icon", /^892542951$/],
  ["Nagios", "monitoring", "page", /<title>Nagios/i],
  ["Nagios", "monitoring", "icon", /^-885999798$/],
  ["Cacti", "monitoring", "cookie", /^Cacti$/],
  ["Cacti", "monitoring", "icon", /^-1797138069$/],
  ["Splunk", "monitoring", "server", /^Splunkd/i],
  ["Elasticsearch", "database", "x-elastic-product", /^Elasticsearch/i],
  ["Elasticsearch", "database", "page", /"number"\s?:\s?"([\d.]{1,12})"[^]{0,400}"lucene_version"/],
  ["CouchDB", "database", "server", /^CouchDB\/([\d.]{1,12})/i],
  ["MinIO", "file storage", "server", /^MinIO/i],
  [
    "Kubernetes API",
    "container platform",
    "page",
    /"kind":\s?"Status"[^]{0,300}"reason":\s?"(?:Forbidden|Unauthorized)"/,
  ],
  ["Docker registry", "container platform", "docker-distribution-api-version", /./],
  ["Portainer", "container platform", "page", /<title>Portainer/i],
  ["Portainer", "container platform", "icon", /^-585062213$/],
  ["Vault", "secret store", "icon", /^376050326$/],
  ["Consul", "service directory", "icon", /^-810623709$/],
  ["Keycloak", "login service", "cookie", /^KC_RESTART$/],
  ["Keycloak", "login service", "icon", /^-1105083093$/],
  ["Apache Airflow", "job scheduler", "page", /<title>[^<]{0,30}Airflow/i],
  ["Apache Superset", "data tool", "icon", /^1582430156$/],
  ["Metabase", "data tool", "page", /<title>Metabase/i],
  ["Metabase", "data tool", "icon", /^1487164831$/],
  ["Jupyter", "data tool", "page", /<title>Jupyter|jupyter-config-data/i],
  ["Jupyter", "data tool", "icon", /^-895963602$/],
  ["JupyterHub", "data tool", "x-jupyterhub-version", /^([\d.]{1,12})/],
  ["Apache NiFi", "data tool", "icon", /^-1132465110$/],
  ["RabbitMQ management", "message queue", "page", /<title>RabbitMQ Management/i],
  ["Mattermost", "chat", "icon", /^1023983937$/],
  ["Webmin", "admin panel", "server", /^MiniServ\/([\d.]{1,8})/i],
  ["cPanel", "admin panel", "server", /^cpsrvd(?:\/([\d.]{1,12}))?/i],
  ["Plesk", "admin panel", "x-powered-by", /^Plesk/i],
  [
    "Swagger UI",
    "API documentation",
    "page",
    /swagger-ui(?:-bundle|-standalone-preset)?\.(?:js|css)|SwaggerUIBundle/,
  ],
  ["Swagger UI", "API documentation", "icon", /^-1128940573$/],
  ["GraphQL Playground", "API tool", "page", /GraphQL Playground|graphiql(?:\.min)?\.js/i],
  ["Citrix Gateway", "remote access", "page", /\/vpn\/(?:index\.html|js\/)|_ctxstxt_/],
  ["Ivanti Connect Secure", "remote access", "page", /\/dana-na\//],
  ["Fortinet FortiGate", "remote access", "page", /\/remote\/fgt_lang|top\.location="?\/remote\/login/],
  ["Fortinet FortiGate", "remote access", "cookie", /^SVPNCOOKIE$/],
  ["Cisco ASA", "remote access", "page", /\/\+CSCOE\+\//],
  ["Cisco ASA", "remote access", "cookie", /^webvpn/],
  ["Palo Alto GlobalProtect", "remote access", "page", /\/global-protect\/|GlobalProtect Portal/],
  ["SonicWall", "remote access", "server", /^SonicWALL/i],
  ["VMware", "virtual machines", "page", /<title>(?:ID_VC_Welcome|VMware ESXi|VMware Horizon)/i],
  ["pfSense", "firewall", "page", /<title>pfSense/i],
  ["MikroTik RouterOS", "router", "page", /RouterOS v?([\d.]{1,10})/i],
  ["Synology DSM", "network storage", "page", /SYNO\.SDS|<title>[^<]{0,40}Synology/i],
  ["Cloudflare", "CDN and firewall", "server", /^cloudflare/i],
  ["Cloudflare", "CDN and firewall", "cf-ray", /./],
  ["Akamai", "CDN", "server", /^Akamai/i],
  ["Akamai", "CDN", "x-akamai-transformed", /./],
  ["Fastly", "CDN", "x-served-by", /^cache-[a-z]{3}/i],
  ["Fastly", "CDN", "x-fastly-request-id", /./],
  ["Amazon CloudFront", "CDN", "x-amz-cf-id", /./],
  ["Azure Front Door", "CDN", "x-azure-ref", /./],
  ["Bunny", "CDN", "server", /^BunnyCDN/i],
  ["KeyCDN", "CDN", "server", /^keycdn/i],
  ["Imperva", "firewall", "x-iinfo", /./],
  ["Imperva", "firewall", "cookie", /^(?:visid_incap|incap_ses)_/],
  ["Sucuri", "firewall", "x-sucuri-id", /./],
  ["AWS WAF", "firewall", "x-amzn-waf-action", /./],
  ["AWS WAF", "firewall", "cookie", /^aws-waf-token$/],
  ["Barracuda", "firewall", "cookie", /^barra_counter_session$/],
  ["FortiWeb", "firewall", "cookie", /^FORTIWAFSID/],
  ["Reblaze", "firewall", "cookie", /^rbzid$/],
  ["Wallarm", "firewall", "server", /^nginx-wallarm/i],
  ["DataDome", "bot protection", "cookie", /^datadome$/],
  ["HUMAN", "bot protection", "cookie", /^_px(?:hd|vid|2|3)?$/],
  ["reCAPTCHA", "bot protection", "script", /\/recaptcha\/(?:api|enterprise)\.js/],
  ["hCaptcha", "bot protection", "script", /\bhcaptcha\.com\/1\/api\.js/],
  ["F5 BIG-IP", "load balancer", "cookie", /^(?:BIGipServer|TS01[0-9a-f]{6}$)/],
  ["F5 BIG-IP", "load balancer", "server", /^BigIP/i],
  ["Citrix NetScaler", "load balancer", "cookie", /^(?:NSC_|citrix_ns_id)/],
  ["AWS load balancer", "load balancer", "server", /^awselb/i],
  ["AWS load balancer", "load balancer", "cookie", /^AWSALB/],
  ["Azure Application Gateway", "load balancer", "cookie", /^ApplicationGatewayAffinity/],
  ["Azure App Service", "hosting", "cookie", /^ARRAffinity/],
  ["Amazon S3", "hosting", "server", /^AmazonS3/i],
  ["Google Cloud", "hosting", "via", /^1\.1 google/i],
  ["Vercel", "hosting", "server", /^Vercel/i],
  ["Netlify", "hosting", "server", /^Netlify/i],
  ["GitHub Pages", "hosting", "server", /^GitHub\.com/i],
  ["Heroku", "hosting", "via", /\bvegur/i],
  ["Fly.io", "hosting", "fly-request-id", /./],
  ["Render", "hosting", "x-render-origin-server", /./],
  ["Angular", "JavaScript library", "page", /\bng-version="([\d.]{1,12})/],
  ["AngularJS", "JavaScript library", "page", /\sng-app(?:=|>|\s)/],
  ["React", "JavaScript library", "page", /\bdata-reactroot/],
  ["Vue", "JavaScript library", "page", /\sdata-v-(?:app|[0-9a-f]{8})\b/],
  ["Svelte", "JavaScript library", "page", /class="(?:[\w -]{0,200} )?svelte-[a-z0-9]{5,8}/],
  ["Ember", "JavaScript library", "page", /\bid="ember\d{1,6}"/],
  ["Alpine.js", "JavaScript library", "page", /\sx-data=/],
  ["htmx", "JavaScript library", "page", /\shx-(?:get|post|target)=/],
  ["webpack", "build tool", "page", /webpack(?:Jsonp|Chunk)/],
  ["Vite development server", "build tool", "script", /\/@vite\/client/],
];

// Libraries by file name: npm package, display name, other file names. A package in brackets
// is not on npm.
const LIBRARIES = new Map(
  "jquery,jQuery|jquery-ui,jQuery UI|jquery-migrate,jQuery Migrate|jquery-validation,jQuery Validation,jquery-validate|bootstrap,Bootstrap|angular,AngularJS,angularjs|vue,Vue|react,React|react-dom,React DOM|preact,Preact|lodash,Lodash|underscore,Underscore|backbone,Backbone|moment,Moment|d3,D3|three,Three.js|handlebars,Handlebars|mustache,Mustache|dompurify,DOMPurify,purify|tinymce,TinyMCE|ckeditor4,CKEditor 4,ckeditor|select2,Select2|datatables.net,DataTables,jquery-datatables,datatables|swiper,Swiper|chart.js,Chart.js,chart|highcharts,Highcharts|echarts,ECharts|leaflet,Leaflet|socket.io-client,Socket.IO,socket-io|sockjs-client,SockJS,sockjs|axios,Axios|alpinejs,Alpine.js,alpine|htmx.org,htmx,htmx|requirejs,RequireJS,require|modernizr,Modernizr|knockout,Knockout|popper.js,Popper,popper|sweetalert2,SweetAlert2|video.js,Video.js,video|plotly.js,Plotly,plotly|pdfjs-dist,PDF.js,pdf|mathjax,MathJax|katex,KaTeX|mermaid,Mermaid|highlight.js,Highlight.js,highlight|prismjs,Prism,prism|quill,Quill|summernote,Summernote|froala-editor,Froala Editor,froala|marked,Marked|showdown,Showdown|ember-source,Ember,ember|gsap,GSAP,tweenmax|slick-carousel,Slick,slick|owl.carousel,Owl Carousel,owl-carousel|@fancyapps/fancybox,Fancybox,jquery-fancybox,fancybox|magnific-popup,Magnific Popup,jquery-magnific-popup|lightbox2,Lightbox,lightbox|toastr,Toastr|font-awesome,Font Awesome,fontawesome|bulma,Bulma|foundation-sites,Foundation,foundation|semantic-ui,Semantic UI,semantic|materialize-css,Materialize,materialize|vuetify,Vuetify|zepto,Zepto|crypto-js,CryptoJS,cryptojs|jsrsasign,jsrsasign|jszip,JSZip|swagger-ui-dist,Swagger UI,swagger-ui|graphiql,GraphiQL|core-js,core-js|dropzone,Dropzone|codemirror,CodeMirror|ace-builds,Ace,ace|jstree,jsTree|flatpickr,flatpickr|tailwindcss,Tailwind CSS,tailwind|(prototype),Prototype|(mootools),MooTools|(yui),YUI|(dojo),Dojo|(ext-all),Ext JS"
    .split("|")
    .flatMap((line) => {
      const [id, name, ...files] = line.split(",");
      const library = { name, npm: id.startsWith("(") ? undefined : id };
      return [id.replace(/[()]/g, ""), ...files].map((file) => [file, library]);
    }),
);
const EXTRA = String.raw`(?:[.-](?:min|slim|bundle|umd|global|esm|prod|production|development|full|core|all|custom|pkgd|compat|runtime|packed|pack)){0,4}`;
const VERSION = String.raw`(\d{1,4}\.\d{1,4}(?:\.\d{1,6})?(?:-(?:alpha|beta|rc)[\w.]{0,8})?)`;
const FILE_STYLES = [
  /\/((?:@[\w.-]{1,40}\/)?[\w.-]{1,60})@(\d{1,4}(?:\.[\w-]{1,12}){0,4})(?:\/|$)/, // npm/vue@3.2.1/
  new RegExp(String.raw`\/libs?\/([\w.-]{1,60})\/${VERSION}\/`), // ajax/libs/jquery/3.4.1/
  new RegExp(String.raw`\/([a-z][\w.-]{0,50}?)[.-]v?${VERSION}${EXTRA}\.(?:js|css)`, "i"), // jquery-3.4.1.min.js
  new RegExp(
    String.raw`\/([a-z][\w.-]{0,50}?)${EXTRA}\.(?:js|css)\?(?:v|ver|version)=${VERSION}(?:&|$)`,
    "i",
  ), // jquery.min.js?ver=3.6.0
  new RegExp(String.raw`\/${VERSION}\/(?:[\w-]{1,20}\/){0,2}([a-z][\w.-]{0,50}?)${EXTRA}\.(?:js|css)`, "i"), // 3.3.7/js/bootstrap.min.js
  new RegExp(String.raw`\/([a-z][\w.-]{0,50}?)${EXTRA}\.(?:js|css)`, "i"),
];

/** Recognizes a library by the URL of its file. -> { name, npm, version } */
export function libraryIn(address) {
  const text = `/${address.slice(0, 400)}`;
  for (const style of FILE_STYLES) {
    const [, a, b] = style.exec(text) ?? [];
    const [file, version] = /^\d/.test(a) ? [b, a] : [a, b];
    const key = file?.toLowerCase();
    const known = LIBRARIES.get(key) ?? LIBRARIES.get(key?.replace(/[.-]?js$/, "").replaceAll(".", "-"));
    if (known) return { ...known, version };
    if (file && style === FILE_STYLES[0]) return { name: file, npm: file, version }; // the URL contains the package name
  }
}

// Public files that contain the version of a recognized product, relative to the folder of
// the page.
const TELLS_VERSION = {
  WordPress: ["feed/", /<generator>https?:\/\/wordpress\.org\/\?v=([\d.]{1,12})/],
  Joomla: ["administrator/manifests/files/joomla.xml", /<version>([\d.]{1,12})/],
  Drupal: ["CHANGELOG.txt", /^Drupal ([\d.]{1,8}),/m],
  Magento: ["magento_version", /^Magento\/([\d.]{1,8})/],
  Moodle: ["lib/upgrade.txt", /^=== ([\d.]{1,8}) ===/m],
  Nextcloud: ["status.php", /"versionstring":"([\d.]{1,12})"/],
  ownCloud: ["status.php", /"versionstring":"([\d.]{1,12})"/],
  phpMyAdmin: ["README", /^Version ([\d.]{1,12})/m],
  Gitea: ["api/v1/version", /"version":"([\w.+-]{1,30})"/],
  Jira: ["rest/api/2/serverInfo", /"version":"([\d.]{1,12})"/],
  SonarQube: ["api/server/version", /^([\d.]{3,20})$/],
  Grafana: ["api/health", /"version":\s?"([\w.+-]{1,20})"/],
  Prometheus: ["api/v1/status/buildinfo", /"version":"([\w.-]{1,20})"/],
  Metabase: ["api/session/properties", /"tag":"v?([\d.]{1,15})"/],
  Portainer: ["api/status", /"Version":"([\d.]{1,12})"/],
  Jupyter: ["api", /"version":\s?"([\w.-]{1,20})"/],
  "Kubernetes API": ["version", /"gitVersion":\s?"v([\w.+-]{1,30})"/],
  Vault: ["v1/sys/health", /"version":"([\w.+-]{1,20})"/],
};

/** MurmurHash3 of the icon as base64 with line breaks, which is how Shodan hashes favicons. */
export function iconHash(bytes) {
  const text = Buffer.from(bytes.toString("base64").replace(/.{1,76}/g, "$&\n"));
  const mix = (k) => {
    const part = Math.imul(k, 0xcc9e2d51);
    return Math.imul((part << 15) | (part >>> 17), 0x1b873593);
  };
  const whole = text.length & ~3;
  let hash = 0;
  for (let at = 0; at < whole; at += 4) {
    hash ^= mix(text.readInt32LE(at));
    hash = (Math.imul((hash << 13) | (hash >>> 19), 5) + 0xe6546b64) | 0;
  }
  if (whole < text.length) hash ^= mix(text.subarray(whole).reduceRight((sum, byte) => (sum << 8) | byte, 0));
  hash ^= text.length;
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return hash ^ (hash >>> 16);
}

const attribute = (tag, name) =>
  new RegExp(`\\s${name}\\s{0,5}=\\s{0,5}(?:"([^"]{0,600})"|'([^']{0,600})'|([^\\s"'>]{1,600}))`, "i")
    .exec(tag)
    ?.slice(1)
    .find((value) => value !== undefined) ?? "";

/**
 * Reads the scripts, generator tag and icon of a page. Only three kinds of tags matter, so
 * there is no full parser. -> { scripts, generator, icon }
 */
function partsOf(html) {
  const parts = { scripts: [], generator: [], icon: undefined };
  let end = 0;
  for (const { index, 1: kind } of html.matchAll(/<(script|link|meta)\b/gi)) {
    if (index < end) continue; // inside the previous tag
    end = html.indexOf(">", index);
    if (end < 0 || parts.scripts.length >= 300) break;
    const tag = html.slice(index, Math.min(end, index + 1500));
    if (/meta/i.test(kind)) {
      if (parts.generator.length < 10 && /^generator$/i.test(attribute(tag, "name")))
        parts.generator.push(attribute(tag, "content").slice(0, 200));
      continue;
    }
    const isScript = /script/i.test(kind);
    const [rel, address] = [attribute(tag, "rel"), attribute(tag, isScript ? "src" : "href")];
    if (!isScript && /\bicon\b/i.test(rel)) parts.icon ||= address;
    else if (address && (isScript || /stylesheet/i.test(rel))) parts.scripts.push(address.slice(0, 400));
  }
  return parts;
}

/** Collects recognized technologies, with the first version found and up to two pieces of evidence. */
class Findings {
  #all = new Map();

  add(name, { kind, version, evidence, npm, address }) {
    const entry = this.#all.get(name) ?? { name, kind, evidence: [] };
    entry.version ??= version?.replace(/\.+$/, "") || undefined;
    entry.npm ??= npm;
    entry.address ??= address;
    if (entry.evidence.length < 2 && !entry.evidence.includes(evidence)) entry.evidence.push(evidence);
    this.#all.set(name, entry);
  }

  list() {
    return [...this.#all.values()];
  }
}

async function matchSigns(found, headers, seen) {
  const breathe = breather();
  for (const [name, kind, where, pattern] of SIGNS) {
    await breathe();
    for (const text of seen[where] ?? [headers[where]].flat().filter((value) => value !== undefined)) {
      const hit = pattern.exec(text);
      if (!hit) continue;
      const evidence =
        {
          page: `page has ${tidy(hit[0], 80)}`,
          cookie: `cookie ${tidy(text, 60)}`,
          generator: `generator tag "${tidy(text, 80)}"`,
          script: `loads ${tidy(text, 120)}`,
          robots: `robots.txt has ${tidy(hit[0], 60)}`,
          icon: "its icon",
        }[where] ?? `header ${where}: ${tidy(text, 100)}`;
      found.add(name, { kind, version: hit.slice(1).find(Boolean), evidence });
      break;
    }
  }
}

/** Recognizes libraries and WordPress plugins by the URLs of their files. */
function matchFiles(found, scripts, base) {
  for (const src of scripts) {
    const library = libraryIn(src);
    if (library)
      found.add(library.name, {
        kind: "JavaScript library",
        version: library.version,
        npm: library.npm,
        evidence: `loads ${tidy(src, 120)}`,
        address: URL.parse(src, base)?.href,
      });
    const [, plugin] = /\/wp-content\/plugins\/([a-z0-9-]{2,60})\//.exec(src) ?? [];
    const version = plugin && /[?&]ver=([\d.]{1,15})/.exec(src)?.[1];
    if (plugin)
      found.add(`WordPress plugin ${plugin}`, {
        kind: "plugin",
        version,
        evidence: `loads ${tidy(src, 120)}${version ? " (some plugins show the version of WordPress there)" : ""}`,
      });
  }
}

// -------------------------------------------------------------- owners

const RDAP = { accept: "application/rdap+json, application/json" };
const day = (text) =>
  Number.isNaN(Date.parse(text)) ? "unknown" : new Date(text).toISOString().slice(0, 10);
/** The name of a contact in a registry's answer. Contact details of people are left out. */
const nameOf = (record, role) => {
  const card = list(
    list(list(record?.entities).find((entity) => list(entity?.roles).includes(role))?.vcardArray)[1],
  );
  return tidy(
    card.find((line) => line?.[0] === "fn")?.[3] || card.find((line) => line?.[0] === "org")?.[3],
    100,
  );
};

export function describeDomain(record) {
  const dates = Object.fromEntries(
    list(record.events).map((event) => [event?.eventAction, event?.eventDate]),
  );
  const status = list(record.status).map((word) => tidy(word, 40));
  const left = Math.floor((Date.parse(dates.expiration) - Date.now()) / 86_400_000);
  const notes = [
    left < 0
      ? "It has expired."
      : left < 45 &&
        `Lead: it expires in ${count(left, "day")}. If nobody renews it, somebody else can register it.`,
    status.some((word) => /pending delete|redemption/i.test(word)) &&
      "Lead: it is about to be deleted. Then everybody can register it.",
    !status.some((word) => /transfer prohibited/i.test(word)) &&
      "The registry shows no lock against a transfer to another registrar.",
    Date.now() - Date.parse(dates.registration) < 30 * 86_400_000 &&
      "It was registered less than a month ago.",
  ].filter(Boolean);
  return [
    `Registrar: ${nameOf(record, "registrar") || "not named"}`,
    ...(nameOf(record, "registrant") ? [`Owner: ${nameOf(record, "registrant")}`] : []),
    `Registered ${day(dates.registration)}, last changed ${day(dates["last changed"])}, expires ${day(dates.expiration)}`,
    `Status: ${some(status, 12) || "none"}`,
    `Name servers: ${
      some(
        list(record.nameservers).map((server) => tidy(server?.ldhName, 100).toLowerCase()),
        12,
      ) || "none"
    }`,
    `DNSSEC: ${record.secureDNS?.delegationSigned ? "signed" : "not signed"}`,
    ...notes,
  ].join("\n");
}

export function describeNetwork(address, record) {
  const range = list(record.cidr0_cidrs).map((cidr) =>
    tidy(`${cidr?.v4prefix ?? cidr?.v6prefix}/${cidr?.length}`, 60),
  );
  const owner =
    nameOf(record, "registrant") ||
    nameOf(record, "administrative") ||
    tidy(list(list(record.remarks)[0]?.description)[0], 100);
  return `${address} is in the network ${tidy(record.name, 80) || "without a name"} (${some(range, 3) || `${tidy(record.startAddress, 60)} to ${tidy(record.endAddress, 60)}`})${owner ? `, owned by ${owner}` : ""}${record.country ? `, ${tidy(record.country, 10)}` : ""}`;
}

/**
 * Asks the registry in charge. An unregistered name and a TLD without RDAP give the same
 * answer, so IANA's list of TLDs decides.
 */
async function askRegistry(lookUp, domain) {
  const record = await lookUp(`https://rdap.org/domain/${domain}`, { headers: RDAP });
  if (record?.objectClassName) return describeDomain(record);
  if (record !== undefined) throw new Error("the registry sent something that cannot be read");
  const ending = domain.split(".").at(-1);
  const registries = await lookUp("https://data.iana.org/rdap/dns.json");
  const known = list(registries?.services).some((service) => list(service?.[0]).includes(ending));
  return known
    ? `The registry does not know ${domain}, so it is probably not registered. Lead: then everybody can register it.`
    : `The registry of .${ending} does not offer this kind of lookup. Its website has a search page.`;
}

// ------------------------------------------------------------- archive

const ARCHIVE_TIME = 60_000; // ms; no further page is requested after this

/**
 * Reads the list of the web archive page by page until the time is over. The archive splits
 * its pages before it filters them, so an empty page is not the end.
 * -> { addresses, read, parts, trouble }
 */
async function readArchive({ lookUp, memory, signal }, { domain, everyName, filter }) {
  const isFolder = filter.startsWith("/");
  const where = `${isFolder ? `url=${encodeURIComponent(domain + filter)}&matchType=prefix` : `url=${domain}&matchType=${everyName ? "domain" : "host"}`}&pageSize=10`;
  const rule =
    filter && !isFolder
      ? `&filter=${encodeURIComponent(`original:(?i).*${filter.replace(/[.?+]/g, "\\$&")}.*`)}`
      : "";
  const seen = { addresses: [], read: 0, parts: undefined, trouble: undefined };
  const ask = async (question, fits) => {
    const read = async () => {
      const answer = await lookUp(`https://web.archive.org/cdx/search/cdx?${where}${question}`, {
        timeout: 30_000,
        max: 10_000_000,
      });
      if (!fits(answer)) throw new Error("web.archive.org sent something that cannot be read."); // an error page is not an empty list
      return answer;
    };
    try {
      return await kept(memory, where + question, () => askTwice(read, signal));
    } catch (error) {
      signal?.throwIfAborted();
      seen.trouble = tidy(error.message, 100);
    }
  };
  const until = Date.now() + ARCHIVE_TIME;
  seen.parts = await ask("&showNumPages=true", Number.isInteger);
  while (seen.read < seen.parts && Date.now() < until && seen.addresses.length < 20_000) {
    const rows = await ask(
      `&page=${seen.read}&output=json&fl=original&filter=!statuscode:404&collapse=urlkey${rule}`,
      Array.isArray,
    );
    if (!rows) break;
    seen.addresses.push(...rows.slice(1).map((row) => row?.[0])); // the first row has the column names
    seen.read++;
  }
  return seen;
}

const JUNK = /https?:\/|%(?:22|27|3c|3e|5b|5d|7b|7d|60)|["'<>[\]{}`$|\\]/i; // code fragments and links that ran together
const BORING = /\.(?:png|jpe?g|gif|svg|ico|webp|css|woff2?|ttf|eot|mp[34]|webm|avif)$/i;
// URLs worth a second look: title, what the path looks like.
const INTERESTING = [
  [
    "Files that may not be meant for the public",
    /\.(?:bak|old|orig|save|sw[op]|sql|sqlite3?|db|mdb|dump|tar|tgz|gz|bz2|zip|rar|7z|env|ini|conf|config|cfg|log|pem|key|p12|pfx|htpasswd|git|svn|ya?ml|toml|csv|xlsx?|docx?)(?:$|\/|~)|\/\.(?:git|svn|env|aws|ssh)/i,
  ],
  [
    "Admin and sign-in",
    /\/(?:[\w-]{0,20}admin[\w-]{0,20}|manage(?:r|ment)?|console|dashboard|log-?in|sign-?in|phpmyadmin|cpanel|backend|controlpanel|wp-login\.php)(?:$|[/.])/i,
  ],
  [
    "APIs",
    /\/(?:api|apis|graphql|rest|swagger|openapi|wsdl|soap|odata|rpc|xmlrpc\.php|actuator|v\d{1,2})(?:$|[/.-])/i,
  ],
  [
    "Tests and leftovers",
    /\/(?:tests?|testing|dev|staging|beta|old|backups?|debug|temp|tmp|phpinfo\.php|info\.php|server-status|examples?|demo)(?:$|[/.])/i,
  ],
];
const TELLING =
  /^(?:url|uri|u|link|src|source|dest|destination|target|redirect(?:_?ur[il])?|return(?:_?(?:to|url))?|next|continue|goto|out|view|file|filename|path|dir|folder|page|template|include|doc|document|load|read|cmd|exec|command|run|query|search|q|s|id|uid|user(?:_?id)?|account|order|key|token|debug|callback|jsonp|lang|xml|data)$/i;

/** Groups archived URLs by page, with the names of their parameters but never the values. */
export async function groupPages(addresses, includes) {
  const breathe = breather();
  const pages = new Map(); // "host/path" -> parameter names
  let [outside, junk] = [0, 0];
  for (const address of addresses) {
    await breathe();
    const url = URL.parse(String(address).slice(0, 2000));
    if (!url || JUNK.test(url.pathname)) {
      junk++;
      continue;
    }
    if (!includes(url.hostname)) {
      outside++;
      continue;
    }
    const page = tidy(url.hostname + url.pathname, 200);
    if (!pages.has(page)) pages.set(page, new Set());
    for (const name of url.searchParams.keys())
      if (pages.get(page).size < 20) pages.get(page).add(tidy(name.replace(/^amp;/, ""), 40));
  }
  return { pages, outside, junk };
}

/** Pages that differ only in numbers share one line. */
const families = (pages) =>
  [...Map.groupBy(pages, ([page]) => page.replace(/\d+/g, "0")).values()].map(
    ([[page, names], ...others]) =>
      `${page}${names.size ? ` ? ${[...names].join(", ")}` : ""}${others.length ? ` (and ${others.length} more that differ only in numbers)` : ""}`,
  );

// ---------------------------------------------------------------- tools

export default {
  id: "recon",
  name: "Map a target",
  icon: "target",
  about:
    "Finds out what a target offers: names, ports, encryption, technology. Only hosts in the scope of an engagement.",
  when: ({ engagement }) => (engagement ? "always" : "off"),
  tools: [
    {
      id: "check_ports",
      name: "Check ports",
      about:
        "Finds the open TCP ports of a host in scope, gently. If you like, it also lets each service say what it is.",
      description:
        "Check which TCP ports are open on one in-scope host. Use this instead of nmap, which gives false results in this sandbox. With banners it also reads each service's greeting, or asks one harmless question, to name the service and its version.",
      input: {
        host: { type: "string" },
        ports: { type: "string", description: "For example 22,80,443,8000-8100" },
        banners: { type: "boolean", description: "Also ask open ports what they are; false by default" },
      },
      required: ["host", "ports"],
      reach: "target",
      sample: { host: "127.0.0.1", ports: "22,80,443,8000-8100" },
      expect: /Checked 104 TCP ports/,
      shown: ({ host, ports, banners }) => `${host} ${ports}${banners ? " with banners" : ""}`,
      async run({ host: given, ports: wanted, banners }, { target, signal }) {
        if (target.engagement.passive)
          throw new No("This engagement is look-only. Port checks are not allowed.");
        const { host } = readPlace(given);
        const found = await target.addresses(host);
        // Programs on this computer often listen on only one of the two addresses of "localhost".
        const [checked, others] = host === "localhost" ? [found, []] : [found.slice(0, 1), found.slice(1)];
        const address = checked.map((one) => one.address).join(" and ");
        const ports = parsePorts(wanted);
        const states = new Map();
        for (let i = 0; i < ports.length; i += AT_ONCE) {
          signal?.throwIfAborted();
          await Promise.all(
            ports.slice(i, i + AT_ONCE).map(async (port) => {
              const all = await Promise.all(checked.map((one) => knock(one.address, port)));
              states.set(port, ["open", "closed"].find((state) => all.includes(state)) ?? all[0]);
            }),
          );
        }
        const [open, silent] = ["open", "silent"].map((state) =>
          ports.filter((port) => states.get(port) === state),
        );
        const asked = banners
          ? await inTurn(open.slice(0, INTRODUCED), 6, signal, (port) =>
              introduce(target, host, port).catch((error) => ({
                says: `it did not answer (${tidy(error.message, 80)})`,
              })),
            )
          : [];
        const lines = open.map((port, n) => describePort(port, asked[n])).filter(Boolean);
        return [
          `${host} (${address}): ${open.length ? `open: ${open.join(", ")}` : "none open"}. Checked ${ports.length} TCP ports.`,
          ...(others.length
            ? [
                `It also leads to ${some(
                  others.map((other) => other.address),
                  5,
                )}. Only the first address was checked; services can differ.`,
              ]
            : []),
          ...(open.length > 100 && open.length > ports.length * 0.9
            ? [
                "Almost every port is open. Then a firewall or proxy usually answers for all of them, and this list proves little.",
              ]
            : []),
          ...lines.slice(0, 60),
          ...(lines.length > 60
            ? [`… and ${lines.length - 60} more. Check fewer ports at once to see them.`]
            : []),
          ...(lines.length && !banners
            ? ["The names are guesses from the port numbers. Set banners to true to ask the services."]
            : []),
          ...(silent.length
            ? [`No answer, probably because of a firewall: ${some(ranges(silent), 20)}`]
            : []),
          ...(asked.some(({ name }) => name)
            ? [
                "Look up versions with search_vulnerabilities. They can be faked, or fixed without a new number.",
              ]
            : []),
        ].join("\n");
      },
    },
    {
      id: "dns_records",
      name: "Read DNS records",
      about:
        "Shows what the public DNS entries of a name say and points out mistakes, such as internal addresses or entries that lead nowhere.",
      description:
        "Read the DNS records of an in-scope name: A, AAAA, CNAME, MX, NS, TXT, SOA, CAA, common SRV services and DNSSEC (DS), or the name behind an address (PTR). Points out wildcard DNS, aliases and servers that do not exist, internal addresses and a missing CAA record. Only DNS servers are contacted.",
      input: {
        name: { type: "string", description: "A name or an IP address" },
        types: {
          type: "array",
          items: { type: "string" },
          description: `Only some of ${RECORDS.join(", ")}; all by default`,
        },
      },
      required: ["name"],
      reach: "target",
      passive: true,
      sample: { name: "example.com" },
      shown: ({ name, types }) => `${name}${types ? ` ${types}` : ""}`,
      async run({ name, types }, { target, memory }) {
        const host = scopedName(target, name);
        const resolver = resolverOf(memory);
        if (net.isIP(host)) return reverse(resolver, host);
        const asked =
          String(types ?? "")
            .toUpperCase()
            .match(/[A-Z]+/g) ?? RECORDS;
        const wrong = asked.find((type) => !RECORDS.includes(type));
        if (wrong) throw new No(`"${tidy(wrong, 20)}" is not one of the types ${RECORDS.join(", ")}.`);
        const seen = await lookAtDns(
          resolver,
          host,
          RECORDS.filter((type) => asked.includes(type)),
        );
        const answers = Object.entries(seen.answers);
        const failed = answers.filter(([, answer]) => answer.failed);
        if (failed.length && failed.length === answers.length)
          throw new Error(`No DNS server answered (${failed[0][1].failed}). Try again later.`);
        const own = answers.filter(([type]) => type !== "CAA" && type !== "SRV"); // CAA and SRV are looked up under other names
        if (own.length && own.every(([, { gone }]) => gone) && !seen.chain.length)
          return `${host} does not exist in DNS.`;
        const lines = answers
          .filter(([, { found }]) => found.length)
          .map(([type, { found, name: from }]) => {
            const shown =
              type === "CNAME"
                ? [seen.chain.map((alias) => tidy(alias)).join(" -> ")]
                : found
                    .map((record) => WRITTEN[type]?.(record) ?? tidy(record))
                    .map((line) => tidy(line, 320));
            return `${type}${from && from !== host ? ` (from ${from})` : ""}: ${some(shown, MANY, type === "A" || type === "AAAA" ? ", " : "\n  ")}`;
          });
        const nothing = answers
          .filter(([, { found, failed: why }]) => !found.length && !why)
          .map(([type]) => type);
        return [
          host,
          ...lines,
          ...(asked.includes("DS")
            ? [
                `DNSSEC: ${seen.signed === undefined ? "unknown, because the DNS server does not say" : `${registered(host)} is ${seen.signed ? "signed" : "not signed"}`}`,
              ]
            : []),
          ...(nothing.length ? [`No records: ${nothing.join(", ")}`] : []),
          ...(failed.length
            ? [`No answer: ${failed.map(([type, { failed: why }]) => `${type} (${why})`).join(", ")}`]
            : []),
          block("Worth a look:", await dnsNotes(resolver, host, seen)),
        ]
          .filter(Boolean)
          .join("\n");
      },
    },
    {
      id: "check_email_security",
      name: "Check mail protection",
      about:
        "Says in plain words whether others could send mail in a domain's name. It reads public entries and sends no mail.",
      description:
        "Check whether mail from an in-scope domain can be forged: SPF with its 10 lookup limit, DMARC policy, DKIM keys under common selectors, MTA-STS, TLS reports and mail servers. Starts with the verdict and lists what is weak. Sends no mail.",
      input: {
        domain: { type: "string", description: "The part after the @" },
        selectors: {
          type: "array",
          items: { type: "string" },
          description: "More DKIM selectors to try, from the s= in a DKIM-Signature header",
        },
      },
      required: ["domain"],
      reach: "target",
      rare: true,
      passive: true,
      sample: { domain: "example.com" },
      shown: ({ domain }) => domain,
      async run({ domain: given, selectors }, { target, memory, signal }) {
        const domain = scopedName(target, given);
        if (net.isIP(domain)) throw new No("Give the domain that stands after the @, not an address.");
        const resolver = resolverOf(memory);
        const more = list(selectors)
          .map((name) => String(name).toLowerCase())
          .filter((name) => NAME.test(name))
          .slice(0, 30);
        const probe = randomBytes(6).toString("hex"); // a wildcard record would answer every selector
        const [mx, spf, dmarc, sts, reports, keys] = await Promise.all([
          dig(resolver, domain, "MX"),
          readSpf(resolver, domain),
          readDmarc(resolver, domain),
          readMtaSts(resolver, target, domain),
          textOf(resolver, `_smtp._tls.${domain}`, "v=tlsrptv1"),
          inTurn([...new Set([probe, ...more, ...SELECTORS])], 10, signal, async (selector) => {
            const { found, failed } = await dig(resolver, `${selector}._domainkey.${domain}`, "TXT");
            return {
              failed,
              key: found.map((chunks) => describeDkim(selector, chunks.join(""))).find(Boolean),
            };
          }),
        ]);
        if (mx.failed && spf.failed && dmarc.failed)
          throw new Error(`No DNS server answered (${mx.failed}). Try again later.`);
        const [answer, why] = canForge(spf, dmarc);
        const [below, whyBelow] = canForge(spf, dmarc, true);
        const [everywhere, ...tried] = keys;
        const found = tried.flatMap(({ key }) => key ?? []);
        const unanswered = tried.filter(({ failed }) => failed).length;
        const noMail = mx.found.length === 1 && !mx.found[0].exchange;
        const servers = mx.found
          .toSorted((a, b) => a.priority - b.priority)
          .map((record) => tidy(WRITTEN.MX(record)));
        const reportsTo = tidy([dmarc.rua, dmarc.ruf].filter(Boolean).join(", "), 200);
        const notes = [
          ...spf.notes,
          spf.record && spf.ends === "?" && "SPF ends with ?all, which says nothing about other servers.",
          spf.record && !spf.ends && "SPF does not say what to do with other servers. End it with -all.",
          !spf.record &&
            !spf.failed &&
            "There is no SPF record. Add one that lists your senders and ends with -all.",
          dmarc.record &&
            !dmarc.rua &&
            !noMail &&
            "DMARC sends no reports (rua), so nobody notices forged mail.",
          noMail &&
            !(answer === "Hardly" && spf.ends === "-") &&
            'The domain takes no mail. Then SPF "v=spf1 -all" and DMARC "p=reject" would stop forgery completely.',
        ].filter(Boolean);
        return [
          `Can others send mail as ${domain}? ${answer}: ${why}.`,
          ...(below === answer ? [] : [`And as names below it? ${below}: ${whyBelow}.`]),
          "",
          `Mail servers: ${noMail ? "none, it takes no mail (null MX)" : servers.length ? some(servers, 10) : mx.failed ? `no answer (${mx.failed})` : "none listed"}`,
          `SPF: ${spf.record ? `${tidy(spf.record, 500)}\n  ${spf.asks > 25 ? "More than 25" : spf.asks} of 10 allowed DNS questions` : spf.failed ? `no answer (${spf.failed})` : "none"}`,
          `DMARC: ${dmarc.record ? `${tidy(dmarc.record, 400)}${dmarc.inherited ? ` (from ${dmarc.name})` : ""}${reportsTo ? `\n  Reports go to ${reportsTo}` : ""}` : dmarc.many ? `${dmarc.many} records, which is not allowed` : dmarc.failed ? `no answer (${dmarc.failed})` : "none"}`,
          `DKIM: ${everywhere.key ? `every selector gives an answer, even an invented one: ${everywhere.key.replace(/^\S+: /, "")}` : found.length ? found.join("\n  ") : `no key under ${tried.length - unanswered} common selectors. It may use another one`}${unanswered ? `\n  ${count(unanswered, "selector")} got no answer` : ""}`,
          `MTA-STS: ${noMail ? "not needed without mail servers" : sts}`,
          `TLS reports: ${noMail ? "not needed" : reports.failed ? `no answer (${reports.failed})` : reports.records.length ? tidy(reports.records[0]) : "none"}`,
          block("Worth a look:", notes),
        ]
          .join("\n")
          .trim();
      },
    },
    {
      id: "find_subdomains",
      name: "Find subdomains",
      about:
        "Collects names below a domain from public lists of certificates and by trying common words, and shows where they lead.",
      description:
        "Find names below an in-scope domain: public certificate lists (crt.sh, Cert Spotter) and about 200 common words tried in DNS. Shows which exist, where they lead, which are outside the scope (never contact those), and aliases that somebody else could take over. Can take a minute.",
      input: {
        domain: { type: "string" },
        words: {
          type: "array",
          items: { type: "string" },
          description: "More names to try, for example api-v2 or eu.dev",
        },
      },
      required: ["domain"],
      reach: "target",
      rare: true,
      asks: Object.keys(CERTIFICATE_LISTS),
      sends: "The domain, to two public lists of certificates",
      passive: true,
      sample: { domain: "example.com" },
      shown: ({ domain, words }) => `${domain}${words?.length ? ` and ${words.length} own words` : ""}`,
      async run({ domain: given, words }, context) {
        const { target, memory, signal } = context;
        const domain = scopedName(target, given);
        if (net.isIP(domain)) throw new No("Give a domain, not an address.");
        const resolver = resolverOf(memory);
        const own = list(words)
          .slice(0, 500)
          .map((word) => String(word).trim().toLowerCase());
        const wrong = own.find((word) => !NAME.test(`${word}.${domain}`));
        if (wrong !== undefined) throw new No(`"${tidy(wrong, 60)}" cannot be part of a name.`);
        const [wildcard, { names: listed, said }] = await Promise.all([
          wildcardOf(resolver, domain),
          fromCertificates(context, domain),
        ]);
        const tried = [...new Set([...own, ...WORDS])]
          .map((word) => `${word}.${domain}`)
          .filter((name) => !listed.has(name) && target.includes(name));
        const [inside, outside] = [true, false].map((wanted) =>
          [...listed].filter((name) => target.includes(name) === wanted),
        );
        const all = [...inside.slice(0, LOOKED_UP), ...tried];
        const pause = 1500 / target.pace.perSecond; // ten at a time, so about 60 names per second at the default pace
        const until = Date.now() + NAME_TIME;
        const results = (
          await inTurn(all, 10, signal, async (name) =>
            Date.now() < until ? (await Promise.all([follow(resolver, name), sleep(pause)]))[0] : undefined,
          )
        ).filter(Boolean);
        // With a wildcard record, a guessed name proves nothing if it resolves to the same place as
        // every other name.
        const real = results.filter(
          (entry) => listed.has(entry.name) || (!wildcard.unknown && !wildcard.explains(entry)),
        );
        const alive = real.filter(({ addresses }) => addresses.length);
        const dead = real.filter((entry) => entry.dead);
        const failed = results
          .filter((entry) => entry.failed && !entry.addresses.length)
          .map(({ name }) => name);
        const rest = real.filter(
          (entry) => !entry.addresses.length && !entry.dead && !entry.failed && listed.has(entry.name),
        );
        if (failed.length && failed.length === results.length)
          throw new Error("No DNS server answered. Try again later.");
        const broken = [
          ...(wildcard.dead ? [[`every unknown name below ${domain}`, wildcard.dead]] : []),
          ...dead.map(({ name, chain }) => [name, chain.at(-1)]),
        ];
        const claims = await inTurn(broken.slice(0, 100), 10, signal, ([name, alias]) =>
          deadAlias(resolver, name, alias),
        );
        const [free, leftovers] = [true, false].map((wanted) =>
          claims.filter(({ isFree }) => isFree === wanted).map(({ text }) => text),
        );
        return [
          `${domain}: ${count(alive.length, "name")} in scope with an address, ${free.length} possibly free to take over, ${outside.length} outside the scope.`,
          `Sources: ${said.join("; ")}; ${tried.length ? `${tried.length} common words tried in DNS` : `no words tried, because names below ${domain} are not in scope`}.`,
          ...(wildcard.exists && !wildcard.dead
            ? [
                `Wildcard DNS: every name below ${domain} leads to ${wildcard.leadsTo}. Names that were only guessed and lead there are left out.`,
              ]
            : []),
          ...(inside.length > LOOKED_UP
            ? [
                `Only ${LOOKED_UP} of ${inside.length} names from certificates were looked up. Ask for a part, such as dev.${domain}, to see the others.`,
              ]
            : []),
          ...(wildcard.unknown
            ? [
                "DNS did not answer the check for wildcard records, so names that were only guessed are left out. Try again later.",
              ]
            : []),
          ...(results.length < all.length
            ? [
                `DNS was so slow that ${count(all.length - results.length, "name")} could not be looked up. Try again later.`,
              ]
            : []),
          ...(failed.length
            ? [`No answer from DNS for ${count(failed.length, "name")}: ${some(failed, 20)}`]
            : []),
          block("Strangers may take over:", free.slice(0, 30)),
          block("In scope:", alive.slice(0, 80).map(describeName)),
          ...(alive.length > 80
            ? [
                `More of them: ${some(
                  alive.slice(80).map(({ name }) => name),
                  200,
                )}`,
              ]
            : []),
          block("Broken aliases:", leftovers.slice(0, 20)),
          ...(rest.length
            ? [
                `\nIn certificates, but without an address now: ${some(
                  rest.map(({ name }) => name),
                  60,
                )}`,
              ]
            : []),
          ...(outside.length ? [`\nOutside the scope, do not touch: ${some(outside, 60)}`] : []),
        ]
          .filter(Boolean)
          .join("\n");
      },
    },
    {
      id: "inspect_tls",
      name: "Check encryption",
      about: "Looks at a server's certificate and at the versions of TLS and the ciphers it accepts.",
      description:
        "Inspect TLS on an in-scope host and port: certificate, chain, names, days left, trust, accepted versions (SSL 3.0 to TLS 1.3) with the cipher chosen, weak ciphers, OCSP stapling and HSTS. About a dozen short connections. For ports that speak TLS from the start, so not for STARTTLS on 25, 143 or 587.",
      input: { host: { type: "string" }, port: { type: "integer", description: "443 by default" } },
      required: ["host"],
      reach: "target",
      sample: { host: "PRACTICE" },
      expect: /does not speak TLS/,
      shown: ({ host, port }) => `${host}${port ? ` ${port}` : ""}`,
      async run({ host: place, port: given }, { target }) {
        const { host, port = 443 } = { ...readPlace(place), ...(given && { port: Number(given) }) };
        if (!Number.isInteger(port) || port < 1 || port > 65535)
          throw new No("The port is a number from 1 to 65535.");
        const [{ address }, ...others] = await target.addresses(host);
        const at = `${net.isIPv6(host) ? `[${host}]` : host}:${port}`;
        const first = await offer(target, host, port, 0x0303, EVERYDAY).catch((error) => {
          if (error.code === "ECONNREFUSED")
            throw new No(
              `Nothing listens on ${at} (${address}).${
                others.length
                  ? ` The name also leads to ${some(
                      others.map((other) => other.address),
                      5,
                    )}, which was not tried.`
                  : ""
              }`,
            );
          throw error;
        });
        if (first.alien)
          return `${at} (${address}) does not speak TLS. Something else answered, such as a web server without encryption, or a mail server that switches with STARTTLS.`;
        if (first.silent)
          throw new Error(
            `${at} (${address}) accepts connections but did not answer a TLS greeting. Try again later, or another port.`,
          );
        const normal = await shake(target, host, port);
        const latest =
          normal.version === "TLSv1.3"
            ? normal
            : await shake(target, host, port, { minVersion: "TLSv1.3", maxVersion: "TLSv1.3" });
        const offers = await offerAll(target, host, port, [
          ...OLDER.map(([version, name]) => ({ name, version, numbers: EVERYDAY })),
          ...WEAK.map(([name, list, meaning]) => ({
            name,
            meaning,
            version: 0x0303,
            numbers: list.map(([number]) => number),
          })),
        ]);
        const [older, weak] = [
          [{ ...first, name: "TLS 1.2", asked: 0x0303 }, ...offers.slice(0, OLDER.length)],
          offers.slice(OLDER.length),
        ];
        const isWeb = !/ over TLS$/.test(BY_PORT.get(port)) && !offers.at(-1).silent;
        const head =
          isWeb &&
          (await target
            .request(`https://${at}/`, { method: "HEAD", timeout: 5000, max: 1000 })
            .catch(() => undefined));

        const versions = [
          { name: "TLS 1.3", accepted: !latest.error, cipher: latest.cipher },
          ...older.map((seen) => ({
            ...seen,
            accepted: seen.version === seen.asked,
            cipher: SUITE_NAMES.get(seen.suite),
          })),
        ];
        const accepted = versions.filter((version) => version.accepted);
        if (!accepted.length && normal.error)
          throw new Error(
            `${at} (${address}) speaks TLS, but no handshake worked (${tidy(normal.error.code ?? normal.error.message, 80)}).`,
          );
        const unclear = [...older, ...weak].filter(({ silent }) => silent).map(({ name }) => name);
        const holes = weak.filter(({ suite }) => suite !== undefined);
        const refused = weak
          .filter(({ suite, silent }) => suite === undefined && !silent)
          .map(({ name }) => name);

        const { trusted, why } = normal;
        const chain = normal.certificate
          ? chainOf(normal.certificate)
          : (first.certificates?.map(readCertificate).filter(Boolean) ?? []);
        const named = chain.length > 0 && matches(chain[0], host);
        const trust = normal.error
          ? "trust not checked, because this computer refuses such an old connection"
          : trusted
            ? "trusted by this computer"
            : "NOT trusted";
        const stapled =
          first.stapled || normal.stapled
            ? "yes"
            : first.done
              ? "no"
              : "not seen, which proves little when a server only speaks TLS 1.3";
        const [hsts, hstsNote] = describeHsts(head);
        const notes = [
          chain.length &&
            !normal.error &&
            !trusted &&
            `This computer does not trust the certificate: ${DISTRUST[why] ?? UNKNOWN_ISSUER} (${tidy(why, 60)}).`,
          chain.length && !named && `The certificate is not for ${host}, so browsers warn.`,
          ...accepted
            .filter(({ name }) => /1\.[01]$|SSL/.test(name))
            .map(({ name }) => `It still accepts ${name}, which is outdated and has known weaknesses.`),
          ...holes.map(
            ({ name, suite, meaning }) =>
              `It accepts ciphers with ${name}, such as ${SUITE_NAMES.get(suite)}: ${meaning}.`,
          ),
          !accepted.some(({ name }) => name === "TLS 1.3") && "It does not offer TLS 1.3.",
          !net.isIP(host) && hstsNote,
        ].filter(Boolean);
        return [
          `${at} (${address})`,
          `Certificate: ${chain.length ? `${trust}, ${named ? "" : "NOT "}valid for ${host}` : "none seen"}`,
          ...(chain.length ? describeChain(chain) : []),
          `Accepted: ${accepted.map(({ name, cipher }) => `${name} (${cipher})`).join(", ")}`,
          `Refused: ${
            versions
              .filter((version) => !version.accepted && !version.silent)
              .map(({ name }) => name)
              .join(", ") || "none"
          }`,
          `Weak ciphers accepted: ${holes.map(({ name }) => name).join(", ") || "none"}${refused.length ? `. Refused: ${refused.join(", ")}` : ""}`,
          ...(unclear.length ? [`No answer in time for: ${unclear.join(", ")}`] : []),
          `OCSP stapling: ${stapled}`,
          hsts,
          block("Worth a look:", notes),
        ]
          .filter(Boolean)
          .join("\n");
      },
    },
    {
      id: "detect_technology",
      name: "Detect technology",
      about:
        "Recognizes the software behind a website by its headers, cookies, page and icon, and says how it knows.",
      description:
        "Recognize servers, frameworks, CMS, JavaScript libraries, CDNs and firewalls of an in-scope website from headers, cookies, HTML, favicon and a few well-known files, with versions where visible. Shows the evidence for each. Sends 3 to 12 ordinary requests.",
      input: { url: { type: "string", description: "A page of the site, best the start page" } },
      required: ["url"],
      reach: "target",
      passive: true,
      sample: { url: "PRACTICE" },
      expect: /PHP 7\.4\.3/,
      shown: ({ url }) => url,
      async run({ url: given }, { target }) {
        const start = /^https?:\/\//i.test(given) ? String(given) : `https://${given}`;
        const get = (url, options) => target.request(url, { max: 600_000, timeout: 15_000, ...options });
        // If a redirect leaves the scope, only the redirect itself can be shown.
        let away;
        const page = await get(start, { follow: 4 }).catch((error) => {
          if (!(error instanceof No))
            throw new Error(
              `${tidy(start, 200)} did not answer (${tidy(error.message, 100)}). Check the address, or try ${start.startsWith("https:") ? "http://" : "https://"} instead.`,
            );
          if (!target.includes(URL.parse(start)?.hostname ?? "")) throw error;
          away = error.message;
          return get(start);
        });
        const quiet = (url, options) =>
          get(url, options).then(
            (answer) => (answer.status === 200 ? answer.body : undefined),
            () => undefined,
          );
        const html = page.body.toString("utf8");
        const { scripts, generator, icon } = partsOf(html);
        const [image, robots] = await Promise.all([
          quiet(URL.parse(icon || "/favicon.ico", page.url)?.href, { follow: 2, max: 300_000 }),
          quiet(new URL("/robots.txt", page.url).href, { max: 100_000 }),
        ]);
        const hash =
          image?.length && !/^\s{0,50}<(?:!doctype|html)/i.test(image.subarray(0, 200).toString("latin1"))
            ? iconHash(image)
            : undefined;
        const cookies = [page.headers["set-cookie"]]
          .flat()
          .filter(Boolean)
          .map((cookie) => cookie.split("=")[0].trim());
        const found = new Findings();
        await matchSigns(found, page.headers, {
          cookie: cookies,
          generator,
          script: scripts,
          page: [html],
          robots: robots ? [robots.toString("utf8")] : [],
          icon: hash === undefined ? [] : [`${hash}`],
        });
        matchFiles(found, scripts, page.url);
        const unclear = found.list().filter(({ version }) => !version);
        await Promise.all(
          unclear
            .filter(({ name }) => TELLS_VERSION[name])
            .slice(0, 4)
            .map(async ({ name, kind }) => {
              const [file, pattern] = TELLS_VERSION[name];
              const version = pattern.exec(
                (await quiet(new URL(file, page.url).href, { max: 200_000 }))?.toString("utf8") ?? "",
              )?.[1];
              if (version) found.add(name, { kind, version, evidence: `/${file}` });
            }),
        );
        await Promise.all(
          unclear
            .filter(({ address }) => address)
            .slice(0, 5)
            .map(async ({ name, kind, address }) => {
              const top = (await quiet(address, { max: 4000 }))?.subarray(0, 1000).toString("utf8") ?? "";
              const version = /(?:\bv|version[: ]{1,3}|@|\bVersion )(\d{1,3}\.\d{1,4}\.\d{1,4})/i.exec(
                top,
              )?.[1];
              if (version) found.add(name, { kind, version, evidence: "the first lines of that file" });
            }),
        );
        const all = found.list();
        const banners = ["server", "x-powered-by", "x-generator"]
          .filter(
            (name) =>
              page.headers[name] &&
              !all.some(({ evidence }) => evidence.some((line) => line.startsWith(`header ${name}:`))),
          )
          .map((name) => `${name}: ${tidy(page.headers[name], 100)}`);
        const versioned = all.filter(({ version }) => version?.includes("."));
        return [
          `${page.url} answered ${page.status}${page.via.length ? ` after ${count(page.via.length, "redirect")}` : ""}`,
          ...(away ? [`It redirects to ${tidy(page.headers.location, 200)}. ${away}`] : []),
          ...all.map(
            ({ name, version, kind, evidence }) =>
              `- ${name}${version ? ` ${version}` : ""} (${kind}): ${evidence.join("; ")}`,
          ),
          ...(all.length ? [] : ["Nothing of what it shows is in the table of signs."]),
          ...(banners.length ? [`Not recognized: ${banners.join("; ")}`] : []),
          ...(hash === undefined ? [] : [`Icon hash: ${hash} (the way Shodan counts)`]),
          ...(scripts.some((src) => /\bpolyfill\.io\//i.test(src))
            ? ["Lead: it loads code from polyfill.io, a domain that was sold and spread malware in 2024."]
            : []),
          ...(versioned.length
            ? [
                `Next, look for known holes with search_vulnerabilities: ${some(
                  versioned.map(({ name, version, npm }) =>
                    npm ? `${npm} ${version} (npm)` : `${name} ${version}`,
                  ),
                  12,
                )}. Versions can be faked, or fixed without a new number.`,
              ]
            : []),
        ].join("\n");
      },
    },
    {
      id: "who_owns",
      name: "Who owns it",
      about:
        "Asks the public registries who registered a domain or runs a network, since when and until when.",
      description:
        "Look up an in-scope domain or IP address in the public registries (RDAP, the successor of whois): registrar, dates, status, name servers, network and its owner. For a name it also tells whose network its address is in.",
      input: { name: { type: "string", description: "A domain, a host name or an IP address" } },
      required: ["name"],
      reach: "target",
      asks: ["rdap.org", "rdap.arin.net", "data.iana.org"],
      sends:
        "The domain and its address, to rdap.org and rdap.arin.net, which pass them on to the registry in charge",
      rare: true,
      passive: true,
      sample: { name: "127.0.0.1" },
      expect: /LOOPBACK/,
      shown: ({ name }) => name,
      async run({ name }, { target, lookUp, memory, signal }) {
        const host = scopedName(target, name);
        mayAskOthers(target);
        const network = async (address) => {
          const record = await lookUp(`https://rdap.arin.net/registry/ip/${address}`, { headers: RDAP });
          if (record === undefined) return `No registry knows ${address}.`;
          if (!record?.objectClassName && !record?.startAddress)
            throw new Error("the registry sent something that cannot be read");
          return describeNetwork(address, record);
        };
        if (net.isIP(host)) return network(host);
        const domain = registered(host);
        const { addresses, failed } = await follow(resolverOf(memory), host);
        const place = async () => {
          if (!addresses.length)
            return failed
              ? `DNS did not answer for ${host} (${failed}).`
              : `${host} has no address right now.`;
          if (isPrivate(addresses[0])) return `${host} leads to ${addresses[0]}, an internal address.`;
          return `${host}: ${await network(addresses[0]).catch((error) => `the network of ${addresses[0]} is unknown (${tidy(error.message, 100)})`)}`;
        };
        // If one registry fails, still show what the other says.
        const owner = await askRegistry(lookUp, domain).catch(
          (error) => (
            signal?.throwIfAborted(),
            `Unknown, because the registry did not help (${tidy(error.message, 100)}). Try again later.`
          ),
        );
        return `${domain}\n${owner}\n\n${await place()}`;
      },
    },
    {
      id: "archived_pages",
      name: "Find old pages",
      about:
        "Lists addresses of a website that the Internet Archive has seen over the years. Some forgotten ones may still work.",
      description:
        "List old addresses of an in-scope domain from the Internet Archive (web.archive.org): backups, admin pages, APIs, tests, parameters worth trying, and folders. They existed once; check with http_request whether they still answer. The archive is slow and can take a minute.",
      input: {
        domain: { type: "string" },
        filter: {
          type: "string",
          description:
            "Only addresses that contain this, for example .php. With a slash first, such as /api/, only this folder of the domain itself, which is much faster",
        },
      },
      required: ["domain"],
      reach: "target",
      asks: ["web.archive.org"],
      sends: "The domain, to the Internet Archive",
      rare: true,
      passive: true,
      sample: { domain: "example.com" },
      shown: ({ domain, filter }) => `${domain}${filter ? ` ${filter}` : ""}`,
      async run({ domain: given, filter }, context) {
        const { target } = context;
        const domain = scopedName(target, given);
        mayAskOthers(target);
        const wanted = String(filter ?? "").trim();
        if (/[^\w./?=&%~:@+-]/.test(wanted) || wanted.length > 100)
          throw new No("The filter is a plain piece of an address, such as /api/ or .php.");
        const { addresses, read, parts, trouble } = await readArchive(context, {
          domain,
          everyName: target.includes(`any-name.${domain}`),
          filter: wanted,
        });
        if (!addresses.length && !read && trouble)
          throw new Error(
            `The Internet Archive did not answer (${trouble}). It is often overloaded; try again later.`,
          );
        const isAll = read === parts;
        const what = `${domain}${wanted.startsWith("/") ? wanted : wanted ? ` with "${wanted}"` : ""}`;
        const advice = wanted.startsWith("/")
          ? "Try again later, or a deeper folder."
          : "One folder as the filter, such as /api/, takes less time.";
        const reason = trouble ? `, because it stopped answering (${trouble})` : " in the time there was";
        const cut = isAll
          ? []
          : [
              `Only ${read} of ${parts ?? "an unknown number of"} parts of its list were read${reason}. ${advice}`,
            ];
        if (!addresses.length)
          return [
            `${isAll ? "The Internet Archive knows no address of" : "Nothing found so far of"} ${what}.`,
            ...cut,
          ].join("\n");
        const { pages, outside, junk } = await groupPages(addresses, (host) => target.includes(host));
        const all = [...pages];
        const taken = new Set();
        const groups = INTERESTING.map(([title, pattern]) => {
          const fits = all.filter(
            ([page]) => !taken.has(page) && pattern.test(page.slice(page.indexOf("/"))),
          );
          for (const [page] of fits) taken.add(page);
          return fits.length ? `\n${title} (${fits.length}):\n${some(families(fits), 15, "\n")}` : "";
        });
        const telling = all.filter(
          ([page, names]) => !taken.has(page) && [...names].some((name) => TELLING.test(name)),
        );
        const folders = Map.groupBy(
          all.filter(([page]) => !BORING.test(page)),
          ([page]) => page.split("/").slice(0, 2).join("/"),
        );
        return [
          `The Internet Archive knows ${count(pages.size, "page")} of ${what}. They existed once and may be gone.`,
          ...cut,
          ...(outside ? [`Left out: ${count(outside, "address", "addresses")} outside the scope.`] : []),
          ...(junk ? [`Left out: ${count(junk, "broken link")}.`] : []),
          ...groups,
          telling.length
            ? `\nParameters worth trying (${telling.length} pages; values are left out):\n${some(families(telling), 25, "\n")}`
            : "",
          folders.size
            ? `\nFolders:\n${some(
                [...folders]
                  .sort((a, b) => b[1].length - a[1].length)
                  .map(([folder, inside]) => `${folder} (${inside.length})`),
                40,
              )}`
            : "",
        ]
          .filter(Boolean)
          .join("\n");
      },
    },
  ],
};
