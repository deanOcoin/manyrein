// Compares two files: lines for texts, bytes for everything else, and the headers of
// programs, archives and pictures.
import { createHash } from "node:crypto";
import { No } from "../reach.mjs";
import {
  count,
  decodeText,
  glimpse,
  hex,
  isText,
  line,
  lines,
  many,
  sizeText,
  some,
} from "./files-bytes.mjs";
import { describeBinary } from "./files-binary.mjs";
import { kindOf } from "./files-kinds.mjs";
import { describePicture } from "./files-picture.mjs";
import { describeArchive } from "./files-zip.mjs";

const MOST_TEXT = 16 << 20;
const MOST_LINES = 2_000_000; // both texts together
const MOST_BYTES = 2 * 2 ** 30;
const MOST_EDITS = 1500; // per section between two matching lines
const AROUND = 3; // unchanged lines shown around a change
const SHOWN = 400; // max. lines in the answer

// ----------------------------------------------------------------- lines

/**
 * Shortest edit script from a to b (Myers). -> [[i, j], …] of the unchanged lines, or
 * undefined if there are too many edits.
 */
function shortest(a, b) {
  const most = Math.min(MOST_EDITS, a.length + b.length);
  const reach = new Int32Array(2 * most + 3);
  const trail = [];
  for (let d = 0; d <= most; d++) {
    trail.push(reach.slice(most - d, most + d + 3)); // only the part this step can reach
    for (let k = -d; k <= d; k += 2) {
      const at = k + most + 1;
      let i = k === -d || (k !== d && reach[at - 1] < reach[at + 1]) ? reach[at + 1] : reach[at - 1] + 1;
      let j = i - k;
      while (i < a.length && j < b.length && a[i] === b[j]) (i++, j++);
      reach[at] = i;
      if (i >= a.length && j >= b.length) return walkBack(trail, a.length, b.length);
    }
  }
  return undefined;
}

function walkBack(trail, i, j) {
  const same = [];
  for (let d = trail.length - 1; d >= 0; d--) {
    const row = trail[d]; // entry n belongs to the diagonal n - d - 1
    const k = i - j;
    const at = k + d + 1;
    const before = k === -d || (k !== d && row[at - 1] < row[at + 1]) ? k + 1 : k - 1;
    const from = d ? row[before + d + 1] : 0;
    const start = d ? (before === k + 1 ? from : from + 1) : 0;
    while (i > start) same.push([--i, --j]);
    if (d) [i, j] = [from, from - before];
  }
  return same.reverse();
}

/**
 * Finds the matching runs of lines: [line in a, line in b, how many]. Lines that appear
 * exactly once in both texts are used as anchors, and the sections between them are compared
 * separately (patience diff).
 */
async function matching(a, b, pause, startA = 0, startB = 0, depth = 0) {
  await pause();
  let [head, tail] = [0, 0];
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (tail < a.length - head && tail < b.length - head && a.at(-1 - tail) === b.at(-1 - tail)) tail++;
  const found = head ? [[startA, startB, head]] : [];
  const [midA, midB] = [a.slice(head, a.length - tail), b.slice(head, b.length - tail)];
  if (midA.length && midB.length) {
    const marks = depth < 50 && midA.length + midB.length > 200 ? uniqueMarks(midA, midB) : [];
    if (marks.length) {
      let [i, j] = [0, 0];
      for (const [x, y] of [...marks, [midA.length, midB.length]]) {
        for (const same of await matching(
          midA.slice(i, x),
          midB.slice(j, y),
          pause,
          startA + head + i,
          startB + head + j,
          depth + 1,
        ))
          found.push(same);
        if (x < midA.length) found.push([startA + head + x, startB + head + y, 1]);
        [i, j] = [x + 1, y + 1];
      }
    } else
      for (const [x, y] of shortest(midA, midB) ?? []) found.push([startA + head + x, startB + head + y, 1]);
  }
  if (tail) found.push([startA + a.length - tail, startB + b.length - tail, tail]);
  return found;
}

