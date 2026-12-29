// ZIP, TAR and GZIP: lists their entries, finds what is suspicious, and reads single
// entries. Nothing is written to disk, so unsafe names in an archive do no harm.
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { No } from "../reach.mjs";
import {
  PAGE,
  count,
  decodeText,
  glimpse,
  hex,
  hexDump,
  inMemory,
  isText,
  line,
  lines,
  many,
  numbersIn,
  part,
  piecesOf,
  sizeText,
  some,
  textAt,
  unpack,
  unpacking,
} from "./files-bytes.mjs";
import { kindOf } from "./files-kinds.mjs";
import { describePackage, readable } from "./files-package.mjs";

const MOST_ENTRIES = 50_000;
const MOST_PARTS = 20_000; // max. concatenated members in a GZIP file
const ENTRY_MOST = 64 << 20; // max. bytes of one entry after decompression
const STREAM_MOST = 4 * 2 ** 30; // max. bytes read from a compressed TAR
const NAME_MOST = 4096; // max. characters of one name
const SHOWN = 80;
const TEXT_SHOWN = 20_000;
const [LOCAL, CENTRAL] = [0x04034b50, 0x02014b50];
const METHODS = {
  0: "stored",
  8: "deflate",
  9: "deflate64",
  12: "bzip2",
  14: "LZMA",
  93: "Zstandard",
  95: "XZ",
  98: "PPMd",
  99: "AES",
};

// ------------------------------------------------------------------- ZIP

/** Finds the end record of a ZIP file. It is at the end of the file unless something was appended. */
function findEnd(source) {
  const mark = Buffer.from("PK\x05\x06", "latin1");
  let tries = 10_000;
  for (let start = Math.max(0, source.size - PAGE); ; start = Math.max(0, start - PAGE)) {
    const bytes = source.slice(start, PAGE + 22);
    let last = -1;
    for (
      let at = bytes.lastIndexOf(mark);
      at >= 0 && --tries > 0;
      at = at ? bytes.lastIndexOf(mark, at - 1) : -1
    ) {
      if (last < 0) last = at;
      if (start + at + 22 + numbersIn(bytes).u16(at + 20) === source.size) return start + at; // ends exactly at the end of the file
    }
    if (last >= 0) return start + last;
    if (!start || source.size - start > 256 * PAGE) return undefined;
  }
}

const dosTime = (date, clock) =>
  date
    ? `${1980 + (date >> 9)}-${String((date >> 5) & 15).padStart(2, "0")}-${String(date & 31).padStart(2, "0")} ${String(clock >> 11).padStart(2, "0")}:${String((clock >> 5) & 63).padStart(2, "0")}`
    : undefined;

function centralEntry(bytes, at, shift) {
  const { u16, u32, u64 } = numbersIn(bytes);
  const [nameSize, extraSize, commentSize] = [u16(at + 28), u16(at + 30), u16(at + 32)];
  const entry = {
    name: decodeText(bytes.subarray(at + 46, at + 46 + nameSize)),
    flags: u16(at + 8),
    method: u16(at + 10),
    time: dosTime(u16(at + 14), u16(at + 12)),
    crc: u32(at + 16),
    packed: u32(at + 20),
    size: u32(at + 24),
    mode: bytes[at + 5] === 3 || bytes[at + 5] === 19 ? u32(at + 38) >>> 16 : 0, // only Unix and macOS store a mode
    at: u32(at + 42),
    next: at + 46 + nameSize + extraSize + commentSize,
  };
  for (let from = at + 46 + nameSize; from + 4 <= at + 46 + nameSize + extraSize; from += 4 + u16(from + 2)) {
    if (u16(from) === 1) {
      let value = from + 4; // only the values that did not fit are here, in this order
      for (const key of ["size", "packed", "at"])
        if (entry[key] === 0xffffffff) [entry[key], value] = [u64(value), value + 8];
    }
    if (u16(from) === 0x9901)
      Object.assign(entry, { aes: [0, 128, 192, 256][bytes[from + 8]], method: u16(from + 9) });
  }
  return Object.assign(entry, {
    at: entry.at + shift,
    encrypted: Boolean(entry.flags & 1),
    isFolder: entry.name.endsWith("/"),
    isLink: (entry.mode & 0xf000) === 0xa000,
  });
}

