// Encodings, hashes, tokens, certificates and simple ciphers. Everything here is computed
// locally; nothing is sent anywhere.
import { isUtf8 } from "node:buffer";
import {
  X509Certificate,
  createHash,
  createHmac,
  createPublicKey,
  getHashes,
  timingSafeEqual,
} from "node:crypto";
import zlib from "node:zlib";
import { No, breather } from "../reach.mjs";

const MOST = 4_000_000; // max. bytes a decompression step may produce
const PIECE = 8 * 1024 * 1024; // bytes of a file read at once
const LONGEST = 2_000_000; // max. input bytes of a step: some produce nine times as much

const printable = (bytes) => {
  const text = bytes.toString("utf8");
  const odd = text.match(/[\0-\x08\x0b\x0c\x0e-\x1f\ufffd]/g)?.length ?? 0;
  return odd / (text.length || 1) < 0.05 ? text : undefined;
};
/** Text if it is text, otherwise the bytes in hex. */
const show = (bytes) =>
  printable(bytes) ??
  `(binary, ${bytes.length} bytes, in hex) ${bytes.subarray(0, 512).toString("hex")}${bytes.length > 512 ? "…" : ""}`;

// ------------------------------------------------------------ transform

const HTML = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function fromBase32(text) {
  let [value, bits] = [0, 0];
  const out = [];
  for (const letter of text.toUpperCase().replace(/[=\s]/g, "")) {
    const n = B32.indexOf(letter);
    if (n < 0) throw new No(`"${letter}" does not belong in base32.`);
    value = ((value << 5) | n) & 0xfff;
    bits += 5;
    if (bits >= 8) out.push((value >> (bits -= 8)) & 0xff);
  }
  return Buffer.from(out);
}

function toBase32(bytes) {
  const bits = [...bytes].map((byte) => byte.toString(2).padStart(8, "0")).join("");
  return (bits.match(/.{1,5}/g) ?? [])
    .map((five) => B32[parseInt(five.padEnd(5, "0"), 2)])
    .join("")
    .replace(/(?:.{8})*(.{1,7})?$/, (all, rest) => all + "=".repeat(rest ? 8 - rest.length : 0));
}

function fromBase58(text) {
  let value = 0n;
  for (const letter of text.trim()) {
    const n = B58.indexOf(letter);
    if (n < 0) throw new No(`"${letter}" does not belong in base58.`);
    value = value * 58n + BigInt(n);
  }
  const hex = value.toString(16);
  return Buffer.concat([
    Buffer.alloc(text.trim().match(/^1*/)[0].length),
    Buffer.from(hex.length % 2 ? `0${hex}` : hex, "hex"),
  ]);
}

function fromBase85(text) {
  const clean = text.replace(/^<~|~>$|\s/g, "").replaceAll("z", "!!!!!");
  const out = [];
  for (const five of clean.match(/.{1,5}/gs) ?? []) {
    const value = [...five.padEnd(5, "u")].reduce((sum, letter) => sum * 85 + letter.charCodeAt(0) - 33, 0);
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(value >>> 0);
    out.push(bytes.subarray(0, five.length - 1));
  }
  return Buffer.concat(out);
}

const rotate = (text, by) =>
  text.replace(/[a-z]/gi, (c) =>
    String.fromCharCode(((c.charCodeAt(0) - (c <= "Z" ? 65 : 97) + by + 26) % 26) + (c <= "Z" ? 65 : 97)),
  );
const xor = (bytes, key) => bytes.map((byte, i) => byte ^ key[i % key.length]);
const isHex = (text) => /^(?:[0-9a-f]{2})+$/i.test(text);
const keyBytes = (key) =>
  /^0x/i.test(key) && isHex(key.slice(2)) ? Buffer.from(key.slice(2), "hex") : Buffer.from(key);
const unpack = (how) => (bytes) => how(bytes, { maxOutputLength: MOST });

