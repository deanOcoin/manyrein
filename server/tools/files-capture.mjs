// Network captures (pcap and pcapng): who talked to whom, about what, and what looks
// suspicious. Passwords are never shown in full.
import { X509Certificate } from "node:crypto";
import { No } from "../reach.mjs";
import {
  count,
  decodeText,
  inMemory,
  isText,
  line,
  lines,
  many,
  masked,
  nameOf,
  numbersIn,
  sizeText,
  some,
  textAt,
  time,
} from "./files-bytes.mjs";
import { kindOf } from "./files-kinds.mjs";

const MOST_BYTES = 200 << 20;
const MOST_PACKETS = 500_000;
const MOST_FLOWS = 100_000;
const HELD = 1 << 20; // max. bytes per direction held while waiting for a missing segment
const HEAD = 65_536; // max. bytes of an HTTP header or TLS handshake
const STREAM_SHOWN = 24_000; // max. characters shown of one conversation
const EMPTY = Buffer.alloc(0);

// --------------------------------------------------------------- packets

/** Yields every packet as { at: ms, link, bytes, size } for both file formats. */
async function* packetsOf(source, about, pause) {
  const head = source.slice(0, 24);
  const magic = head.toString("hex", 0, 4);
  if (magic === "0a0d0d0a") return yield* packetsNg(source, about, pause);
  const known = {
    d4c3b2a1: [true, 1000],
    a1b2c3d4: [false, 1000],
    "4d3cb2a1": [true, 1e6],
    a1b23c4d: [false, 1e6],
  }[magic];
  if (!known) throw new No("This is not a network capture in the format pcap or pcapng.");
  const [little, fraction] = known;
  const link = numbersIn(head, little).u32(20) & 0xffff;
  for (let at = 24; at + 16 <= source.size;) {
    const { u32 } = numbersIn(source.slice(at, 16), little);
    const [kept, size] = [u32(8), u32(12)];
    if (kept > 1 << 20)
      return void (about.broken = `The capture is damaged at 0x${at.toString(16)}: a packet claims ${count(kept)} bytes.`);
    yield { at: u32(0) * 1000 + u32(4) / fraction, link, bytes: source.slice(at + 16, kept), size };
    at += 16 + kept;
    if (at > source.size) about.broken = "The capture is cut off at its end.";
  }
}

async function* packetsNg(source, about, pause) {
  let little = true;
  let interfaces = [];
  for (let at = 0; at + 12 <= source.size;) {
    await pause();
    const head = source.slice(at, 28);
    if (head.toString("hex", 0, 4) === "0a0d0d0a") {
      little = head.toString("hex", 8, 12) === "4d3c2b1a";
      interfaces = [];
    }
    const { u32 } = numbersIn(head, little);
    const [type, size] = [u32(0), u32(4)];
    if (size < 12 || size % 4 || size > 32 << 20)
      return void (about.broken = `The capture is damaged at 0x${at.toString(16)}.`);
    if (at + size > source.size) about.broken = "The capture is cut off at its end.";
    if (type === 1 && interfaces.length < 1000) {
      const block = source.slice(at, Math.min(size, 4096));
      const n = numbersIn(block, little);
      let [perSecond, shift] = [1e6, 0];
      for (let o = 16; o + 4 <= size - 4 && n.u16(o); o += 4 + ((n.u16(o + 2) + 3) & ~3)) {
        if (n.u16(o) === 9)
          perSecond = n.u8(o + 4) & 0x80 ? 2 ** (n.u8(o + 4) & 0x7f) : 10 ** Math.min(15, n.u8(o + 4));
        if (n.u16(o) === 14) shift = n.u64(o + 4);
      }
      interfaces.push({ link: n.u16(8), perSecond, shift });
    }
    if (type === 6) {
      const { link = 1, perSecond = 1e6, shift = 0 } = interfaces[u32(8)] ?? {};
      yield {
        at: ((u32(12) * 2 ** 32 + u32(16)) / perSecond + shift) * 1000,
        link,
        bytes: source.slice(at + 28, Math.min(u32(20), size - 32)),
        size: u32(24),
      };
    }
    if (type === 3)
      yield {
        at: NaN,
        link: interfaces[0]?.link ?? 1,
        bytes: source.slice(at + 12, Math.min(u32(8), size - 16)),
        size: u32(8),
      };
    if (type === 10) about.hasKeys = true;
    at += size;
  }
}

const LINKS = {
  105: "Wi-Fi radio (802.11)",
  119: "Wi-Fi radio (802.11)",
  127: "Wi-Fi radio (802.11)",
  163: "Wi-Fi radio (802.11)",
  189: "USB",
  220: "USB",
  249: "USB",
  187: "Bluetooth",
  201: "Bluetooth",
  195: "IEEE 802.15.4",
  227: "CAN bus",
};

/** Finds where the network packet starts and which protocol it has. */
function unwrap(link, bytes) {
  const { u16, u32 } = numbersIn(bytes, false);
  if (link === 1) {
    let [at, type] = [14, u16(12)];
    for (let i = 0; i < 3 && (type === 0x8100 || type === 0x88a8); i++) [at, type] = [at + 4, u16(at + 2)];
    if (type === 0x8864)
      [at, type] = [at + 8, u16(at + 6) === 0x21 ? 0x800 : u16(at + 6) === 0x57 ? 0x86dd : 0];
    return [type, at];
  }
  if (link === 113) return [u16(14), 16];
  if (link === 276) return [u16(0), 20];
  if (link === 0 || link === 108) {
    const family = Math.min(u32(0), numbersIn(bytes).u32(0));
    return [family === 2 ? 0x800 : [10, 24, 28, 30].includes(family) ? 0x86dd : 0, 4];
  }
  if (link === 101 || link === 12 || link === 14 || link === 228 || link === 229)
    return [bytes[0] >> 4 === 6 ? 0x86dd : 0x800, 0];
  return [undefined, 0];
}

const ipv4 = (bytes, at) => `${bytes[at]}.${bytes[at + 1]}.${bytes[at + 2]}.${bytes[at + 3]}`;
function ipv6(bytes, at) {
  const full = Array.from({ length: 8 }, (_, i) =>
    ((bytes[at + i * 2] << 8) | bytes[at + i * 2 + 1]).toString(16),
  ).join(":");
  const [longest] = [...full.matchAll(/\b0(?::0)+\b/g)].sort((a, b) => b[0].length - a[0].length);
  if (!longest) return full;
  return `${full.slice(0, longest.index).replace(/:$/, "")}::${full.slice(longest.index + longest[0].length).replace(/^:/, "")}`;
}

