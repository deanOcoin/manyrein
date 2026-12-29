// Reads pages and scripts of a target: links, forms, API calls, and where in a page a piece
// of text ended up. Pages are untrusted input. The scanner makes a single pass from start to
// end like a browser, so no page can slow it down.

// The content of these elements is plain text up to the end tag.
const RAW = new Map(
  ["script", "style", "textarea", "title", "iframe", "xmp", "noembed", "noframes"].map((name) => [
    name,
    new RegExp(`</${name}(?=[\\s/>])`, "gi"),
  ]),
);
const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

const decodeEntities = (text) =>
  text.replace(
    /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos|nbsp));?/gi,
    (all, hex, number, name) => {
      if (name) return NAMED[name.toLowerCase()];
      const code = hex ? parseInt(hex, 16) : Number(number);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    },
  );

const isSpace = (c) => c === " " || c === "\n" || c === "\t" || c === "\r" || c === "\f";

/**
 * Reads the attributes of a tag, starting right after its name.
 * -> { attributes: [{ name, start, end, quote }], end }
 */
function readTag(html, at) {
  const attributes = [];
  let i = at;
  while (i < html.length) {
    while (isSpace(html[i]) || html[i] === "/") i++;
    if (i >= html.length || html[i] === ">") break;
    const from = i++;
    while (i < html.length && !isSpace(html[i]) && !"/>=".includes(html[i])) i++;
    const attribute = {
      name: html.slice(from, Math.min(i, from + 60)).toLowerCase(),
      start: i,
      end: i,
      quote: "",
    };
    while (isSpace(html[i])) i++;
    if (html[i] === "=") {
      i++;
      while (isSpace(html[i])) i++;
      if (html[i] === '"' || html[i] === "'") {
        const end = html.indexOf(html[i], i + 1);
        Object.assign(attribute, { start: i + 1, end: end < 0 ? html.length : end, quote: html[i] });
        i = attribute.end + 1;
      } else {
        attribute.start = i;
        while (i < html.length && !isSpace(html[i]) && html[i] !== ">") i++;
        attribute.end = i;
      }
    }
    if (attributes.length < 200) attributes.push(attribute);
  }
  return { attributes, end: Math.min(i + 1, html.length) };
}

/**
 * Yields the parts of a page in order with their positions:
 * { kind: "text" | "comment" | "tag" | "raw" | "markup", start, end, … }
 */
function* piecesOf(html) {
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open !== at) yield { kind: "text", start: at, end: open < 0 ? html.length : open };
    if (open < 0) return;
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      yield { kind: "comment", start: open + 4, end: end < 0 ? html.length : end };
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    const isEnd = html[open + 1] === "/";
    const from = open + (isEnd ? 2 : 1);
    if (!/[a-z]/i.test(html[from] ?? "")) {
      const end = isEnd || html[from] === "!" || html[from] === "?" ? html.indexOf(">", from) : open; // <!doctype>, or just a "<" in a text
      at = end < 0 ? html.length : end + 1;
      yield { kind: end === open ? "text" : "markup", start: open, end: at };
      continue;
    }
    let i = from;
    while (i < html.length && !isSpace(html[i]) && html[i] !== "/" && html[i] !== ">") i++;
    const name = html.slice(from, Math.min(i, from + 60)).toLowerCase();
    const { attributes, end } = readTag(html, i);
    yield { kind: "tag", name, isEnd, attributes, start: open, end };
    at = end;
    const close = !isEnd && RAW.get(name);
    if (!close) continue;
    close.lastIndex = at;
    const stop = close.exec(html)?.index ?? html.length;
    yield { kind: "raw", name, start: at, end: stop };
    at = stop;
  }
}

const valuesOf = (html, attributes) =>
  new Map(
    attributes
      .map(({ name, start, end }) => [name, decodeEntities(html.slice(start, Math.min(end, start + 5000)))])
      .reverse(),
  ); // the first of two duplicates counts

const resolve = (href, base) => {
  const url = href && URL.parse(href.trim(), base);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.href.length > 2000)
    return undefined;
  url.hash = "";
  return url.href;
};

