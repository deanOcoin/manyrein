// Low-level PDF parsing: values, streams, and decryption without a password. Objects are
// found by searching for them, because the cross-reference table at the end of a file is
// often damaged or wrong.
import { createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { No } from "../reach.mjs";
import { decodeBytes } from "./charset.mjs";
import { undoDifferences, unpack } from "./files-bytes.mjs";

const MOST = 128 << 20; // max. bytes of a file
const STREAM = 32 << 20; // max. bytes of one stream after decompression
const DEEPEST = 60;
const LARGEST = 4 << 20; // max. bytes of one object without its stream
// Many small objects can refer to one that is expensive to read, so there are also limits
// for all the work on a file.
const TOGETHER = 2 ** 30; // bytes that pass through the filters
const PARSED = 256 << 20; // bytes of objects parsed, counting repeats
const HELD = 4 << 20; // bytes of objects that are cached as values
const INSIDE = 192 << 20; // bytes of object streams
const MOST_OBJECTS = 2_000_000;
const MOST_PACKED = 50_000; // max. number of object streams

// ---------------------------------------------------------------- values

const SPACE = new Uint8Array(256);
const DELIMITER = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) SPACE[c] = 1;
for (const c of "()<>[]{}/%") DELIMITER[c.charCodeAt(0)] = 1;
const isPlain = (byte) => byte !== undefined && !SPACE[byte] && !DELIMITER[byte];
const isDigit = (byte) => byte >= 48 && byte < 58;
const hexValue = (byte) =>
  byte >= 48 && byte < 58
    ? byte - 48
    : byte >= 65 && byte < 71
      ? byte - 55
      : byte >= 97 && byte < 103
        ? byte - 87
        : -1;

/** An operator in a content stream, or an unknown keyword. */
export class Word {
  constructor(text) {
    this.text = text;
  }
}
// Keys come from the file, so dictionaries must not inherit from Object. They only have a
// conversion to an empty string.
const DICTIONARY = { __proto__: null, [Symbol.toPrimitive]: () => "" };
const newDictionary = () => Object.create(DICTIONARY);

export class Ref {
  constructor(number) {
    this.number = number;
  }
}
const END = new Word(">>");
const CLOSE = new Word("]");
const endsObject = (value) =>
  value === END || (value instanceof Word && (value.text === "endobj" || value.text === "stream"));
const EMPTY = Buffer.alloc(0);

/** Reads one value after another. Names are strings that start with "/", strings are buffers. */
export class Reader {
  constructor(bytes, at = 0, most = Infinity) {
    this.bytes = bytes;
    this.at = at;
    this.end = Math.min(bytes.length, at + most);
  }

  skip() {
    const { bytes, end } = this;
    while (this.at < end) {
      if (SPACE[bytes[this.at]]) this.at++;
      else if (bytes[this.at] === 37)
        while (this.at < end && bytes[this.at] !== 10 && bytes[this.at] !== 13) this.at++; // %
      else return;
    }
  }

