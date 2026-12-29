// Metadata of pictures and sound files: camera, software, place, comments, and data after
// the end of the picture.
import { crc32 } from "node:zlib";
import { decodeBytes } from "./charset.mjs";
import {
  count,
  decodeText,
  line,
  many,
  numbersIn,
  some,
  textAt,
  undoDifferences,
  unpack,
  unpacking,
  untilZeros,
  wideTextAt,
} from "./files-bytes.mjs";

const MOST = 64 << 20; // max. bytes read of one picture
const TEXT = 1 << 20; // max. bytes of one compressed text
const FACTS = 40;

// ----------------------------------------------------------------- EXIF

const TAGS = {
  0x010e: "Description",
  0x010f: "Camera maker",
  0x0110: "Camera",
  0x0131: "Software",
  0x0132: "Changed",
  0x013b: "Author",
  0x013c: "Computer",
  0x8298: "Copyright",
  0x9003: "Taken",
  0x9004: "Digitized",
  0x9010: "Time zone",
  0x9286: "Comment",
  0xa420: "Picture id",
  0xa430: "Owner",
  0xa431: "Camera serial number",
  0xa433: "Lens maker",
  0xa434: "Lens",
  0xa435: "Lens serial number",
  0x9c9b: "Title",
  0x9c9c: "Comment",
  0x9c9d: "Author",
  0x9c9e: "Keywords",
  0x9c9f: "Subject",
  0x000b: "Processed by",
  0xc614: "Camera model",
  0xc62f: "Camera serial number",
};
const SIZES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8]; // bytes per value of each TIFF type
const [EXIF, GPS] = [0x8769, 0x8825];

/** Reads one directory (IFD) of a TIFF structure: tag -> { type, bytes, numbers } */
function readDirectory(bytes, at, little) {
  const { u16, u32, i32, double } = numbersIn(bytes, little);
  const tags = new Map();
  const entries = Math.min(u16(at), 1000);
  for (let i = 0; i < entries; i++) {
    const entry = at + 2 + i * 12;
    if (entry + 12 > bytes.length) break;
    const [type, values] = [u16(entry + 2), u32(entry + 4)];
    const size = (SIZES[type] ?? 0) * values;
    if (!size) continue;
    const from = size > 4 ? u32(entry + 8) : entry + 8;
    const read = {
      1: (p) => bytes[p] ?? 0,
      3: u16,
      4: u32,
      5: (p) => u32(p) / u32(p + 4),
      9: i32,
      10: (p) => i32(p) / i32(p + 4),
      12: double,
    }[type];
    const numbers = read
      ? Array.from({ length: Math.min(values, 8) }, (_, n) => read(from + n * SIZES[type]))
      : [];
    tags.set(u16(entry), { type, bytes: bytes.subarray(from, from + size), numbers });
  }
  return { tags, next: u32(at + 2 + entries * 12) };
}

function tagText(tag, { type, bytes, numbers }, little) {
  if (tag >= 0x9c9b && tag <= 0x9c9f) return line(wideTextAt(bytes, 0, 2000), 500);
  if (tag === 0x9286) {
    const code = bytes.toString("latin1", 0, 8);
    const rest = bytes.subarray(8);
    return line(code.startsWith("UNICODE") ? wideTextAt(rest, 0, 4000, little) : textAt(rest, 0, 4000), 1000);
  }
  if (type === 2 || type === 7) return line(untilZeros(decodeText(bytes.subarray(0, 4000))), 1000);
  return numbers.map((number) => +number.toFixed(4)).join(" ");
}

/** Converts degrees, minutes and seconds to a signed decimal number. */
function degrees(value, side) {
  const [d = NaN, m = 0, s = 0] = value?.numbers ?? [];
  const sum = d + (m || 0) / 60 + (s || 0) / 3600;
  return /[SW]/i.test(side?.bytes.toString("latin1") ?? "") ? -sum : sum;
}

