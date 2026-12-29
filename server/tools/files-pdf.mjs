// The text of PDF files, what they say about themselves and what is risky in
// them. Pages are not drawn: letters are put in lines by where they stand.
import { decodeBytes } from "./charset.mjs";
import { count, inMemory, line, lines, many, some, trimLines } from "./files-bytes.mjs";
import { kindOf } from "./files-kinds.mjs";
import { PdfFile, Reader, Ref, Word, isDictionary, plainText } from "./files-pdf-objects.mjs";
import { xmpFacts } from "./files-picture.mjs";

const MOST_TEXT = 5_000_000; // characters of one document
const MOST_STEPS = 40_000_000; // drawing commands of one document, and what its fonts say
const MOST_VISITS = 200_000; // places in a tree, which may go in circles
const PAGE = 64 << 20; // bytes of drawing commands of one page
const FONTS_HELD = 1_000_000; // letters and widths that are remembered
const LETTER = 100; // characters that one letter may stand for

// --------------------------------------------------------------- letters

const ASCII_NAMES =
  "space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at".split(
    " ",
  );
const OTHER_NAMES =
  "bracketleft [ backslash \\ bracketright ] asciicircum ^ underscore _ grave ` braceleft { bar | braceright } asciitilde ~ quoteright ’ quoteleft ‘ quotedblleft “ quotedblright ” quotedblbase „ quotesinglbase ‚ endash – emdash — bullet • ellipsis … fi fi fl fl ff ff ffi ffi ffl ffl dagger † daggerdbl ‡ perthousand ‰ guilsinglleft ‹ guilsinglright › guillemotleft « guillemotright » germandbls ß ae æ AE Æ oe œ OE Œ oslash ø Oslash Ø lslash ł Lslash Ł eth ð Eth Ð thorn þ Thorn Þ dotlessi ı Euro € euro € sterling £ yen ¥ cent ¢ currency ¤ florin ƒ section § paragraph ¶ copyright © registered ® trademark ™ degree ° plusminus ± multiply × divide ÷ minus − fraction ⁄ onehalf ½ onequarter ¼ threequarters ¾ onesuperior ¹ twosuperior ² threesuperior ³ ordfeminine ª ordmasculine º mu µ logicalnot ¬ brokenbar ¦ periodcentered · exclamdown ¡ questiondown ¿ sfthyphen - nbspace \u00a0 dieresis ¨ acute ´ macron ¯ cedilla ¸ alpha α beta β gamma γ delta δ epsilon ε epsilon1 ε zeta ζ eta η theta θ iota ι kappa κ lambda λ nu ν xi ξ pi π rho ρ sigma σ tau τ upsilon υ phi φ phi1 φ chi χ psi ψ omega ω Gamma Γ Delta Δ Theta Θ Lambda Λ Xi Ξ Pi Π Sigma Σ Phi Φ Psi Ψ Omega Ω lessequal ≤ greaterequal ≥ notequal ≠ approxequal ≈ equivalence ≡ infinity ∞ summation ∑ integral ∫ product ∏ radical √ partialdiff ∂ arrowright → arrowleft ← arrowup ↑ arrowdown ↓ arrowdblright ⇒ element ∈ intersection ∩ union ∪ logicaland ∧ logicalor ∨ universal ∀ existential ∃ emptyset ∅ gradient ∇ similar ∼ asteriskmath ∗ checkmark ✓ filledbox ■ visiblespace ␣ openbullet ◦ prime ′".split(
    " ",
  );
const LETTERS = new Map(ASCII_NAMES.map((name, i) => [name, String.fromCharCode(32 + i)]));
for (let i = 0; i < OTHER_NAMES.length; i += 2) LETTERS.set(OTHER_NAMES[i], OTHER_NAMES[i + 1]);
const ACCENTS = {
  __proto__: null,
  grave: 0x300,
  acute: 0x301,
  circumflex: 0x302,
  tilde: 0x303,
  macron: 0x304,
  breve: 0x306,
  dotaccent: 0x307,
  dieresis: 0x308,
  ring: 0x30a,
  hungarumlaut: 0x30b,
  caron: 0x30c,
  commaaccent: 0x326,
  cedilla: 0x327,
  ogonek: 0x328,
};