  /** Reads the next value. Returns undefined at the end, and a closing bracket as a Word. */
  next(depth = 0) {
    this.skip();
    const { bytes } = this;
    if (this.at >= this.end) return undefined;
    const c = bytes[this.at];
    if (c === 47) return this.#name();
    if (c === 40) return this.#text();
    if (c === 60) return bytes[this.at + 1] === 60 ? this.#dictionary(depth) : this.#hex();
    if (c === 91) return this.#list(depth);
    if (DELIMITER[c]) {
      this.at += c === 62 && bytes[this.at + 1] === 62 ? 2 : 1;
      return c === 62 ? END : c === 93 ? CLOSE : new Word(String.fromCharCode(c));
    }
    const start = this.at;
    let whole = 0;
    while (this.at < start + 15 && isDigit(bytes[this.at])) whole = whole * 10 + bytes[this.at++] - 48;
    if (this.at > start && !isPlain(bytes[this.at])) return this.#reference(whole);
    while (isPlain(bytes[this.at])) this.at++;
    const word = bytes.toString("latin1", start, Math.min(this.at, start + 200));
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) return this.#reference(Number(word));
    const number = /^[+-]*\d*\.?\d*/.exec(word)[0];
    if (/\d/.test(number) && number.length > word.length / 2)
      return Number(number.replace(/^[+-]*(?=[+-])/, "")) || 0; // "--5" or "12.3.4"
    return word === "true" ? true : word === "false" ? false : word === "null" ? null : new Word(word);
  }

  /** "12 0 R" is a single value. */
  #reference(number) {
    const { bytes } = this;
    if (!Number.isInteger(number) || number < 0) return number;
    let at = this.at;
    while (SPACE[bytes[at]]) at++;
    const start = at;
    while (isDigit(bytes[at]) && at < start + 6) at++;
    if (at === start) return number;
    while (SPACE[bytes[at]]) at++;
    if (bytes[at] !== 82 || isPlain(bytes[at + 1])) return number;
    this.at = at + 1;
    return new Ref(number);
  }

  #name() {
    const { bytes } = this;
    const start = this.at++;
    while (isPlain(bytes[this.at])) this.at++;
    const name = bytes.toString("latin1", start, Math.min(this.at, start + 300));
    return name.includes("#")
      ? name.replace(/#([0-9a-f]{2})/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))
      : name;
  }

  #text() {
    const { bytes } = this;
    const out = [];
    let open = 1;
    this.at++;
    while (this.at < this.end && out.length < 1 << 20) {
      const c = bytes[this.at++];
      if (c === 92) {
        const next = bytes[this.at++];
        const plain = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 }[next];
        if (plain) out.push(plain);
        else if (next >= 48 && next < 56) {
          let value = next - 48;
          for (let i = 0; i < 2 && bytes[this.at] >= 48 && bytes[this.at] < 56; i++)
            value = value * 8 + bytes[this.at++] - 48;
          out.push(value & 255);
        } else if (next === 13) {
          if (bytes[this.at] === 10) this.at++;
        } else if (next !== 10 && next !== undefined) out.push(next);
        continue;
      }
      if (c === 40) open++;
      if (c === 41 && !--open) break;
      out.push(c);
    }
    return out.length ? Buffer.from(out) : EMPTY;
  }

  #hex() {
    const { bytes, end } = this;
    const found = bytes.indexOf(62, this.at); // >
    const stop = found < 0 || found > end ? end : found;
    const out = Buffer.allocUnsafe(((stop - this.at) >> 1) + 1);
    let [size, half] = [0, -1];
    while (++this.at < stop) {
      const value = hexValue(bytes[this.at]);
      if (value < 0) continue;
      if (half < 0) half = value;
      else [out[size++], half] = [half * 16 + value, -1];
    }
    if (half >= 0) out[size++] = half * 16;
    this.at = stop + 1;
    return out.subarray(0, size);
  }

  #list(depth) {
    const out = [];
    this.at++;
    while (depth < DEEPEST && out.length < 1 << 20) {
      const value = this.next(depth + 1);
      if (value === undefined || value === CLOSE || endsObject(value)) break;
      if (!(value instanceof Word)) out.push(value);
    }
    return out;
  }

  #dictionary(depth) {
    const out = newDictionary();
    this.at += 2;
    for (let n = 0; depth < DEEPEST && n < 100_000; n++) {
      const key = this.next(depth + 1);
      if (key === undefined || endsObject(key)) break;
      if (typeof key !== "string") continue;
      const value = this.next(depth + 1);
      if (value === undefined || endsObject(value)) break;
      if (value instanceof Word) continue;
      out[key.slice(1)] = value;
    }
    return out;
  }
}

export const isDictionary = (value) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  !Buffer.isBuffer(value) &&
  !(value instanceof Ref) &&
  !(value instanceof Word);