function positionOf(tags) {
  const [latitude, longitude] = [degrees(tags.get(2), tags.get(1)), degrees(tags.get(4), tags.get(3))];
  if (!(Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180)) return undefined;
  const height = tags.get(6)?.numbers[0];
  const [day, clock] = [textAt(tags.get(29)?.bytes ?? Buffer.alloc(0), 0, 12), tags.get(7)?.numbers];
  const at = [
    day && line(day, 12),
    clock?.length === 3 &&
      `${clock.map((number) => String(Math.floor(number)).padStart(2, "0")).join(":")} UTC`,
  ]
    .filter(Boolean)
    .join(" ");
  return `Position: ${latitude.toFixed(6)}, ${longitude.toFixed(6)}${[
    Number.isFinite(height) && `altitude ${Math.round(tags.get(5)?.bytes[0] === 1 ? -height : height)} m`,
    at,
  ]
    .filter(Boolean)
    .map((text) => `, ${text}`)
    .join("")}`;
}

/** Reads the metadata of a TIFF structure, which is also the format of EXIF data. */
function readTiff(bytes) {
  const mark = bytes.toString("latin1", 0, 2);
  if (mark !== "II" && mark !== "MM") return [];
  const little = mark === "II";
  const facts = [];
  const seen = new Set();
  const open = [numbersIn(bytes, little).u32(4)];
  while (open.length && seen.size < 12 && facts.length < FACTS) {
    const at = open.shift();
    if (!at || at >= bytes.length || seen.has(at)) continue;
    const isFirst = !seen.size;
    seen.add(at);
    const { tags, next } = readDirectory(bytes, at, little);
    if (isFirst && next) {
      const { tags: preview } = readDirectory(bytes, next, little);
      if (preview.has(0x0201) && next < bytes.length)
        facts.push("It holds a small preview, which can show what was cut out of the picture later.");
    }
    for (const [tag, value] of tags) {
      if (tag === EXIF) open.push(value.numbers[0]);
      else if (tag === GPS) facts.push(positionOf(readDirectory(bytes, value.numbers[0], little).tags));
      else if (tag === 0x02bc) facts.push(...xmpFacts(value.bytes.toString("utf8")));
      else if (tag === 0x83bb) facts.push(...iptcFacts(value.bytes));
      else if (TAGS[tag]) facts.push(named(TAGS[tag], tagText(tag, value, little)));
      else if (value.type === 2 && value.bytes.length > 12 && tag !== 0x9291 && tag !== 0x9292)
        facts.push(named(`Tag 0x${tag.toString(16)}`, tagText(tag, value, little)));
    }
  }
  return facts.filter(Boolean);
}

const named = (name, text) => (text ? `${name}: ${text}` : undefined);

// ------------------------------------------------------------ XMP, IPTC

const XMP =
  /(?:<|\s)((?:xmp|xap|dc|photoshop|pdf|tiff|exif|aux|xmpRights|Iptc4xmpCore|GCamera|stEvt|xmpMM):[A-Za-z]{2,40})(?:="([^"]{1,600})"|>\s{0,40}(?:<rdf:(?:Alt|Seq|Bag)>\s{0,40})?(?:<rdf:li[^>]{0,80}>)?([^<]{1,600})<)/g;
const DULL =
  /:(?:Orientation|XResolution|YResolution|ResolutionUnit|ExifVersion|FlashpixVersion|ColorSpace|PixelXDimension|PixelYDimension|ColorMode|ICCProfile|format|InstanceID|OriginalDocumentID|instanceID|when|changed|action|NativeDigest|Version|ProcessVersion|Has[A-Z]\w{0,30}|ImageWidth|ImageLength|BitsPerSample|Compression|PhotometricInterpretation|SamplesPerPixel|SceneType|MetadataDate|[dD]ocumentID|parameters|Marked)$/;

export function xmpFacts(xml) {
  const facts = new Set();
  for (const [, name, attribute, inside] of xml.slice(0, 400_000).matchAll(XMP)) {
    const text = line(attribute ?? inside, 300);
    if (text && !DULL.test(name) && !/^\W*$/.test(text)) facts.add(`${name}: ${text}`);
    if (facts.size >= 25) break;
  }
  return [...facts];
}

const IPTC = {
  5: "Title",
  25: "Keyword",
  55: "Taken",
  80: "Author",
  90: "City",
  95: "State",
  101: "Country",
  105: "Headline",
  110: "Credit",
  115: "Source",
  116: "Copyright",
  120: "Caption",
  122: "Caption by",
};

function iptcFacts(bytes) {
  const facts = [];
  const { u16 } = numbersIn(bytes, false);
  for (
    let at = 0;
    at + 5 <= bytes.length && bytes[at] === 0x1c && facts.length < FACTS;
    at += 5 + (u16(at + 3) & 0x7fff)
  ) {
    const name = bytes[at + 1] === 2 && IPTC[bytes[at + 2]];
    if (name) facts.push(named(name, line(decodeText(bytes.subarray(at + 5, at + 5 + u16(at + 3))), 1000)));
  }
  return facts.filter(Boolean);
}