function letterOf(name) {
  if (name.length === 1) return name;
  const known = LETTERS.get(name);
  if (known) return known;
  const code = name.match(/^(?:uni|u)([0-9A-F]{4,6})(?:\.\w{1,20})?$/)?.[1];
  if (code)
    return String.fromCodePoint(
      Math.min(0x10ffff, parseInt(code.slice(0, name.startsWith("uni") ? 4 : 6), 16)),
    );
  const accent = name.match(/^([A-Za-z])([a-z]{4,13})$/);
  if (accent && ACCENTS[accent[2]])
    return (accent[1] + String.fromCharCode(ACCENTS[accent[2]])).normalize("NFC");
  return name.includes(".") && name[0] !== "."
    ? letterOf(name.split(".")[0])
    : name.includes("_")
      ? name
          .split("_")
          .map((one) => letterOf(one) ?? "")
          .join("") || undefined
      : undefined;
}

const table = (label) =>
  Array.from(
    decodeBytes(
      Uint8Array.from({ length: 256 }, (_, i) => i),
      label,
    ),
  );
const WINDOWS = table("windows-1252");
const MAC = table("macintosh");
const STANDARD = [...WINDOWS];
for (const [code, name] of Object.entries({
  39: "quoteright",
  96: "quoteleft",
  161: "exclamdown",
  162: "cent",
  163: "sterling",
  164: "fraction",
  165: "yen",
  166: "florin",
  167: "section",
  168: "currency",
  169: "quotesingle",
  170: "quotedblleft",
  171: "guillemotleft",
  172: "guilsinglleft",
  173: "guilsinglright",
  174: "fi",
  175: "fl",
  177: "endash",
  178: "dagger",
  179: "daggerdbl",
  180: "periodcentered",
  182: "paragraph",
  183: "bullet",
  184: "quotesinglbase",
  185: "quotedblbase",
  186: "quotedblright",
  187: "guillemotright",
  188: "ellipsis",
  189: "perthousand",
  191: "questiondown",
  208: "emdash",
  225: "AE",
  227: "ordfeminine",
  232: "Lslash",
  233: "Oslash",
  234: "OE",
  235: "ordmasculine",
  241: "ae",
  245: "dotlessi",
  248: "lslash",
  249: "oslash",
  250: "oe",
  251: "germandbls",
}))
  STANDARD[code] = LETTERS.get(name);
const WIDE = new TextDecoder("utf-16be");
const TABLES = {
  __proto__: null,
  "/WinAnsiEncoding": WINDOWS,
  "/MacRomanEncoding": MAC,
  "/StandardEncoding": STANDARD,
};

/** Which letters the codes of a font stand for, as the file itself says it. */
function readCharacterMap(bytes) {
  const reader = new Reader(bytes);
  const [letters, ranges, spaces] = [new Map(), [], []];
  const learn = (code, letter) => letters.size < 200_000 && letters.set(code, letter.slice(0, LETTER));
  const number = (value) =>
    Buffer.isBuffer(value) && value.length <= 6 ? value.reduce((sum, byte) => sum * 256 + byte, 0) : NaN;
  const text = (value) => {
    if (!Buffer.isBuffer(value)) return typeof value === "string" ? letterOf(value.slice(1)) : undefined;
    if (value.length <= 2) return value.length ? String.fromCharCode(number(value)) : "";
    return WIDE.decode(value.length % 2 ? Buffer.concat([Buffer.alloc(1), value]) : value);
  };
  let values = [];
  for (let n = 0; n < 1_000_000; n++) {
    const value = reader.next();
    if (value === undefined) break;
    if (!(value instanceof Word)) {
      if (values.length < 200_000) values.push(value);
      continue;
    }
    if (value.text === "endbfchar")
      for (let i = 0; i + 1 < values.length; i += 2) learn(number(values[i]), text(values[i + 1]) ?? "");
    if (value.text === "endbfrange") {
      for (let i = 0; i + 2 < values.length; i += 3) {
        const [low, high, target] = [number(values[i]), number(values[i + 1]), values[i + 2]];
        if (Array.isArray(target))
          target.slice(0, 65_536).forEach((one, k) => learn(low + k, text(one) ?? ""));
        else if (high - low < 256)
          for (let code = low; code <= high; code++) learn(code, later(text(target) ?? "", code - low));
        else if (high > low && ranges.length < 30)
          ranges.push([low, high, (text(target) ?? "").slice(0, LETTER)]);
      }
    }
    if (value.text === "endcodespacerange")
      for (let i = 0; i + 1 < values.length && spaces.length < 12; i += 2)
        if (values[i].length > 0 && values[i].length <= 4)
          spaces.push([values[i].length, number(values[i]), number(values[i + 1])]);
    values = [];
  }
  const find = (code) => {
    if (letters.has(code)) return letters.get(code);
    const range = ranges.find(([low, high]) => code >= low && code <= high);
    return range && later(range[2], code - range[0]);
  };
  return { find, spaces, size: letters.size + ranges.length };
}