/** -> { from, to, protocol, body }, or undefined for fragments and damaged packets */
function readIp(type, bytes, start) {
  const { u16 } = numbersIn(bytes, false);
  if (type === 0x800) {
    const head = (bytes[start] & 15) * 4;
    if (bytes[start] >> 4 !== 4 || head < 20 || start + head > bytes.length) return undefined;
    const end = u16(start + 2) >= head ? Math.min(bytes.length, start + u16(start + 2)) : bytes.length; // short frames are padded with zeros
    return {
      from: ipv4(bytes, start + 12),
      to: ipv4(bytes, start + 16),
      protocol: bytes[start + 9],
      body: bytes.subarray(start + head, end),
      isPart: (u16(start + 6) & 0x1fff) > 0,
    };
  }
  if (bytes[start] >> 4 !== 6 || start + 40 > bytes.length) return undefined;
  const end = Math.min(bytes.length, start + 40 + (u16(start + 4) || 65_535));
  let [protocol, at, isPart] = [bytes[start + 6], start + 40, false];
  for (let i = 0; i < 8 && [0, 43, 44, 51, 60].includes(protocol) && at + 8 <= end; i++) {
    if (protocol === 44) isPart = (u16(at + 2) & 0xfff8) > 0;
    [protocol, at] = [
      bytes[at],
      at + (protocol === 44 ? 8 : protocol === 51 ? (bytes[at + 1] + 2) * 4 : (bytes[at + 1] + 1) * 8),
    ];
  }
  return {
    from: ipv6(bytes, start + 8),
    to: ipv6(bytes, start + 24),
    protocol,
    body: bytes.subarray(at, end),
    isPart,
  };
}

// ------------------------------------------------------------ TCP order

/**
 * Reassembles one direction of a TCP connection. Segments can arrive late, twice or never,
 * and sequence numbers wrap at 2^32.
 */
class Side {
  lost = 0;
  #next;
  #waiting = new Map(); // sequence number of the first byte -> bytes
  #held = 0;
  #deliver;

  constructor(deliver) {
    this.#deliver = deliver;
  }