/** Photoshop stores its own list of blocks in a JPEG. One of them is IPTC. */
function photoshopFacts(bytes) {
  const { u16, u32 } = numbersIn(bytes, false);
  for (let at = 0; bytes.toString("latin1", at, at + 4) === "8BIM";) {
    const name = ((bytes[at + 6] ?? 0) + 2) & ~1;
    const size = u32(at + 6 + name);
    const start = at + 10 + name;
    if (u16(at + 4) === 0x0404) return iptcFacts(bytes.subarray(start, start + size));
    at = start + size + (size & 1);
  }
  return [];
}

// ----------------------------------------------------------------- JPEG

/** Describes one of the segments before the picture data. */
function extraFacts(marker, data) {
  const start = data.toString("latin1", 0, 40);
  if (marker === 0xfe) return [named("Comment", line(untilZeros(decodeText(data)), 2000))];
  if (start.startsWith("Exif\0")) return readTiff(data.subarray(6));
  if (start.startsWith("http://ns.adobe.com/xap/1.0/\0")) return xmpFacts(data.toString("utf8", 29));
  if (start.startsWith("Photoshop 3.0\0")) return photoshopFacts(data.subarray(14));
  if (marker === 0xeb && data.includes("c2pa"))
    return ["Content credentials (C2PA): it says how it was made. This tool does not check them."];
  return [];
}

function readJpeg(source) {
  const bytes = source.slice(0, MOST);
  const { u16 } = numbersIn(bytes, false);
  const [facts, leads] = [[], []];
  let [at, size, end, extras] = [2, "", undefined, 0];
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) {
      leads.push(`The picture is damaged at 0x${at.toString(16)}.`);
      break;
    }
    const marker = bytes[at + 1];
    if (marker === 0xd9) {
      end = at + 2;
      break;
    }
    if (marker === 0xff) at++;
    else if (marker === 1 || (marker >= 0xd0 && marker <= 0xd8)) at += 2;
    else {
      const data = bytes.subarray(at + 4, at + 2 + u16(at + 2));
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        size ||= `${numbersIn(data, false).u16(3)} x ${numbersIn(data, false).u16(1)}`;
      if (marker >= 0xe0 && ++extras <= 60) facts.push(...extraFacts(marker, data)); // more of them would only cost time
      at += 2 + Math.max(2, u16(at + 2));
      if (marker === 0xda) at = afterScan(bytes, at);
    }
  }
  if (end === undefined && source.size <= MOST) leads.push("The end of the picture is missing.");
  return { size, facts, leads, end };
}

/**
 * Finds the end of the compressed picture data: the next marker that is not a restart marker
 * or a stuffed zero byte.
 */
function afterScan(bytes, start) {
  for (let at = bytes.indexOf(0xff, start); at >= 0; at = bytes.indexOf(0xff, at)) {
    const next = bytes[at + 1];
    if (next === 0 || (next >= 0xd0 && next <= 0xd7)) at += 2;
    else if (next === 0xff) at++;
    else return at;
  }
  return bytes.length;
}

// ------------------------------------------------------------------ PNG

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const PNG_KNOWN =
  /^(?:IHDR|PLTE|IDAT|IEND|cHRM|gAMA|iCCP|sBIT|sRGB|bKGD|hIST|tRNS|pHYs|sPLT|tIME|acTL|fcTL|fdAT|cICP|eXIf|tEXt|zTXt|iTXt|iDOT|CgBI|vpAg|caNv|orNT)$/;