/** The letter that stands so many places behind another one. */
const later = (text, places) =>
  text && text.slice(0, -1) + String.fromCharCode((text.charCodeAt(text.length - 1) + places) & 0xffff);

/** An old font keeps its own list of letters in readable text. */
async function builtInLetters(file, descriptor) {
  if (!file.isStream(descriptor.FontFile)) return undefined;
  const { bytes } = await file.data(descriptor.FontFile);
  const text = bytes.toString("latin1", 0, 40_000);
  const found = [...text.matchAll(/\bdup\s{1,4}(\d{1,3})\s{0,4}\/(\S{1,60})\s{1,4}put\b/g)];
  return found.length ? Object.fromEntries(found.map(([, code, name]) => [code, letterOf(name)])) : undefined;
}

const PLAIN_WIDTH = (code) =>
  "ijltfI.,;:!|'()[] ".includes(String.fromCharCode(code))
    ? 0.3
    : "mwMW@%".includes(String.fromCharCode(code))
      ? 0.85
      : code < 97 && code > 64
        ? 0.68
        : 0.53;

/** -> { split(bytes) -> [code, …], letter(code), width(code), space, held } with widths in parts of the font size */
async function readFont(file, value, budget) {
  const font = file.dictionary(value);
  const { bytes } = file.isStream(font.ToUnicode) ? await file.data(font.ToUnicode) : {};
  const map = bytes && readCharacterMap(bytes);
  const held = 500 + (map?.size ?? 0);
  budget.steps -= held + ((bytes?.length ?? 0) >> 2);
  const number = (one, fallback) => (Number.isFinite(file.get(one)) ? file.get(one) : fallback);
  if (font.Subtype === "/Type0") {
    const inner = file.dictionary(file.list(font.DescendantFonts)[0]);
    const usual = number(inner.DW, 1000) / 1000;
    const widths = new Map();
    const list = file.list(inner.W);
    let left = 200_000;
    for (let i = 0; i < list.length && left > 0;) {
      const [first, second] = [number(list[i], NaN), file.get(list[i + 1])];
      if (Array.isArray(second)) {
        second.slice(0, 65_536).forEach((width, k) => widths.set(first + k, number(width, 1000) / 1000));
        left -= second.length + 1;
        i += 2;
      } else {
        for (let code = first; code <= Math.min(number(second, first), first + 65_535); code++, left--)
          widths.set(code, number(list[i + 2], 1000) / 1000);
        left--;
        i += 3;
      }
    }
    budget.steps -= (200_000 - left) * 4;
    const encoding = String(file.get(font.Encoding) ?? "");
    const isUnicode = /UCS2|UTF16/.test(encoding);
    // Fonts for Chinese, Japanese and Korean number their letters in a known order. It begins with ASCII; the rest needs tables that are not here.
    const isAsian = /^(?:Japan1|GB1|CNS1|Korea1|KR)$/.test(
      plainText(file.get(file.dictionary(inner.CIDSystemInfo).Ordering)),
    );
    const spaces = map?.spaces.length ? map.spaces : [[2, 0, 0xffff]];
    const split = (bytes) => {
      const codes = [];
      for (let at = 0; at < bytes.length;) {
        let [size, code] = [0, 0];
        for (const [length, low, high] of spaces) {
          const value = at + length <= bytes.length ? bytes.readUIntBE(at, Math.min(6, length)) : NaN;
          if (value >= low && value <= high) [size, code] = [length, value];
          if (size) break;
        }
        if (!size)
          [size, code] = [
            Math.min(2, bytes.length - at),
            bytes.readUIntBE(at, Math.min(2, bytes.length - at)),
          ];
        codes.push(code);
        at += size;
      }
      return codes;
    };
    return {
      split,
      letter: (code) =>
        map?.find(code) ??
        (isUnicode
          ? String.fromCharCode(code)
          : isAsian && code > 0 && code < 96
            ? String.fromCharCode(code + 31)
            : undefined),
      width: (code) => widths.get(code) ?? usual,
      space: spaces.some(([size]) => size === 1) ? 32 : -1,
      held: held + 200_000 - left,
    };
  }
  const descriptor = file.dictionary(font.FontDescriptor);
  const encoding = file.get(font.Encoding);
  const own = isDictionary(encoding) ? undefined : TABLES[encoding];
  const letters = [...(own ?? TABLES[file.dictionary(font.Encoding).BaseEncoding] ?? STANDARD)];
  if (!own && !isDictionary(encoding) && !map)
    Object.assign(letters, (await builtInLetters(file, descriptor)) ?? {});
  const named = new Set();
  let code = 0;
  for (const one of file.list(isDictionary(encoding) ? encoding.Differences : undefined).slice(0, 1000)) {
    const value = file.get(one);
    if (Number.isInteger(value)) code = value;
    else if (typeof value === "string" && code < 256) {
      named.add(code);
      letters[code++] = letterOf(value.slice(1));
    }
  }
  const scale = font.Subtype === "/Type3" ? Math.abs(number(file.list(font.FontMatrix)[0], 0.001)) : 0.001;
  const first = number(font.FirstChar, 0);
  const widths = file
    .list(font.Widths)
    .slice(0, 256)
    .map((width) => number(width, 0) * scale);
  const missing = number(descriptor.MissingWidth, 0) * scale;
  const fixed = /Courier|Mono/i.test(String(file.get(font.BaseFont))) ? 0.6 : undefined;
  // A font that lists its letters and leaves one out does not mean the usual one.
  const letter = (one) => map?.find(one) ?? (map?.size && !named.has(one) ? undefined : letters[one]);
  return {
    split: (bytes) => [...bytes],
    letter,
    width: (one) => (widths.length ? (widths[one - first] ?? missing) : (fixed ?? PLAIN_WIDTH(one))),
    space: 32,
    held,
  };
}

