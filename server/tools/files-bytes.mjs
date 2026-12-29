// Shared helpers for all readers of the "files" pack. Offsets and lengths in a file cannot
// be trusted, so nothing here reads outside of the file, and nothing is decompressed without
// a limit.
import { X509Certificate } from "node:crypto";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { visible } from "../../web/command.mjs";
import { breather } from "../reach.mjs";
import { decodeBytes } from "./charset.mjs";

export const PAGE = 1 << 20;
const PAGES_KEPT = 16;
const AT_ONCE = 128 << 20; // max. bytes in one slice

const EMPTY = Buffer.alloc(0);

/** Clamps start + length to the part that exists, or returns undefined. */
function within(size, start, length) {
  if (!(start >= 0 && start < size && length > 0)) return undefined;
  return [Math.trunc(start), Math.min(size, Math.trunc(start) + Math.min(Math.trunc(length), AT_ONCE))];
}

/**
 * Opens a file that is read page by page, so its size does not matter:
 * { name, size, slice(start, length) }
 */
export function openFile(folder, name) {
  const { size } = folder.read(name, { max: 0 });
  const pages = new Map();
  const page = (n) => {
    const bytes = pages.get(n) ?? folder.read(name, { start: n * PAGE, max: PAGE }).bytes;
    pages.delete(n);
    pages.set(n, bytes); // re-inserted last, so the least recently used page is dropped first
    if (pages.size > PAGES_KEPT) pages.delete(pages.keys().next().value);
    return bytes;
  };
  return {
    name,
    size,
    slice(start, length) {
      const range = within(size, start, length);
      if (!range) return EMPTY;
      const [from, to] = range;
      const n = Math.floor(from / PAGE);
      if (to <= (n + 1) * PAGE) return page(n).subarray(from - n * PAGE, to - n * PAGE);
      return folder.read(name, { start: from, max: to - from }).bytes;
    },
  };
}

/** Wraps bytes that are already in memory in the same interface as a file. */
export const inMemory = (bytes, name = "") => ({
  name,
  size: bytes.length,
  slice(start, length) {
    const range = within(bytes.length, start, length);
    return range ? bytes.subarray(...range) : EMPTY;
  },
});

/** Wraps a part of a file as if it were a file of its own. */
export function part(source, start, length = Infinity) {
  const from = Math.max(0, Math.min(source.size, Math.trunc(start) || 0));
  const size = Math.max(0, Math.min(length, source.size - from));
  return {
    name: source.name,
    size,
    slice: (at, want) => (at >= 0 && at < size ? source.slice(from + at, Math.min(want, size - at)) : EMPTY),
  };
}

/** Yields a file, or a part of it, in pieces: [offset, bytes] */
export function* piecesOf(source, { start = 0, end = source.size, size = PAGE, overlap = 0 } = {}) {
  for (let at = start; at < end; at += size) yield [at, source.slice(at, Math.min(size + overlap, end - at))];
}

/**
 * Reads numbers from a buffer. Anything outside the buffer reads as 0, so a bogus offset
 * ends a loop instead of crashing the process.
 */
export function numbersIn(bytes, little = true) {
  const has = (at, size) => Number.isInteger(at) && at >= 0 && at + size <= bytes.length;
  return {
    length: bytes.length,
    u8: (at) => bytes[at] ?? 0,
    u16: (at) => (!has(at, 2) ? 0 : little ? bytes.readUInt16LE(at) : bytes.readUInt16BE(at)),
    u32: (at) => (!has(at, 4) ? 0 : little ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at)),
    i32: (at) => (!has(at, 4) ? 0 : little ? bytes.readInt32LE(at) : bytes.readInt32BE(at)),
    u64: (at) => (!has(at, 8) ? 0 : Number(little ? bytes.readBigUInt64LE(at) : bytes.readBigUInt64BE(at))),
    double: (at) => (!has(at, 8) ? 0 : little ? bytes.readDoubleLE(at) : bytes.readDoubleBE(at)),
  };
}

/** Reads text up to the next zero byte. */
export function textAt(bytes, at, most = 512, encoding = "utf8") {
  if (!(at >= 0 && at < bytes.length)) return "";
  const field = bytes.subarray(at, at + most);
  const end = field.indexOf(0);
  return field.toString(encoding, 0, end < 0 ? field.length : end);
}

/** Reads UTF-16 text up to the next zero character. */
export function wideTextAt(bytes, at, most = 512, little = true) {
  let text = "";
  const { u16 } = numbersIn(bytes, little);
  for (let i = at; text.length < most && i + 2 <= bytes.length && u16(i); i += 2)
    text += String.fromCharCode(u16(i));
  return text;
}

/** `await pause()` in a loop yields to the event loop, and throws once the job was cancelled. */
export function pauser(signal) {
  const breathe = breather();
  return () => (signal?.throwIfAborted(), breathe());
}

// ------------------------------------------------------------- unpacking