async function pngText(type, data) {
  const zero = data.indexOf(0);
  if (zero < 0) return undefined;
  const name = line(data.toString("latin1", 0, zero), 80);
  const packed = type === "zTXt" || (type === "iTXt" && data[zero + 1] === 1);
  let start = zero + (type === "tEXt" ? 1 : type === "zTXt" ? 2 : 3);
  if (type === "iTXt") for (let i = 0; i < 2; i++) start = data.indexOf(0, start) + 1 || data.length; // skip the language and the translated keyword
  const bytes = packed ? (await unpack("zlib", data.subarray(start), TEXT)).bytes : data.subarray(start);
  if (/^XML:com\.adobe\.xmp$/.test(name)) return xmpFacts(bytes.toString("utf8"));
  if (/^Raw profile type (?:exif|APP1)$/i.test(name))
    return readTiff(
      Buffer.from(
        bytes
          .toString("latin1")
          .replace(/^\s*\w+\s+\d+\s+/, "")
          .replace(/\s/g, ""),
        "hex",
      ).subarray(6),
    );
  return [named(name || "Text", line(bytes.toString(type === "tEXt" ? "latin1" : "utf8"), 2000))];
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) =>
  Array.from({ length: 8 }).reduce((c) => (c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1), n),
);
function crcOn(state, bytes) {
  for (const byte of bytes) state = CRC[(state ^ byte) & 255] ^ (state >>> 8);
  return state;
}

/**
 * If the width or height was changed, the checksum of the header no longer matches. The
 * original value can be found by trying.
 */
function trueSize(header, sum) {
  for (const [at, name] of [
    [8, "height"],
    [4, "width"],
  ]) {
    const [before, after] = [crcOn(0xffffffff, header.subarray(0, at)), header.subarray(at + 4)];
    for (let size = 1; size <= 20_000; size++) {
      if ((crcOn(crcOn(before, [0, 0, size >> 8, size & 255]), after) ^ 0xffffffff) >>> 0 === sum)
        return `With the ${name} ${size} it fits, so the ${name} was probably changed to hide a part of the picture.`;
    }
  }
  return "";
}

async function readPng(source, pause) {
  const [facts, leads, data] = [[], [], []];
  let [at, end, header, size, texts] = [8, undefined, undefined, "", 0];
  for (let n = 0; n < 200_000 && at + 12 <= source.size; n++) {
    const length = numbersIn(source.slice(at, 4), false).u32(0);
    const type = source.slice(at + 4, 4).toString("latin1");
    if (length > source.size - at - 12) {
      leads.push(
        `The picture is cut off or damaged at 0x${at.toString(16)}: a block claims ${count(length)} bytes.`,
      );
      break;
    }
    if (length <= 8 << 20) {
      const body = source.slice(at + 4, length + 4);
      const sum = numbersIn(source.slice(at + 8 + length, 4), false).u32(0);
      if (crc32(body) !== sum && leads.length < 8)
        leads.push(
          `The checksum of the ${line(type, 8)} block at 0x${at.toString(16)} is wrong. ${type === "IHDR" && length === 13 ? trueSize(body, sum) : "It was damaged or changed."}`.trim(),
        );
      if (type === "IHDR" && length >= 13) {
        const { u32 } = numbersIn(body, false);
        header = { width: u32(4), height: u32(8), depth: body[12], color: body[13], interlaced: body[16] };
        size = `${header.width} x ${header.height}`;
      }
      if (/^(?:tE|zT|iT)Xt$/.test(type) && ++texts <= 60)
        facts.push(...((await pngText(type, body.subarray(4, 4 + TEXT))) ?? []));
      if (type === "eXIf" && ++texts <= 60) facts.push(...readTiff(body.subarray(4)));
      if (type === "tIME" && length === 7)
        facts.push(
          `Changed: ${numbersIn(body, false).u16(4)}-${[...body.subarray(6, 8)].map((n) => String(n).padStart(2, "0")).join("-")} ${[...body.subarray(8, 11)].map((n) => String(n).padStart(2, "0")).join(":")} UTC`,
        );
      if (!PNG_KNOWN.test(type) && facts.length < 200)
        facts.push(`Unusual block "${line(type, 8)}": ${many(length, "byte")} at 0x${at.toString(16)}`);
    }
    if (type === "IDAT") data.push([at + 8, length]);
    at += 12 + length;
    if (type === "IEND") {
      end = at;
      break;
    }
    await pause();
  }
  if (end === undefined) leads.push("The end of the picture (IEND) is missing.");
  if (header && data.length) leads.push(...(await lookIntoPixels(source, header, data, pause)));
  return { size, facts, leads, end };
}

/**
 * Decompresses the pixels once and checks whether there is more data than the header says,
 * and whether the lowest bits contain a message.
 */