/** Each step takes bytes and an optional argument, and returns bytes or text. */
const STEPS = {
  "from-base64": (bytes) => Buffer.from(String(bytes).replaceAll("-", "+").replaceAll("_", "/"), "base64"),
  "to-base64": (bytes) => bytes.toString("base64"),
  "to-base64url": (bytes) => bytes.toString("base64url"),
  "from-hex": (bytes) => {
    const text = String(bytes).replace(/0x|\\x|[\s:,-]/gi, "");
    if (!isHex(text)) throw new No("That is not hex.");
    return Buffer.from(text, "hex");
  },
  "to-hex": (bytes) => bytes.toString("hex"),
  "from-base32": (bytes) => fromBase32(String(bytes)),
  "to-base32": toBase32,
  "from-base58": (bytes) => fromBase58(String(bytes)),
  "from-base85": (bytes) => fromBase85(String(bytes)),
  "from-binary": (bytes) =>
    Buffer.from((String(bytes).replace(/[^01]/g, "").match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2))),
  "to-binary": (bytes) => [...bytes].map((byte) => byte.toString(2).padStart(8, "0")).join(" "),
  "from-decimal": (bytes) => Buffer.from((String(bytes).match(/\d+/g) ?? []).map(Number)),
  "url-decode": (bytes) => {
    try {
      return decodeURIComponent(String(bytes).replaceAll("+", " "));
    } catch {
      return Buffer.from(
        String(bytes).replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))),
        "latin1",
      );
    }
  },
  "url-encode": (bytes) => encodeURIComponent(String(bytes)),
  "url-encode-all": (bytes) =>
    [...bytes].map((byte) => `%${byte.toString(16).padStart(2, "0").toUpperCase()}`).join(""),
  "html-decode": (bytes) =>
    String(bytes).replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, number, name) =>
      name
        ? (HTML[name] ?? all)
        : String.fromCodePoint(Math.min(0x10ffff, hex ? parseInt(hex, 16) : +number)),
    ),
  "html-encode": (bytes) => String(bytes).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`),
  unescape: (bytes) =>
    String(bytes)
      // Consecutive \x escapes are often the UTF-8 bytes of one character: \xc3\xa9 is é.
      .replace(/(?:\\x[0-9a-fA-F]{2})+/g, (run) => {
        const list = Buffer.from(run.replaceAll("\\x", ""), "hex");
        return isUtf8(list) ? list.toString() : list.toString("latin1");
      })
      // \u takes exactly four digits or up to six in braces, \U takes eight. Surrogate pairs need
      // no special handling, the two halves join by themselves.
      .replace(
        /\\U([0-9a-fA-F]{8})|\\u\{([0-9a-fA-F]{1,6})\}|\\u([0-9a-fA-F]{4})|\\([0-7]{3})/g,
        (_, long, braces, unit, octal) =>
          unit
            ? String.fromCharCode(parseInt(unit, 16))
            : String.fromCodePoint(
                Math.min(0x10ffff, octal ? parseInt(octal, 8) : parseInt(long ?? braces, 16)),
              ),
      ),
  "escape-unicode": (bytes) =>
    String(bytes)
      .split("")
      .map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
      .join(""),
  gunzip: unpack(zlib.gunzipSync),
  gzip: (bytes) => zlib.gzipSync(bytes),
  inflate: (bytes) => {
    try {
      return zlib.inflateSync(bytes, { maxOutputLength: MOST });
    } catch {
      return zlib.inflateRawSync(bytes, { maxOutputLength: MOST });
    }
  },
  deflate: (bytes) => zlib.deflateSync(bytes),
  "brotli-decode": unpack(zlib.brotliDecompressSync),
  rot: (bytes, by = "13") => rotate(String(bytes), ((Number(by) % 26) + 26) % 26),
  rot47: (bytes) =>
    String(bytes).replace(/[!-~]/g, (c) => String.fromCharCode(33 + ((c.charCodeAt(0) + 14) % 94))),
  xor: (bytes, key) => {
    if (!key) throw new No('xor needs a key, for example "xor:secret" or "xor:0x5a".');
    return xor(bytes, keyBytes(key));
  },
  reverse: (bytes) => [...String(bytes)].reverse().join(""),
  upper: (bytes) => String(bytes).toUpperCase(),
  lower: (bytes) => String(bytes).toLowerCase(),
  "utf16-decode": (bytes) => new TextDecoder("utf-16le").decode(bytes),
  "utf16-encode": (bytes) => Buffer.from(String(bytes), "utf16le"),
  json: (bytes) => {
    try {
      return JSON.stringify(JSON.parse(String(bytes)), null, 2);
    } catch (error) {
      throw new No(`That is not JSON: ${error.message}`);
    }
  },
};

function apply(bytes, step) {
  const [name, ...rest] = String(step).split(":");
  const work = Object.hasOwn(STEPS, name.trim()) && STEPS[name.trim()];
  if (!work) throw new No(`There is no step "${name}". The steps are: ${Object.keys(STEPS).join(", ")}.`);
  if (bytes.length > LONGEST)
    throw new No(
      `Before "${name}", the text has ${bytes.length.toLocaleString("en")} bytes. A step takes at most ${LONGEST.toLocaleString("en")}.`,
    );
  try {
    return Buffer.from(work(bytes, rest.length ? rest.join(":") : undefined));
  } catch (error) {
    throw error instanceof No ? error : new No(`"${name}" does not fit this text: ${error.message}`);
  }
}

/** Detects which encoding the text seems to be wrapped in, one layer at a time. */
const LAYERS = [
  ["gunzip", (bytes) => bytes[0] === 0x1f && bytes[1] === 0x8b],
  ["inflate", (bytes) => bytes[0] === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(bytes[1])],
  ["url-decode", (_, text) => /%[0-9a-f]{2}/i.test(text)],
  ["html-decode", (_, text) => /&(?:#x?[0-9a-f]+|amp|lt|gt|quot);/i.test(text)],
  ["unescape", (_, text) => /\\(?:x[0-9a-f]{2}|u[0-9a-f]{4})/i.test(text)],
  ["from-binary", (_, text) => /^(?:[01]{8}\s*){3,}$/.test(text)],
  ["from-hex", (_, text) => /^(?:0x)?(?:[0-9a-f]{2}[\s:]?){4,}$/i.test(text)],
  ["from-base32", (_, text) => /^(?:[A-Z2-7]{8}){2,}(?:[A-Z2-7]{2,7}=*)?$/.test(text)],
  [
    "from-base64",
    (_, text) =>
      text.length >= 8 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(text) && text.replace(/=+$/, "").length % 4 !== 1,
  ],
];

function unwrap(start) {
  let bytes = start;
  const steps = [];
  while (steps.length < 12) {
    const text = printable(bytes)?.trim() ?? "";
    const next = LAYERS.filter(([, fits]) => fits(bytes, text))
      .map(([step]) => {
        try {
          const out = apply(["gunzip", "inflate"].includes(step) ? bytes : Buffer.from(text), step);
          return printable(out) || out[0] === 0x1f || out[0] === 0x78 ? [step, out] : undefined;
        } catch {
          return undefined;
        }
      })
      .find(Boolean);
    if (!next || next[1].equals(bytes)) break;
    steps.push(next[0]);
    bytes = next[1];
  }
  return { steps, bytes };
}

// ------------------------------------------------------------- identify

const KINDS = [
  [/^[0-9a-f]{32}$/i, "MD5 or NTLM hash (128 bits); MD4 and LM look the same"],
  [/^[0-9a-f]{40}$/i, "SHA-1 hash, or a git commit"],
  [/^[0-9a-f]{56}$/i, "SHA-224 hash"],
  [/^[0-9a-f]{64}$/i, "SHA-256 hash; SHA3-256 and BLAKE2s look the same. Could also be a 256-bit key"],
  [/^[0-9a-f]{96}$/i, "SHA-384 hash"],
  [/^[0-9a-f]{128}$/i, "SHA-512 hash; SHA3-512, BLAKE2b and Whirlpool look the same"],
  [/^\$2[abxy]\$\d\d\$[./A-Za-z0-9]{53}$/, "bcrypt password hash"],
  [/^\$argon2(?:id|i|d)\$/, "Argon2 password hash"],
  [/^\$scrypt\$|^\$s0\$/, "scrypt password hash"],
  [/^\$1\$/, "MD5-crypt password hash (old and weak)"],
  [/^\$5\$/, "SHA-256-crypt password hash"],
  [/^\$6\$/, "SHA-512-crypt password hash"],
  [/^\$y\$/, "yescrypt password hash"],
  [/^\$P\$|^\$H\$/, "phpass password hash (WordPress, phpBB)"],
  [/^pbkdf2_sha256\$/, "Django PBKDF2 password hash"],
  [/^\*[0-9A-F]{40}$/, "MySQL 4.1+ password hash (double SHA-1)"],
  [/^[0-9a-f]{32}:[0-9a-f]{32}$/i, "LM:NTLM hash pair, or a hash with a salt"],
  [/^eyJ[\w-]+\.[\w-]*\.[\w-]*$/, "JSON Web Token. Use inspect_token"],
  [/^v[1-4]\.(?:local|public)\./, "PASETO token"],
  [
    /^\.?eJ[\w-]+\.[\w-]+\.[\w-]+$|^eyJ[\w-]+\.[\w-]{6}\.[\w-]{27}$/,
    "Flask session cookie. Use inspect_token",
  ],
  [/^rO0AB/, "Java serialized object in base64. Reading it back can run code"],
  [/^aced0005/i, "Java serialized object in hex. Reading it back can run code"],
  [/^gASV|^gAN|^\x80[\x02-\x05]/, "Python pickle. Reading it back can run code"],
  [/^(?:O|a|s|i|b):\d+[:;]/, "PHP serialized value. Objects in it can run code"],
  [/^AAEAAAD\/{5}/, ".NET BinaryFormatter object. Reading it back can run code"],
  [/^\/wE[PM]/, "ASP.NET ViewState"],
  [/^(?:AKIA|ASIA)[0-9A-Z]{16}$/, "AWS access key id"],
  [/^gh[pousr]_\w{36,}$|^github_pat_/, "GitHub token"],
  [/^xox[abprs]-/, "Slack token"],
  [/^sk-(?:ant-|proj-)?[\w-]{20,}$/, "API key of a model provider"],
  [/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$|^bc1[02-9ac-hj-np-z]{11,71}$/, "Bitcoin address"],
  [/^0x[0-9a-f]{40}$/i, "Ethereum address"],
  [/^-----BEGIN ([A-Z ]+)-----/, "PEM block. Use inspect_certificate"],
];

/** Finds timestamps inside ids. They show when something was created and help to guess the next id. */
function timesIn(text) {
  const out = [];
  const time = (ms, what) => ms > 9e11 && ms < 4e12 && out.push(`${what}: ${new Date(ms).toISOString()}`);
  if (/^\d{10}$/.test(text)) time(+text * 1000, "Unix time in seconds");
  if (/^\d{13}$/.test(text)) time(+text, "Unix time in milliseconds");
  if (/^\d{17,19}$/.test(text))
    (time(Number(BigInt(text) >> 22n) + 1288834974657, "Twitter snowflake id, created"),
      time(Number(BigInt(text) >> 22n) + 1420070400000, "Discord snowflake id, created"));
  if (/^[0-9a-f]{24}$/i.test(text))
    (time(parseInt(text.slice(0, 8), 16) * 1000, "MongoDB ObjectId, created"),
      out.push("An ObjectId is a time, a machine and a counter, so the next ones can be guessed"));
  const uuid = text.match(/^([0-9a-f]{8})-([0-9a-f]{4})-([1-8])([0-9a-f]{3})-[0-9a-f]{4}-([0-9a-f]{12})$/i);
  if (uuid) out.push(`UUID version ${uuid[3]}${uuid[3] === "4" ? " (random)" : ""}`);
  if (uuid?.[3] === "1")
    (time(Number((BigInt(`0x${uuid[4]}${uuid[2]}${uuid[1]}`) - 0x01b21dd213814000n) / 10000n), "Created"),
      out.push(`Made by network card ${uuid[5].match(/../g).join(":")}. Version 1 ids can be guessed`));
  if (uuid?.[3] === "7") time(parseInt(uuid[1] + uuid[2], 16), "Created");
  if (/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(text))
    time(
      [...text.slice(0, 10)].reduce((sum, c) => sum * 32 + "0123456789ABCDEFGHJKMNPQRSTVWXYZ".indexOf(c), 0),
      "ULID, created",
    );
  return out;
}

// --------------------------------------------------------------- tokens

// Example keys from tutorials and frameworks. Trying them works offline, without guessing
// against a server.
const COMMON_KEYS = [
  "",
  "secret",
  "secretkey",
  "secret_key",
  "secret-key",
  "your-256-bit-secret",
  "your-secret-key",
  "your_jwt_secret",
  "jwt_secret",
  "jwtsecret",
  "jwt-secret",
  "jwt",
  "password",
  "changeme",
  "change-me",
  "supersecret",
  "super-secret",
  "super_secret_key",
  "mysecret",
  "mysecretkey",
  "key",
  "private",
  "token",
  "test",
  "dev",
  "development",
  "admin",
  "default",
  "123456",
  "12345678",
  "1234567890",
  "qwerty",
  "letmein",
  "s3cr3t",
  "topsecret",
  "keyboard cat",
  "shhhhh",
  "hello",
  "example",
  "a-string-secret-at-least-256-bits-long",
  "qwertyuiopasdfghjklzxcvbnm123456",
  "CHANGEME",
  "SECRET",
  "SECRET_KEY",
  "app_secret",
  "node",
  "django-insecure",
  "laravel",
  "flask",
  "thisisasecret",
  "this-is-a-secret",
  "some-secret",
  "secret123",
  "password123",
];
const HMAC = { HS256: "sha256", HS384: "sha384", HS512: "sha512" };
const json = (part) => {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
};
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);

function inspectJwt(token, extra) {
  const [head, body, signature] = token.split(".");
  const [header, claims] = [json(head), json(body)];
  if (!header) throw new No("The first part of that token is not JSON.");
  const notes = [];
  const alg = String(header.alg ?? "none");
  if (/^none$/i.test(alg) || !signature)
    notes.push("HIGH: it has no signature. If a server accepts it, anyone can write their own.");
  const digest = HMAC[alg];
  if (digest && signature) {
    const given = Buffer.from(signature, "base64url");
    const known = [...extra, ...COMMON_KEYS].find((key) =>
      same(createHmac(digest, key).update(`${head}.${body}`).digest(), given),
    );
    notes.push(
      known === undefined
        ? `Signed with ${alg}. None of ${COMMON_KEYS.length + extra.length} common keys fits.`
        : `CRITICAL: it is signed with the well-known key "${known}", so anyone can make valid tokens.`,
    );
  }
  if (/^(?:RS|PS|ES)/.test(alg))
    notes.push(
      `Signed with a private key (${alg}). Worth a test: does the server also accept HS256 with the public key as the secret, or "none"?`,
    );
  for (const field of ["jku", "x5u", "jwk", "x5c"])
    if (header[field])
      notes.push(
        `The header brings its own key (${field}). A server that trusts it accepts anyone's tokens.`,
      );
  if (header.kid && /[/\\.;'"]|\s/.test(String(header.kid)))
    notes.push(`"kid" looks like a path or a query: ${header.kid}. It may reach a file or a database.`);
  const now = Date.now() / 1000;
  if (claims && !claims.exp) notes.push("It never expires (no exp).");
  if (claims?.exp)
    notes.push(
      claims.exp < now
        ? `Expired ${new Date(claims.exp * 1000).toISOString()}. If a server still accepts it, that is a finding.`
        : `Valid until ${new Date(claims.exp * 1000).toISOString()}${claims.iat ? `, ${Math.round((claims.exp - claims.iat) / 3600)} hours in all` : ""}.`,
    );
  const personal = Object.keys(claims ?? {}).filter((key) =>
    /mail|phone|name|address|birth|pass|secret|ssn/i.test(key),
  );
  if (personal.length)
    notes.push(`Anyone who sees the token can read ${personal.join(", ")}. It is encoded, not encrypted.`);
  return `JSON Web Token\n\nHeader: ${JSON.stringify(header, null, 2)}\n\nClaims: ${claims ? JSON.stringify(claims, null, 2) : "(not JSON, perhaps encrypted)"}\n\n${notes.map((note) => `- ${note}`).join("\n")}`;
}

function inspectFlask(token) {
  const packed = token.startsWith(".");
  const [body, time] = token.replace(/^\./, "").split(".");
  const bytes = Buffer.from(body, "base64url");
  const text = (packed ? zlib.inflateSync(bytes, { maxOutputLength: MOST }) : bytes).toString("utf8");
  const at = Buffer.from(time, "base64url");
  return `Flask session cookie\n\nContent: ${text}\nSigned at: ${at.length ? new Date(at.readUIntBE(0, at.length) * 1000).toISOString() : "unknown"}\n\n- It is signed, not encrypted: anyone who has it can read it.`;
}

// --------------------------------------------------------- certificates

function describeKey(key) {
  const { modulusLength, namedCurve, publicExponent } = key.asymmetricKeyDetails ?? {};
  const weak = (modulusLength && modulusLength < 2048) || (publicExponent && publicExponent < 65537n);
  return `${key.asymmetricKeyType.toUpperCase()}${modulusLength ? ` ${modulusLength} bits` : ""}${namedCurve ? ` ${namedCurve}` : ""}${publicExponent ? `, exponent ${publicExponent}` : ""}${weak ? " (WEAK)" : ""}`;
}

/**
 * Returns the first blocks of a PEM text. Done in steps, because a single regex for the
 * whole block is slow on a file crafted for that.
 */
function pemBlocks(text, most) {
  const blocks = [];
  for (const { 0: head, 1: label, index } of text.matchAll(/-----BEGIN ([A-Z0-9 ]{1,40})-----/g)) {
    const foot = `-----END ${label}-----`;
    const end = text.slice(index, index + 40_000).indexOf(foot, head.length);
    if (end >= 0) blocks.push(text.slice(index, index + end + foot.length));
    if (blocks.length === most) break;
  }
  return blocks;
}

export function describeCertificate(certificate) {
  const left = Math.floor((new Date(certificate.validTo) - Date.now()) / 86_400_000);
  const signedWith = certificate.signatureAlgorithm;
  const notes = [
    left < 0 ? `EXPIRED ${-left} days ago` : left < 21 ? `Expires in ${left} days` : undefined,
    new Date(certificate.validFrom) > new Date() ? "Not valid yet" : undefined,
    certificate.subject === certificate.issuer ? "Self-signed" : undefined,
    /md5|sha1(?!\d)/i.test(signedWith ?? "") ? `Weak signature (${signedWith})` : undefined,
    certificate.ca ? "It may sign other certificates" : undefined,
  ].filter(Boolean);
  return [
    `Subject: ${certificate.subject?.replaceAll("\n", ", ") ?? "(empty)"}`,
    `Issuer: ${certificate.issuer?.replaceAll("\n", ", ")}`,
    `Names: ${certificate.subjectAltName ?? "none"}`,
    `Valid: ${certificate.validFrom} to ${certificate.validTo} (${left} days left)`,
    `Key: ${describeKey(certificate.publicKey)}`,
    ...(signedWith ? [`Signature: ${signedWith}`] : []),
    `Serial: ${certificate.serialNumber}`,
    `SHA-256: ${certificate.fingerprint256}`,
    ...(notes.length ? [`Notes: ${notes.join("; ")}`] : []),
  ].join("\n");
}

// -------------------------------------------------------------- ciphers

const LETTERS = {
  a: 8.2,
  b: 1.5,
  c: 2.8,
  d: 4.3,
  e: 12.7,
  f: 2.2,
  g: 2,
  h: 6.1,
  i: 7,
  j: 0.15,
  k: 0.8,
  l: 4,
  m: 2.4,
  n: 6.7,
  o: 7.5,
  p: 1.9,
  q: 0.1,
  r: 6,
  s: 6.3,
  t: 9.1,
  u: 2.8,
  v: 1,
  w: 2.4,
  x: 0.15,
  y: 2,
  z: 0.07,
};

/**
 * Score of each byte: letters by frequency, a high score for spaces, and a penalty for bytes
 * that do not occur in normal text.
 */
const POINTS = Float64Array.from({ length: 256 }, (_, byte) => {
  const letter = String.fromCharCode(byte | 32);
  if (byte < 128 && letter >= "a" && letter <= "z") return LETTERS[letter] - (byte < 97 ? 1 : 0);
  if (byte === 32) return 11;
  if ([10, 13, 39, 44, 46].includes(byte) || (byte >= 48 && byte <= 57)) return 1;
  return byte < 32 || byte > 126 ? -40 : -3;
});
/** How much a text looks like natural language: higher is better, about 6.5 for English. */
const likeText = (bytes) => bytes.reduce((sum, byte) => sum + POINTS[byte], 0) / bytes.length;

/**
 * Counts each byte value for every position modulo `size`. Trying keys on these counts takes
 * the same time no matter how long the text is.
 */
function countsOf(bytes, size, kinds) {
  const counts = Array.from({ length: size }, () => new Uint32Array(kinds));
  bytes.forEach((byte, i) => counts[i % size][byte]++);
  return counts;
}
/** Returns the key below `keys` that gives the bytes in `counts` the highest score. */
function bestKey(keys, counts, pointsOf) {
  const there = Uint8Array.from(counts.keys()).filter((kind) => counts[kind]);
  let best = [-Infinity, 0];
  for (let key = 0; key < keys; key++) {
    let points = 0;
    for (const kind of there) points += counts[kind] * pointsOf(kind, key);
    if (points > best[0]) best = [points, key];
  }
  return best[1];
}

function xorWith(bytes, size) {
  const key = Buffer.from(
    countsOf(bytes, size, 256).map((counts) => bestKey(256, counts, (byte, tried) => POINTS[byte ^ tried])),
  );
  const out = xor(bytes, key);
  return {
    how: `XOR with ${printable(key) ? JSON.stringify(key.toString()) : `0x${key.toString("hex")}`}`,
    points: likeText(out) - size * 0.05,
    out,
  };
}

const COMMON = Object.values(LETTERS);
/**
 * Solves a Vigenère cipher with a key of `size` letters. `only`: the letters of the text as
 * numbers from 0 to 25.
 */
function vigenereWith(text, only, size) {
  const shifts = countsOf(only, size, 26).map((counts) =>
    bestKey(26, counts, (letter, by) => COMMON[(letter - by + 26) % 26]),
  );
  let i = 0;
  const out = Buffer.from(text.replace(/[a-z]/gi, (letter) => rotate(letter, 26 - shifts[i++ % size])));
  return {
    how: `Vigenère with the key "${shifts.map((by) => String.fromCharCode(97 + by)).join("")}"`,
    points: likeText(out) - size * 0.05,
    out,
  };
}

/** Returns the three most readable results. Yields in between so that the app stays responsive. */
async function breakCipher(bytes) {
  const breathe = breather();
  const text = printable(bytes);
  const tries = [];
  for (let size = 1; size <= Math.min(32, Math.floor(bytes.length / 4)); size++) {
    tries.push(xorWith(bytes, size));
    await breathe();
  }
  if (text) {
    for (let by = 1; by < 26; by++) {
      const out = Buffer.from(rotate(text, 26 - by));
      tries.push({ how: `Caesar, shifted by ${by}`, points: likeText(out) + 0.4, out });
      await breathe();
    }
    const mirrored = text.replace(/[a-z]/gi, (c) =>
      String.fromCharCode((c <= "Z" ? 155 : 219) - c.charCodeAt(0)),
    );
    const turned = STEPS.rot47(text);
    const backwards = STEPS.reverse(text);
    for (const [how, out] of [
      ["Atbash (alphabet mirrored)", mirrored],
      ["ROT47", turned],
      ["Written backwards", backwards],
    ])
      tries.push({ how, points: likeText(Buffer.from(out)) + 0.2, out: Buffer.from(out) });
    const only = Uint8Array.from(
      text.toLowerCase().replace(/[^a-z]/g, ""),
      (letter) => letter.charCodeAt(0) - 97,
    );
    for (let size = 2; only.length >= 40 && size <= Math.min(17, Math.floor(only.length / 12) + 1); size++) {
      tries.push(vigenereWith(text, only, size));
      await breathe();
    }
  }
  return tries.sort((a, b) => b.points - a.points).slice(0, 3);
}

// ----------------------------------------------------------------- math

const mod = (a, n) => ((a % n) + n) % n;
function power(base, exponent, n) {
  let out = 1n;
  for (base = mod(base, n); exponent > 0n; exponent >>= 1n, base = (base * base) % n)
    if (exponent & 1n) out = (out * base) % n;
  return out;
}
const gcd = (a, b) => (b ? gcd(b, a % b) : a < 0n ? -a : a);
function inverse(a, n) {
  let [r, next, x, y] = [mod(a, n), n, 1n, 0n];
  while (next) [r, next, x, y] = [next, r % next, y, x - (r / next) * y];
  return r === 1n ? mod(x, n) : undefined;
}
function root(value, k) {
  let [low, high] = [0n, 1n << (BigInt(value.toString(2).length) / k + 1n)];
  while (low < high) {
    const middle = (low + high + 1n) >> 1n;
    if (middle ** k <= value) low = middle;
    else high = middle - 1n;
  }
  return low;
}

/**
 * Finds the two primes of a weak modulus. Gives up after about three seconds and yields in
 * between so that the app stays responsive.
 */
async function factor(n) {
  const breathe = breather();
  const until = Date.now() + 3000;
  for (let p = 2n; p < 200_000n; p += p === 2n ? 1n : 2n) {
    if (n % p === 0n) return [p, n / p, "a very small prime"];
    if (p % 512n === 1n) await breathe();
  }
  let a = root(n, 2n);
  if (a * a < n) a++;
  for (let i = 0; i < 100_000 && Date.now() < until - 1500; i++, a++) {
    if (i % 16 === 0) await breathe();
    const b = root(a * a - n, 2n);
    if (b * b === a * a - n) return [a - b, a + b, "primes that are close together (Fermat)"];
  }
  let [x, y, c, d] = [2n, 2n, 1n, 1n];
  while (Date.now() < until) {
    await breathe();
    for (let i = 0; i < 20 && d === 1n; i++) {
      x = (x * x + c) % n;
      y = (y * y + c) % n;
      y = (y * y + c) % n;
      d = gcd(x > y ? x - y : y - x, n);
    }
    if (d !== 1n && d !== n) return [d, n / d, "a medium-sized prime (Pollard rho)"];
    if (d === n) [x, y, c, d] = [2n, 2n, c + 1n, 1n];
  }
  return undefined;
}

/** Wiener's attack: a private exponent that is far too small shows up in the continued fraction of e/n. */
function wiener(e, n) {
  let [a, b] = [e, n];
  let [h0, h1, k0, k1] = [0n, 1n, 1n, 0n];
  while (b) {
    const q = a / b;
    [a, b] = [b, a % b];
    [h0, h1] = [h1, q * h1 + h0];
    [k0, k1] = [k1, q * k1 + k0];
    if (h1 && (e * k1 - 1n) % h1 === 0n && power(power(2n, e, n), k1, n) === 2n) return k1;
  }
}

const big = (value, name) => {
  if (String(value).length > 20_000) throw new No(`"${name}" is too long for a number of an RSA key.`);
  try {
    return BigInt(
      String(value)
        .replace(/[\s_]/g, "")
        .replace(/^(?!0x)(?=[0-9a-f]*[a-f])/i, "0x"),
    );
  } catch {
    throw new No(`"${name}" is not a whole number. Write it in decimal, or in hex with 0x in front.`);
  }
};

async function solveRsa({ n, e, c, d, p, q, n2 }) {
  const lines = [];
  if (n2 !== undefined && n !== undefined) {
    const shared = gcd(n, n2);
    if (shared > 1n) (lines.push("Both moduli share a prime, so both keys are broken."), (p = shared));
  }
  if (n === undefined && p && q) n = p * q;
  if (n === undefined) throw new No('Give at least "n", or "p" and "q".');
  e ??= 65537n;
  lines.push(`n has ${n.toString(2).length} bits.`);
  const decode = (m) =>
    `${m}\nAs text: ${show(Buffer.from(m.toString(16).padStart(m.toString(16).length + (m.toString(16).length % 2), "0"), "hex"))}`;
  if (c !== undefined && d === undefined && e < 100n) {
    const m = root(c, e);
    if (m ** e === c)
      return [
        ...lines,
        `The message was so short that c is a plain power: no key needed.\nMessage: ${decode(m)}`,
      ].join("\n");
  }
  if (p && !q) q = n / p;
  if (!d && !(p && q)) {
    const small = wiener(e, n);
    if (small) (lines.push("The private exponent is far too small (Wiener)."), (d = small));
  }
  if (!d && !(p && q)) {
    const found = await factor(n);
    if (!found)
      return [...lines, "No quick weakness found: no small or close primes, no small private exponent."].join(
        "\n",
      );
    [p, q] = found;
    lines.push(`n falls apart because of ${found[2]}.`);
  }
  if (p && q)
    (lines.push(`p = ${p}\nq = ${q}`), (d ??= inverse(e, p === q ? p * (p - 1n) : (p - 1n) * (q - 1n))));
  if (d) lines.push(`d = ${d}`);
  if (c !== undefined && d) lines.push(`Message: ${decode(power(c, d, n))}`);
  return lines.join("\n");
}

// ---------------------------------------------------------------- tools

export default {
  id: "decode",
  name: "Encoding and crypto",
  icon: "swap",
  about:
    "Decodes, hashes and recognizes data, looks into tokens and certificates, and breaks weak ciphers. Works offline.",
  when: () => "needed",
  tools: [
    {
      id: "transform_text",
      name: "Encode and decode",
      about:
        'Turns text from one form into another, several steps in a row: base64, hex, URL, gzip, XOR and more. With "auto" it unwraps layers by itself.',
      description: `Encode or decode text in one or more steps. Use ["auto"] to unwrap unknown layers. Steps: ${Object.keys(STEPS).join(", ")}. Some take an argument: "rot:5", "xor:key", "xor:0x5a".`,
      input: {
        text: { type: "string", description: "The input" },
        steps: {
          type: "array",
          items: { type: "string" },
          description: 'In order, for example ["from-base64", "gunzip"]',
        },
      },
      required: ["text", "steps"],
      reach: "none",
      sample: { text: "SGVsbG8lMjB3b3JsZA==", steps: ["auto"] },
      expect: /Hello world/,
      run({ text, steps }) {
        let bytes = Buffer.from(String(text));
        const lines = [];
        for (const step of [steps].flat()) {
          if (step === "auto") {
            const { steps: found, bytes: out } = unwrap(bytes);
            lines.push(
              found.length
                ? `Unwrapped: ${found.join(", then ")}`
                : "Nothing to unwrap: it does not look encoded.",
            );
            bytes = out;
          } else bytes = apply(bytes, step);
        }
        return [...lines, show(bytes)].join("\n");
      },
    },
    {
      id: "identify_text",
      name: "What is this?",
      about:
        "Recognizes hashes, tokens, ids and encodings by their shape, and reads the time that hides in many ids.",
      description:
        "Say what an unknown string is: hash type, token, serialized object, key, id with a time in it, or encoding.",
      input: { text: { type: "string" } },
      required: ["text"],
      reach: "none",
      sample: { text: "5f4dcc3b5aa765d61d8327deb882cf99" },
      expect: /MD5/,
      run({ text }) {
        const value = String(text).trim();
        const { steps, bytes } = unwrap(Buffer.from(value));
        const found = [
          ...KINDS.filter(([pattern]) => pattern.test(value)).map(([, name]) => name),
          ...timesIn(value),
          ...(steps.length
            ? [`Encoded with ${steps.join(", then ")}. Inside: ${show(bytes).slice(0, 500)}`]
            : []),
        ];
        return found.length
          ? found.map((line) => `- ${line}`).join("\n")
          : `Nothing known fits. ${value.length} characters, ${new Set(value).size} different ones.`;
      },
    },
    {
      id: "hash_data",
      name: "Hash or sign",
      about: "Calculates a checksum of a text or a file, or an HMAC signature with a key.",
      description: "Hash a text or a file of the project, or make an HMAC with a key.",
      input: {
        text: { type: "string" },
        file: { type: "string", description: "A path in the project, instead of text" },
        algorithm: {
          type: "string",
          description: "sha256 (default), md5, sha1, sha512, sha3-256, blake2b512, …",
        },
        key: { type: "string", description: "For an HMAC" },
      },
      reach: "folder",
      sample: { text: "hello", algorithm: "sha256" },
      expect: /2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824/,
      async run({ text, file, algorithm = "sha256", key }, { folder, signal }) {
        if (!getHashes().includes(algorithm))
          throw new No(
            `"${algorithm}" is not known here. Try md5, sha1, sha256, sha512, sha3-256 or blake2b512.`,
          );
        if (text == null && !file) throw new No("Give a text or a file.");
        const job = key == null ? createHash(algorithm) : createHmac(algorithm, key);
        let length = 0;
        if (file) {
          const breathe = breather();
          for (let isMore = true; isMore;) {
            const { bytes, size } = folder.read(file, { start: length, max: PIECE });
            job.update(bytes);
            length += bytes.length;
            isMore = bytes.length > 0 && length < size;
            signal?.throwIfAborted();
            await breathe();
          }
        } else {
          job.update(String(text));
          length = Buffer.byteLength(String(text));
        }
        const digest = job.digest();
        return `${key == null ? "" : "HMAC-"}${algorithm} of ${length} bytes\nhex: ${digest.toString("hex")}\nbase64: ${digest.toString("base64")}`;
      },
    },
    {
      id: "inspect_token",
      name: "Look into a token",
      about:
        "Reads a JSON Web Token or a Flask cookie, points out weaknesses, and tests it against keys that tutorials ship with.",
      description:
        "Decode a JWT or Flask session cookie, list its weaknesses, and try well-known signing keys on it. Offline: it never contacts a server.",
      input: {
        token: { type: "string" },
        keys: {
          type: "array",
          items: { type: "string" },
          description: "More signing keys to try, for example ones you found in the code",
        },
      },
      required: ["token"],
      reach: "none",
      sample: {
        token:
          "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
      },
      expect: /your-256-bit-secret/,
      run({ token, keys }) {
        const value = String(token)
          .trim()
          .replace(/^Bearer\s+/i, "");
        if (/^eyJ[\w-]+\.[\w-]*\.[\w-]*$/.test(value) && json(value.split(".")[0])?.alg !== undefined)
          return inspectJwt(value, (Array.isArray(keys) ? keys : []).map(String));
        if (/^\.?[\w-]+\.[\w-]{4,8}\.[\w-]{20,}$/.test(value)) return inspectFlask(value);
        throw new No("That is neither a JSON Web Token nor a Flask cookie. Try identify_text.");
      },
    },
    {
      id: "inspect_certificate",
      name: "Look into a certificate or key",
      about: "Shows who a certificate is for, how long it is valid and whether its key is strong enough.",
      description:
        "Describe an X.509 certificate or a public or private key in PEM form: names, dates, key size, weaknesses. A private key's value is never shown.",
      input: {
        pem: { type: "string" },
        file: { type: "string", description: "A path in the project, instead of pem" },
      },
      reach: "folder",
      sample: {
        pem: "-----BEGIN PUBLIC KEY-----\nMFwwDQYJKoZIhvcNAQEBBQADSwAwSAJBAMmHYXOquChNJ75ZyFTq3U9VL6dDeFGb\n3IYANweufgxsB80f3C/dyzm2eSatxuiJkTsnvTBzs6lS8OeZuMF7dbkCAwEAAQ==\n-----END PUBLIC KEY-----",
      },
      expect: /RSA 512 bits.*WEAK/,
      run({ pem, file }, { folder }) {
        const text = file ? folder.text(file) : String(pem ?? "");
        const blocks = pemBlocks(text, 10);
        if (!blocks.length) throw new No("There is no PEM block in it (-----BEGIN …-----).");
        return blocks
          .map((block) => {
            try {
              if (block.includes("BEGIN CERTIFICATE-----"))
                return describeCertificate(new X509Certificate(block));
              if (/ENCRYPTED/.test(block)) return "Private key, protected with a password.";
              return `${/PRIVATE/.test(block) ? "Private key, not protected with a password" : "Public key"}: ${describeKey(createPublicKey(block))}`;
            } catch (error) {
              return `This block cannot be read: ${error.message}`;
            }
          })
          .join("\n\n");
      },
    },
    {
      id: "break_cipher",
      name: "Break a simple cipher",
      about:
        'Tries Caesar, Vigenère, XOR and other old ciphers and shows the results that read like language. For puzzles and home-made "encryption".',
      description:
        "Guess the key of a classic cipher or a repeating XOR by letter frequency. Input as text, or as hex or base64 for bytes. Shows the three most readable results.",
      input: {
        text: { type: "string" },
        form: {
          type: "string",
          enum: ["text", "hex", "base64"],
          description: "How the input is written; text by default",
        },
      },
      required: ["text"],
      reach: "none",
      rare: true,
      sample: { text: "Gur frperg zrrgvat vf ng gur byq ubhfr orsber zvqavtug" },
      expect: /The secret meeting is at the old house before midnight/,
      async run({ text, form = "text" }) {
        const bytes =
          form === "text" ? Buffer.from(String(text)) : apply(Buffer.from(String(text)), `from-${form}`);
        if (bytes.length < 4) throw new No("That is too short to say anything.");
        return (await breakCipher(bytes.subarray(0, 20_000)))
          .map(
            ({ how, points, out }, n) =>
              `${n + 1}. ${how} (${points > 5.5 ? "reads like language" : points > 3 ? "perhaps" : "unlikely"})\n${show(out).slice(0, 2000)}`,
          )
          .join("\n\n");
      },
    },
    {
      id: "solve_rsa",
      name: "Check or break an RSA key",
      about:
        "Looks for the classic mistakes: small or close primes, a tiny exponent, two keys that share a prime. Decrypts if it finds one.",
      description:
        "Test RSA numbers for textbook weaknesses (small, close or shared primes, small e or d) and decrypt c if one is found. Numbers in decimal, or hex with 0x.",
      input: Object.fromEntries(
        Object.entries({
          n: "Modulus",
          e: "Public exponent, 65537 by default",
          c: "Encrypted message",
          d: "Private exponent, if known",
          p: "A prime, if known",
          q: "The other prime, if known",
          n2: "A second modulus, to look for a shared prime",
        }).map(([key, description]) => [key, { type: "string", description }]),
      ),
      reach: "none",
      rare: true,
      sample: { n: "3233", e: "17", c: "2790" },
      expect: /65/,
      run: (args) =>
        solveRsa(
          Object.fromEntries(
            Object.entries(args)
              .filter(([, value]) => value != null && value !== "")
              .map(([key, value]) => [key, big(value, key)]),
          ),
        ),
    },
  ],
};