// ----------------------------------------------------------------- pages

const ONE = [1, 0, 0, 1, 0, 0];
const times = ([a, b, c, d, e, f], [g, h, i, j, k, l]) => [
  a * g + b * i,
  a * h + b * j,
  c * g + d * i,
  c * h + d * j,
  e * g + f * i + k,
  e * h + f * j + l,
];

/** Collects letters and decides from their places where words and lines end. */
class Pen {
  text = [];
  lost = 0; // letters whose meaning the file does not tell
  known = 0;
  hidden = [];
  pictures = 0;
  size = 0;
  #end;

  put(text, start, end, size, isHidden) {
    if (!text) {
      if (this.#end) [this.#end.x, this.#end.y] = end;
      return;
    }
    if (this.#end) {
      const { x, y, size: before, dx, dy, last } = this.#end;
      const height = Math.max(size, before) || 1;
      const [mx, my] = [start[0] - x, start[1] - y];
      const [along, across] = [mx * dx + my * dy, Math.abs(mx * dy - my * dx)];
      if (across > height * 0.5) this.#add(across > height * 1.9 ? "\n\n" : "\n");
      else if (along < -height * 1.5) this.#add("\n");
      else if (along > height * 0.17 && !/\s$/.test(last) && !/^\s/.test(text))
        this.#add(along > height * 2.5 ? "   " : " ");
    }
    this.#add(text);
    if (isHidden && this.hidden.length < 300) this.hidden.push(text);
    const [mx, my] = [end[0] - start[0], end[1] - start[1]];
    const length = Math.hypot(mx, my);
    this.#end = {
      x: end[0],
      y: end[1],
      size,
      dx: length ? mx / length : 1,
      dy: length ? my / length : 0,
      last: text,
    };
  }

  #add(text) {
    this.text.push(text);
    this.size += text.length;
  }
}

const newState = () => ({
  matrix: ONE,
  font: undefined,
  size: 1,
  letterGap: 0,
  wordGap: 0,
  stretch: 1,
  lead: 0,
  rise: 0,
  mode: 0,
  white: false,
});