/** If the central directory is missing, the entries can still be found one after another. */
async function walkLocal(source, pause) {
  const entries = [];
  const mark = Buffer.from("PK\x03\x04", "latin1");
  let at = 0;
  while (at < source.size && entries.length < MOST_ENTRIES) {
    const head = source.slice(at, 1 << 16);
    const found = head.indexOf(mark);
    await pause();
    if (found < 0) {
      at += Math.max(1, head.length - 3);
      continue;
    }
    at += found;
    const local = source.slice(at, 30 + 1024);
    const { u16, u32 } = numbersIn(local);
    const start = at + 30 + u16(26) + u16(28);
    let packed = u32(18);
    if (!packed || start + packed > source.size) {
      let from = start; // the size comes after the data, so search for the next signature
      let next = -1;
      while (from < source.size && next < 0) {
        const bytes = source.slice(from, 1 << 16);
        next = bytes.indexOf(Buffer.from("PK", "latin1"), from === start ? 1 : 0);
        while (next >= 0 && !(bytes[next + 2] < 9 && bytes[next + 3] < 9))
          next = bytes.indexOf(Buffer.from("PK", "latin1"), next + 1);
        if (next < 0) from += Math.max(1, bytes.length - 3);
        await pause();
      }
      packed = Math.min(source.size, from + Math.max(0, next)) - start;
    }
    entries.push({
      name: decodeText(local.subarray(30, 30 + Math.min(u16(26), 1024))),
      flags: u16(6),
      method: u16(8),
      time: dosTime(u16(12), u16(10)),
      crc: u32(14),
      size: u32(22),
      packed: Math.max(0, packed),
      mode: 0,
      at,
      encrypted: Boolean(u16(6) & 1),
      isFolder: local[29 + Math.min(u16(26), 1024)] === 47,
      isLink: false,
    });
    at = start + Math.max(1, packed);
  }
  return entries;
}

const LOST =
  "The list at the end of the archive is missing, so it is cut off or damaged. These entries were found by walking through the file.";

/**
 * -> { entries, comment, start, end, leads }: `start` and `end` are the offsets of the
 * archive in the file.
 */
export async function readZip(source, pause) {
  const end = findEnd(source);
  const leads = [];
  if (end === undefined) {
    const entries = await walkLocal(source, pause);
    if (!entries.length)
      throw new No("This ZIP archive is damaged: neither its list nor any entry can be found.");
    return {
      entries,
      comment: "",
      start: entries[0].at,
      listStart: source.size,
      end: source.size,
      leads: [LOST],
    };
  }
  const { u16, u32 } = numbersIn(source.slice(end, 22));
  let [total, size, offset, listEnd] = [u16(10), u32(12), u32(16), end];
  const locator = numbersIn(source.slice(end - 20, 20));
  if (locator.u32(0) === 0x07064b50) {
    const place = [locator.u64(8), end - 76].find(
      (at) => numbersIn(source.slice(at, 4)).u32(0) === 0x06064b50,
    );
    const record = numbersIn(source.slice(place, 56));
    if (record.length === 56)
      [total, size, offset, listEnd] = [record.u64(32), record.u64(40), record.u64(48), place];
  }
  const isList = (at) => size === 0 || numbersIn(source.slice(at, 4)).u32(0) === CENTRAL;
  const start = [listEnd - size, offset].find((at) => at >= 0 && isList(at));
  const entries = [];
  if (start !== undefined) {
    const shift = Math.max(0, start - offset); // something was prepended to the archive
    const list = source.slice(start, listEnd - start);
    for (
      let at = 0;
      numbersIn(list.subarray(at, at + 4)).u32(0) === CENTRAL && entries.length < MOST_ENTRIES;
      at = entries.at(-1).next
    ) {
      entries.push(centralEntry(list, at, shift));
      if (entries.length % 500 === 0) await pause();
    }
  }
  if (!entries.length && total) {
    entries.push(...(await walkLocal(source, pause)));
    leads.push(
      "The list at the end of the archive is damaged. These entries were found by walking through the file.",
    );
  } else if (entries.length < total)
    leads.push(
      `The archive claims ${count(total)} entries, but only ${count(entries.length)} could be read.`,
    );
  const comment = decodeText(source.slice(end + 22, u16(20)));
  const first = entries.reduce((lowest, entry) => Math.min(lowest, entry.at), start ?? end);
  if (first > 0 && numbersIn(source.slice(0, 4)).u32(0) === LOCAL) {
    // The central directory belongs to a nested archive, and the one of this archive is missing.
    const own = await walkLocal(source, pause);
    if (own.length)
      return { entries: own, comment: "", start: 0, listStart: source.size, end: source.size, leads: [LOST] };
  }
  return { entries, comment, start: first, listStart: start ?? end, end: end + 22 + u16(20), leads };
}

/** Decompresses one entry. -> { bytes, cut, broken } */
export async function zipBytes(source, entry, most = ENTRY_MOST) {
  const { u16, u32 } = numbersIn(source.slice(entry.at, 30));
  if (u32(0) !== LOCAL) return { bytes: Buffer.alloc(0), broken: "there is no entry where the list says" };
  if (entry.encrypted && u16(6) & 1)
    return {
      bytes: Buffer.alloc(0),
      broken: `it is encrypted (${entry.aes ? `AES-${entry.aes}` : "ZipCrypto"})`,
    };
  const data = part(source, entry.at + 30 + u16(26) + u16(28), entry.packed);
  const pieces = () => piecesOf(data).map(([, bytes]) => bytes);
  if (entry.method === 0) {
    const bytes = data.slice(0, Math.min(most, ENTRY_MOST));
    return { bytes, cut: bytes.length < data.size };
  }
  const kind = { 8: "raw", 93: "zstd" }[entry.method];
  if (!kind)
    return {
      bytes: Buffer.alloc(0),
      broken: `it is packed with ${METHODS[entry.method] ?? `method ${entry.method}`}, which this tool cannot unpack`,
    };
  const { bytes, cut, broken } = await unpack(kind, pieces(), most);
  return {
    bytes,
    cut,
    broken: broken ?? (!cut && entry.crc && crc32(bytes) !== entry.crc ? "its checksum is wrong" : undefined),
  };
}

