// A tokenizer for XML and HTML that builds no tree. Entities defined in a DOCTYPE are never
// expanded and nothing external is ever loaded.
const LONGEST_TAG = 200_000;

const ENTITIES = {
  __proto__: null, // names come from the file, so nothing may be inherited
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "©",
  reg: "®",
  trade: "™",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bdquo: "„",
  sbquo: "‚",
  laquo: "«",
  raquo: "»",
  bull: "•",
  middot: "·",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  sect: "§",
  para: "¶",
  deg: "°",
  plusmn: "±",
  times: "×",
  divide: "÷",
  frac12: "½",
  frac14: "¼",
  larr: "←",
  rarr: "→",
  auml: "ä",
  ouml: "ö",
  uuml: "ü",
  Auml: "Ä",
  Ouml: "Ö",
  Uuml: "Ü",
  szlig: "ß",
  eacute: "é",
  egrave: "è",
  ecirc: "ê",
  agrave: "à",
  aacute: "á",
  acirc: "â",
  atilde: "ã",
  aring: "å",
  aelig: "æ",
  ccedil: "ç",
  iacute: "í",
  icirc: "î",
  ntilde: "ñ",
  oacute: "ó",
  ocirc: "ô",
  otilde: "õ",
  oslash: "ø",
  oelig: "œ",
  uacute: "ú",
  ucirc: "û",
  ugrave: "ù",
  Eacute: "É",
  Agrave: "À",
  Ccedil: "Ç",
  Ntilde: "Ñ",
  Oslash: "Ø",
  Aring: "Å",
  zwnj: "",
  zwj: "",
  shy: "",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  sol: "/",
  colon: ":",
  lpar: "(",
  rpar: ")",
  Tab: "\t",
  NewLine: "\n",
};
const letter = (code) =>
  code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code < 0xe000) ? String.fromCodePoint(code) : "\ufffd";

export const decodeEntities = (text) =>
  text.includes("&")
    ? text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z][a-z0-9]{1,30}));/gi, (all, code, number, name) =>
        name
          ? (ENTITIES[name] ?? ENTITIES[name.toLowerCase()] ?? all)
          : letter(code ? parseInt(code, 16) : +number),
      )
    : text;

/**
 * Finds the end of a tag. A ">" inside a quoted value does not count. A "<" outside of
 * quotes means the tag is never closed.
 */
function tagEnd(text, from) {
  const end = Math.min(text.length, from + LONGEST_TAG);
  for (let i = from; i < end; i++) {
    const c = text.charCodeAt(i);
    if (c === 62) return i;
    if (c === 60) return -1;
    if ((c === 34 || c === 39) && text.charCodeAt(i - 1) === 61) {
      const close = text.indexOf(text[i], i + 1);
      if (close < 0 || close > end) return -1;
      i = close;
    }
  }
  return -1;
}

const ATTRIBUTE =
  /(?<=[\s"'/]|^)([^\s=/"'<>]{1,200})\s{0,10}=\s{0,10}(?:"([^"]*)"|'([^']*)'|([^\s"'>]{1,2000}))/g;

function attributesOf(tag) {
  const out = { __proto__: null };
  for (const [, name, double, single, bare] of tag.matchAll(ATTRIBUTE))
    out[name] ??= decodeEntities(double ?? single ?? bare);
  return out;
}

/**
 * Yields { text }, { comment } and { tag, full, close, empty, attributes }. `tag` is the
 * name without its namespace prefix, `full` includes it.
 */
export function* xmlTokens(text) {
  let at = 0;
  while (at < text.length) {
    const open = text.indexOf("<", at);
    if (open !== at) yield { text: decodeEntities(text.slice(at, open < 0 ? undefined : open)) };
    if (open < 0) return;
    const next = text[open + 1];
    if (next === "!" || next === "?") {
      const [start, stop] = text.startsWith("<!--", open)
        ? [open + 4, "-->"]
        : text.startsWith("<![CDATA[", open)
          ? [open + 9, "]]>"]
          : [open + 2, ">"];
      let end = text.indexOf(stop, start);
      if (stop === ">") {
        const inner = text.slice(start, Math.min(end, start + 2000)).indexOf("["); // a DOCTYPE can contain its own list of entities, which is skipped
        if (inner >= 0) end = text.indexOf("]>", start + inner) + 1 || text.length;
      }
      if (end < 0) end = text.length;
      if (stop === "]]>") yield { text: text.slice(start, end) };
      if (stop === "-->") yield { comment: text.slice(start, end) };
      at = end + stop.length;
      continue;
    }
    const end = /[A-Za-z_/]/.test(next ?? "") ? tagEnd(text, open + 1) : -1;
    if (end < 0) {
      yield { text: "<" };
      at = open + 1;
      continue;
    }
    const close = next === "/";
    const body = text.slice(open + (close ? 2 : 1), end);
    const full = body.match(/^[^\s/>]{0,200}/)[0];
    yield {
      full,
      tag: full.slice(full.indexOf(":") + 1),
      close,
      empty: body.endsWith("/"),
      get attributes() {
        return attributesOf(body.slice(full.length));
      },
    };
    at = end + 1;
  }
}

/** The value of an attribute, ignoring its namespace prefix. */
export const attribute = (attributes, name) =>
  attributes[name] ?? Object.entries(attributes).find(([key]) => key.endsWith(`:${name}`))?.[1];

/** The text inside the first element with this name. */
export function textOf(xml, tag) {
  let inside = 0;
  let out = "";
  for (const token of xmlTokens(xml)) {
    if (token.tag === tag && !token.empty) inside += token.close ? -1 : 1;
    if (inside > 0 && token.text) out += token.text;
    if (token.tag === tag && inside <= 0) return out.trim();
  }
  return out.trim();
}