const LENIENT = { finishFlush: zlib.constants.Z_SYNC_FLUSH, chunkSize: 1 << 16 }; // a truncated stream still returns what it contains
const UNPACKERS = {
  raw: () => zlib.createInflateRaw(LENIENT),
  zlib: () => zlib.createInflate(LENIENT),
  ...(zlib.createZstdDecompress && { zstd: () => zlib.createZstdDecompress() }),
};

/**
 * Decompresses as a stream. Afterwards `state.used` is the number of compressed bytes read
 * and `state.broken` the error message, if there was one.
 */
export async function* unpacking(kind, pieces, state = {}) {
  const input = Readable.from(pieces);
  const stream = input.pipe(UNPACKERS[kind]());
  input.on("error", (error) => stream.destroy(error)); // pipe() does not forward errors, for example when the file is gone
  try {
    for await (const piece of stream) yield piece;
  } catch (error) {
    state.broken = error.message;
  } finally {
    state.used = stream.bytesWritten;
    input.destroy();
    stream.destroy();
  }
}

/** -> { bytes, used, cut, broken }: at most `most` bytes, even from a damaged stream. */
export async function unpack(kind, pieces, most) {
  const state = {};
  const parts = [];
  let size = 0;
  for await (const piece of unpacking(kind, Buffer.isBuffer(pieces) ? [pieces] : pieces, state)) {
    parts.push(piece);
    size += piece.length;
    if (size > most) break;
  }
  return { ...state, bytes: Buffer.concat(parts).subarray(0, most), cut: size > most };
}

/**
 * Reverses the row filters of PNG and PDF, which store differences to the bytes on the left
 * and above. Each row starts with a byte for its filter type, unless `always` sets one for
 * all rows.
 */
export function undoDifferences(bytes, width, step, always) {
  const row = always === undefined ? width + 1 : width;
  const rows = Math.ceil(bytes.length / row);
  const out = Buffer.alloc(rows * width);
  for (let y = 0; y < rows; y++) {
    const how = always ?? bytes[y * row];
    const from = y * row + row - width;
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      const left = x >= step ? out[at - step] : 0;
      const up = y ? out[at - width] : 0;
      let guess = 0;
      if (how === 1) guess = left;
      else if (how === 2) guess = up;
      else if (how === 3) guess = (left + up) >> 1;
      else if (how === 4) {
        const corner = x >= step && y ? out[at - width - step] : 0;
        const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[at] = (bytes[from + x] ?? 0) + guess;
    }
  }
  return out;
}

// --------------------------------------------------------------- showing

export const hex = (number) => `0x${Math.trunc(number).toString(16)}`;
export const count = (number) => String(number).replace(/\B(?=(?:\d{3})+$)/g, ",");
export const many = (number, one, more = `${one}s`) => `${count(number)} ${number === 1 ? one : more}`;

export function sizeText(size) {
  if (size < 10_000) return many(size, "byte");
  const step = Math.min(4, Math.floor(Math.log(size) / Math.log(1024)));
  return `${(size / 1024 ** step).toFixed(1)} ${["", "KB", "MB", "GB", "TB"][step]}`;
}

/** Text from a file, made safe for one line: nothing in it can hide, reorder or break the line. */
export function line(text, most = 200) {
  const flat = visible(
    String(text)
      .slice(0, most * 4)
      .replace(/\s+/g, " "),
  ).trim();
  return flat.length > most ? `${flat.slice(0, most)}…` : flat;
}

/** The same for multi-line text. */
export const lines = (text) => visible(text.replace(/\r\n?/g, "\n"));

// A regex such as / +$/ looks harmless, but takes quadratic time on a long run of spaces in
// the middle of a hostile text. The next two functions need only one pass.

/** Removes trailing zero characters. */
export function untilZeros(text) {
  let end = text.length;
  while (end && text.charCodeAt(end - 1) === 0) end--;
  return text.slice(0, end);
}

/** Removes trailing spaces from every line. */
export const trimLines = (text) =>
  text
    .split("\n")
    .map((row) => row.trimEnd())
    .join("\n");

/** Returns the first entries of a list, and how many more there are. */
export const some = (list, most, more = "") => [
  ...list.slice(0, most),
  ...(list.length > most ? [`… ${count(list.length - most)} more${more}`] : []),
];

export const time = (ms) =>
  Number.isFinite(ms) && Math.abs(ms) < 8.64e15
    ? new Date(ms).toISOString().replace(/\.000Z$/, "Z")
    : "an impossible date";

/** Shows only how a secret begins and how long it is, never the secret itself. */
export const masked = (secret, shown = 4) =>
  `${line(secret.slice(0, secret.length > shown * 2 ? shown : 1), 20)}… (${secret.length} characters)`;

const ascii = (bytes) => bytes.toString("latin1").replace(/[^ -~]/g, ".");