const TRAVERSAL = /(?:^|[\\/])\.\.(?:[\\/]|$)|^[\\/]|^[A-Za-z]:[\\/]?|\0/;
const DISGUISE =
  /\.(?:pdf|docx?|xlsx?|jpe?g|png|txt|mp[34]|html?)[\s._-]{0,200}\.(?:exe|scr|com|bat|cmd|js|jse|vbs|vbe|wsf|hta|lnk|ps1|jar|msi|pif|app|command)$/i;

/** Finds what is unsafe or unusual in a list of entries, for any archive format. */
function oddities(entries, packedTotal) {
  const leads = [];
  const tell = (list, one, what) =>
    list.length &&
    leads.push(
      `${count(list.length)} ${list.length === 1 ? one : what}: ${some(
        list.map((entry) => JSON.stringify(line(entry.name, 100))),
        5,
      ).join(", ")}`,
    );
  tell(
    entries.filter(({ name }) => TRAVERSAL.test(name)),
    "entry has a name that leads out of the folder (path traversal)",
    "entries have names that lead out of the folder (path traversal)",
  );
  const out = entries.filter(({ link }) => link && TRAVERSAL.test(link));
  if (out.length)
    leads.push(
      `${many(out.length, "link points", "links point")} out of the folder: ${some(
        out.map(({ name, link }) => `${line(name, 80)} -> ${line(link, 80)}`),
        5,
      ).join(", ")}`,
    );
  tell(
    entries.filter(({ name }) => DISGUISE.test(name)),
    "name pretends to be a document but is a program",
    "names pretend to be documents but are programs",
  );
  tell(
    entries.filter(({ name }) => /[\u202a-\u202e\u2066-\u2069]| {20}/.test(name)),
    "name hides its real ending",
    "names hide their real ending",
  );
  const names = new Map();
  for (const entry of entries)
    names.set(entry.name.toLowerCase(), [...(names.get(entry.name.toLowerCase()) ?? []), entry].slice(0, 9));
  const doubles = [...names.values()].filter((same) => same.length > 1).map(([entry]) => entry);
  tell(
    doubles,
    "name appears more than once, and programs differ in which one they take",
    "names appear more than once, and programs differ in which one they take",
  );
  const size = entries.reduce((sum, entry) => sum + entry.size, 0);
  if (size > 100 << 20 && size > packedTotal * 200)
    leads.push(`Possible decompression bomb: ${sizeText(packedTotal)} would become ${sizeText(size)}.`);
  return leads;
}

/** Checks that only apply to ZIP: the local headers and the central directory can contradict each other. */
async function zipOddities(source, zip, pause) {
  const leads = [];
  const { entries } = zip;
  const locals = [];
  for (const entry of entries.slice(0, 20_000)) {
    const head = source.slice(entry.at, 30);
    const { u16, u32 } = numbersIn(head);
    const name = source.slice(entry.at + 30, Math.min(u16(26), 1024));
    locals.push({
      entry,
      good: u32(0) === LOCAL,
      encrypted: Boolean(u16(6) & 1),
      name: decodeText(name),
      end: entry.at + 30 + u16(26) + u16(28) + entry.packed,
    });
    if (locals.length % 200 === 0) await pause();
  }
  const names = (list) =>
    some(
      list.map(({ entry }) => JSON.stringify(line(entry.name, 80))),
      5,
    ).join(", ");
  const lost = locals.filter(({ good }) => !good);
  const renamed = locals.filter(({ good, entry, name }) => good && name !== entry.name && name.length < 1024);
  const fake = locals.filter(({ good, entry, encrypted }) => good && encrypted !== entry.encrypted);
  if (lost.length)
    leads.push(`${many(lost.length, "entry is", "entries are")} not where the list says: ${names(lost)}`);
  if (renamed.length)
    leads.push(
      `The two lists of the archive name ${many(renamed.length, "entry", "entries")} differently, so programs may see different files: ${some(
        renamed.map(
          ({ entry, name }) => `${JSON.stringify(line(entry.name, 60))} / ${JSON.stringify(line(name, 60))}`,
        ),
        5,
      ).join(", ")}`,
    );
  if (fake.length)
    leads.push(
      `Marked as encrypted in only one of two places: ${names(fake)}. It may not be encrypted at all.`,
    );
  const order = locals.filter(({ good }) => good).sort((a, b) => a.entry.at - b.entry.at);
  const overlaps = order.filter(({ entry }, i) => i && entry.at < order[i - 1].end);
  if (overlaps.length)
    leads.push(
      `${many(overlaps.length, "entry overlaps", "entries overlap")} another one, a trick of decompression bombs: ${names(overlaps)}`,
    );
  const gaps = [];
  for (const [i, { entry, end }] of locals.length < entries.length ? [] : order.entries()) {
    const next = order[i + 1]?.entry.at ?? zip.listStart;
    const size = next - end - (entry.flags & 8 ? 16 : 0);
    if (size <= 24) continue;
    const isKnown =
      source.slice(next - 16, 16).toString("latin1") === "APK Sig Block 42" ||
      /^\0*$/.test(source.slice(end, 4096).subarray(0, size).toString("latin1"));
    if (!isKnown)
      gaps.push(
        `${many(size, "byte")} at ${hex(end)}: ${glimpse(source.slice(end + (entry.flags & 8 ? 16 : 0), 16))}`,
      );
    await pause();
  }
  if (gaps.length)
    leads.push(`Data between the entries that the list does not mention: ${some(gaps, 4).join("; ")}`);
  const encrypted = entries.filter((entry) => entry.encrypted);
  if (encrypted.length) {
    const old = encrypted.filter(({ aes }) => !aes).length;
    leads.push(
      `${count(encrypted.length)} of ${count(entries.length)} entries are encrypted${old ? ` (${old === encrypted.length ? "" : `${count(old)} of them `}with ZipCrypto, which is weak: a known part of one file can open it)` : " with AES"}. Their names and sizes are not secret.`,
    );
  }
  return leads;
}