  push(number, bytes, isStart) {
    if (isStart) this.#next ??= (number + 1) >>> 0;
    if (!bytes.length) return;
    const first = isStart ? (number + 1) >>> 0 : number;
    this.#next ??= first;
    const ahead = (first - this.#next) | 0;
    if (ahead <= 0) return (this.#take(first, bytes), this.#catchUp());
    const before = this.#waiting.get(first);
    if (before && before.length >= bytes.length) return;
    this.#waiting.set(first, Buffer.from(bytes)); // a copy, because a slice would keep a whole page of the file in memory
    this.#held += bytes.length - (before?.length ?? 0);
    if (this.#held > HELD || this.#waiting.size > 300) this.#skipGap();
  }

  #take(first, bytes) {
    const old = (this.#next - first) | 0;
    if (old >= bytes.length) return;
    this.#next = (first + bytes.length) >>> 0;
    this.#deliver(bytes.subarray(old));
  }

  #catchUp() {
    while (this.#waiting.size) {
      const first = this.#waiting.has(this.#next)
        ? this.#next
        : [...this.#waiting.keys()].find((number) => ((number - this.#next) | 0) <= 0);
      if (first === undefined) return;
      const bytes = this.#waiting.get(first);
      this.#waiting.delete(first);
      this.#held -= bytes.length;
      this.#take(first, bytes);
    }
  }

  #skipGap() {
    const gap = Math.min(...[...this.#waiting.keys()].map((number) => (number - this.#next) | 0));
    if (gap > 0) [this.lost, this.#next] = [this.lost + gap, (this.#next + gap) >>> 0];
    this.#catchUp();
  }

  finish() {
    while (this.#waiting.size) this.#skipGap();
  }
}

// ----------------------------------------------------------------- HTTP

const REQUEST =
  /^(?:GET|POST|PUT|HEAD|DELETE|OPTIONS|PATCH|CONNECT|TRACE|PROPFIND|SEARCH) (?:\/|https?:\/\/|\*|[\w.-]{1,200}:\d)/;
const headerOf = (head, name) =>
  head.match(new RegExp(`^${name}:[ \\t]{0,20}([^\\r\\n]{0,4000})`, "im"))?.[1].trim();
const secretName = /pass(?:w(?:or)?d|phrase)?|pwd|^pw$|secret|kennwort/i;
const userName = /user|login|e?mail|account|^name$|^uid$|benutzer/i;

/** Returns the start and end of the empty line after a header, or undefined. */
function headEnd(bytes) {
  for (let at = bytes.indexOf(10); at >= 0 && at < HEAD; at = bytes.indexOf(10, at + 1)) {
    if (bytes[at + 1] === 10) return [at, at + 2];
    if (bytes[at + 1] === 13 && bytes[at + 2] === 10) return [at, at + 3];
  }
  return undefined;
}

/** Parses the messages of one direction. Only headers and the beginning of each body are kept. */
function httpSide(onHead, onBody) {
  let [mode, buffer, need, waits] = ["head", Buffer.alloc(0), 0, 0];
  const line_ = (most) => {
    const end = buffer.indexOf("\n");
    if (end < 0) {
      if (buffer.length > most) mode = "off";
      return undefined;
    }
    const text = buffer.toString("latin1", 0, end).trimEnd();
    buffer = buffer.subarray(end + 1);
    return text;
  };
  return (bytes) => {
    buffer = buffer.length ? Buffer.concat([buffer, bytes]) : bytes;
    for (let steps = 0; buffer.length && mode !== "off" && steps < 100_000; steps++) {
      if (mode === "head") {
        let start = 0;
        while (buffer[start] === 13 || buffer[start] === 10) start++;
        if (start) buffer = buffer.subarray(start);
        const found = headEnd(buffer);
        if (!found) {
          const isOther = buffer.length > 16 && !(buffer[0] >= 65 && buffer[0] <= 90); // a header starts with A to Z
          if (buffer.length >= HEAD || ++waits > 300 || isOther) mode = "off"; // give up on many tiny pieces without an end, they only cost time
          break;
        }
        const head = buffer.toString("latin1", 0, found[0]).trimEnd();
        buffer = buffer.subarray(found[1]);
        waits = 0;
        const hasBody = onHead(head);
        const size = Number(headerOf(head, "content-length"));
        if (!hasBody) continue;
        if (/chunked/i.test(headerOf(head, "transfer-encoding") ?? "")) mode = "chunk";
        else if (size > 0) [mode, need] = ["body", size];
        else if (Number.isNaN(size) && hasBody === "open") [mode, need] = ["body", Infinity];
      } else if (mode === "body" || mode === "piece") {
        const piece = buffer.subarray(0, need);
        onBody(piece);
        buffer = buffer.subarray(piece.length);
        need -= piece.length;
        if (!need) mode = mode === "body" ? "head" : "gap";
      } else if (mode === "gap") {
        if (line_(10) === undefined) break;
        mode = "chunk";
      } else {
        const text = line_(200);
        if (text === undefined) break;
        const size = parseInt(text, 16);
        if (mode === "end") mode = text ? "end" : "head";
        else if (!(size >= 0)) mode = "off";
        else [mode, need] = size ? ["piece", size] : ["end", 0];
      }
    }
    if (mode === "off") buffer = EMPTY;
    else if (buffer.length) buffer = Buffer.from(buffer);
  };
}

function httpFlow(flow, found) {
  const waiting = []; // requests that have no response yet
  let [current, answer] = [undefined, undefined];
  /** Checks a complete request for login data. */
  const study = () => {
    if (!current?.pieces) return;
    const { body, type, url } = current;
    current.pieces = 0;
    const fields =
      /json/i.test(type) || body.startsWith("{")
        ? [...body.matchAll(/"([^"\\]{1,60})"\s{0,5}:\s{0,5}"((?:[^"\\]|\\.){1,300})"/g)].map(
            ([, key, value]) => [key, value],
          )
        : [...new URLSearchParams(body)];
    const password = fields.find(([key, value]) => secretName.test(key) && value);
    if (password)
      found.login(
        flow,
        `HTTP form ${url.split("?")[0]}`,
        fields.find(([key]) => userName.test(key))?.[1] ?? "?",
        password[1],
      );
  };
  flow.close = study;
  const client = httpSide(
    (head) => {
      study();
      const [method, path = "", version] = head.split(/\r?\n/, 1)[0].split(" ");
      if (!version?.startsWith("HTTP/")) return false;
      const host = headerOf(head, "host") ?? flow.b;
      if (flow.names.size < 50) flow.names.add(line(host.replace(/:\d+$/, ""), 100));
      current = {
        flow,
        method,
        pieces: 0,
        url: line(/^https?:/i.test(path) ? path : `http://${host}${path}`, 300),
        agent: line(headerOf(head, "user-agent") ?? "", 200),
        body: "",
        type: headerOf(head, "content-type") ?? "",
      };
      const login = headerOf(head, "(?:proxy-)?authorization")?.match(/^Basic\s+([A-Za-z0-9+/=]{1,2000})/i);
      if (login) {
        const [user, ...rest] = Buffer.from(login[1], "base64").toString("utf8").split(":");
        found.login(flow, "HTTP (Basic)", user, rest.join(":"));
      }
      if (found.http.length < 50_000) found.http.push(current);
      if (waiting.length < 1000) waiting.push(current);
      return true;
    },
    (bytes) => {
      if (!current || current.body.length > 8000 || current.pieces > 50) return;
      current.body += bytes.toString("latin1", 0, 8000);
      current.pieces++;
    },
  );
  const server = httpSide(
    (head) => {
      const status = Number(head.match(/^HTTP\/1\.[01] (\d{3})/)?.[1]);
      if (!status) return false;
      if (status < 200) return false;
      const request = waiting.shift();
      answer = request ?? { flow, method: "?", url: "(the question is missing)", agent: "" };
      Object.assign(answer, {
        status,
        kind: line(headerOf(head, "content-type")?.split(";")[0] ?? "", 80),
        size: Number(headerOf(head, "content-length")) || 0,
        server: line(headerOf(head, "server") ?? "", 100),
        location: line(headerOf(head, "location") ?? "", 300),
      });
      if (
        request?.method === "HEAD" ||
        status === 204 ||
        status === 304 ||
        (request?.method === "CONNECT" && status === 200)
      )
        return false;
      return "open";
    },
    (bytes) => {
      if (!answer) return;
      answer.seen = (answer.seen ?? 0) + bytes.length;
      if (!answer.start) {
        answer.start = true;
        const kind = kindOf(inMemory(Buffer.from(bytes.subarray(0, 600))));
        if (kind.group && kind.group !== "text") answer.found = kind;
      }
    },
  );
  return (side, bytes) => (side ? server(bytes) : client(bytes));
}

// ------------------------------------------------------------------ TLS

const VERSIONS = {
  0x0300: "SSL 3.0",
  0x0301: "TLS 1.0",
  0x0302: "TLS 1.1",
  0x0303: "TLS 1.2",
  0x0304: "TLS 1.3",
};

/**
 * Reads the TLS handshake, which is not encrypted: server name, version, and the certificate
 * up to TLS 1.2.
 */
function tlsFlow(flow, found) {
  const sides = [EMPTY, EMPTY];
  const tries = [0, 0]; // segments looked at per side; after 100 there is nothing more to learn
  const record = { flow, name: "", version: "" };
  found.tls.push(record);
  const read = (bytes, isServer) => {
    const parts = [];
    for (let at = 0; at + 5 <= bytes.length && bytes[at] === 22; at += 5 + bytes.readUInt16BE(at + 3))
      parts.push(bytes.subarray(at + 5, at + 5 + bytes.readUInt16BE(at + 3)));
    const hello = Buffer.concat(parts);
    const { u8, u16, u32 } = numbersIn(hello, false);
    for (let at = 0; at + 4 <= hello.length; at += 4 + (u32(at) & 0xffffff)) {
      const type = u8(at);
      if (type === 1 || type === 2) {
        let next = at + 4 + 34;
        next += 1 + u8(next);
        next += type === 1 ? 2 + u16(next) : 2;
        next += type === 1 ? 1 + u8(next) : 1;
        if (isServer) record.version = VERSIONS[u16(at + 4)] ?? "";
        const end = Math.min(hello.length, next + 2 + u16(next));
        for (let o = next + 2; o + 4 <= end; o += 4 + u16(o + 2)) {
          if (type === 1 && u16(o) === 0)
            record.name = line(hello.toString("latin1", o + 9, o + 9 + u16(o + 7)), 200);
          if (type === 1 && u16(o) === 16)
            record.offers = line(textAt(hello, o + 7, u8(o + 6), "latin1"), 30);
          if (type === 2 && u16(o) === 43) record.version = VERSIONS[u16(o + 4)] ?? record.version;
        }
      }
      if (type === 11 && isServer && !record.certificate) {
        try {
          const certificate = new X509Certificate(
            hello.subarray(at + 10, at + 10 + (u32(at + 6) & 0xffffff)),
          );
          record.certificate = {
            name: nameOf(certificate),
            issuer: line(certificate.issuer?.match(/^(?:CN|O)=(.{1,150})$/m)?.[1] ?? "", 100),
            self: certificate.issuer === certificate.subject,
          };
        } catch {
          // The certificate was not recorded completely.
        }
      }
    }
  };
  return (side, bytes) => {
    if (++tries[side] > 100) return;
    sides[side] = Buffer.concat([sides[side], bytes.subarray(0, HEAD)]);
    read(sides[side], side === 1);
    if (record.name && flow.names.size < 50) flow.names.add(record.name);
    const isDone = side ? record.version === "TLS 1.3" || record.certificate : record.name && record.offers;
    if (isDone || sides[side].length >= HEAD || tries[side] === 100)
      [sides[side], tries[side]] = [EMPTY, 100];
  };
}

// ------------------------------------------------- line by line protocols

/** FTP, POP3, IMAP and SMTP send logins in plain text. */
function textFlow(flow, found) {
  const rest = ["", ""];
  let [user, step] = ["", ""];
  const plain = (text) => Buffer.from(text, "base64").toString("utf8");
  return (side, bytes) => {
    rest[side] = (rest[side] + bytes.toString("latin1", 0, 4096)).slice(-8192);
    const rows = rest[side].split(/\r?\n/);
    rest[side] = rows.pop();
    for (const row of rows) {
      if (side) {
        if (!flow.greeting) flow.greeting = line(row, 150);
        continue;
      }
      const [, word, value = ""] = row.match(/^(\w{3,8})(?: (.{0,500}))?$/) ?? [];
      const command = word?.toUpperCase();
      if (step === "user") [user, step] = [plain(row), "password"];
      else if (step === "password") [step] = ["", found.login(flow, "SMTP", user, plain(row))];
      else if (command === "USER") user = value;
      else if (command === "PASS") found.login(flow, flow.app, user, value);
      else if (command === "AUTH" && /^PLAIN \S/i.test(value))
        found.login(flow, "SMTP", ...plain(value.slice(6)).split("\0").slice(-2));
      else if (command === "AUTH" && /^LOGIN/i.test(value))
        step = value.length > 6 ? ((user = plain(value.slice(6))), "password") : "user";
      const imap = row.match(/^\w{1,20} LOGIN "?([^"\s]{1,200})"? "?([^"\r]{1,200})"?$/i);
      if (imap) found.login(flow, "IMAP", imap[1], imap[2]);
    }
  };
}

const PORTS = {
  20: "FTP data",
  21: "FTP",
  22: "SSH",
  23: "Telnet",
  25: "SMTP",
  53: "DNS",
  67: "DHCP",
  68: "DHCP",
  69: "TFTP",
  80: "HTTP",
  88: "Kerberos",
  110: "POP3",
  111: "RPC",
  119: "NNTP",
  123: "NTP",
  135: "RPC",
  137: "NetBIOS names",
  138: "NetBIOS",
  139: "NetBIOS",
  143: "IMAP",
  161: "SNMP",
  162: "SNMP",
  389: "LDAP",
  443: "HTTPS",
  445: "SMB",
  465: "SMTPS",
  500: "IPsec",
  502: "Modbus",
  514: "Syslog",
  515: "Printer",
  546: "DHCPv6",
  547: "DHCPv6",
  554: "RTSP",
  587: "SMTP",
  636: "LDAPS",
  853: "DNS over TLS",
  993: "IMAPS",
  995: "POP3S",
  1080: "SOCKS",
  1194: "OpenVPN",
  1433: "SQL Server",
  1521: "Oracle",
  1723: "PPTP",
  1883: "MQTT",
  1900: "SSDP",
  2049: "NFS",
  3128: "Proxy",
  3306: "MySQL",
  3389: "RDP",
  4444: "often used by attack tools",
  4500: "IPsec",
  5060: "SIP",
  5353: "mDNS",
  5355: "LLMNR",
  5432: "PostgreSQL",
  5900: "VNC",
  5985: "WinRM",
  6379: "Redis",
  6667: "IRC",
  8080: "HTTP",
  8443: "HTTPS",
  9200: "Elasticsearch",
  11211: "Memcached",
  27017: "MongoDB",
  47808: "BACnet",
  51820: "WireGuard",
};

/** Detects the protocol by the first bytes, and falls back to the port. */
function recognize(flow, side, bytes, found) {
  const text = bytes.toString("latin1", 0, 300);
  if (bytes[0] === 22 && bytes[1] === 3 && bytes[2] <= 4) {
    flow.app = "TLS";
    return tlsFlow(flow, found);
  }
  if (!side && REQUEST.test(text)) {
    flow.app = "HTTP";
    return httpFlow(flow, found);
  }
  if (/^SSH-\d\.\d+-/.test(text)) {
    flow.app = "SSH";
    flow.greeting = [flow.greeting, line(text.split(/\r?\n/)[0], 100)].filter(Boolean).join(" / ");
    return undefined;
  }
  if (/^220[ -]/.test(text)) flow.app = /ftp/i.test(text) || flow.portB === 21 ? "FTP" : "SMTP";
  else if (/^\+OK/.test(text)) flow.app = "POP3";
  else if (/^\* OK/.test(text)) flow.app = "IMAP";
  else if (bytes[4] === 0xff && text.slice(5, 8) === "SMB") flow.app = "SMB 1 (old and unsafe)";
  else if (bytes[4] === 0xfe && text.slice(5, 8) === "SMB") flow.app = "SMB";
  return /^(?:FTP|SMTP|POP3|IMAP)$/.test(flow.app) ? textFlow(flow, found) : undefined;
}

// ------------------------------------------------------------- DNS, DHCP

const TYPES = {
  1: "A",
  2: "NS",
  5: "CNAME",
  6: "SOA",
  12: "PTR",
  15: "MX",
  16: "TXT",
  28: "AAAA",
  33: "SRV",
  64: "SVCB",
  65: "HTTPS",
  255: "ANY",
};

function dnsName(bytes, start) {
  const parts = [];
  let [at, end, jumps] = [start, undefined, 0];
  while (at < bytes.length && parts.length < 60) {
    const size = bytes[at];
    if (!size) return [parts.join("."), end ?? at + 1];
    if ((size & 0xc0) === 0xc0) {
      end ??= at + 2;
      if (++jumps > 20) break; // compression pointers can form a loop
      at = ((size & 0x3f) << 8) | bytes[at + 1];
    } else {
      parts.push(bytes.toString("latin1", at + 1, at + 1 + size));
      at += size + 1;
    }
  }
  return [parts.join("."), end ?? bytes.length];
}

function readDns(bytes, flow, found) {
  const { u16 } = numbersIn(bytes, false);
  if (bytes.length < 12) return;
  const [flags, questions, answers] = [u16(2), Math.min(u16(4), 20), Math.min(u16(6), 100)];
  let at = 12;
  let asked;
  for (let i = 0; i < questions && at < bytes.length; i++) {
    const [name, next] = dnsName(bytes, at);
    const type = TYPES[u16(next)] ?? `type ${u16(next)}`;
    at = next + 4;
    const key = `${name.toLowerCase().slice(0, 253)} ${type}`;
    if (!found.dns.has(key) && found.dns.size < 100_000)
      found.dns.set(key, {
        name: line(name.toLowerCase(), 253),
        type,
        asked: 0,
        answers: new Set(),
        failed: 0,
        flows: new Set(),
      });
    asked = found.dns.get(key);
    if (!asked) return;
    if (asked.flows.size < 20) asked.flows.add(flow);
    if (!(flags & 0x8000)) asked.asked++;
    else if (flags & 15) asked.failed++;
  }
  if (!(flags & 0x8000)) return;
  for (let i = 0; i < answers && at + 10 < bytes.length; i++) {
    const [name, next] = dnsName(bytes, at);
    const [type, size] = [u16(next), u16(next + 8)];
    const data = next + 10;
    const value =
      type === 1 && size === 4
        ? ipv4(bytes, data)
        : type === 28 && size === 16
          ? ipv6(bytes, data)
          : type === 5
            ? dnsName(bytes, data)[0]
            : type === 16
              ? `"${line(bytes.toString("latin1", data + 1, data + size), 120)}"`
              : undefined;
    if (value && asked && asked.answers.size < 20) asked.answers.add(line(value, 150));
    if (value && (type === 1 || type === 28) && !found.names.has(value) && found.names.size < 100_000)
      found.names.set(value, line((asked?.name || name).toLowerCase(), 200));
    at = data + size;
  }
}

function readDhcp(bytes, found) {
  if (bytes.toString("hex", 236, 240) !== "63825363") return;
  const about = { mac: bytes.toString("hex", 28, 34).replace(/..(?=.)/g, "$&:") };
  for (let at = 240; at + 2 < bytes.length && bytes[at] !== 255; at += bytes[at] ? 2 + bytes[at + 1] : 1) {
    const value = bytes.subarray(at + 2, at + 2 + bytes[at + 1]);
    if (bytes[at] === 12) about.name = line(value.toString("latin1"), 60);
    if (bytes[at] === 50 && value.length === 4) about.address = ipv4(value, 0);
    if (bytes[at] === 60) about.vendor = line(value.toString("latin1"), 60);
  }
  if (about.name && found.machines.size < 500) found.machines.set(about.mac, about);
}

// ---------------------------------------------------------------- lists

const isLocal = (address) =>
  /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|127\.|f[cd][0-9a-f]{2}:|fe80:|::1$)/.test(
    address,
  );
const isShared = (address) => /^(?:2(?:2[4-9]|3\d)\.|255\.|ff)|\.255$/.test(address);

/** Reads all packets. With `only`, just the conversation with that number is reassembled. */
async function readAll(source, pause, only) {
  const about = {
    packets: 0,
    bytes: 0,
    first: Infinity,
    last: -Infinity,
    links: new Map(),
    protocols: new Map(),
  };
  const found = {
    http: [],
    tls: [],
    dns: new Map(),
    names: new Map(),
    logins: new Map(),
    machines: new Map(),
    macs: new Map(),
    tries: new Map(),
    pings: { packets: 0, largest: 0 },
    talk: [],
  };
  found.login = (flow, how, user = "", password = "") => {
    if ((user || password) && found.logins.size < 5000)
      found.logins.set(`${flow.id} ${how} ${user} ${password}`, {
        flow,
        how,
        user: line(user, 100),
        password,
      });
  };
  const flows = new Map();
  const hosts = new Map();
  const tally = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);

  const flowOf = (name, from, portA, to, portB, at, isAnswer) => {
    const own = `${name} ${from} ${portA} ${to} ${portB}`;
    const flow = flows.get(own) ?? flows.get(`${name} ${to} ${portB} ${from} ${portA}`);
    if (flow) return flow;
    if (flows.size >= MOST_FLOWS) return undefined;
    const [a, b] = isAnswer
      ? [
          [to, portB],
          [from, portA],
        ]
      : [
          [from, portA],
          [to, portB],
        ];
    const made = {
      id: flows.size + 1,
      name,
      a: a[0],
      portA: a[1],
      b: b[0],
      portB: b[1],
      first: at,
      last: at,
      packets: [0, 0],
      bytes: [0, 0],
      names: new Set(),
      app: PORTS[b[1]] ?? PORTS[a[1]] ?? "",
    };
    flows.set(`${name} ${made.a} ${made.portA} ${made.b} ${made.portB}`, made);
    return made;
  };

  let said = 0;
  const keep = (side, bytes) => {
    found.talk.push([side, Buffer.from(bytes)]);
    said += bytes.length;
    found.isCut = said > 4 * STREAM_SHOWN;
  };
  const open = (flow) => {
    const start = (side) => (bytes) => {
      if (only) return flow.id === only ? keep(side, bytes) : undefined;
      // The first segments decide which protocol it is. The server may send first.
      if (!flow.read && (flow.looked ?? 0) < 4) {
        flow.looked = (flow.looked ?? 0) + 1;
        flow.read = recognize(flow, side, bytes, found);
      }
      flow.read?.(side, bytes);
    };
    return [new Side(start(0)), new Side(start(1))];
  };

  for await (const { at, link, bytes, size } of packetsOf(source, about, pause)) {
    if (about.packets >= MOST_PACKETS) {
      about.isFull = true;
      break;
    }
    if (found.isCut) break;
    about.packets++;
    about.bytes += size;
    if (at < about.first) about.first = at;
    if (at > about.last) about.last = at;
    await pause();
    const [type, start] = unwrap(link, bytes);
    if (type === undefined) {
      tally(about.links, LINKS[link] ?? `link type ${link}`);
      continue;
    }
    if (type === 0x806) {
      tally(about.protocols, "ARP");
      const [address, mac] = [
        ipv4(bytes, start + 14),
        bytes.toString("hex", start + 8, start + 14).replace(/..(?=.)/g, "$&:"),
      ];
      if (bytes.length >= start + 28 && address !== "0.0.0.0" && found.macs.size < 10_000)
        found.macs.set(address, (found.macs.get(address) ?? new Set()).add(mac));
      continue;
    }
    if (type !== 0x800 && type !== 0x86dd) {
      tally(about.protocols, "other");
      continue;
    }
    const packet = readIp(type, bytes, start);
    if (!packet) {
      tally(about.protocols, "damaged");
      continue;
    }
    const { from, to, protocol, body, isPart } = packet;
    for (const [address, i] of [
      [from, 0],
      [to, 1],
    ]) {
      const host = hosts.get(address) ?? { address, sent: 0, received: 0, packets: 0 };
      host.packets++;
      host[i ? "received" : "sent"] += size;
      if (hosts.size < 100_000) hosts.set(address, host);
    }
    if (isPart) {
      tally(about.protocols, "fragment");
      continue;
    }
    if (protocol !== 6 && protocol !== 17) {
      const name =
        { 1: "ICMP", 58: "ICMP", 2: "IGMP", 47: "GRE", 50: "IPsec", 89: "OSPF", 132: "SCTP" }[protocol] ??
        `protocol ${protocol}`;
      tally(about.protocols, name);
      if (name === "ICMP" && (body[0] === 8 || body[0] === 0)) {
        found.pings.packets++;
        found.pings.largest = Math.max(found.pings.largest, body.length - 8);
      }
      continue;
    }
    const { u16, u32 } = numbersIn(body, false);
    if (body.length < 8) continue;
    const isTcp = protocol === 6;
    const flags = isTcp ? body[13] : 0;
    const [portA, portB] = [u16(0), u16(2)];
    const flow = flowOf(
      isTcp ? "TCP" : "UDP",
      from,
      portA,
      to,
      portB,
      at,
      isTcp ? (flags & 0x12) === 0x12 : portA < 1024 && portB >= 1024,
    );
    tally(about.protocols, isTcp ? "TCP" : "UDP");
    if (!flow) continue;
    const side = flow.a === from && flow.portA === portA ? 0 : 1;
    flow.packets[side]++;
    flow.bytes[side] += size;
    flow.last = Math.max(flow.last, at) || flow.last;
    if (isTcp) {
      if (flags & 2) {
        flow.started = true;
        if (flags & 16) flow.answered = true;
      }
      if (flags & 4) flow.reset = true;
      const data = body.subarray(Math.min(body.length, (body[12] >> 4) * 4));
      flow.sides ??= open(flow);
      flow.sides[side].push(u32(4), data, Boolean(flags & 2));
    } else {
      const data = body.subarray(8);
      if (only) {
        if (flow.id === only && data.length) keep(side, data);
        continue;
      }
      const ports = [portA, portB];
      if (ports.some((port) => port === 53 || port === 5353 || port === 5355)) readDns(data, flow, found);
      else if (ports.includes(67)) readDhcp(data, found);
      else if (ports.includes(443) && data[0] & 0x80 && !flow.app.startsWith("QUIC"))
        flow.app = "QUIC (HTTP/3)";
    }
  }
  for (const flow of flows.values()) {
    for (const side of flow.sides ?? []) side.finish();
    flow.close?.();
    await pause();
  }
  return { about, found, flows: [...flows.values()], hosts: [...hosts.values()] };
}

/** "192.168.1.5 port 443 tls example" -> a filter function for conversations */
function filterOf(text) {
  const words = [...text.toLowerCase().matchAll(/\bport\s{1,3}(\d{1,5})|(\S{1,200})/g)].slice(0, 12);
  return (flow) =>
    words.every(([, port, word]) => {
      if (port) return flow.portA === +port || flow.portB === +port;
      if (/^[\d.]{4,15}$|^[\da-f:]{3,39}$/.test(word) && /[.:]/.test(word))
        return [flow.a, flow.b].some(
          (address) => address === word || (/[.:]$/.test(word) && address.startsWith(word)),
        );
      return [flow.name, flow.app, flow.greeting ?? "", ...flow.names].some((value) =>
        value.toLowerCase().includes(word),
      );
    });
}

const span = (ms) =>
  ms < 1000
    ? `${Math.max(0, Math.round(ms))} ms`
    : ms < 120_000
      ? `${(ms / 1000).toFixed(1)} s`
      : ms < 7_200_000
        ? `${Math.round(ms / 60_000)} min`
        : `${(ms / 3_600_000).toFixed(1)} h`;
const total = (flow) => flow.bytes[0] + flow.bytes[1];

/** Connections that repeat at regular intervals may come from a program that reports home (beaconing). */
function beaconLeads(flows) {
  const groups = new Map();
  for (const flow of flows) {
    if ([53, 67, 123, 137, 138, 1900, 5353, 5355].includes(flow.portB) || isShared(flow.b)) continue;
    const key = `${flow.a} -> ${flow.b}:${flow.portB}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(flow);
  }
  return [...groups]
    .flatMap(([key, list]) => {
      if (list.length < 6) return [];
      const starts = list.map(({ first }) => first).sort((a, b) => a - b);
      const gaps = starts.slice(1).map((at, i) => at - starts[i]);
      const mean = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
      const spread = Math.sqrt(gaps.reduce((sum, gap) => sum + (gap - mean) ** 2, 0) / gaps.length) / mean;
      if (!(mean > 2000 && spread < 0.3)) return [];
      const [name] = list.flatMap(({ names }) => [...names]);
      return [
        [
          list.length,
          `Possible beacon: ${key}${name ? ` (${name})` : ""}, ${count(list.length)} connections, one about every ${span(mean)} (varies by ${Math.round(spread * 100)}%).`,
        ],
      ];
    })
    .sort((a, b) => b[0] - a[0])
    .map(([, text]) => text);
}

function scanLeads(flows) {
  const [ports, targets] = [new Map(), new Map()];
  const add = (map, key, value, flow) => {
    if (!map.has(key)) map.set(key, { values: new Set(), answered: new Set() });
    map.get(key).values.add(value);
    if (flow.answered && !flow.reset) map.get(key).answered.add(value);
  };
  for (const flow of flows) {
    if (flow.name !== "TCP" || !flow.started) continue;
    add(ports, `${flow.a} ${flow.b}`, flow.portB, flow);
    add(targets, `${flow.a} ${flow.portB}`, flow.b, flow);
  }
  const answers = ({ answered }) =>
    answered.size
      ? `; open: ${some([...answered].slice(0, 200).map(String), 15).join(", ")}`
      : "; none answered";
  return [
    ...[...ports]
      .filter(([, { values }]) => values.size >= 15)
      .map(
        ([key, seen]) =>
          `Possible port scan: ${key.replace(" ", " tried ")} on ${many(seen.values.size, "port")}${answers(seen)}.`,
      ),
    ...[...targets]
      .filter(([, { values }]) => values.size >= 20)
      .map(
        ([key, seen]) =>
          `Possible search for hosts: ${key.split(" ")[0]} tried port ${key.split(" ")[1]} on ${many(seen.values.size, "address", "addresses")}${answers(seen)}.`,
      ),
  ];
}

function otherLeads({ about, found, flows }) {
  const leads = [];
  const domains = new Map();
  for (const { name, asked } of found.dns.values()) {
    const site = name.split(".").slice(-2).join(".");
    const own = domains.get(site) ?? { names: 0, longest: 0, asked: 0 };
    domains.set(site, {
      names: own.names + 1,
      longest: Math.max(own.longest, name.length),
      asked: own.asked + asked,
    });
  }
  for (const [site, { names, longest }] of domains)
    if (names >= 30 && longest >= 50)
      leads.push(
        `Possible data in DNS names: ${count(names)} different names below ${site}, up to ${longest} characters long.`,
      );
  const failed = [...found.dns.values()].filter((entry) => entry.failed).length;
  if (failed >= 30 && failed > found.dns.size / 3)
    leads.push(
      `${count(failed)} names that were asked for do not exist. Malware that makes up its domains looks like that.`,
    );
  for (const [address, macs] of found.macs)
    if (macs.size > 1)
      leads.push(
        `${address} is claimed by ${count(macs.size)} network cards (${some([...macs], 4).join(", ")}). That can be ARP spoofing.`,
      );
  if (found.pings.largest > 200 && found.pings.packets > 10)
    leads.push(`Pings carry up to ${count(found.pings.largest)} bytes. That can be a hidden channel.`);
  for (const answer of found.http)
    if (
      answer.found?.group === "program" ||
      (answer.found && /^image\//.test(answer.kind) && answer.found.group !== "picture")
    )
      leads.push(
        `#${answer.flow.id} brought a ${answer.found.name}${answer.kind ? `, sent as ${answer.kind}` : ""}: ${answer.url}`,
      );
  for (const flow of flows)
    if (isLocal(flow.a) && !isLocal(flow.b) && flow.bytes[0] > 5 << 20 && flow.bytes[0] > flow.bytes[1] * 10)
      leads.push(
        `#${flow.id} sent ${sizeText(flow.bytes[0])} out of the network to ${flow.b}${[...flow.names][0] ? ` (${[...flow.names][0]})` : ""}.`,
      );
  for (const { flow, certificate, name } of found.tls)
    if (certificate?.self)
      leads.push(
        `#${flow.id} uses a self-signed certificate (${certificate.name})${name ? ` for ${name}` : ""}.`,
      );
  const old = found.tls.filter(({ version }) => /SSL|TLS 1\.[01]/.test(version));
  if (old.length)
    leads.push(
      `${many(old.length, "connection")} with an old version of TLS: ${some(
        old.map(({ flow, version, name }) => `#${flow.id} ${version} ${name}`.trim()),
        5,
      ).join(", ")}`,
    );
  if (about.hasKeys)
    leads.push("The file holds keys for its own TLS connections, so Wireshark can decrypt them.");
  return leads;
}

function summary(source, all, filter) {
  const { about, found } = all;
  const keep = filter ? filterOf(filter) : () => true;
  const flows = all.flows.filter(keep);
  const inside = new Set(flows);
  const [http, tls] = [
    found.http.filter(({ flow }) => inside.has(flow)),
    found.tls.filter(({ flow }) => inside.has(flow)),
  ];
  const dns = [...found.dns.values()].filter(
    (entry) =>
      !filter ||
      [...entry.flows].some((flow) => inside.has(flow)) ||
      entry.name.includes(filter.toLowerCase()),
  );
  const logins = [...found.logins.values()].filter(({ flow }) => inside.has(flow));
  const names = (address) =>
    found.names.get(address) ??
    all.flows
      .find((flow) => flow.b === address && flow.names.size)
      ?.names.values()
      .next().value;
  const hosts = filter ? [] : [...all.hosts].sort((a, b) => b.sent + b.received - a.sent - a.received);
  const leads = [
    ...scanLeads(flows),
    ...beaconLeads(flows),
    ...otherLeads({
      about,
      found: { ...found, http, tls, dns: new Map(dns.map((entry, i) => [i, entry])) },
      flows,
    }),
  ];
  const apps = new Map();
  for (const { app, name } of flows)
    apps.set(app || `${name}, unknown`, (apps.get(app || `${name}, unknown`) ?? 0) + 1);
  const describe = (flow) =>
    `#${flow.id} ${flow.name} ${flow.a}:${flow.portA} -> ${flow.b}:${flow.portB}${flow.names.size ? ` ${[...flow.names][0]}` : found.names.has(flow.b) ? ` ${found.names.get(flow.b)}` : ""}, ${flow.app || "unknown"}, ${sizeText(flow.bytes[0])} out, ${sizeText(flow.bytes[1])} back, ${span(flow.last - flow.first)}${flow.greeting ? `, "${flow.greeting}"` : ""}`;
  const agents = [...new Set(http.map(({ agent }) => agent).filter(Boolean))];
  const servers = new Map();
  for (const { flow, name, version, certificate } of tls) {
    const key = `${name || flow.b} ${version}`;
    const own = servers.get(key) ?? { times: 0, first: flow.id, certificate };
    servers.set(key, { ...own, times: own.times + 1 });
  }
  const section = (title, list, most, more) =>
    list.length ? `${title} (${count(list.length)}):\n${some(list, most, more).join("\n")}` : undefined;
  const narrower = "; use filter to narrow it down";
  return [
    [
      `${line(source.name, 120)}: network capture, ${sizeText(source.size)}, ${many(about.packets, "packet")}`,
      about.first <= about.last
        ? `From ${time(about.first)} to ${time(about.last)} (${span(about.last - about.first)})`
        : undefined,
      about.protocols.size
        ? `Packets: ${[...about.protocols]
            .sort((a, b) => b[1] - a[1])
            .map(([name, n]) => `${name} ${count(n)}`)
            .join(", ")}`
        : undefined,
      about.links.size
        ? `Not taken apart: ${[...about.links].map(([name, n]) => `${name} ${count(n)}`).join(", ")}. Use tshark or a tool for that kind in the sandbox.`
        : undefined,
      apps.size
        ? `Conversations: ${count(flows.length)}${filter ? ` of ${count(all.flows.length)} fit "${line(filter, 80)}"` : ""} (${some(
            [...apps].sort((a, b) => b[1] - a[1]).map(([name, n]) => `${name} ${count(n)}`),
            12,
          ).join(", ")})`
        : undefined,
      about.broken,
      about.isFull
        ? `Only the first ${count(MOST_PACKETS)} packets were read. Cut the file into parts with editcap in the sandbox.`
        : undefined,
    ]
      .filter(Boolean)
      .join("\n"),
    section(
      "Logins that anybody on the way could read",
      logins.map(
        ({ flow, how, user, password }) =>
          `#${flow.id} ${how}: user "${user}", password ${password ? masked(password, 2) : "empty"}, to ${flow.b}`,
      ),
      20,
    ),
    leads.length
      ? `Leads, to be checked:\n${some(
          leads.map((lead) => `- ${lead}`),
          20,
        ).join("\n")}`
      : undefined,
    section(
      "Hosts by traffic",
      hosts.map(
        ({ address, sent, received }) =>
          `${address}${names(address) ? ` ${names(address)}` : ""}: ${sizeText(sent)} sent, ${sizeText(received)} received`,
      ),
      12,
    ),
    section(
      "Computers that asked for an address (DHCP)",
      [...found.machines.values()]
        .filter(() => !filter)
        .map(
          ({ name, mac, address, vendor }) =>
            `${name}, ${mac}${address ? `, ${address}` : ""}${vendor ? `, ${vendor}` : ""}`,
        ),
      10,
    ),
    section(
      "Largest conversations",
      [...flows].sort((a, b) => total(b) - total(a)).map(describe),
      15,
      narrower,
    ),
    section(
      "Names asked for (DNS)",
      dns
        .sort((a, b) => b.asked - a.asked)
        .map(
          ({ name, type, asked, answers, failed }) =>
            `${name || "(root)"} ${type}${asked > 1 ? ` ${count(asked)}x` : ""}${answers.size ? ` -> ${some([...answers], 3).join(", ")}` : failed ? " -> does not exist" : ""}`,
        ),
      25,
      narrower,
    ),
    section(
      "Web requests (HTTP)",
      http.map(
        ({ flow, method, url, status, kind, seen, size, location, found: inner }) =>
          `#${flow.id} ${method} ${url} -> ${status ?? "no answer"}${kind ? ` ${kind}` : ""}${seen || size ? `, ${count(size || seen)} bytes` : ""}${inner ? `, is ${inner.name}` : ""}${location ? `, to ${location}` : ""}`,
      ),
      25,
      narrower,
    ),
    section(
      "Encrypted servers (TLS)",
      [...servers]
        .sort((a, b) => b[1].times - a[1].times)
        .map(
          ([key, { times, first, certificate }]) =>
            `${key}${times > 1 ? ` ${count(times)}x` : ""}, first in #${first}${certificate ? `, certificate ${certificate.name} by ${certificate.issuer}` : ""}`,
        ),
      25,
      narrower,
    ),
    section("Programs that asked (user agents)", agents, 8),
    flows.length
      ? "To read one conversation, use its number as stream."
      : filter
        ? 'Nothing fits that filter. It takes addresses, "port 443", protocols (tls, http, dns) and parts of host names.'
        : undefined,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Masks passwords in what a client sent. */
const hideTyped = (text) =>
  text
    .replace(/^(PASS )(.{1,300})$/gim, (_, word, secret) => word + masked(secret.trim(), 2))
    .replace(
      /^((?:proxy-)?authorization: *\w+ )(\S{1,4000})/gim,
      (_, word, secret) => word + masked(secret, 4),
    )
    .replace(/^(\w{1,20} LOGIN \S{1,200} )(.{1,200})$/gim, (_, word, secret) => word + masked(secret, 2))
    .replace(
      /((?:^|[?&"\s])[\w-]{0,20}(?:passw(?:or)?d|pwd|passphrase|secret)[\w-]{0,20}"?\s{0,3}[=:]\s{0,3}"?)([^&"\s]{1,300})/gim,
      (_, word, secret) => word + masked(secret, 2),
    );

function conversation(source, { flows, found }, number) {
  const flow = flows.find(({ id }) => id === number);
  if (!flow)
    throw new No(`There is no conversation #${number}. They are numbered from 1 to ${count(flows.length)}.`);
  const lost = (flow.sides ?? []).reduce((sum, side) => sum + side.lost, 0);
  const parts = [];
  let [size, isLogin] = [0, false];
  const readable = (bytes) => {
    if (!bytes.length) return "";
    if (isText(bytes)) return lines(decodeText(bytes));
    const end = bytes.subarray(0, 16_384).indexOf("\r\n\r\n"); // a readable header before binary content
    if (end > 0 && isText(bytes.subarray(0, end)))
      return `${lines(decodeText(bytes.subarray(0, end)))}\n\n${readable(bytes.subarray(end + 4))}`;
    const kind = kindOf(inMemory(bytes));
    return `(${many(bytes.length, "byte")} that are not text${kind.group ? `, ${kind.name}` : ""}: ${bytes.toString("hex", 0, 24)}…)\n`;
  };
  for (const [side, bytes] of found.talk) {
    const text = readable(bytes);
    const last = parts.at(-1);
    if (last?.side === side) last.text += text;
    else parts.push({ side, text });
    size += text.length;
    if (size > STREAM_SHOWN) break;
  }
  const said = parts.map(({ side, text }) => {
    // After AUTH LOGIN the next two lines of a client are the name and the password.
    const shown = side
      ? text
      : isLogin && /^[A-Za-z0-9+/=]{2,400}\s*$/.test(text)
        ? `${masked(text.trim(), 2)}\n`
        : hideTyped(text);
    if (!side && /^AUTH (?:LOGIN|PLAIN)/im.test(text)) isLogin = true;
    return `${side ? "<<<" : ">>>"} ${side ? flow.b : flow.a}\n${shown.replace(/^(AUTH \w+ )(\S+)/gim, (_, word, secret) => word + masked(secret, 2)).trimEnd()}`;
  });
  const text = said.join("\n\n");
  return [
    `#${flow.id} ${flow.name} ${flow.a}:${flow.portA} -> ${flow.b}:${flow.portB}, ${time(flow.first)}, ${span(flow.last - flow.first)}${lost ? `, ${many(lost, "byte is", "bytes are")} missing in the capture` : ""}. Passwords are cut.`,
    text ? text.slice(0, STREAM_SHOWN) : "It carries no data.",
    ...(text.length > STREAM_SHOWN || found.isCut ? ["… and more. Only the beginning is shown."] : []),
  ].join("\n\n");
}

export async function describeCapture(source, { filter = "", stream }, pause) {
  if (source.size > MOST_BYTES)
    throw new No(
      `This capture is larger than ${sizeText(MOST_BYTES)}. Cut it into parts with editcap or tcpdump -r in the sandbox.`,
    );
  if (stream === undefined) return summary(source, await readAll(source, pause), filter);
  if (!(Number.isInteger(stream) && stream > 0))
    throw new No("stream is the number of a conversation, for example 3.");
  return conversation(source, await readAll(source, pause, stream), stream);
}