/** Decodes a text string of the document (not of a page). `most`: max. characters needed. */
export function plainText(text, most = Infinity) {
  if (!Buffer.isBuffer(text)) return typeof text === "string" ? text.replace(/^\//, "") : "";
  const value = text.subarray(0, most * 4);
  if (value[0] === 0xfe && value[1] === 0xff) return new TextDecoder("utf-16be").decode(value.subarray(2));
  if (value[0] === 0xff && value[1] === 0xfe) return new TextDecoder("utf-16le").decode(value.subarray(2));
  if (value[0] === 0xef && value[1] === 0xbb && value[2] === 0xbf) return value.toString("utf8", 3);
  return decodeBytes(value, "windows-1252");
}

// --------------------------------------------------------------- filters

function fromAscii85(bytes) {
  const out = Buffer.alloc(Math.min(STREAM, bytes.length * 4) + 4);
  let [size, value, digits] = [0, 0, 0];
  const flush = (missing) => {
    for (let i = 0; i < 4 - missing; i++) out[size++] = Math.floor(value / 256 ** (3 - i)) & 255;
    [value, digits] = [0, 0];
  };
  for (const c of bytes) {
    if (c === 126 || size >= STREAM) break; // ~
    if (c === 122 && !digits)
      size += 4; // z stands for four zero bytes
    else if (c >= 33 && c <= 117) {
      value = value * 85 + c - 33;
      if (++digits === 5) flush(0);
    }
  }
  if (digits > 1) {
    const missing = 5 - digits;
    for (let i = 0; i < missing; i++) value = value * 85 + 84;
    flush(missing);
  }
  return out.subarray(0, size);
}

function fromLzw(bytes, early = 1) {
  const out = Buffer.alloc(Math.min(STREAM, bytes.length * 60 + 1024));
  const [starts, sizes] = [new Int32Array(4096), new Int32Array(4096)]; // start and size of each code's text in `out`
  let [size, next, width, held, bits, lastStart, lastSize] = [0, 258, 9, 0, 0, 0, 0];
  for (const byte of bytes) {
    held = ((held << 8) | byte) & 0xffffff;
    bits += 8;
    if (bits < width) continue;
    bits -= width;
    const code = (held >> bits) & ((1 << width) - 1);
    if (code === 257) break;
    if (code === 256) {
      [next, width, lastSize] = [258, 9, 0];
      continue;
    }
    // A new code is the previous text plus the next character, which is only written now.
    if (lastSize && next < 4096) [starts[next], sizes[next++]] = [lastStart, lastSize + 1];
    const start = size;
    if (code < 256) out[size++] = code;
    else if (code < next)
      for (let i = 0; i < sizes[code] && size < out.length; i++) out[size++] = out[starts[code] + i];
    else break;
    if (size >= out.length) break;
    [lastStart, lastSize] = [start, size - start];
    if (next + early >= 1 << width && width < 12) width++;
  }
  return out.subarray(0, size);
}

function fromRunLength(bytes) {
  const out = Buffer.alloc(Math.min(STREAM, bytes.length * 64) + 128);
  let size = 0;
  for (let at = 0; at < bytes.length && bytes[at] !== 128 && size < STREAM;) {
    const n = bytes[at++];
    if (n < 128) size += bytes.copy(out, size, at, at + n + 1);
    else out.fill(bytes[at] ?? 0, size, (size += 257 - n));
    at += n < 128 ? n + 1 : 1;
  }
  return out.subarray(0, size);
}

/** Tables are often stored as differences to the previous row. */
function undoPredictor(bytes, { Predictor = 1, Columns = 1, Colors = 1, BitsPerComponent = 8 } = {}) {
  const width = Math.ceil((Columns * Colors * BitsPerComponent) / 8);
  if (!(Predictor > 1 && width > 0 && width < 1 << 24)) return bytes;
  return undoDifferences(
    bytes,
    width,
    Math.max(1, Math.ceil((Colors * BitsPerComponent) / 8) || 1),
    Predictor >= 10 ? undefined : 1,
  );
}

const FILTERS = {
  __proto__: null,
  "/FlateDecode": async (bytes, options) => undoPredictor(await inflate(bytes), options),
  "/LZWDecode": (bytes, options) => undoPredictor(fromLzw(bytes, options?.EarlyChange ?? 1), options),
  "/ASCII85Decode": fromAscii85,
  "/ASCIIHexDecode": (bytes) => new Reader(Buffer.concat([Buffer.from("<"), bytes, Buffer.from(">")])).next(),
  "/RunLengthDecode": fromRunLength,
};
const SHORT = {
  __proto__: null,
  "/Fl": "/FlateDecode",
  "/LZW": "/LZWDecode",
  "/A85": "/ASCII85Decode",
  "/AHx": "/ASCIIHexDecode",
  "/RL": "/RunLengthDecode",
};

async function inflate(bytes) {
  const { bytes: out, broken } = await unpack("zlib", bytes, STREAM);
  return broken && !out.length ? (await unpack("raw", bytes.subarray(2), STREAM)).bytes : out; // ignore a wrong zlib header
}

// ------------------------------------------------------------ encryption

const PADDING = Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex");
const md5 = (...parts) => createHash("md5").update(Buffer.concat(parts)).digest();

function rc4(key, bytes) {
  const state = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + state[i] + key[i % key.length]) & 255;
    [state[i], state[j]] = [state[j], state[i]];
  }
  const out = Buffer.alloc(bytes.length);
  for (let n = 0, i = 0, j = 0; n < bytes.length; n++) {
    i = (i + 1) & 255;
    j = (j + state[i]) & 255;
    [state[i], state[j]] = [state[j], state[i]];
    out[n] = bytes[n] ^ state[(state[i] + state[j]) & 255];
  }
  return out;
}

