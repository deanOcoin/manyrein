// Encodings, hashes, tokens, certificates and simple ciphers. Everything here is computed
// locally; nothing is sent anywhere.
import { createHmac, timingSafeEqual } from "node:crypto";
import { No, breather } from "../reach.mjs";
import {
  STEPS,
  apply,
  conversions,
  inspectCertificate,
  inspectFlask,
  printable,
  rotate,
  show,
  xor,
} from "./portable-data.mjs";
export { describeCertificate } from "./portable-data.mjs";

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
    ...conversions,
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
    inspectCertificate,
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