async function runPage(file, fonts, content, resources, pen, state, depth, pause, budget) {
  const reader = new Reader(content);
  const stack = [];
  const marks = [];
  let meant; // what a part of the page really says, where its letters alone would not tell
  let [text, start] = [ONE, ONE];
  let values = [];
  const number = (i) => (Number.isFinite(values[i]) ? values[i] : 0);
  const newLine = (x, y) => (text = start = times([1, 0, 0, 1, x, y], start));
  const show = (bytes) => {
    if (!Buffer.isBuffer(bytes) || !state.font) return;
    const { font, size, stretch } = state;
    const place = times(text, state.matrix);
    let [said, moved] = ["", 0];
    for (const code of font.split(bytes)) {
      if (said.length > MOST_TEXT) break;
      const letter = meant ? "" : font.letter(code);
      if (letter === undefined) pen.lost++;
      else pen.known++;
      said += letter ?? "\ufffd";
      moved +=
        (font.width(code) * size + state.letterGap + (code === font.space ? state.wordGap : 0)) * stretch;
    }
    if (meant) [said, meant.text] = [meant.text, ""];
    text = times([1, 0, 0, 1, moved, 0], text);
    const height = Math.hypot(place[2], place[3]) * Math.abs(size);
    const at = (matrix) => [state.rise * matrix[2] + matrix[4], state.rise * matrix[3] + matrix[5]];
    const isHidden = state.mode === 3 || state.mode === 7 || state.white || height < 1;
    pen.put(said, at(place), at(times(text, state.matrix)), height, isHidden && said.trim());
  };
  const isWhite = () =>
    values.length >= 1 &&
    values.every((value) => typeof value !== "number" || value > 0.98) &&
    values.some((value) => typeof value === "number") &&
    values.length !== 4;
  for (let turn = 1; budget.steps > 0 && pen.size < MOST_TEXT; turn++) {
    const before = reader.at;
    const value = reader.next();
    const size = reader.at - before;
    budget.steps -= 1 + (size >> 2);
    if (turn % 1000 === 0 || size > 10_000) await pause();
    if (value === undefined) return;
    if (!(value instanceof Word)) {
      if (values.length < 40) values.push(value);
      continue;
    }
    switch (value.text) {
      case "q":
        if (stack.length < 500) stack.push({ ...state });
        break;
      case "Q":
        if (stack.length) state = stack.pop();
        break;
      case "cm":
        state.matrix = times([0, 1, 2, 3, 4, 5].map(number), state.matrix);
        break;
      case "BT":
        text = start = ONE;
        break;
      case "Tf": {
        const key = values[0];
        const place = file.dictionary(resources.Font)[String(key).slice(1)];
        const id = place instanceof Ref ? place.number : place;
        if (place !== undefined && !fonts.has(id)) {
          const font = await readFont(file, place, budget);
          await pause();
          if ((budget.held += font.held) > FONTS_HELD) {
            fonts.clear();
            budget.held = font.held;
          }
          fonts.set(id, font);
        }
        state.font = fonts.get(id) ?? {
          split: (bytes) => [...bytes],
          letter: (code) => WINDOWS[code],
          width: PLAIN_WIDTH,
          space: 32,
        };
        state.size = number(1);
        break;
      }
      case "Tc":
        state.letterGap = number(0);
        break;
      case "Tw":
        state.wordGap = number(0);
        break;
      case "Tz":
        state.stretch = number(0) / 100 || 1;
        break;
      case "TL":
        state.lead = number(0);
        break;
      case "Ts":
        state.rise = number(0);
        break;
      case "Tr":
        state.mode = number(0);
        break;
      case "Td":
        newLine(number(0), number(1));
        break;
      case "TD":
        state.lead = -number(1);
        newLine(number(0), number(1));
        break;
      case "Tm":
        text = start = [0, 1, 2, 3, 4, 5].map(number);
        break;
      case "T*":
        newLine(0, -state.lead);
        break;
      case "Tj":
        show(values[0]);
        break;
      case "'":
        newLine(0, -state.lead);
        show(values[0]);
        break;
      case '"':
        [state.wordGap, state.letterGap] = [number(0), number(1)];
        newLine(0, -state.lead);
        show(values[2]);
        break;
      case "TJ":
        for (const [i, one] of Array.isArray(values[0]) ? values[0].entries() : []) {
          budget.steps -= 4;
          if (i % 5000 === 4999) await pause();
          if (typeof one === "number")
            text = times([1, 0, 0, 1, (-one / 1000) * state.size * state.stretch, 0], text);
          else show(one);
        }
        break;
      case "BMC":
      case "BDC": {
        const traits = isDictionary(values[1])
          ? values[1]
          : file.dictionary(file.dictionary(resources.Properties)[String(values[1]).slice(1)]);
        if (marks.length < 1000) marks.push(meant);
        if (traits.ActualText !== undefined) meant = { text: plainText(file.get(traits.ActualText)) };
        break;
      }
      case "EMC":
        meant = marks.pop();
        break;
      case "g":
      case "rg":
      case "sc":
      case "scn":
        state.white = isWhite();
        break;
      case "k":
        state.white = values.length === 4 && values.every((one) => one === 0);
        break;
      case "BI": {
        // The bytes of a small picture stand between the commands.
        while (reader.at < content.length) {
          const next = reader.next();
          if (next === undefined || (next instanceof Word && next.text === "ID")) break;
        }
        let end = content.indexOf("EI", reader.at);
        while (
          end >= 0 &&
          !(
            /\s/.test(String.fromCharCode(content[end - 1])) &&
            /[\s]/.test(String.fromCharCode(content[end + 2] ?? 32))
          )
        )
          end = content.indexOf("EI", end + 2);
        reader.at = end < 0 ? content.length : end + 2;
        pen.pictures++;
        break;
      }
      case "Do": {
        const place = file.dictionary(resources.XObject)[String(values[0]).slice(1)];
        const form = file.dictionary(place);
        if (form.Subtype === "/Image") pen.pictures++;
        if (form.Subtype === "/Form" && depth < 8 && budget.forms-- > 0) {
          const { bytes } = await file.data(place);
          const matrix = file.list(form.Matrix).map((one) => file.get(one));
          await runPage(
            file,
            fonts,
            bytes,
            form.Resources ? file.dictionary(form.Resources) : resources,
            pen,
            {
              ...state,
              matrix:
                matrix.length === 6 && matrix.every(Number.isFinite)
                  ? times(matrix, state.matrix)
                  : state.matrix,
            },
            depth + 1,
            pause,
            budget,
          );
        }
        break;
      }
    }
    values = [];
  }
}

