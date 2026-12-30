// Local encodings, checksums and certificates. Every change to the data uses the
// steps the caller supplied, or a recognizable format such as gzip or base64.
import { isUtf8 } from "node:buffer";
import { X509Certificate, createHash, createHmac, createPublicKey, getHashes } from "node:crypto";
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

export function inspectFlask(token) {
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

export const conversions = [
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
];

export const inspectCertificate = {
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
};

export { STEPS, apply, printable, rotate, show, xor };