// ------------------------------------------------------------------- TAR

const FILE_TYPES = {
  0: "file",
  "\0": "file",
  7: "file",
  1: "hard link",
  2: "link",
  3: "device",
  4: "device",
  5: "folder",
  6: "pipe",
};
const octal = (bytes) =>
  bytes[0] & 0x80
    ? Number(BigInt(`0x${bytes.toString("hex")}`) & ((1n << BigInt(bytes.length * 8 - 1)) - 1n))
    : parseInt(bytes.toString("latin1").replace(/[\0 ]+/g, "") || "0", 8) || 0;

function isTarHeader(bytes) {
  if (bytes.length < 512 || !bytes[0]) return false;
  const sum = bytes.subarray(0, 512).reduce((total, byte, i) => total + (i >= 148 && i < 156 ? 32 : byte), 0);
  return sum === octal(bytes.subarray(148, 156));
}

/** A reader for an uncompressed file, with take() and skip(). */
const fromFile = (source) => {
  let at = 0;
  return {
    take: async (size) => {
      const bytes = source.slice(at, size);
      at += bytes.length;
      return bytes;
    },
    skip: async (size) => void (at += size),
    at: () => at,
    isOver: () => false,
  };
};

/** The same for a decompressed stream. */
function fromStream(pieces) {
  const stream = pieces[Symbol.asyncIterator]();
  let [rest, passed] = [Buffer.alloc(0), 0];
  const isOver = () => passed > STREAM_MOST;
  /** Returns the bytes that are available, at most `size`, or undefined at the end. */
  const next = async (size) => {
    if (isOver()) return undefined;
    while (!rest.length) {
      const { value, done } = await stream.next();
      if (done) return undefined;
      rest = value;
    }
    const bytes = rest.subarray(0, size);
    rest = rest.subarray(bytes.length);
    passed += bytes.length;
    return bytes;
  };
  return {
    take: async (size) => {
      const parts = [];
      for (let left = size; left > 0; left -= parts.at(-1).length) {
        const bytes = await next(left);
        if (!bytes) break;
        parts.push(bytes);
      }
      return parts.length === 1 ? parts[0] : Buffer.concat(parts);
    },
    skip: async (size) => {
      for (let left = size, bytes; left > 0; left -= bytes.length) if (!(bytes = await next(left))) return;
    },
    at: () => passed,
    isOver,
    close: () => stream.return?.(),
  };
}

/** Parses a PAX header with fields for the next entry: "23 path=some/long/name" */
function paxFields(bytes) {
  const fields = {};
  for (let at = 0; at < bytes.length;) {
    const size = parseInt(bytes.toString("latin1", at, at + 12), 10);
    if (!(size > 0)) break;
    const [, key, value] =
      bytes
        .toString("utf8", at, at + Math.min(size - 1, NAME_MOST))
        .match(/^\d{1,12} (path|linkpath|size)=([\s\S]*)$/) ?? [];
    if (key) fields[key] = value;
    at += size;
  }
  return fields;
}