function aes(key, bytes) {
  const [iv, body] = [bytes.subarray(0, 16), bytes.subarray(16, bytes.length - (bytes.length % 16))];
  if (iv.length < 16 || !body.length) return Buffer.alloc(0);
  const job = createDecipheriv(`aes-${key.length * 8}-cbc`, key, iv).setAutoPadding(false);
  const out = Buffer.concat([job.update(body), job.final()]);
  const padding = out.at(-1);
  return padding > 0 && padding <= 16 ? out.subarray(0, out.length - padding) : out;
}

/** The slow password hash of newer files, for an empty password. */
function slowHash(salt) {
  let key = createHash("sha256").update(salt).digest();
  for (let round = 1; round < 2000; round++) {
    const job = createCipheriv("aes-128-cbc", key.subarray(0, 16), key.subarray(16, 32)).setAutoPadding(
      false,
    );
    const out = job.update(Buffer.concat(Array(64).fill(key)));
    key = createHash(
      ["sha256", "sha384", "sha512"][out.subarray(0, 16).reduce((sum, byte) => sum + byte, 0) % 3],
    )
      .update(out)
      .digest();
    if (round >= 64 && out.at(-1) <= round - 32) break;
  }
  return key.subarray(0, 32);
}

/**
 * Many files are encrypted but open without a password. -> a function that decrypts one
 * string or stream, or undefined if a password is needed.
 */
function openLock(encrypt, id) {
  const { V = 0, R = 2, O, U, P = 0, Length = 40, CF, StmF, UE, EncryptMetadata } = encrypt;
  if (!Buffer.isBuffer(O) || !Buffer.isBuffer(U)) return undefined;
  const method = V >= 4 ? (CF?.[String(StmF).slice(1)]?.CFM ?? "/Identity") : "/V2";
  if (R >= 5) {
    const hash = (salt) => (R === 5 ? createHash("sha256").update(salt).digest() : slowHash(salt));
    if (!hash(U.subarray(32, 40)).equals(U.subarray(0, 32)) || !Buffer.isBuffer(UE) || UE.length < 32)
      return undefined;
    const job = createDecipheriv("aes-256-cbc", hash(U.subarray(40, 48)), Buffer.alloc(16)).setAutoPadding(
      false,
    );
    const key = job.update(UE.subarray(0, 32));
    return (bytes) => (method === "/Identity" ? bytes : aes(key, bytes));
  }
  const rights = Buffer.alloc(4);
  rights.writeInt32LE(P | 0);
  const size = V === 1 ? 5 : V >= 4 ? 16 : Math.min(16, Math.max(5, Length >> 3));
  let key = md5(
    PADDING,
    O.subarray(0, 32),
    rights,
    id,
    ...(R >= 4 && EncryptMetadata === false ? [Buffer.alloc(4, 255)] : []),
  );
  if (R >= 3) for (let i = 0; i < 50; i++) key = md5(key.subarray(0, size));
  key = key.subarray(0, size);
  let check = R === 2 ? PADDING : md5(PADDING, id);
  for (let i = 0; i < (R === 2 ? 1 : 20); i++)
    check = rc4(
      key.map((byte) => byte ^ i),
      check,
    );
  if (!check.subarray(0, 16).equals(U.subarray(0, 16))) return undefined;
  return (bytes, number, generation) => {
    if (method === "/Identity" || !bytes.length) return bytes;
    const own = md5(
      key,
      Buffer.from([number, number >> 8, number >> 16, generation, generation >> 8]),
      ...(method === "/AESV2" ? [Buffer.from("sAlT")] : []),
    ).subarray(0, Math.min(16, size + 5));
    return method === "/AESV2" ? aes(own, bytes) : rc4(own, bytes);
  };
}

// ------------------------------------------------------------------ file

export class PdfFile {
  trailer = newDictionary();
  isLocked = false; // encrypted with a password
  isCut = false; // a limit was reached, so something is missing
  #bytes;
  #places = new Map(); // object number -> its position
  #values = new Map();
  #work = { filtered: 0, parsed: 0, held: 0, inside: 0 }; // bytes so far, for the limits above
  #open; // the function that decrypts