/** All pages in order. A tree that is damaged or goes in circles is no problem. */
async function findPages(file, pause) {
  const pages = [];
  const seen = new Set();
  let visits = 0;
  const walk = (value, inherited, depth) => {
    if (value instanceof Ref) {
      if (seen.has(value.number)) return;
      seen.add(value.number);
    }
    if (depth > 50 || pages.length >= 20_000) return;
    const { Type, Kids, Contents, Resources = inherited } = file.dictionary(value);
    if (!Kids && (Type === "/Page" || Contents)) pages.push({ Contents, Resources });
    for (const kid of file.list(Kids)) {
      if (++visits > MOST_VISITS) return;
      walk(kid, Resources, depth + 1);
    }
  };
  walk(file.dictionary(file.trailer.Root).Pages, undefined, 0);
  if (pages.length) return pages;
  for (const number of file.numbers.sort((a, b) => a - b)) {
    const { Type, Contents, Resources } = file.dictionary(new Ref(number));
    if (Type === "/Page" && pages.length < 20_000) pages.push({ Contents, Resources });
    await pause();
  }
  return pages;
}

async function pageText(file, fonts, page, pause, budget) {
  const pen = new Pen();
  const parts = [];
  let size = 0;
  for (const content of file.isStream(page.Contents) ? [page.Contents] : file.list(page.Contents)) {
    if ((budget.steps -= 200) <= 0) break;
    const { bytes } = await file.data(content);
    parts.push(bytes, Buffer.from("\n"));
    if ((size += bytes.length) > PAGE) break;
  }
  await runPage(
    file,
    fonts,
    Buffer.concat(parts),
    file.dictionary(page.Resources),
    pen,
    newState(),
    0,
    pause,
    budget,
  );
  const text = trimLines(lines(pen.text.join("")).replace(/\ufffd[\ufffd\s]{2,}/g, " [unreadable] "))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, pen };
}

// ----------------------------------------------------------------- risks

const ACTIONS = {
  __proto__: null,
  "/Launch": "It can start a program",
  "/SubmitForm": "It sends what is typed into it",
  "/ImportData": "It loads form data from a file",
  "/GoToR": "It opens another file",
  "/GoToE": "It opens a file that is packed inside",
  "/RichMediaExecute": "It plays media with scripts",
};