/** Calls `each(entry, content)` for every entry until it says "stop". -> { broken, more } */
async function walkTar(from, each, pause) {
  let extra = {};
  for (let n = 0; n < MOST_ENTRIES;) {
    await pause();
    const head = await from.take(512);
    if (from.isOver()) return { broken: `Stopped after ${sizeText(STREAM_MOST)}.` };
    if (head.length < 512) return { broken: head.length ? "The archive is cut off." : undefined };
    if (!head.some(Boolean)) return {};
    if (!isTarHeader(head))
      return {
        broken: `The archive is damaged at ${hex(from.at() - 512)}: this header has a wrong checksum.`,
      };
    const type = String.fromCharCode(head[156]);
    const size = Math.max(0, Math.trunc(Number(extra.size ?? octal(head.subarray(124, 136)))) || 0);
    const padding = (512 - (size % 512)) % 512;
    if ("LKxgX".includes(type)) {
      const bytes = await from.take(Math.min(size, PAGE));
      await from.skip(size - bytes.length + padding);
      if (type === "L") extra.path = textAt(bytes, 0, NAME_MOST);
      else if (type === "K") extra.linkpath = textAt(bytes, 0, NAME_MOST);
      else if (type !== "g") Object.assign(extra, paxFields(bytes));
      if (size > PAGE) return { broken: "One header of the archive is far too large." };
      continue;
    }
    const prefix = head.toString("latin1", 257, 263) === "ustar\0" ? textAt(head, 345, 155) : "";
    const entry = {
      name: extra.path ?? `${prefix ? `${prefix}/` : ""}${textAt(head, 0, 100)}`,
      size: "0\x007".includes(type) ? size : 0,
      type: FILE_TYPES[type] ?? "file",
      mode: octal(head.subarray(100, 108)),
      link: extra.linkpath ?? textAt(head, 157, 100),
      owner: textAt(head, 265, 32) || String(octal(head.subarray(108, 116))),
      time: new Date(Math.min(8e12, octal(head.subarray(136, 148)) * 1000))
        .toISOString()
        .slice(0, 16)
        .replace("T", " "),
      isFolder: type === "5",
    };
    extra = {};
    const stored = type === "1" || type === "2" || type === "5" ? 0 : size;
    let used = 0;
    const content = async (most) => {
      const bytes = await from.take(Math.min(stored, most, ENTRY_MOST));
      used = bytes.length;
      return bytes;
    };
    n++;
    if ((await each(entry, content)) === "stop") return {};
    await from.skip(stored - used + (stored ? padding : 0));
  }
  return { more: true };
}

function tarOddities(entries) {
  const leads = [];
  const special = entries.filter(({ type }) => type === "device" || type === "pipe");
  const setuid = entries.filter(({ mode, type }) => type === "file" && mode & 0o6000);
  if (special.length)
    leads.push(
      `${many(special.length, "entry is a device or pipe", "entries are devices or pipes")}: ${some(
        special.map(({ name }) => line(name, 80)),
        5,
      ).join(", ")}`,
    );
  if (setuid.length)
    leads.push(
      `${many(setuid.length, "program runs", "programs run")} with the rights of the owner (setuid or setgid): ${some(
        setuid.map(({ name }) => line(name, 80)),
        8,
      ).join(", ")}`,
    );
  return leads;
}

// ------------------------------------------------------------------ GZIP

/**
 * Parses the header of a GZIP member. `start` is where the compressed data begins.
 * -> { start, name, comment, time, system }
 */
function gzipHeader(source, at = 0) {
  const bytes = source.slice(at, 65_536);
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return undefined;
  const { u16, u32 } = numbersIn(bytes);
  const flags = bytes[3];
  let start = 10;
  const read = () => {
    const text = textAt(bytes, start, 4096, "latin1");
    start += text.length + 1;
    return text;
  };
  if (flags & 4) start += 2 + u16(start);
  const name = flags & 8 ? read() : "";
  const comment = flags & 16 ? read() : "";
  if (flags & 2) start += 2;
  return {
    start: at + start,
    name,
    comment,
    time: u32(4),
    system: { 0: "Windows or DOS", 3: "Unix", 7: "macOS", 10: "Windows" }[bytes[9]],
  };
}

/** Decompresses a GZIP file member by member. `state.end` is set to the end of the last one. */
export async function* gunzipping(source, state = {}) {
  let header = gzipHeader(source);
  for (let parts = 0; header; parts++) {
    if (parts === MOST_PARTS) return void (state.broken = `it has more than ${count(MOST_PARTS)} parts`);
    const inner = {};
    yield* unpacking(
      "raw",
      piecesOf(source, { start: header.start }).map(([, bytes]) => bytes),
      inner,
    );
    const end = header.start + (inner.used ?? 0) + 8;
    Object.assign(state, {
      broken: inner.broken ?? (end > source.size ? "it is cut off" : undefined),
      end: Math.min(end, source.size),
    });
    header = inner.broken || !inner.used ? undefined : gzipHeader(source, end);
  }
}

// --------------------------------------------------------------- showing

/** Shortens a long name but keeps its end, which matters most. */
const shortName = (name) =>
  name.length > 200 ? `${line(name.slice(0, 120), 120)}…${line(name.slice(-79), 80)}` : line(name, 200);
const entryLine = ({ name, size, isFolder, encrypted, link, type, isLink }) =>
  `${isFolder ? "folder" : count(size)}  ${shortName(name)}${encrypted ? " (encrypted)" : ""}${link ? ` -> ${line(link, 100)}` : isLink ? " (link)" : ""}${type === "device" || type === "pipe" || type === "hard link" ? ` (${type})` : ""}`;