async function lookIntoPixels(source, { width, height, depth, color, interlaced }, data, pause) {
  const bits = (CHANNELS[color] ?? 0) * depth;
  const row = Math.ceil((width * bits) / 8) + 1;
  const expected = row * height;
  if (!bits || ![1, 2, 4, 8, 16].includes(depth) || !width || !height || interlaced || expected > 300 << 20)
    return [];
  const wanted = row > 1 << 20 ? 0 : Math.min(expected, row * Math.ceil(9000 / width));
  const first = [];
  let [size, kept] = [0, 0];
  const pieces = function* () {
    for (const [at, length] of data)
      for (let from = 0; from < length; from += 1 << 20)
        yield source.slice(at + from, Math.min(1 << 20, length - from));
  };
  for await (const piece of unpacking("zlib", pieces())) {
    if (kept < wanted) (first.push(piece), (kept += piece.length));
    size += piece.length;
    if (size > expected + (64 << 20)) break;
    await pause();
  }
  const leads = [];
  if (size >= expected + row)
    leads.push(
      `The file holds ${many(Math.floor((size - expected) / row), "more row")} of pixels than its height says: a part of the picture is hidden.`,
    );
  const names =
    color === 3 ? ["the color numbers"] : color & 2 ? ["red", "green", "blue", "alpha"] : ["gray", "alpha"];
  if (wanted && depth >= 8)
    leads.push(
      ...lowBits(
        undoDifferences(Buffer.concat(first).subarray(0, wanted), row - 1, bits / 8),
        names.slice(0, CHANNELS[color]),
        depth / 8,
      ),
    );
  return leads;
}

const HIDDEN_FILE =
  /^[\s\S]{0,8}?(PK\x03\x04|\x89PNG\r\n|\xff\xd8\xff[\xe0-\xef]|GIF8[79]a|%PDF-|7z\xbc\xaf|Rar!\x1a|\x1f\x8b\x08|BZh[1-9]1AY|\x7fELF|Salted__)/;

const ORDERS = {
  1: [[0]],
  2: [[0], [1], [0, 1]],
  3: [[0, 1, 2], [2, 1, 0], [0], [1], [2]],
  4: [[0, 1, 2], [2, 1, 0], [0, 1, 2, 3], [0], [1], [2], [3]],
};

/**
 * Finds text or a file hidden in the lowest bit of each color. Only a lead, but real photos
 * do not contain words there.
 */
function lowBits(samples, names, sampleSize = 1) {
  const step = names.length * sampleSize;
  const found = [];
  for (const order of ORDERS[names.length]) {
    for (const firstIsHigh of [true, false]) {
      const out = Buffer.alloc(
        Math.min(1024, Math.floor((Math.floor(samples.length / step) * order.length) / 8)),
      );
      for (let bit = 0; bit < out.length * 8; bit++) {
        const at =
          Math.floor(bit / order.length) * step + order[bit % order.length] * sampleSize + sampleSize - 1;
        if (samples[at] & 1) out[bit >> 3] |= firstIsHigh ? 128 >> (bit & 7) : 1 << (bit & 7);
      }
      const text = out.toString("latin1");
      const words = text.match(/^[\s\S]{0,8}?([\x20-\x7e\n\t]{16,1000}|\w{2,12}\{[\x20-\x7a|]{2,80}\})/)?.[1];
      const file = text.match(HIDDEN_FILE)?.[1];
      const what = file
        ? `begin like a file (${line(file, 12)})`
        : words && new Set(words.slice(0, 40)).size > 5 && /[A-Za-z0-9]{3}/.test(words)
          ? `read as text: "${line(words, 200)}"`
          : undefined;
      if (what)
        found.push(
          `The lowest bits of ${order.map((n) => names[n]).join(", ")} ${what}. Something may be hidden there.`,
        );
    }
  }
  return found.slice(0, 2);
}

// ---------------------------------------------------------------- others

function readGif(source) {
  const bytes = source.slice(0, MOST);
  const { u16 } = numbersIn(bytes);
  const table = (flags) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  const facts = [];
  let [at, frames, end] = [13 + table(bytes[10]), 0, undefined];
  const blocks = (start) => {
    const parts = [];
    for (at = start; bytes[at]; at += bytes[at] + 1)
      if (parts.length < 200) parts.push(bytes.subarray(at + 1, at + 1 + bytes[at]));
    at++;
    return parts;
  };
  while (at < bytes.length && end === undefined) {
    if (bytes[at] === 0x3b) end = at + 1;
    else if (bytes[at] === 0x2c) {
      frames++;
      blocks(at + 11 + table(bytes[at + 9]));
    } else if (bytes[at] === 0x21) {
      const isComment = bytes[at + 1] === 0xfe;
      const parts = blocks(at + 2);
      if (isComment && facts.length < FACTS)
        facts.push(named("Comment", line(decodeText(Buffer.concat(parts)), 2000)));
    } else break;
  }
  if (frames > 1) facts.push(`${count(frames)} frames`);
  return {
    size: `${u16(6)} x ${u16(8)}`,
    facts,
    leads: end === undefined ? ["The end of the picture is missing or it is damaged."] : [],
    end,
  };
}