const TELLS =
  /\b(?:to-?do|fix-?me|hack|bug|passw(?:or)?d|secret|credentials?|api[ _-]?key|token|admin|debug|staging|internal|removed?|backup|disabled|deprecated|temporary|version|sql|database)\b|(?:^|[\s"'=(])\/[\w-]{2,40}|https?:\/\//i;

/**
 * Collects everything of interest on a page.
 * -> { title, generator, policy, links: URL -> link text, scripts, code,
 *   forms: [{ method, action, fields }], calls: [{ method, path }], comments }
 */
export function readPage(html, address) {
  const page = {
    title: "",
    generator: "",
    policy: "",
    links: new Map(),
    scripts: new Set(),
    code: [],
    forms: [],
    calls: [],
    comments: [],
  };
  let [base, form, open] = [address, undefined, undefined];
  const link = (href, label = "") => {
    const url = resolve(href, base);
    if (url && page.links.size < 2000)
      page.links.set(url, `${page.links.get(url) ?? ""} ${label}`.slice(0, 500));
    return url;
  };
  for (const { kind, name, isEnd, attributes, start, end } of piecesOf(html)) {
    if (kind === "comment") {
      const text = html
        .slice(start, Math.min(end, start + 1000))
        .replace(/\s+/g, " ")
        .trim();
      if (text && page.comments.length < 100 && !/^\[if |^<!\[endif/i.test(text) && TELLS.test(text))
        page.comments.push(text);
    }
    if (kind === "raw" && name === "title")
      page.title ||= decodeEntities(html.slice(start, Math.min(end, start + 1000)))
        .replace(/\s+/g, " ")
        .trim();
    if (kind === "raw" && name === "script" && end > start) page.code.push(html.slice(start, end));
    if (kind === "text" && open && end - start < 30) link(open, html.slice(start, end)); // a short link text says what the link does
    if (kind !== "tag") continue;
    if (isEnd) {
      if (name === "form") form = undefined;
      if (name === "a") open = undefined;
      continue;
    }
    const has = valuesOf(html, attributes);
    if (name === "base" && has.get("href")) base = resolve(has.get("href"), address) ?? base;
    if (name === "a" || name === "area") {
      const asksFirst = has.has("data-confirm") || /\bconfirm\(/.test(has.get("onclick"));
      open = link(
        has.get("href"),
        [...["title", "aria-label", "class", "id"].map((key) => has.get(key)), asksFirst && "delete"]
          .filter(Boolean)
          .join(" "),
      );
    }
    if (name === "iframe" || name === "frame" || name === "embed") link(has.get("src"));
    if (name === "img" && has.get("src")?.includes("?")) link(has.get("src")); // a generated image, so its URL takes parameters
    if (
      name === "link" &&
      !/stylesheet|icon|preconnect|dns-prefetch|preload|prefetch|preinit/i.test(has.get("rel") ?? "")
    )
      link(has.get("href"));
    if (name === "script" || (name === "link" && /modulepreload/i.test(has.get("rel") ?? ""))) {
      const script = resolve(has.get("src") ?? has.get("href"), base);
      if (script && page.scripts.size < 200) page.scripts.add(script);
    }
    if (name === "meta") {
      const content = has.get("content") ?? "";
      if (/^generator$/i.test(has.get("name") ?? "")) page.generator ||= content.slice(0, 80);
      if (/^refresh$/i.test(has.get("http-equiv") ?? ""))
        link(/url\s{0,5}=\s{0,5}["']?([^"']{1,1000})/i.exec(content)?.[1]);
      if (/^content-security-policy$/i.test(has.get("http-equiv") ?? "")) page.policy ||= content;
    }
    if (name === "form" && page.forms.length < 100) {
      form = {
        method: /^(?:post|dialog)$/i.test(has.get("method") ?? "") ? has.get("method").toUpperCase() : "GET",
        action: resolve(has.get("action") || base, base),
        fields: [],
      };
      page.forms.push(form);
    }
    if (
      ["input", "select", "textarea", "button"].includes(name) &&
      has.get("name") &&
      form?.fields.length < 100
    ) {
      form.fields.push({
        name: has.get("name").slice(0, 80),
        type: name === "input" ? (has.get("type") || "text").slice(0, 20) : name,
      });
    }
    // htmx declares its requests in attributes.
    for (const method of ["get", "post", "put", "patch", "delete"])
      if (has.has(`hx-${method}`))
        page.calls.push({ method: method.toUpperCase(), path: has.get(`hx-${method}`) });
  }
  return page;
}

/** Returns the text a person would read on a page, or the input itself if it is not HTML. */
export function visibleText(text) {
  if (!/^\s*</.test(text)) return text;
  let out = "";
  for (const { kind, name, start, end } of piecesOf(text))
    if (kind === "text" || (kind === "raw" && name === "title")) out += ` ${text.slice(start, end)}`;
  return decodeEntities(out).replace(/\s+/g, " ").trim();
}

// -------------------------------------------------------------- scripts

const STRING = "[\"'`]([^\"'`\\s<>]{1,300})[\"'`]";
/** Patterns for API calls -> [method, path]. The method is empty if it is unknown. */
const CALLS = [
  [
    new RegExp(`\\bfetch\\(\\s{0,20}${STRING}(?:\\s{0,20},\\s{0,20}\\{([^}]{0,400}))?`, "g"),
    ([, path, options = ""]) => [
      /\bmethod["']?\s{0,5}:\s{0,5}["'`](\w{3,8})["'`]/i.exec(options)?.[1] ?? "GET",
      path,
    ],
  ],
  [
    new RegExp(`\\.(get|post|put|patch|delete|head|getJSON)\\(\\s{0,20}${STRING}`, "g"),
    ([, method, path]) => [method === "getJSON" ? "GET" : method, path],
  ],
  [
    new RegExp(`\\.open\\(\\s{0,20}["'\`](\\w{3,8})["'\`]\\s{0,20},\\s{0,20}${STRING}`, "g"),
    ([, method, path]) => [method, path],
  ],
  [
    new RegExp(`\\burl["']?\\s{0,5}:\\s{0,5}${STRING}\\s{0,20},([^{}]{0,200})`, "g"),
    ([, path, more]) => [
      /\b(?:method|type)["']?\s{0,5}:\s{0,5}["'`](GET|POST|PUT|PATCH|DELETE)["'`]/i.exec(more)?.[1] ?? "",
      path,
    ],
  ],
];
const ROUTE =
  /["'`]((?:https?:\/\/[\w.-]{1,100}(?::\d{1,5})?)?\/[\w.~$&(){}+,;=:@%/-]{1,300}(?:\?[^"'`\s<>]{0,200})?)["'`]/g;
export const isAsset = (address) =>
  /\.(?:png|jpe?g|gif|svg|ico|webp|avif|bmp|css|s[ac]ss|less|woff2?|ttf|eot|otf|mp[34]|webm|og[gv]|wav|pdf|vue|tsx?|jsx)$/i.test(
    address.split(/[?#]/)[0],
  );

/** `/notes/${note.id}` -> /notes/{id}, or undefined if it is not a path. */
function asRoute(text) {
  const path = text.replace(/\$?\{[^{}]{0,80}?(\w{1,40})[^\w{}]{0,40}\}/g, "{$1}");
  if (!/^(?:https?:\/\/[^/]+)?\/[\w.~{$@:%-]/.test(path) || !/[a-z]/i.test(path) || path.includes("/>"))
    return undefined;
  return isAsset(path) || /\.m?js(?:\?|$)/.test(path) ? undefined : path;
}

/**
 * Finds the endpoints that a script uses.
 * -> { calls: [{ method, path }], sockets: [addresses], map: "app.js.map" }
 */
export function readScript(code) {
  const text = code.slice(0, 4_000_000);
  const calls = new Map(); // path -> methods, "" if unknown
  const add = (method, path) => {
    const route = asRoute(path);
    if (!route || (calls.size >= 1000 && !calls.has(route))) return;
    calls.set(route, (calls.get(route) ?? new Set()).add(method.toUpperCase()));
  };
  for (const [pattern, read] of CALLS) for (const match of text.matchAll(pattern)) add(...read(match));
  for (const [, path] of text.matchAll(ROUTE)) if (!calls.has(asRoute(path))) add("", path);
  return {
    calls: [...calls].flatMap(([path, methods]) =>
      [...methods].filter((method) => method || methods.size === 1).map((method) => ({ method, path })),
    ),
    sockets: [
      ...new Set([...text.matchAll(/["'`](wss?:\/\/[^"'`\s<>]{1,200})["'`]/g)].map(([, url]) => url)),
    ].slice(0, 20),
    map: /\/[/*][#@]\s{0,5}sourceMappingURL=([^\s*"']{1,300})/.exec(text.slice(-5000))?.[1],
  };
}

export const isApi = (path) =>
  /(?:^|\/)(?:api|rest|graphql|gql|rpc|ajax|json|v\d{1,2}|internal|admin|auth|oauth2?|webhooks?)(?:[/?.]|$)/i.test(
    path,
  );

/** Finds the e-mail addresses in a text, to count them. */
export function mailsIn(text) {
  const found = new Set();
  for (
    let at = text.indexOf("@"), looked = 0;
    at >= 0 && looked < 5000;
    at = text.indexOf("@", at + 1), looked++
  ) {
    const [name] = /[\w.+-]{1,64}$/.exec(text.slice(Math.max(0, at - 64), at)) ?? [];
    const [host] = /^@(?:[\w-]{1,63}\.){1,4}[a-z]{2,10}\b/i.exec(text.slice(at, at + 200)) ?? [];
    if (name && host) found.add((name + host).toLowerCase());
  }
  return found;
}

// ---------------------------------------------------- where a text ended up

/**
 * Removes the value that was sent from a text, in every encoding a page may use for it, so
 * that two answers can be compared.
 */
export function without(text, value) {
  if (value.length < 4) return text; // too short to be found reliably
  const html = value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const forms = [
    value,
    html,
    encodeURI(value.toWellFormed()),
    encodeURIComponent(value.toWellFormed()),
    JSON.stringify(value).slice(1, -1),
  ];
  for (const [double, single] of [
    ["&quot;", "&#39;"],
    ["&quot;", "&#x27;"],
    ["&quot;", "&#039;"],
    ["&#34;", "&#39;"],
    ["&quot;", "'"],
  ])
    forms.push(html.replaceAll('"', double).replaceAll("'", single));
  for (const form of new Set(forms)) text = text.replaceAll(form, "");
  return text;
}

/** Returns the kind of quote around a position in a script, "" if there is none, or "comment". */
function quoteAt(code, at) {
  let quote = "";
  for (let i = 0; i < at; i++) {
    const c = code[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "/" && (code[i + 1] === "/" || code[i + 1] === "*")) {
      const end = code.indexOf(code[i + 1] === "/" ? "\n" : "*/", i + 2);
      if (end < 0 || end >= at) return "comment";
      i = end;
    } else if (
      c === "/" &&
      /(?:^|[(,=:[!&|?{};+*~^<>%-]|\breturn)\s{0,10}$/.test(code.slice(Math.max(0, i - 20), i))
    ) {
      // A regex such as /["']/ can contain quotes that do not start a string.
      const pattern = /^\/(?:[^\\/[\n]|\\.|\[(?:[^\]\\\n]|\\.){0,100}\]){1,200}\//.exec(
        code.slice(i, i + 200),
      );
      if (pattern) i += pattern[0].length - 1;
    }
  }
  return quote;
}

const ADDRESSES = {
  href: ["a", "area", "base"],
  src: ["iframe", "frame", "embed", "script"],
  action: ["form"],
  formaction: ["button", "input"],
  data: ["object"],
};

/**
 * Describes the context of a position in a page.
 * -> { where: "text" | "comment" | "script" | "attribute" | "tag" | the name of a raw
 * element, … }
 */
export function placeOf(html, at) {
  for (const { kind, name, attributes, start, end } of piecesOf(html)) {
    if (at >= end) continue;
    if (kind === "raw")
      return name === "script"
        ? { where: "script", quote: quoteAt(html.slice(start, end), at - start) }
        : { where: name };
    if (kind !== "tag") return { where: kind === "markup" ? "tag" : kind };
    const attribute = attributes.find((one) => at >= one.start && at < one.end);
    if (!attribute) return { where: "tag", tag: name };
    const { name: key, quote } = attribute;
    const before = decodeEntities(html.slice(attribute.start, at));
    return {
      where: "attribute",
      tag: name,
      attribute: key,
      quote,
      isAddress: !before.trim() && Boolean(ADDRESSES[key]?.includes(name)),
      ...(key.startsWith("on") && { inner: quoteAt(before, before.length) }),
    };
  }
  return { where: "text" };
}