/** Everything in the file that can act by itself or leads somewhere else. */
async function findRisks(file, pause) {
  const [scripts, links, actions, attachments, kinds] = [[], new Set(), new Map(), new Map(), new Set()];
  const visit = (value, depth = 0) => {
    if (
      depth > 30 ||
      value === null ||
      typeof value !== "object" ||
      Buffer.isBuffer(value) ||
      value instanceof Ref
    )
      return;
    if (Array.isArray(value)) return value.forEach((one) => visit(one, depth + 1));
    if (value.JS !== undefined && scripts.length < 50) scripts.push(value.JS);
    if (value.S === "/URI" && links.size < 5000) links.add(line(plainText(file.get(value.URI), 300), 300));
    if (ACTIONS[value.S] && !actions.has(value.S)) {
      const target = file.get(value.F ?? value.Win);
      const name = isDictionary(target)
        ? [plainText(file.get(target.UF ?? target.F), 200), plainText(file.get(target.P), 200)]
            .filter(Boolean)
            .join(" ")
        : plainText(target, 200);
      actions.set(value.S, `${ACTIONS[value.S]}${name ? `: ${line(name, 200)}` : ""} (${value.S.slice(1)}).`);
    }
    if (value.EF && attachments.size < 200)
      attachments.set(
        plainText(file.get(value.UF ?? value.F), 200) || "without a name",
        file.dictionary(value.EF),
      );
    if (value.XFA) kinds.add("It contains an XFA form, which can hold scripts.");
    if (value.Subtype === "/RichMedia" || value.Subtype === "/Screen" || value.Subtype === "/3D")
      kinds.add("It contains media or 3D content.");
    if (value.Type === "/Sig" && value.ByteRange) kinds.add("It is signed (not checked).");
    for (const one of Object.values(value)) visit(one, depth + 1);
  };
  for (const number of file.numbers) {
    visit(file.get(new Ref(number)));
    await pause();
  }
  const root = file.dictionary(file.trailer.Root);
  const opens = file.dictionary(root.OpenAction);
  const risks = [];
  if (scripts.length) {
    const codes = [];
    for (const script of scripts.slice(0, 5))
      codes.push(
        file.isStream(script)
          ? (await file.data(script)).bytes.toString("latin1")
          : plainText(file.get(script)),
      );
    risks.push(
      `It contains JavaScript (${many(scripts.length, "script")}). ${codes.map((code) => `"${line(code, 600)}"`).join(" ")}`,
    );
  }
  if (opens.S && opens.S !== "/GoTo")
    risks.push(`It does something by itself when it is opened (${line(opens.S.slice(1), 40)}).`);
  if (root.AA) risks.push("It has actions that start by themselves (AA).");
  risks.push(...actions.values());
  for (const [name, places] of [...attachments].slice(0, 20)) {
    const place = places.UF ?? places.F;
    const { bytes } = file.isStream(place) ? await file.data(place) : { bytes: Buffer.alloc(0) };
    risks.push(
      `A file is packed inside: ${line(name, 120)}, ${many(bytes.length, "byte")}${bytes.length ? `, ${kindOf(inMemory(bytes)).name}` : ""}`,
    );
  }
  return { risks: [...risks, ...kinds], links: [...links].filter(Boolean) };
}

const pdfDate = (text) =>
  text.replace(
    /^D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?.*$/s,
    (_, y, m = "01", d = "01", h = "00", min = "00") => `${y}-${m}-${d} ${h}:${min}`,
  );

/** What the file says about itself. */
async function aboutPdf(file, version) {
  const info = file.dictionary(file.trailer.Info);
  const named = ["Title", "Author", "Subject", "Keywords", "Creator", "Producer"]
    .map((key) => [key, line(plainText(file.get(info[key])), 300)])
    .filter(([, value]) => value)
    .map(([key, value]) => `${key}: ${value}`);
  const dates = [
    ["Created", info.CreationDate],
    ["Changed", info.ModDate],
  ]
    .map(([key, value]) => [key, line(pdfDate(plainText(file.get(value))), 40)])
    .filter(([, value]) => value)
    .map(([key, value]) => `${key}: ${value}`);
  const metadata = file.dictionary(file.trailer.Root).Metadata;
  const xmp = file.isStream(metadata)
    ? xmpFacts((await file.data(metadata)).bytes.toString("utf8")).filter(
        (fact) => !named.some((known) => known.includes(fact.slice(fact.indexOf(": ") + 2))),
      )
    : [];
  return [
    `PDF version ${version}${file.isEncrypted && !file.isLocked ? ", encrypted but it opens without a password" : ""}`,
    ...named,
    ...dates,
    ...xmp.slice(0, 10),
    ...(file.revisions > 1
      ? [`Saved ${count(file.revisions)} times without cleaning up: older versions may still be in the file`]
      : []),
  ];
}