  static async read(source, pause) {
    if (source.size > MOST) throw new No("This PDF is larger than 128 MB. Split it in the sandbox first.");
    const file = new PdfFile();
    file.#bytes = source.slice(0, source.size);
    await file.#find(pause);
    return file;
  }

  get numbers() {
    return [...this.#places.keys()];
  }

  /** Reads the object number before "obj". */
  #numberBefore(at) {
    const bytes = this.#bytes;
    const back = (from) => {
      let start = from;
      while (start > from - 12 && isDigit(bytes[start - 1])) start--;
      return start;
    };
    const blank = (from) => {
      let start = from;
      while (start > from - 8 && start > 0 && SPACE[bytes[start - 1]]) start--;
      return start;
    };
    const generationEnd = blank(at);
    const generationStart = back(generationEnd);
    const numberEnd = blank(generationStart);
    const numberStart = back(numberEnd);
    if (generationStart === generationEnd || numberEnd === generationStart || numberStart === numberEnd)
      return undefined;
    return [
      Number(bytes.toString("latin1", numberStart, numberEnd)),
      Number(bytes.toString("latin1", generationStart, generationEnd)),
    ];
  }

  /** Adds to the work done. -> false once the limit is exceeded */
  #may(kind, bytes, most) {
    if ((this.#work[kind] += bytes) <= most) return true;
    this.isCut = true;
    return false;
  }

  #learn(value) {
    for (const key of ["Root", "Info", "Encrypt", "ID"]) if (value[key]) this.trailer[key] = value[key]; // the last one in the file wins
  }

  async #find(pause) {
    const bytes = this.#bytes;
    const packed = [];
    for (let at = bytes.indexOf("obj"); at >= 0; at = bytes.indexOf("obj", at)) {
      const named = this.#numberBefore(at);
      at += 3;
      await pause();
      if (!named) continue;
      const [number, generation] = named;
      const place = { at, generation };
      const reader = new Reader(bytes, at, LARGEST);
      const value = reader.next();
      if (isDictionary(value)) {
        reader.skip();
        if (bytes.toString("latin1", reader.at, reader.at + 6) === "stream") {
          let start = reader.at + 6;
          if (bytes[start] === 13) start++;
          if (bytes[start] === 10) start++;
          const stop = this.#ends(start, value.Length) ?? bytes.indexOf("endstream", start);
          place.stream = [start, stop < 0 ? bytes.length : stop];
          reader.at = place.stream[1];
        }
        if (value.Type === "/ObjStm") packed.push([number, place]);
        if (value.Type === "/XRef" && value.Root) this.#learn(value);
      }
      this.#places.set(number, place);
      if (this.#places.size > MOST_OBJECTS)
        throw new No("This PDF consists of more than 2 million objects. That is too much to read here.");
      at = Math.max(at, reader.at);
    }
    for (let at = bytes.indexOf("trailer"); at >= 0; at = bytes.indexOf("trailer", at)) {
      const reader = new Reader(bytes, at + 7, LARGEST);
      const value = reader.next();
      if (isDictionary(value)) this.#learn(value);
      at = reader.at;
      await pause();
    }
    this.revisions = 0;
    for (
      let at = bytes.indexOf("%%EOF");
      at >= 0 && this.revisions < 10_000;
      at = bytes.indexOf("%%EOF", at + 5)
    )
      this.revisions++;
    const encrypt = this.get(this.trailer.Encrypt);
    if (isDictionary(encrypt)) {
      const [id] = [this.get(this.trailer.ID)].flat();
      const full = { ...encrypt, CF: this.get(encrypt.CF) };
      for (const [name, value] of Object.entries(full.CF ?? {})) full.CF[name] = this.get(value);
      this.#open = openLock(full, Buffer.isBuffer(id) ? id : Buffer.alloc(0));
      this.isLocked = !this.#open;
      this.isEncrypted = true;
      this.#values.clear();
    }
    if (packed.length > MOST_PACKED) this.isCut = true;
    if (!this.isLocked)
      for (const [number, place] of packed.slice(0, MOST_PACKED))
        await this.#unpackObjects(number, place, pause);
  }