function readBmp(source) {
  const { u16, u32, i32 } = numbersIn(source.slice(0, 64));
  const [width, height, bits, start] = [i32(18), Math.abs(i32(22)), u16(28), u32(10)];
  const row = Math.ceil((width * bits) / 32) * 4;
  const isPlain = u32(30) === 0 && width > 0 && height > 0;
  const end = isPlain ? Math.max(start + row * height, u32(2) <= source.size ? u32(2) : 0) : undefined;
  const leads = [];
  if (
    isPlain &&
    source.size >= start + row * (height + 1) &&
    end < source.size &&
    (source.size - start) % row === 0
  )
    leads.push(
      `The file holds ${many((source.size - start) / row - height, "more row")} of pixels than its height says.`,
    );
  if (isPlain && bits >= 24 && row <= 1 << 20) {
    // Rows are stored from the bottom up, and tools that hide data start at either end.
    const rows = Array.from({ length: Math.min(height, Math.ceil(9000 / width)) }, (_, y) => y);
    for (const order of [rows, rows.map((y) => height - 1 - y)])
      leads.push(
        ...lowBits(
          Buffer.concat(order.map((y) => source.slice(start + y * row, (width * bits) / 8))),
          ["blue", "green", "red", "alpha"].slice(0, bits / 8),
        ),
      );
  }
  return { size: `${width} x ${height}`, facts: [`${bits} bits per pixel`], leads, end };
}

function readTiffFile(source) {
  const bytes = source.slice(0, MOST);
  const little = bytes[0] === 0x49;
  const { tags } = readDirectory(bytes, numbersIn(bytes, little).u32(4), little);
  const [width, height] = [tags.get(0x100), tags.get(0x101)].map((value) => value?.numbers[0]);
  return { size: width && height ? `${width} x ${height}` : "", facts: readTiff(bytes), leads: [] };
}

/** WebP stores its metadata in chunks after the picture. */
function readWebp(source) {
  const facts = [];
  let size = "";
  const end = numbersIn(source.slice(4, 4)).u32(0) + 8;
  for (let at = 12, n = 0; at + 8 <= Math.min(end, source.size) && n < 10_000; n++) {
    const type = source.slice(at, 4).toString("latin1");
    const length = numbersIn(source.slice(at + 4, 4)).u32(0);
    const data = source.slice(at + 8, Math.min(length, TEXT));
    const { u16, u32 } = numbersIn(data);
    if (type === "VP8X") size = `${(u32(4) & 0xffffff) + 1} x ${(u32(6) >>> 8) + 1}`;
    if (type === "VP8 ") size ||= `${u16(6) & 0x3fff} x ${u16(8) & 0x3fff}`;
    if (type === "VP8L") size ||= `${(u32(1) & 0x3fff) + 1} x ${((u32(1) >>> 14) & 0x3fff) + 1}`;
    if (type === "EXIF" && facts.length < FACTS)
      facts.push(...readTiff(data.toString("latin1", 0, 4) === "Exif" ? data.subarray(6) : data));
    if (type === "XMP " && facts.length < FACTS) facts.push(...xmpFacts(data.toString("utf8")));
    at += 8 + length + (length & 1);
  }
  return {
    size,
    facts,
    leads: end > source.size ? ["The end of the picture is missing."] : [],
    end: end <= source.size ? end + (end & 1) : undefined,
  };
}

const FRAMES = {
  TIT2: "Title",
  TT2: "Title",
  TPE1: "Artist",
  TP1: "Artist",
  TALB: "Album",
  TAL: "Album",
  TYER: "Year",
  TYE: "Year",
  TDRC: "Recorded",
  TCON: "Genre",
  TENC: "Encoded by",
  TEN: "Encoded by",
  TSSE: "Software",
  TSS: "Software",
  TCOP: "Copyright",
  TOWN: "Owner",
  TOPE: "Original artist",
  TIT3: "Subtitle",
  TPUB: "Publisher",
};