const versionOf = (source) =>
  source
    .slice(0, 1100)
    .toString("latin1")
    .match(/%PDF-(\d\.\d)/)?.[1] ?? "unknown";

/** Only the facts, for inspect_file. -> [text] */
export async function pdfFacts(source, pause) {
  const file = await PdfFile.read(source, pause);
  return [
    ...(await aboutPdf(file, versionOf(source))),
    ...(file.isLocked
      ? ["It is encrypted and needs a password."]
      : [many((await findPages(file, pause)).length, "page")]),
  ];
}

/** -> { kind, about, risks, links, text } */
export async function readPdf(source, pause) {
  const file = await PdfFile.read(source, pause);
  if (file.isLocked)
    return {
      kind: "PDF document",
      about: [`PDF version ${versionOf(source)}`],
      risks: ["It is encrypted and needs a password. Nothing in it can be read without one."],
      links: [],
      text: "",
    };
  const pages = await findPages(file, pause);
  const [fonts, texts, scans, unreadable, hidden] = [new Map(), [], [], [], []];
  const budget = { steps: MOST_STEPS, forms: 20_000, held: 0 };
  let size = 0;
  for (const [i, page] of pages.entries()) {
    const { text, pen } = await pageText(file, fonts, page, pause, budget);
    if (!text && pen.pictures) scans.push(i + 1);
    if (pen.lost > 20 && pen.lost > pen.known / 3) unreadable.push(i + 1);
    if (!pen.pictures) hidden.push(...pen.hidden.slice(0, 50));
    texts.push(`--- Page ${i + 1} ---\n${text}`);
    size += text.length;
    if (size > MOST_TEXT || budget.steps <= 0) break;
    await pause();
  }
  const { risks, links } = await findRisks(file, pause);
  const fields = formFields(file);
  const numbers = (list) => `${some(list.map(String), 12).join(", ")}`;
  const notes = [
    ...(scans.length
      ? [
          `${scans.length === pages.length ? "Every page is" : `${many(scans.length, "page is", "pages are")} only`} a picture without text, probably a scan (${numbers(scans)}). Reading it needs text recognition or a model that sees pictures.`,
        ]
      : []),
    ...(unreadable.length
      ? [
          `On ${unreadable.length === 1 ? "page" : "pages"} ${numbers(unreadable)} the fonts do not say which letters they show, so the text there is incomplete.`,
        ]
      : []),
    ...(budget.steps <= 0 || file.isCut
      ? [
          "Reading everything in it would take far too much work, so parts of it are missing here. Files that are made to stop a reader look like this.",
        ]
      : texts.length < pages.length
        ? [`Only the first ${count(texts.length)} pages were read.`]
        : []),
  ];
  const unseen = line(hidden.join(" "), 300);
  return {
    kind: "PDF document",
    about: [...(await aboutPdf(file, versionOf(source))), many(pages.length, "page"), ...notes],
    risks: [
      ...risks,
      ...(unseen.length > 15
        ? [`Some text cannot be seen on the page, because it is invisible, white or tiny: "${unseen}"`]
        : []),
    ],
    links,
    text: [...texts, ...(fields.length ? [`--- Form fields ---\n${fields.join("\n")}`] : [])].join("\n\n"),
  };
}

/** What was typed into a form. */
function formFields(file) {
  const found = [];
  const seen = new Set();
  let visits = 0;
  const walk = (value, name, depth) => {
    if (
      depth > 20 ||
      found.length > 2000 ||
      ++visits > MOST_VISITS ||
      (value instanceof Ref && seen.has(value.number))
    )
      return;
    if (value instanceof Ref) seen.add(value.number);
    const field = file.dictionary(value);
    const own = [name, line(plainText(file.get(field.T), 100), 100)].filter(Boolean).join(".");
    const text = line(plainText(file.get(field.V), 1000), 1000);
    if (text) found.push(`${own}: ${text}`);
    for (const kid of file.list(field.Kids)) walk(kid, own, depth + 1);
  };
  for (const field of file.list(file.dictionary(file.dictionary(file.trailer.Root).AcroForm).Fields))
    walk(field, "", 0);
  return found;
}
