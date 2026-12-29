// Converts web pages to text a model can read. Pages are untrusted input, so this is a small
// single-pass scanner that no page can slow down.
const SKIP = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "iframe",
  "canvas",
  "object",
  "select",
  "button",
  "nav",
  "footer",
  "aside",
  "form",
]);
const RAW = new Set(["script", "style", "noscript", "template", "textarea", "title"]);
const VOID = new Set([
  "br",
  "hr",
  "img",
  "input",
  "meta",
  "link",
  "source",
  "wbr",
  "area",
  "base",
  "col",
  "embed",
  "track",
]);
const BLOCK = new Set([
  "p",
  "div",
  "section",
  "article",
  "main",
  "header",
  "ul",
  "ol",
  "table",
  "tr",
  "blockquote",
  "dl",
  "dt",
  "dd",
  "figure",
  "figcaption",
  "address",
  "details",
  "summary",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "pre",
  "li",
]);
const NAMED = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "-",
  hellip: "…",
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"',
  copy: "©",
  reg: "®",
  trade: "™",
  bull: "•",
  middot: "·",
  laquo: "«",
  raquo: "»",
  times: "×",
  rarr: "→",
  larr: "←",
  euro: "€",
  pound: "£",
  deg: "°",
  shy: "",
  zwnj: "",
  zwj: "",
};

export const decodeEntities = (text) =>
  text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));/gi, (all, hex, number, name) => {
    if (name) return NAMED[name] ?? NAMED[name.toLowerCase()] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(number);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code)
      : "";
  });

/** Yields the parts of a page in order: { text } or { tag, attrs, close }. */
export function* piecesOf(html) {
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open < 0) return yield { text: html.slice(at) };
    if (open > at) yield { text: html.slice(at, open) };
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      yield { comment: html.slice(open + 4, end < 0 ? html.length : end) };
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    const name = /^<(\/?)([a-z][a-z0-9:-]{0,40})/i.exec(html.slice(open, open + 44));
    if (!name) {
      const isMarkup = /^<[!?/]/.test(html.slice(open, open + 2));
      const end = isMarkup ? html.indexOf(">", open) : open;
      if (!isMarkup) yield { text: "<" };
      at = end < 0 ? html.length : end + 1;
      continue;
    }
    // Find the end of the tag, ignoring any ">" inside quotes.
    let end = open + name[0].length;
    for (let quote = ""; end < html.length; end++) {
      const c = html[end];
      if (quote) quote = c === quote ? "" : quote;
      else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    const tag = name[2].toLowerCase();
    const attrs = {};
    if (!name[1])
      for (const [, key, a, b, c] of html
        .slice(open + name[0].length, Math.min(end, open + 8000))
        .matchAll(/([^\s=/>"']{1,60})(?:\s{0,9}=\s{0,9}(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g))
        attrs[key.toLowerCase()] ??= decodeEntities(a ?? b ?? c ?? "");
    yield { tag, attrs, close: Boolean(name[1]) };
    at = end + 1;
    if (!name[1] && RAW.has(tag)) {
      // Search from here instead of in a lower-case copy of the page: a copy at every tag would
      // take minutes on a hostile page.
      const ends = new RegExp(`</${tag}`, "gi");
      ends.lastIndex = at;
      const stop = ends.exec(html)?.index ?? -1;
      yield { text: html.slice(at, stop < 0 ? html.length : stop), raw: true };
      at = stop < 0 ? html.length : stop;
    }
  }
}

/** -> { title, text, links }: headings, lists, code and tables as Markdown, without menus and forms. */
export function readHtml(html, base) {
  const lower = html.slice(0, 3_000_000);
  const main = /<(main|article)[\s>]/i.exec(lower);
  const inside = main && lower.slice(main.index);
  const whole = convert(lower, base);
  const best = inside ? convert(inside.slice(0, stopOf(inside, main[1])), base) : whole;
  return {
    title: whole.title,
    links: whole.links,
    text: best.text.length > 400 || best.text.length > whole.text.length / 3 ? best.text : whole.text,
  };
}

const stopOf = (html, tag) => {
  const end = html.toLowerCase().lastIndexOf(`</${tag.toLowerCase()}`);
  return end < 0 ? html.length : end;
};

function convert(html, base) {
  const out = [];
  const links = [];
  const lists = [];
  let title = "";
  let hidden = 0; // nesting depth inside skipped elements
  let hiddenBy = "";
  let pre = 0;
  let link;
  let inTitle = false;
  const absolute = (href) => URL.parse(href, base)?.href;
  const say = (text) => (link ? (link.text += text) : out.push(text));
  const line = (count = 1) => link || out.push("\n".repeat(count));
  for (const { text, raw, tag, attrs, close, comment } of piecesOf(html)) {
    if (comment !== undefined) continue;
    if (text !== undefined) {
      if (inTitle) title ||= decodeEntities(text).replace(/\s+/g, " ").trim();
      else if (!hidden && !raw) say(pre ? decodeEntities(text) : decodeEntities(text).replace(/\s+/g, " "));
      continue;
    }
    if (tag === "title") inTitle = !close;
    if (hidden) {
      if (tag === hiddenBy) hidden += close ? -1 : 1;
      continue;
    }
    if (SKIP.has(tag) && !close) {
      if (!VOID.has(tag)) [hidden, hiddenBy] = [1, tag];
      continue;
    }
    if (tag === "a") {
      if (!close) {
        link = {
          href: /^(?:javascript|data|mailto|tel):/i.test(attrs.href ?? "")
            ? undefined
            : absolute(attrs.href ?? ""),
          text: "",
        };
      } else if (link) {
        const { href, text: words } = link;
        link = undefined;
        const label = words.replace(/\s+/g, " ").trim();
        if (href && label && !href.includes("#")) links.push({ href, text: label });
        out.push(href && label ? `[${label}](${href})` : label);
      }
    } else if (/^h[1-6]$/.test(tag)) close ? line(2) : (line(2), say(`${"#".repeat(+tag[1])} `));
    else if (tag === "br") say("\n");
    else if (tag === "hr") (line(2), say("---"), line(2));
    else if (tag === "img" && attrs.alt?.trim()) say(`(picture: ${attrs.alt.trim().slice(0, 200)})`);
    else if (tag === "pre") ((pre = Math.max(0, pre + (close ? -1 : 1))), line(1), say("```"), line(1));
    else if (tag === "code" && !pre) say("`");
    else if (tag === "ul" || tag === "ol")
      close ? (lists.pop(), line(1)) : (lists.push(tag === "ol" ? 1 : 0), line(1));
    else if (tag === "li" && !close) {
      const n = lists.at(-1);
      line(1);
      say(
        `${"  ".repeat(Math.max(0, Math.min(lists.length, 6) - 1))}${n ? `${lists.splice(-1, 1, n + 1)[0]}.` : "-"} `,
      );
    } else if ((tag === "td" || tag === "th") && close) say(" | ");
    else if (BLOCK.has(tag)) line(tag === "p" || tag === "table" || tag === "blockquote" ? 2 : 1);
  }
  if (link) out.push(link.text);
  // Line by line, because a regex for trailing spaces is slow on a page full of spaces.
  let isCode = false;
  const lines = out
    .join("")
    .split("\n")
    .map((line) => {
      if (line.trim() === "```") isCode = !isCode;
      return isCode || /^[ \t]+-/.test(line) ? line.trimEnd() : line.trim();
    });
  const text = lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, text, links };
}