function id3Text(bytes) {
  const [code, rest] = [bytes[0], bytes.subarray(1)];
  const text =
    code === 1 || code === 2
      ? code === 2 || (rest[0] === 0xfe && rest[1] === 0xff)
        ? new TextDecoder("utf-16be").decode(rest)
        : rest.toString("utf16le")
      : code === 3
        ? rest.toString("utf8")
        : decodeBytes(rest, "windows-1252");
  return line(untilZeros(text.replace(/\ufeff/g, "")).replaceAll("\0", " / "), 1000);
}

function readMp3(source) {
  const facts = [];
  const head = source.slice(0, 10);
  const syncsafe = (bytes, at) =>
    [0, 1, 2, 3].reduce((sum, i) => sum * 128 + ((bytes[at + i] ?? 0) & 127), 0);
  if (head.toString("latin1", 0, 3) === "ID3") {
    const version = head[3];
    const tag = source.slice(10, Math.min(syncsafe(head, 6), MOST));
    const { u32 } = numbersIn(tag, false);
    const short = version === 2;
    for (
      let at = 0, n = 0;
      at + 10 < tag.length && tag[at] >= 0x30 && facts.length < FACTS && n < 10_000;
      n++
    ) {
      const id = tag.toString("latin1", at, at + (short ? 3 : 4));
      const size = short ? u32(at + 2) & 0xffffff : version === 4 ? syncsafe(tag, at + 4) : u32(at + 4);
      const data = tag.subarray(at + (short ? 6 : 10), at + (short ? 6 : 10) + size);
      if (FRAMES[id]) facts.push(named(FRAMES[id], id3Text(data)));
      else if (/^(?:COMM?|USLT|ULT)$/.test(id))
        facts.push(
          named(
            id.startsWith("C") ? "Comment" : "Lyrics",
            id3Text(Buffer.concat([data.subarray(0, 1), data.subarray(4)])).replace(/^ \/ /, ""),
          ),
        );
      else if (/^(?:TXXX?|WXXX?)$/.test(id)) facts.push(named("Note", id3Text(data)));
      else if (/^W/.test(id)) facts.push(named("Link", line(data.toString("latin1"), 300)));
      else if (/^(?:APIC|PIC|GEOB|GEO|PRIV)$/.test(id))
        facts.push(
          `${/PIC/.test(id) ? "Picture" : "Object"} inside: ${many(data.length, "byte")}, ${line(textAt(data, id === "PRIV" ? 0 : 1, 60, "latin1"), 60)}`,
        );
      at += (short ? 6 : 10) + size;
    }
  }
  const last = source.slice(source.size - 128, 128);
  if (last.toString("latin1", 0, 3) === "TAG")
    for (const [name, at, size] of [
      ["Title", 3, 30],
      ["Artist", 33, 30],
      ["Album", 63, 30],
      ["Year", 93, 4],
      ["Comment", 97, 30],
    ])
      facts.push(named(name, line(textAt(last, at, size, "latin1"), 40)));
  return { facts: [...new Set(facts)], leads: [] };
}

/** For other picture formats: EXIF and XMP look the same in all of them. */
function readOther(source) {
  const bytes = source.slice(0, 16 << 20);
  const exif = bytes.indexOf("Exif\0\0", 0, "latin1");
  const xmp = bytes.indexOf("<x:xmpmeta", 0, "latin1");
  return {
    facts: [
      ...(exif >= 0 ? readTiff(bytes.subarray(exif + 6)) : []),
      ...(xmp >= 0 ? xmpFacts(bytes.toString("utf8", xmp, xmp + 500_000)) : []),
    ],
    leads: [],
  };
}

const READERS = [
  [/^JPEG picture/, readJpeg],
  [/^PNG/, readPng],
  [/^GIF/, readGif],
  [/^BMP/, readBmp],
  [/^WebP/, readWebp],
  [/^(?:TIFF|Canon)/, readTiffFile],
  [/^MP3/, readMp3],
];

/** -> { size, facts, leads, end }: `end` is the offset where the picture ends, if known. */
export async function describePicture(source, kind, pause) {
  const read = READERS.find(([pattern]) => pattern.test(kind.name))?.[1] ?? readOther;
  const found = await read(source, pause);
  return { ...found, facts: some([...new Set(found.facts.filter(Boolean))], FACTS), leads: found.leads };
}