  /** Returns the end of a stream if its length is correct, otherwise undefined. */
  #ends(start, length) {
    if (!Number.isInteger(length) || length < 0) return undefined;
    const after = this.#bytes.toString("latin1", start + length, start + length + 14).trimStart();
    return after.startsWith("endstream") || after.startsWith("endobj") ? start + length : undefined;
  }

  /** Newer files store many objects in one compressed stream. */
  async #unpackObjects(number, place, pause) {
    await pause();
    const { dictionary, bytes } = await this.data(new Ref(number));
    if (!dictionary || !this.#may("inside", bytes.length, INSIDE)) return;
    const reader = new Reader(bytes);
    const total = Math.min(this.get(dictionary.N) || 0, 100_000);
    for (let i = 0; i < total; i++) {
      const [own, offset] = [reader.next(), reader.next()];
      if (!Number.isInteger(own) || !Number.isInteger(offset)) return;
      const before = this.#places.get(own);
      if (!before || (before.after ?? before.at) < place.at)
        this.#places.set(own, {
          inside: bytes,
          at: (this.get(dictionary.First) || 0) + offset,
          after: place.at,
        });
    }
  }

  #decrypt(value, number, generation, depth = 0) {
    if (Buffer.isBuffer(value))
      return this.#may("parsed", 256, PARSED) ? this.#open(value, number, generation) : value;
    if (depth > DEEPEST) return value;
    if (Array.isArray(value)) return value.map((one) => this.#decrypt(one, number, generation, depth + 1));
    if (isDictionary(value))
      for (const key of Object.keys(value))
        value[key] = this.#decrypt(value[key], number, generation, depth + 1);
    return value;
  }

  #read(number) {
    const place = this.#places.get(number);
    if (!place || this.#work.parsed > PARSED) return undefined;
    const reader = new Reader(place.inside ?? this.#bytes, place.at, LARGEST);
    const value = reader.next();
    this.#work.held += reader.at - place.at;
    this.#may("parsed", reader.at - place.at, PARSED);
    return this.#open && !place.inside && value !== undefined
      ? this.#decrypt(value, number, place.generation)
      : value;
  }

  /** Resolves a value: references are followed. */
  get(value) {
    for (let steps = 0; value instanceof Ref && steps < 20; steps++) {
      const { number } = value;
      if (!this.#values.has(number)) {
        if ((this.#work.held += 100) > HELD) {
          this.#values.clear();
          this.#work.held = 0;
        }
        this.#values.set(number, this.#read(number));
      }
      value = this.#values.get(number);
    }
    return value instanceof Ref || value instanceof Word ? undefined : value;
  }

  /** Resolves a dictionary, or returns an empty one. */
  dictionary(value) {
    const found = this.get(value);
    return isDictionary(found) ? found : newDictionary();
  }

  list(value) {
    const found = this.get(value);
    return Array.isArray(found) ? found : found === undefined || found === null ? [] : [value];
  }

  isStream = (value) => value instanceof Ref && Boolean(this.#places.get(value.number)?.stream);

  /** -> { dictionary, bytes, left }: `left` names a filter that is not decoded, such as those for images. */
  async data(ref) {
    const place = ref instanceof Ref ? this.#places.get(ref.number) : undefined;
    const nothing = { bytes: EMPTY };
    if (!place?.stream) return nothing;
    const dictionary = this.dictionary(ref);
    const [start, stop] = place.stream;
    const length = this.get(dictionary.Length);
    let bytes = this.#bytes.subarray(start, this.#ends(start, length) ?? stop);
    if (!this.#may("filtered", bytes.length, TOGETHER)) return nothing;
    if (this.#open && dictionary.Type !== "/XRef") bytes = this.#open(bytes, ref.number, place.generation);
    const filters = this.list(dictionary.Filter ?? dictionary.F).map((filter) => this.get(filter));
    const options = this.list(dictionary.DecodeParms ?? dictionary.DP).map((option) =>
      this.dictionary(option),
    );
    for (const [i, filter] of filters.slice(0, 8).entries()) {
      const undo = FILTERS[SHORT[filter] ?? filter];
      if (!undo) return { dictionary, bytes, left: String(filter) };
      if (undo !== FILTERS["/FlateDecode"]) bytes = bytes.subarray(0, STREAM); // the other filters are synchronous and would block the event loop
      const plain = Object.fromEntries(
        Object.entries(options[i] ?? {})
          .slice(0, 20)
          .map(([key, value]) => [key, this.get(value)]),
      );
      bytes = (await undo(bytes, plain)) ?? EMPTY;
      if (!this.#may("filtered", bytes.length, TOGETHER)) return nothing;
    }
    return { dictionary, bytes };
  }
}