/** Lists small archives in full and large ones by folder, because nobody reads thousands of names. */
function listing(entries, folder) {
  const inside = folder ? entries.filter(({ name }) => name.startsWith(folder)) : entries;
  const files = inside.filter((entry) => !entry.isFolder || entry.link);
  if (folder && !files.length) return `Nothing in the archive is in "${line(folder, 100)}".`;
  if (files.length <= SHOWN || folder)
    return `${folder ? `In ${line(folder, 100)}` : "Entries"} (${count(files.length)}, size in bytes):\n${some(files.map(entryLine), folder ? 300 : SHOWN).join("\n")}`;
  const groups = new Map();
  for (const { name, size } of files) {
    const [top] = name.match(/^[^/]*\/(?:[^/]*\/)?/) ?? ["(top level)"];
    const group = groups.get(top) ?? { files: 0, size: 0 };
    groups.set(top, { files: group.files + 1, size: group.size + size });
  }
  const folders = [...groups]
    .sort((a, b) => b[1].size - a[1].size)
    .map(([name, group]) => `${line(name, 100)}  ${many(group.files, "file")}, ${sizeText(group.size)}`);
  const largest = [...files]
    .sort((a, b) => b.size - a.size)
    .slice(0, 10)
    .map(entryLine);
  const top = files.filter(({ name }) => !name.includes("/"));
  return [
    `Folders (${count(files.length)} files in all):\n${some(folders, 30).join("\n")}`,
    ...(top.length ? [`At the top:\n${some(top.map(entryLine), 25).join("\n")}`] : []),
    `Largest files:\n${largest.join("\n")}`,
    'To list a folder, use its name with "/" at the end as entry.',
  ].join("\n\n");
}

/** Shows an entry as text if it is readable, otherwise what it is. */
function showContent(name, { bytes, cut, broken }, size = bytes.length) {
  const head = `${line(name, 200)}: ${sizeText(size)}${cut ? `, only the first ${sizeText(bytes.length)} unpacked` : ""}${broken ? `. Not everything could be read: ${broken}` : ""}`;
  if (!bytes.length) return head;
  const kind = kindOf(inMemory(bytes, name));
  const text = readable(bytes) ?? (isText(bytes) ? lines(decodeText(bytes)) : undefined);
  if (text === undefined) {
    const isArchive = /^(?:ZIP|TAR|GZIP)/.test(kind.name);
    return `${head}\nType: ${kind.name}\nSHA-256: ${createHash("sha256").update(bytes).digest("hex")}\n${isArchive ? `It is an archive itself. List it with "!/" behind its name: ${line(name, 200)}!/` : `Not text. It begins like this:\n${hexDump(bytes.subarray(0, 256))}`}`;
  }
  const rest = text.length - TEXT_SHOWN;
  return `${head}\n\n${text.slice(0, TEXT_SHOWN)}${rest > 0 ? `\n\n… ${count(rest)} more characters. Unpack the entry in the sandbox to read them.` : ""}`;
}