/** Like hexdump -C: lines that repeat the previous one are replaced by a "*". */
export function hexDump(bytes, start = 0) {
  const width = Math.max(8, (start + bytes.length).toString(16).length);
  const out = [];
  let before;
  for (let i = 0; i < bytes.length; i += 16) {
    const row = bytes.subarray(i, i + 16);
    const same = before?.equals(row) && i + 16 < bytes.length;
    before = row;
    if (same) {
      if (out.at(-1) !== "*") out.push("*");
      continue;
    }
    const pairs = [...row].map((byte) => byte.toString(16).padStart(2, "0"));
    out.push(
      `${(start + i).toString(16).padStart(width, "0")}  ${pairs.slice(0, 8).join(" ").padEnd(23)}  ${pairs.slice(8).join(" ").padEnd(23)}  |${ascii(row)}|`,
    );
  }
  return out.join("\n");
}

/** A few bytes for one line: "50 4b 03 04 (PK..)" */
export const glimpse = (bytes, most = 16) =>
  `${bytes
    .subarray(0, most)
    .toString("hex")
    .replace(/..(?=.)/g, "$& ")} (${ascii(bytes.subarray(0, most))})`;

/** Decodes the bytes in the encoding they seem to be in. */
export function decodeText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  const wide =
    bytes.length >= 8 && bytes.subarray(0, 512).every((byte, i) => (i % 2 ? byte === 0 : byte !== 0));
  if (wide) return bytes.toString("utf16le");
  const text = new TextDecoder("utf-8").decode(bytes);
  const broken =
    text
      .slice(0, 4000)
      .replace(/\ufffd$/, "")
      .split("\ufffd").length - 1; // the last one may just be a character that was cut in two
  return broken > Math.min(4000, text.length) / 200 ? decodeBytes(bytes, "windows-1252") : text;
}

const ODD = /[\0-\x08\x0e-\x1a\x1c-\x1f\x7f\ufffd]/g;

/**
 * Whether the bytes are readable text. Control characters at the very start are enough to
 * say no, because that is where file formats have their signature.
 */
export function isText(bytes) {
  const head = bytes.subarray(0, 4096);
  if (!head.length) return true;
  const text = decodeText(head);
  return text.slice(0, 8).search(ODD) < 0 && (text.match(ODD)?.length ?? 0) <= text.length / 50;
}

/**
 * Searches for many patterns in one pass: find(bytes, end, (n, at) => …) reports which
 * pattern starts at which offset, up to `end`.
 */
export function finder(patterns) {
  const isStart = new Uint8Array(1 << 16);
  const byStart = new Map();
  for (const [n, pattern] of patterns.entries()) {
    const bytes = Buffer.isBuffer(pattern) ? pattern : Buffer.from(pattern, "latin1");
    const key = (bytes[0] << 8) | bytes[1];
    isStart[key] = 1;
    byStart.set(key, [...(byStart.get(key) ?? []), [n, bytes]]);
  }
  return (bytes, end, found) => {
    for (let i = 0; i < end; i++) {
      const key = (bytes[i] << 8) | bytes[i + 1];
      if (!isStart[key]) continue;
      for (const [n, pattern] of byStart.get(key))
        if (
          i + pattern.length <= bytes.length &&
          !bytes.compare(pattern, 0, pattern.length, i, i + pattern.length)
        )
          found(n, i);
    }
  };
}

// --------------------------------------------------------------- measures

/** Bits of information per byte, from how often each byte value was seen. */
export function entropyOf(histogram, total) {
  let bits = 0;
  for (const seen of histogram) if (seen) bits -= (seen / total) * Math.log2(seen / total);
  return bits;
}

export function entropy(bytes) {
  const histogram = new Uint32Array(256);
  for (const byte of bytes) histogram[byte]++;
  return entropyOf(histogram, bytes.length || 1);
}

/**
 * Compressed or encrypted bytes look like random noise. Small samples of noise measure less
 * than 8 bits, so they are not judged.
 */
export const isDense = (bits, size, from = 7.2) => size >= 1024 && bits > from;

/**
 * Measures the entropy of parts of a file until `left` bytes are used up. The limit is
 * needed because a thousand sections can all point to the same place.
 */
export const measurer =
  (left = 256 << 20) =>
  (source, start, size) => {
    const bytes = source.slice(start, Math.min(size, 8 << 20, Math.max(0, left)));
    left -= bytes.length;
    return { entropy: entropy(bytes), stored: bytes.length };
  };

/** Finds X.509 certificates anywhere in a signature, without parsing its outer structure. */
export function certificatesIn(bytes, most = 12) {
  const found = [];
  let tries = 0;
  for (
    let at = bytes.indexOf("3082", 0, "hex");
    at >= 0 && found.length < most && tries < 400;
    at = bytes.indexOf("3082", at + 1, "hex")
  ) {
    const size = numbersIn(bytes, false).u16(at + 2) + 4;
    if (bytes[at + 4] !== 0x30 || at + size > bytes.length) continue;
    tries++;
    try {
      found.push(new X509Certificate(bytes.subarray(at, at + size)));
      at += size - 1;
    } catch {
      // Not a certificate, only the same first bytes.
    }
  }
  return found;
}

/** Returns the person or company named in a certificate. */
export const nameOf = (certificate) => {
  const subject = certificate.subject ?? "";
  return line(
    subject.match(/^CN=(.{1,200})$/m)?.[1] ?? subject.match(/^O=(.{1,200})$/m)?.[1] ?? subject,
    120,
  );
};