/** The longest list of such anchors that has the same order in both texts. */
function uniqueMarks(a, b) {
  const places = (list) => {
    const seen = new Map();
    list.forEach((text, i) => seen.set(text, seen.has(text) ? -1 : i));
    return seen;
  };
  const [inA, inB] = [places(a), places(b)];
  const pairs = [...inA]
    .filter(([text, i]) => i >= 0 && inB.get(text) >= 0)
    .map(([text, i]) => [i, inB.get(text)]);
  const piles = []; // for each length, the list with the smallest end
  const before = new Int32Array(pairs.length).fill(-1);
  pairs.forEach(([, y], n) => {
    let [low, high] = [0, piles.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[piles[middle]][1] < y) low = middle + 1;
      else high = middle;
    }
    before[n] = low ? piles[low - 1] : -1;
    piles[low] = n;
  });
  const chosen = [];
  for (let n = piles.at(-1) ?? -1; n >= 0; n = before[n]) chosen.push(pairs[n]);
  return chosen.reverse();
}

/** Like diff -u. Very long lines are cut to the place where they differ. */
export async function unifiedDiff(textA, textB, pause) {
  const split = (text) => (text === "" ? [] : text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n"));
  const [a, b] = [split(textA), split(textB)];
  if (a.length + b.length > MOST_LINES)
    throw new No("These texts have too many lines to compare them here. Use diff in the sandbox.");
  const same = [...(await matching(a, b, pause)), [a.length, b.length, 0]];
  const changes = [];
  let [i, j] = [0, 0];
  for (const [x, y, length] of same) {
    if (x > i || y > j) changes.push([i, x, j, y]);
    [i, j] = [x + length, y + length];
  }
  const hunks = [];
  for (const change of changes) {
    const last = hunks.at(-1)?.at(-1);
    if (last && change[0] - last[1] <= AROUND * 2) hunks.at(-1).push(change);
    else hunks.push([change]);
  }
  const out = [];
  for (const [n, hunk] of hunks.entries()) {
    if (out.length > SHOWN) {
      out.push(`… ${many(hunks.length - n, "more place")} with differences.`);
      break;
    }
    const [from, to] = [Math.max(0, hunk[0][0] - AROUND), Math.min(a.length, hunk.at(-1)[1] + AROUND)];
    const [fromB, toB] = [hunk[0][2] - (hunk[0][0] - from), hunk.at(-1)[3] + (to - hunk.at(-1)[1])];
    out.push(`@@ -${from + 1},${to - from} +${fromB + 1},${toB - fromB} @@`);
    let at = from;
    for (const [x1, x2, y1, y2] of hunk) {
      for (; at < x1; at++) out.push(` ${line(a[at], 200)}`);
      out.push(...changed(a.slice(x1, x2), b.slice(y1, y2)));
      at = x2;
    }
    for (; at < to; at++) out.push(` ${line(a[at], 200)}`);
  }
  return {
    removed: changes.reduce((sum, [x1, x2]) => sum + x2 - x1, 0),
    added: changes.reduce((sum, [, , y1, y2]) => sum + y2 - y1, 0),
    text: out.join("\n"),
  };
}

function changed(old, now) {
  const most = 150;
  const show = (sign, list, others) =>
    some(
      list.map((text, i) => {
        const other = others[i];
        if (text.length <= 300 || other === undefined) return `${sign}${plain(text)}`;
        let at = 0;
        while (at < text.length && text[at] === other[at]) at++;
        const start = Math.max(0, at - 60);
        return `${sign}(column ${count(at + 1)} of ${count(text.length)}) …${plain(text.slice(start, start + 200))}…`;
      }),
      most,
      ` lines with ${sign}`,
    );
  return [...show("-", old, now), ...show("+", now, old)];
}
const plain = (text) =>
  lines(text.slice(0, 400)) + (text.length > 400 ? `… (${count(text.length)} characters)` : "");

// ----------------------------------------------------------------- bytes

/** Finds the places where the bytes differ and merges those that are close together. */
async function differences(a, b, pause) {
  const end = Math.min(a.size, b.size, MOST_BYTES);
  const places = [];
  let [total, last] = [0, -1000];
  for (let at = 0; at < end; at += 1 << 20) {
    const [x, y] = [a.slice(at, Math.min(1 << 20, end - at)), b.slice(at, Math.min(1 << 20, end - at))];
    await pause();
    if (x.equals(y)) continue;
    for (let i = 0; i < x.length; i++) {
      if (x[i] === y[i]) continue;
      total++;
      if (at + i - last > 16) {
        if (places.length < 100_000) places.push([at + i, at + i]);
      }
      places.at(-1)[1] = at + i;
      last = at + i;
    }
  }
  return { total, places, end };
}

/** Describes both files as text, so that the descriptions can be compared. */
async function descriptions(a, b, kind, pause) {
  const describe = async (source) => {
    const own = { ...source, name: "file" };
    if (kind.group === "program") return describeBinary(own, pause);
    if (/^(?:ZIP|TAR|GZIP)/.test(kind.name)) return describeArchive(own, "", pause);
    if (kind.group === "picture") {
      const { size, facts, leads } = await describePicture(own, kind, pause);
      return [`Size: ${size}`, ...facts, ...leads].join("\n");
    }
    return "";
  };
  try {
    return [await describe(a), await describe(b)];
  } catch (error) {
    if (error instanceof No) return ["", ""]; // damaged, or a kind without a description
    throw error;
  }
}

const sha256 = async (source, pause) => {
  const hash = createHash("sha256");
  for (let at = 0; at < source.size; at += 1 << 20) {
    hash.update(source.slice(at, 1 << 20));
    await pause();
  }
  return hash.digest("hex");
};

export async function compareFiles(a, b, pause) {
  const names = `${line(a.name, 120)} (${sizeText(a.size)}) and ${line(b.name, 120)} (${sizeText(b.size)})`;
  const [kindA, kindB] = [kindOf(a), kindOf(b)];
  if (Math.max(a.size, b.size) <= MOST_TEXT && isText(a.slice(0, 1 << 16)) && isText(b.slice(0, 1 << 16))) {
    const [x, y] = [a, b].map((source) => source.slice(0, source.size));
    if (x.equals(y)) return `${names} are the same, byte for byte.`;
    const { added, removed, text } = await unifiedDiff(decodeText(x), decodeText(y), pause);
    if (!added && !removed)
      return `${names} have the same text. They differ in line endings or encoding only.`;
    return `${names}: ${many(removed, "line")} less (-), ${many(added, "line")} more (+)\n\n${text}`;
  }
  const { total, places, end } = await differences(a, b, pause);
  if (!total && a.size === b.size && end === a.size) return `${names} are the same, byte for byte.`;
  const longer = a.size === b.size ? undefined : a.size > b.size ? a : b;
  const [one, two] = kindA.name === kindB.name ? await descriptions(a, b, kindA, pause) : ["", ""];
  const header =
    one && two && one !== two
      ? (await unifiedDiff(one, two, pause)).text.split("\n").filter((row) => /^[-+]/.test(row))
      : [];
  return [
    `${names} differ.`,
    `Types: ${kindA.name}${kindA.name === kindB.name ? " both" : `, ${kindB.name}`}\nSHA-256: ${await sha256(a, pause)}\n         ${await sha256(b, pause)}`,
    longer
      ? `${sizeText(Math.abs(a.size - b.size))} more in ${line(longer.name, 120)}, from ${hex(Math.min(a.size, b.size))} on: ${glimpse(longer.slice(Math.min(a.size, b.size), 16))}`
      : undefined,
    total
      ? `${many(total, "byte")} of the first ${sizeText(end)} differ (${((total / end) * 100).toFixed(2)}%), in ${many(places.length, "place")}:\n${some(
          places.map(([from, to], i) =>
            i < 20
              ? `${hex(from)}${to > from ? ` to ${hex(to)}` : ""}: ${glimpse(a.slice(from, Math.min(16, to - from + 1)))} -> ${glimpse(b.slice(from, Math.min(16, to - from + 1)))}`
              : "",
          ),
          20,
          " places",
        ).join("\n")}`
      : `The first ${sizeText(end)} are the same.`,
    header.length
      ? `What the files say about themselves, - for the first and + for the second:\n${some(header, 80, " lines").join("\n")}`
      : undefined,
  ]
    .filter(Boolean)
    .join("\n\n");
}