const findEntry = (entries, wanted) =>
  entries.find(({ name }) => name === wanted) ??
  entries.find(({ name }) => name.replace(/^\.\//, "") === wanted.replace(/^\.?\//, "")) ??
  entries.find(({ name }) => name.toLowerCase() === wanted.toLowerCase());

function noEntry(entries, wanted) {
  const last = wanted.split("/").at(-1).toLowerCase();
  const near = last ? entries.filter(({ name }) => name.toLowerCase().includes(last)).slice(0, 5) : [];
  return new No(
    `There is no entry "${line(wanted, 100)}".${near.length ? ` Did you mean ${near.map(({ name }) => `"${line(name, 100)}"`).join(", ")}?` : " List the archive without entry first."}`,
  );
}

async function describeZip(source, kind, wanted, pause) {
  const zip = await readZip(source, pause);
  const { entries } = zip;
  if (wanted && !wanted.endsWith("/")) {
    const entry = findEntry(entries, wanted);
    if (!entry) throw noEntry(entries, wanted);
    return showContent(entry.name, await zipBytes(source, entry), entry.size);
  }
  if (wanted) return listing(entries, wanted);
  for (const entry of entries.filter((one) => one.isLink && one.size < 4096).slice(0, 200))
    entry.link = decodeText((await zipBytes(source, entry, 4096)).bytes);
  const {
    name = kind.name,
    facts = [],
    leads = [],
  } = (await describePackage(entries, (entry, most) => zipBytes(source, entry, most), {
    source,
    listStart: zip.listStart,
  })) ?? {};
  const [size, packed] = [
    entries.reduce((sum, entry) => sum + entry.size, 0),
    entries.reduce((sum, entry) => sum + entry.packed, 0),
  ];
  const times = entries
    .map((entry) => entry.time)
    .filter(Boolean)
    .sort();
  const extras = [
    ...(zip.start > 0
      ? [`${sizeText(zip.start)} of other data lie in front of the archive: ${kindOf(source).name}.`]
      : []),
    ...(zip.end < source.size
      ? [
          `${sizeText(source.size - zip.end)} of other data follow after the archive: ${glimpse(source.slice(zip.end, 16))}`,
        ]
      : []),
  ];
  return report(
    source,
    name,
    [
      `${many(entries.filter((entry) => !entry.isFolder).length, "file")}, ${sizeText(size)} unpacked, ${sizeText(packed)} packed`,
      times.length ? `Dates: ${times[0]} to ${times.at(-1)}` : undefined,
      zip.comment ? `Comment: ${line(zip.comment, 1000)}` : undefined,
      ...facts,
    ],
    [
      ...zip.leads,
      ...leads,
      ...oddities(entries, packed),
      ...(await zipOddities(source, zip, pause)),
      ...extras,
    ],
    listing(entries),
  );
}

function report(source, name, facts, leads, list) {
  return [
    [`${line(source.name, 120)}: ${name}, ${sizeText(source.size)}`, ...facts.filter(Boolean)].join("\n"),
    leads.length ? `Worth a look:\n${leads.map((lead) => `- ${lead}`).join("\n")}` : undefined,
    list,
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function describeTar(source, open, kind, wanted, pause) {
  const entries = [];
  const kept = new Map(); // small text files that show which kind of package this is
  let found;
  const from = open();
  const { broken, more } = await walkTar(
    from,
    async (entry, content) => {
      entries.push(entry);
      if (wanted && !wanted.endsWith("/") && findEntry([entry], wanted)) {
        found = { entry, bytes: await content(ENTRY_MOST) };
        return "stop";
      }
      if (
        !wanted &&
        entry.size < 2 << 20 &&
        kept.size < 20 &&
        /(?:^|\/)(?:package\.json|PKG-INFO|manifest\.json|METADATA|metadata\.gz|repositories)$/.test(
          entry.name,
        ) &&
        entry.name.split("/").length < 4
      )
        kept.set(entry, await content(2 << 20));
    },
    pause,
  );
  from.close?.();
  if (found)
    return showContent(
      found.entry.name,
      { bytes: found.bytes, cut: found.bytes.length < found.entry.size },
      found.entry.size,
    );
  if (wanted && !wanted.endsWith("/")) throw noEntry(entries, wanted);
  if (wanted) return listing(entries, wanted);
  const {
    name = kind,
    facts = [],
    leads = [],
  } = (await describePackage(entries, async (entry) => ({ bytes: kept.get(entry) ?? Buffer.alloc(0) }), {
    source,
  })) ?? {};
  const size = entries.reduce((sum, entry) => sum + entry.size, 0);
  const owners = [...new Set(entries.map(({ owner }) => line(owner, 40)))];
  const times = entries.map(({ time }) => time).sort();
  return report(
    source,
    name,
    [
      `${many(entries.filter(({ isFolder }) => !isFolder).length, "file")}, ${sizeText(size)} unpacked`,
      times.length ? `Dates: ${times[0]} to ${times.at(-1)}` : undefined,
      owners.length ? `Owners: ${some(owners, 6).join(", ")}` : undefined,
      ...facts,
    ],
    [
      ...(broken ? [broken] : []),
      ...(more ? [`Only the first ${count(MOST_ENTRIES)} entries were read.`] : []),
      ...leads,
      ...oddities(entries, source.size),
      ...tarOddities(entries),
    ],
    listing(entries),
  );
}

async function describeGzip(source, wanted, pause) {
  const header = gzipHeader(source);
  if (!header) throw new No("This GZIP file is damaged.");
  const { bytes: head } = await unpack(
    "raw",
    piecesOf(source, { start: header.start }).map(([, bytes]) => bytes),
    1024,
  );
  if (isTarHeader(head) || head.toString("latin1", 257, 262) === "ustar")
    return describeTar(
      source,
      () => fromStream(gunzipping(source)),
      "TAR archive packed with GZIP",
      wanted,
      pause,
    );
  const state = {};
  const parts = [];
  let size = 0;
  for await (const piece of gunzipping(source, state)) {
    if (size < ENTRY_MOST) parts.push(piece);
    size += piece.length;
    if (size > STREAM_MOST) break;
    await pause();
  }
  const bytes = Buffer.concat(parts).subarray(0, ENTRY_MOST);
  const name = header.name || source.name.replace(/\.gz$/i, "");
  if (wanted) return showContent(name, { bytes, cut: size > bytes.length, broken: state.broken }, size);
  const facts = [
    header.name ? `Original name: ${line(header.name, 200)}` : undefined,
    header.comment ? `Comment: ${line(header.comment, 1000)}` : undefined,
    header.time ? `Packed: ${new Date(header.time * 1000).toISOString()}` : undefined,
    header.system ? `Made on: ${header.system}` : undefined,
    `Content: ${kindOf(inMemory(bytes, name)).name}, ${sizeText(size)}${size > STREAM_MOST ? " and more" : ""}`,
  ];
  const leads = [
    state.broken && `Not everything could be unpacked: ${state.broken}.`,
    state.end < source.size &&
      !state.broken &&
      `${sizeText(source.size - state.end)} of other data follow at ${hex(state.end)}: ${glimpse(source.slice(state.end, 16))}`,
    size > 100 << 20 &&
      size > source.size * 200 &&
      `Possible decompression bomb: ${sizeText(source.size)} becomes ${sizeText(size)}${size > STREAM_MOST ? " or more" : ""}.`,
    TRAVERSAL.test(header.name) && "Its original name leads out of the folder (path traversal).",
  ].filter(Boolean);
  const text = readable(bytes) ?? (isText(bytes) ? lines(decodeText(bytes)) : undefined);
  return report(
    source,
    "GZIP",
    facts,
    leads,
    text === undefined
      ? `It begins like this:\n${hexDump(bytes.subarray(0, 256))}`
      : `Text:\n${text.slice(0, 3000)}${text.length > 3000 ? `\n… ${count(text.length - 3000)} more characters. Use entry "${line(name, 100)}" to read more.` : ""}`,
  );
}

const HOW = {
  "7-Zip archive": "7z l or bsdtar -tvf",
  "RAR archive": "unrar l or bsdtar -tvf",
  XZ: "xz -dc file | tar -tv",
  BZIP2: "bzip2 -dc file | tar -tv",
  Zstandard: "zstd -dc file | tar -tv",
  "Windows cabinet": "bsdtar -tvf or cabextract -l",
  "Debian package": "bsdtar -tvf",
  "RPM package": "bsdtar -tvf",
  "macOS installer package (XAR)": "xar -tvf or bsdtar -tvf",
  "CPIO archive": "cpio -tv",
};

/** `wanted` may point into nested archives: "lib/inner.zip!/readme.txt" */
export async function describeArchive(source, wanted = "", pause, depth = 0) {
  const kind = kindOf(source);
  const [outer, ...inner] = wanted.split("!/");
  if (inner.length) {
    if (depth > 4) throw new No("That is too many archives inside each other.");
    const { bytes, broken } = await contentOf(source, outer, pause);
    if (!bytes.length) throw new No(`"${line(outer, 100)}" cannot be opened: ${broken ?? "it is empty"}.`);
    return describeArchive(inMemory(bytes, outer), inner.join("!/"), pause, depth + 1);
  }
  if (/^ZIP/.test(kind.name) || kind.name === "Chrome extension")
    return describeZip(source, kind, wanted, pause);
  if (kind.name === "GZIP") return describeGzip(source, wanted, pause);
  if (kind.name === "TAR archive" || isTarHeader(source.slice(0, 512)))
    return describeTar(source, () => fromFile(source), "TAR archive", wanted, pause);
  const text = !wanted && source.size < ENTRY_MOST ? readable(source.slice(0, source.size)) : undefined;
  if (text)
    return `${line(source.name, 120)}: ${kind.name}, ${sizeText(source.size)}\n\n${text.slice(0, TEXT_SHOWN)}`;
  if (findEnd(source) !== undefined)
    return describeZip(source, { name: `ZIP archive behind other data (${kind.name})` }, wanted, pause); // self-extracting, or two files in one
  throw new No(
    kind.group === "archive"
      ? `This is ${kind.name}. This tool opens ZIP, TAR and GZIP. In the sandbox, try: ${HOW[kind.name] ?? "bsdtar -tvf"}`
      : `This is not an archive but: ${kind.name}. Use inspect_file.`,
  );
}

/** Reads the bytes of one entry from any kind of archive. */
async function contentOf(source, wanted, pause) {
  const kind = kindOf(source).name;
  if (kind === "GZIP") {
    const { bytes: head } = await unpack(
      "raw",
      piecesOf(source, { start: gzipHeader(source).start }).map(([, bytes]) => bytes),
      1024,
    );
    if (!isTarHeader(head)) {
      const { bytes } = await gather(gunzipping(source));
      return { bytes };
    }
  }
  if (kind === "GZIP" || kind === "TAR archive") {
    let found;
    const from = kind === "GZIP" ? fromStream(gunzipping(source)) : fromFile(source);
    await walkTar(
      from,
      async (entry, content) =>
        findEntry([entry], wanted) ? ((found = await content(ENTRY_MOST)), "stop") : undefined,
      pause,
    );
    from.close?.();
    if (!found) throw new No(`There is no entry "${line(wanted, 100)}".`);
    return { bytes: found };
  }
  const { entries } = await readZip(source, pause);
  const entry = findEntry(entries, wanted);
  if (!entry) throw noEntry(entries, wanted);
  return zipBytes(source, entry);
}

async function gather(pieces) {
  const parts = [];
  let size = 0;
  for await (const piece of pieces) {
    parts.push(piece);
    if ((size += piece.length) > ENTRY_MOST) break;
  }
  return { bytes: Buffer.concat(parts).subarray(0, ENTRY_MOST) };
}
