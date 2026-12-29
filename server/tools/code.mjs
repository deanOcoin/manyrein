// Answers questions about a code base: what it is made of, where things are defined, who
// calls whom, and which routes it serves. Everything here is based on regexes. That works
// for many languages without setup and never runs the code, but it is not a compiler, and
// the answers say so.
import path from "node:path";
import { No, breather } from "../reach.mjs";
import { asksFor, readJsonc, readToml, readYaml } from "./lockfiles.mjs";

// ------------------------------------------------------------ languages

// id: [name, endings and whole file names, what comments and strings look like, family]
//   "/" // and /* */    "#" # to the end of the line    "-" -- to the end of the line    "<" markup comments
//   "'" '…' is a string, not one letter    "`" `…` is a string    "3" """…"""    "~" strings may span lines
//   "r" /…/ can be a pattern    "h" <<WORD … WORD    "d" configuration or text, not a program
const LANGUAGES = {
  js: ["JavaScript", "js mjs cjs jsx", "/'`r"],
  ts: ["TypeScript", "ts mts cts tsx", "/'`r", "js"],
  vue: ["Vue", "vue", "<", "js"],
  svelte: ["Svelte", "svelte", "<", "js"],
  astro: ["Astro", "astro", "<", "js"],
  html: [
    "HTML and templates",
    "html htm xhtml ejs hbs handlebars mustache njk j2 jinja jinja2 twig liquid erb rhtml jsp jspx cshtml razor aspx ascx pug jade heex eex leex ftl vm gohtml tmpl",
    "<",
  ],
  py: ["Python", "py pyi pyw", "#'3"],
  go: ["Go", "go", "/`"],
  rs: ["Rust", "rs", "/~"],
  java: ["Java", "java", "/3"],
  kt: ["Kotlin", "kt kts", "/3"],
  groovy: ["Groovy", "groovy gradle Jenkinsfile", "/'3", "java"],
  scala: ["Scala", "scala sc", "/3"],
  cs: ["C#", "cs csx", "/3"],
  c: ["C", "c h", "/"],
  cpp: ["C++", "cc cpp cxx c++ hh hpp hxx ipp inl ino cu metal glsl", "/", "c"],
  m: ["Objective-C", "m mm", "/", "c"],
  swift: ["Swift", "swift", "/3"],
  rb: [
    "Ruby",
    "rb rake gemspec ru podspec Rakefile Gemfile Podfile Fastfile Vagrantfile Brewfile",
    "#'`~h/r",
  ],
  php: ["PHP", "php phtml php5 inc", "/#'~h"],
  dart: ["Dart", "dart", "/'3"],
  sol: ["Solidity", "sol", "/'"],
  ex: ["Elixir", "ex exs", "#'3~"],
  erl: ["Erlang", "erl hrl", ""],
  lua: ["Lua", "lua luau", "-'"],
  pl: ["Perl", "pl pm", "#'~h"],
  r: ["R", "r R", "#'~"],
  jl: ["Julia", "jl", "#3~"],
  hs: ["Haskell", "hs", "-"],
  clj: ["Clojure", "clj cljs cljc edn", ""],
  zig: ["Zig", "zig", "/"],
  sh: ["Shell", "sh bash zsh ksh fish bats", "#'~h"],
  ps1: ["PowerShell", "ps1 psm1 psd1", "#'~"],
  bat: ["Batch", "bat cmd", ""],
  sql: ["SQL", "sql psql pgsql plsql", "-'~"],
  proto: ["Protocol Buffers", "proto", "/'"],
  graphql: ["GraphQL", "graphql gql graphqls", "#3"],
  star: ["Starlark", "bzl bazel star BUILD WORKSPACE Tiltfile", "#'3", "py"],
  css: ["CSS", "css scss sass less styl", "/'"],
  nix: ["Nix", "nix", "#"],
  tf: ["Terraform", "tf tfvars hcl", "/#d"],
  make: ["Makefile", "mk mak Makefile makefile GNUmakefile", "#d"],
  just: ["justfile", "just justfile Justfile .justfile", "#d"],
  docker: ["Dockerfile", "dockerfile Dockerfile Containerfile", "#d"],
  cmake: ["CMake", "cmake CMakeLists.txt", "#d"],
  yaml: ["YAML", "yaml yml", "#'d"],
  toml: ["TOML", "toml", "#'d"],
  json: ["JSON", "json jsonc json5 webmanifest", "d"],
  xml: ["XML", "xml plist xaml csproj fsproj vbproj props targets config resx storyboard xib svg", "<d"],
  ini: ["settings", "ini cfg conf cnf properties env editorconfig npmrc htaccess Caddyfile", "#d"],
  md: ["Markdown", "md mdx markdown rst adoc txt", "d"],
};
const BY_ENDING = new Map(
  Object.entries(LANGUAGES).flatMap(([id, [, endings]]) => endings.split(" ").map((ending) => [ending, id])),
);
const BY_SHEBANG = [
  [/\b(?:ba|z|k|da|a)?sh\b/, "sh"],
  [/python/, "py"],
  [/node|deno|bun/, "js"],
  [/ruby/, "rb"],
  [/perl/, "pl"],
  [/php/, "php"],
  [/lua/, "lua"],
  [/Rscript/, "r"],
  [/elixir/, "ex"],
];

/** "src/app.ts" -> "ts". Files without an extension are recognized by their first line. */
export function languageOf(name, start = "") {
  const file = name.slice(name.lastIndexOf("/") + 1);
  if (/^\.env\b/.test(file)) return "ini";
  if (/^(?:Dockerfile|Containerfile)\b/.test(file)) return "docker";
  const ending = file.slice(file.lastIndexOf(".") + 1);
  if (file.endsWith(".blade.php")) return "html";
  return (
    BY_ENDING.get(file) ??
    BY_ENDING.get(ending) ??
    BY_ENDING.get(ending.toLowerCase()) ??
    (start.startsWith("#!")
      ? BY_SHEBANG.find(([pattern]) =>
          pattern.test(start.slice(0, start.indexOf("\n") >>> 0).slice(0, 120)),
        )?.[1]
      : undefined)
  );
}
export const languageName = (id) => LANGUAGES[id]?.[0] ?? id;
/** Languages that share their patterns: TypeScript and Vue are handled like JavaScript. */
export const familyOf = (id) => LANGUAGES[id]?.[3] ?? id;
export const isProgram = (id) => Boolean(LANGUAGES[id]) && !LANGUAGES[id][2].includes("d");

// ------------------------------------------------- comments and strings

// How embedded code starts inside a string: `${name}`, "#{name}", "\(name)".
const INSIDE = {
  js: "${",
  ts: "${",
  rb: "#{",
  ex: "#{",
  kt: "${",
  scala: "${",
  dart: "${",
  groovy: "${",
  swift: "\\(",
  php: "{$",
};
const JS_BEFORE_PATTERN =
  /(?:^|[(,=:[!&|?{};+\-*%~^>\n]|\b(?:return|typeof|case|in|of|do|else|yield|await|void))\s{0,40}$/;
const RUBY_LITERAL = /%([rwWiIqQxs]?)([{([<|!])/y;
const LUA_TEXT = /\[(={0,5})\[/y;
const HERE_WORD = /<<[<~-]?[ \t]{0,3}(["'`]?)([A-Za-z_]\w{0,60})\1/y;
const RUST_LETTER = /'(?:\\[^\n]{1,10}?|[^\\'\n]{1,2})'/y;

// The characters that can start a comment or string, besides quotes.
const BEGINS = { "/": "/", "<": "</{", "#": "#", "-": "\\-", "`": "`", h: "<" };
const ALSO = { php: "?", rb: "%", lua: "\\[" };
const STYLES = Object.fromEntries(
  Object.entries(LANGUAGES)
    .filter(([, [, , flags]]) => flags)
    .map(([id, [, , flags]]) => [
      id,
      {
        id,
        has: Object.fromEntries([...flags].map((flag) => [flag, true])),
        next: new RegExp(
          `["'${[...flags].map((flag) => BEGINS[flag] ?? "").join("")}${ALSO[id] ?? ""}]${["rb", "pl"].includes(id) ? "|^=[a-z]" : ""}`,
          "gm",
        ),
      },
    ]),
);

const endOfLine = (text, i) => {
  const end = text.indexOf("\n", i);
  return end < 0 ? text.length : end;
};

/**
 * Finds the end of a string that was opened just before `i`. Code embedded in it may contain
 * strings of its own.
 */
function endOfString(text, i, quote, inside, spans, depth = 0, escape = "\\") {
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === quote) return i + 1;
    if (inside && c === inside[0] && text[i + 1] === inside[1] && depth < 8)
      i = endOfInside(text, i + 2, inside, depth);
    else if (c === escape) i++;
    else if (c === "\n" && !spans) return i;
  }
  return text.length;
}

function endOfInside(text, i, inside, depth) {
  const [open, close] = inside === "\\(" ? "()" : "{}";
  let unclosed = -1;
  for (let level = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`")
      i = endOfString(text, i + 1, c, c === "'" ? "" : inside, c === "`", depth + 1) - 1;
    else if (c === "/" && i > unclosed && isPattern(text, i)) {
      const end = endOfPattern(text, i + 1);
      if (end < 0) unclosed = endOfLine(text, i);
      else i = end - 1;
    } else if (c === open) level++;
    else if (c === close && level-- === 0) return i;
  }
  return i;
}

/** Whether a slash in JavaScript starts a regex. After a value it is a division. */
const isPattern = (text, i) => JS_BEFORE_PATTERN.test(text.slice(Math.max(0, i - 60), i));

function endOfPattern(text, i, spans = false) {
  const last = spans ? Math.min(text.length, i + 3000) : endOfLine(text, i);
  for (let inSet = false; i < last; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "[") inSet = true;
    else if (text[i] === "]") inSet = false;
    else if (text[i] === "/" && !inSet) return i + 1;
  }
  return -1;
}

function endOfNested(text, i, open) {
  const close = { "{": "}", "(": ")", "[": "]", "<": ">" }[open] ?? open;
  for (let level = 0; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === close && level-- === 0) return i + 1;
    else if (text[i] === open) level++;
  }
  return i;
}

const startsLine = (text, i) => /(?:^|\n)[ \t]{0,200}$/.test(text.slice(Math.max(0, i - 201), i));

const JS_WORDS =
  /\b(?:return|case|typeof|in|of|from|import|else|default|void|delete|throw|new|yield|await|extends)$/;

/**
 * Reads the comment or string at `i`: [end, isComment, start], or undefined if there is
 * none. An end of -1 means that it looked like one but is never closed.
 */
function readMark(text, i, { id, has }) {
  const [c, d] = [text[i], text[i + 1]];
  const line = () => [endOfLine(text, i), true];
  const until = (close, from, isComment) => {
    const end = text.indexOf(close, from);
    return [end < 0 ? text.length : end + close.length, isComment];
  };
  if (has["<"]) {
    if (c === "/" && d === "*") return until("*/", i + 2, true);
    if (c === "/" && d === "/" && startsLine(text, i)) return line();
    for (const [open, close] of [
      ["<!--", "-->"],
      ["<%--", "--%>"],
      ["{{!--", "--}}"],
      ["{{--", "--}}"],
      ["{#", "#}"],
    ])
      if (text.startsWith(open, i)) return until(close, i + open.length, true);
    return undefined; // quotes in running text are apostrophes
  }
  switch (c) {
    case "/":
      if (d === "/" && id !== "rb") return line();
      if (d === "*" && id !== "rb") return until("*/", i + 2, true);
      if (
        !has.r ||
        !(
          isPattern(text, i) ||
          (id === "rb" && /\w[ \t]$/.test(text.slice(Math.max(0, i - 2), i)) && !/[\s=]/.test(d))
        )
      )
        return undefined;
      return [endOfPattern(text, i + 1, id === "rb"), false];
    case "#":
      if (id === "php" && d === "[") return undefined; // a PHP attribute, not a comment
      if (id === "ps1" && text[i - 1] === "<") return until("#>", i + 1, true);
      if ((id === "sh" || id === "yaml") && i && !/[\s;(&|]/.test(text[i - 1])) return undefined; // $# and ${#name}
      return line();
    case "-":
      LUA_TEXT.lastIndex = i + 2;
      if (d !== "-") return undefined;
      return id === "lua" && LUA_TEXT.test(text)
        ? until(`]${text.slice(i + 3, LUA_TEXT.lastIndex - 1)}]`, i + 4, true)
        : line();
    case "[": {
      LUA_TEXT.lastIndex = i;
      const equals = LUA_TEXT.exec(text)?.[1];
      return equals === undefined ? undefined : until(`]${equals}]`, i + 2, false);
    }
    case "%": {
      RUBY_LITERAL.lastIndex = i;
      const [, kind, open] = RUBY_LITERAL.exec(text) ?? [];
      return open && (kind || isPattern(text, i))
        ? [endOfNested(text, i + kind.length + 2, open), false]
        : undefined;
    }
    case "=":
      return until(id === "rb" ? "\n=end" : "\n=cut", i, true);
    case "?": // page text continues after ?>
      return d === ">" ? [endOfPage(text, i + 2), false] : undefined;
    case "<": {
      HERE_WORD.lastIndex = i;
      const word = has.h && HERE_WORD.exec(text)?.[2];
      if (!word || (id === "rb" && !/<<[~-]?["'A-Z]/.test(text.slice(i, i + 4)))) return undefined;
      const body = text.indexOf("\n", i);
      const end =
        body < 0 ? null : new RegExp(`^[ \\t]{0,200}${word}\\b`, "m").exec(text.slice(body, body + 200_000));
      return end ? [body + end.index + end[0].length, false, body] : [-1];
    }
    case "'":
      if (has["'"]) break;
      RUST_LETTER.lastIndex = i;
      return RUST_LETTER.test(text) ? [RUST_LETTER.lastIndex, false] : undefined;
    case "`":
      return id === "go" ? until("`", i + 1, false) : [endOfString(text, i + 1, c, INSIDE[id], true), false];
  }
  if (
    has["3"] &&
    d === c &&
    text[i + 2] === c &&
    (c === '"' || id === "py" || id === "star" || id === "toml")
  ) {
    let from = i + 3;
    while (
      text.indexOf(c.repeat(3), from) > 0 &&
      /[^\\]\\$/.test(text.slice(text.indexOf(c.repeat(3), from) - 2, text.indexOf(c.repeat(3), from)))
    )
      from = text.indexOf(c.repeat(3), from) + 1;
    // A string that stands alone at the start of a statement is a docstring.
    return until(
      c.repeat(3),
      from,
      (id === "py" || id === "star") &&
        /(?:^|\n)[ \t]{0,200}[rRuUbB]?$/.test(text.slice(Math.max(0, i - 202), i)),
    );
  }
  const before = text.slice(Math.max(0, i - 12), i);
  const hashes = id === "rs" && before.match(/\bb?r(#{0,8})$/)?.[1];
  if (typeof hashes === "string") return until(`"${hashes}`, i + 1, false);
  if (id === "cs" && /@\$?$/.test(before)) return [endOfVerbatim(text, i + 1), false];
  if (id === "sql") return [endOfVerbatim(text, i + 1, c), false];
  if (id === "ps1" && before.endsWith("@") && /\s/.test(d)) return until(`\n${c}@`, i + 1, false);
  if (has.r && id !== "rb" && c === "'" && /\w$/.test(before) && !JS_WORDS.test(before)) return undefined; // an apostrophe in the text of a page, as in "Don't"
  const spans = Boolean(has["~"]);
  const end = endOfString(
    text,
    i + 1,
    c,
    c === "'" || (familyOf(id) === "js" && c === '"') ? "" : INSIDE[id],
    spans,
    0,
    id === "ps1" ? "`" : "\\",
  );
  return [spans && end - i > 20_000 ? -1 : end, false]; // a stray apostrophe must not swallow the rest of the file
}

/** In these strings "" stands for one quote, and a backslash is not an escape. */
function endOfVerbatim(text, i, quote = '"') {
  for (;;) {
    const at = text.indexOf(quote, i);
    if (at < 0) return text.length;
    if (text[at + 1] !== quote) return at + 1;
    i = at + 2;
  }
}

/** Where PHP continues after a piece of page: after <?php, or at <?= because that prints. */
function endOfPage(text, from) {
  const open = text.indexOf("<?", from);
  return open < 0 ? text.length : text.startsWith("<?php", open) ? open + 5 : open;
}

/** Finds code blocks in Markdown. Their lines are not headings. */
function examplesIn(text) {
  const marks = [];
  let open = -1;
  for (const { index, 0: fence } of text.matchAll(/^[ \t]{0,8}(?:```|~~~)[^\n]{0,200}/gm)) {
    if (open >= 0) marks.push([open, index + fence.length, true]);
    open = open >= 0 ? -1 : index;
  }
  return open >= 0 ? [...marks, [open, text.length, true]] : marks;
}

/** The comments and strings of a text, in order: [start, end, isComment]. */
export function marksOf(text, language) {
  const style = STYLES[language];
  const marks = [];
  if (language === "md") return examplesIn(text);
  if (!style) return marks;
  const { next } = style;
  next.lastIndex = language === "php" && text.includes("<?") ? endOfPage(text, 0) : 0;
  if (next.lastIndex) marks.push([0, next.lastIndex, false]); // page text before the first line of PHP
  let unclosed = -1; // no regex can be closed on this line before this position
  let misses = 0;
  for (let hit; (hit = next.exec(text));) {
    const i = hit.index;
    if (hit[0] === "/" && unclosed > i && text[i + 1] !== "/" && text[i + 1] !== "*") continue;
    const mark = readMark(text, i, style);
    if (!mark) continue;
    if (mark[0] < 0) {
      if (hit[0] === "/") unclosed = endOfLine(text, i);
      if (++misses > 5000 || (hit[0] !== "/" && misses > 20)) break; // crafted to be slow, or a different language
      continue;
    }
    marks.push([mark[2] ?? i, mark[0], mark[1]]);
    next.lastIndex = Math.max(mark[0], i + 1);
  }
  return marks;
}

/** Returns the comment or string around a position. */
export function markAt(marks, at) {
  let [low, high] = [0, marks.length - 1];
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (marks[middle][1] <= at) low = middle + 1;
    else if (marks[middle][0] > at) high = middle - 1;
    else return marks[middle];
  }
}

const quote = (c) => (/["'`/\n]/.test(c) ? c : c === "?" ? ";" : " "); // ?> ends a PHP statement
const blank = (text) => text.replace(/[^\n]{1,5000}/g, (part) => " ".repeat(part.length));
/**
 * Replaces comments with spaces, and with `strings` also the contents of strings. All
 * positions stay the same.
 */
export function hide(text, marks, strings = false) {
  const parts = [];
  let at = 0;
  for (const [start, end, isComment] of marks) {
    if (!isComment && !strings) continue;
    const inner = text.slice(start, end);
    parts.push(
      text.slice(at, start),
      isComment || inner.length < 2
        ? blank(inner)
        : quote(inner[0]) + blank(inner.slice(1, -1)) + quote(inner.at(-1)),
    );
    at = end;
  }
  return parts.length ? parts.join("") + text.slice(at) : text;
}

/** Converts positions to line numbers. */
export function linesOf(text) {
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  const at = (position) => {
    let [low, high] = [0, starts.length - 1];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= position) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
  return {
    count: starts.length - (text.endsWith("\n") ? 1 : 0),
    at,
    start: (line) => starts[line - 1] ?? text.length,
    text: (line) => text.slice(starts[line - 1] ?? text.length, (starts[line] ?? text.length + 1) - 1),
  };
}

// ---------------------------------------------------------- definitions

const WORDS =
  "(?:(?:public|private|protected|internal|static|final|abstract|sealed|partial|open|override|virtual|async|readonly|unsafe|extern|inline|data|inner|value|annotation|case|implicit|lazy|fileprivate|indirect|export|default|declare|non-sealed|strictfp|companion|suspend|operator|infix|tailrec|expect|actual|external|mutating|nonmutating|new|required|convenience|dynamic|optional|synchronized|native|covariant|factory|const|get|set|class|accessor|template)[ \\t]{1,40}){0,8}";
/**
 * In these patterns a space stands for any whitespace, "_+" for at least one, and WORDS for
 * modifiers such as "public static".
 */
const pattern = (text, flags = "gm") =>
  new RegExp(
    text.replace(
      /WORDS |_\+| /g,
      (part) => ({ "WORDS ": WORDS, "_+": "[ \\t]{1,200}", " ": "[ \\t]{0,200}" })[part],
    ),
    flags,
  );
const TYPES = pattern(
  "^ (?:@\\w+(?:\\([^)\\n]{0,200}\\))?_+){0,4}WORDS (?:class|interface|enum|struct|record|object|trait|protocol|extension|actor|namespace|mixin|union|typealias|contract|library|@interface)_+(?:class_+|struct_+)?([\\w$]+(?:(?:::|\\.)[\\w$]+){0,8})",
);
const CALL_SHAPE = pattern(
  "^ (?:\\[[^\\]\\n]{0,200}\\] |@\\w+(?:\\([^)\\n]{0,200}\\))?_+){0,4}[\\w$<>\\[\\],.?&*:~@\\x20\\t]{0,160}\\(",
);

/**
 * Patterns for definitions, for each family of languages. "call" matches every line that
 * looks like a call; nameInCall() then checks it.
 */
const DEFINITIONS = {
  js: [
    ["class", pattern("^ (?:export_+)?(?:default_+)?(?:declare_+)?(?:abstract_+)?class_+([\\w$]+)")],
    [
      "type",
      pattern(
        "^ (?:export_+)?(?:default_+)?(?:declare_+)?(?:const_+enum|enum|interface|namespace|module|type)_+([\\w$.]+)",
      ),
    ],
    [
      "function",
      pattern("^ (?:export_+)?(?:default_+)?(?:declare_+)?(?:async_+)?function\\b \\*? ([\\w$]+)"),
    ],
    [
      "function",
      pattern(
        "^ (?:export_+)?(?:const|let|var)_+([\\w$]+) (?::[^=\\n]{1,200})?= (?:async\\b )?(?:function\\b|[\\w$]+ =>|\\(|<\\w)",
      ),
    ],
    [
      "function",
      pattern("^ (?:#?[\\w$]+\\.){1,5}(#?[\\w$]+) = (?:async\\b )?(?:function\\b|[\\w$]+ =>|\\()"),
    ],
    ["method", pattern("^_+WORDS (?:async_+)?\\*? (#?[\\w$]+) (?:<[^>\\n]{0,100}>)?\\(")],
    ["method", pattern("^_+WORDS (#?[\\w$]+) (?::[^=\\n]{1,100})?= (?:async\\b )?(?:\\(|[\\w$]+ =>)")],
    ["const", pattern("^export_+(?:const|let|var)_+([\\w$]+)")],
    ["export", pattern("^(?:module\\.)?exports(?:\\.([\\w$]+))? =|^export_+default\\b")],
  ],
  py: [
    ["class", pattern("^ class_+(\\w+)")],
    ["function", pattern("^ (?:async_+)?def_+(\\w+)")],
    ["const", pattern("^([A-Z][A-Z\\d_]{2,60}) (?::[^=\\n]{1,60})?=(?!=)")],
  ],
  go: [
    ["function", pattern("^func_+(?:\\([^)\\n]{1,100}\\) )?(\\w+)")],
    ["type", pattern("^type_+(\\w+)")],
    ["type", pattern("^\\t(\\w+)_+(?:struct|interface)\\b")],
    ["const", pattern("^(?:var|const)_+([A-Z]\\w*)")],
  ],
  rs: [
    [
      "function",
      pattern(
        '^ (?:pub(?:\\([^)\\n]{1,40}\\))?_+)?(?:(?:default|const|async|unsafe|extern(?:_+"[^"\\n]{0,20}")?)_+){0,5}fn_+(\\w+)',
      ),
    ],
    [
      "type",
      pattern(
        "^ (?:pub(?:\\([^)\\n]{1,40}\\))?_+)?(?:unsafe_+)?(?:struct|enum|trait|union|type|mod)_+(\\w+)",
      ),
    ],
    ["impl", pattern("^ (?:unsafe_+)?impl\\b([^{;\\n]{1,200})")],
    ["macro", pattern("^ macro_rules! (\\w+)")],
    ["const", pattern("^(?:pub(?:\\([^)\\n]{1,40}\\))?_+)?(?:const|static)_+(?:mut_+)?([A-Z_][A-Z\\d_]*)")],
  ],
  java: [
    ["class", TYPES],
    ["call", CALL_SHAPE],
  ],
  cs: [
    ["class", TYPES],
    ["call", CALL_SHAPE],
    [
      "property",
      pattern(
        "^ (?:public|protected|internal)_+[\\w<>\\[\\],.?\\x20\\t]{1,100}\\s(\\w+) \\{ (?:get|set|init)\\b",
      ),
    ],
  ],
  dart: [
    ["class", TYPES],
    ["call", CALL_SHAPE],
  ],
  c: [
    [
      "class",
      pattern(
        "^ (?:typedef_+)?(?:template <[^\\n]{0,200}>_+)?(?:class|struct|union|enum(?:_+(?:class|struct))?|namespace|@interface|@implementation|@protocol)_+([\\w:]+)",
      ),
    ],
    ["call", CALL_SHAPE],
    ["macro", pattern("^ # define_+(\\w+)\\(")],
    ["function", pattern("^[-+] \\([^)\\n]{1,80}\\) (\\w+)")],
  ],
  kt: [
    ["class", TYPES],
    [
      "function",
      pattern(
        "^ (?:@\\w+(?:\\([^)\\n]{0,200}\\))?_+){0,4}WORDS fun_+(?:<[^>\\n]{1,100}> )?(?:[\\w.<>?]{1,100}\\.)?([\\w`]+) \\(",
      ),
    ],
    ["const", pattern("^(?:(?:public|private|internal|const|override|lateinit)_+){0,4}(?:val|var)_+(\\w+)")],
  ],
  swift: [
    ["class", TYPES],
    [
      "function",
      pattern(
        "^ (?:@\\w+(?:\\([^)\\n]{0,200}\\))?_+){0,4}WORDS (?:func_+([\\w$]+)|(init|deinit|subscript)\\b)",
      ),
    ],
  ],
  scala: [
    ["class", TYPES],
    [
      "function",
      pattern("^ (?:@\\w+(?:\\([^)\\n]{0,200}\\))?_+){0,4}(?:[\\w\\[\\]]+_+){0,6}def_+([^\\s(\\[:=]{1,80})"),
    ],
  ],
  php: [
    ["class", TYPES],
    ["function", pattern("^ (?:#\\[[^\\]\\n]{0,200}\\] )?WORDS function_+&? (\\w+)")],
    ["const", pattern("^ (?:(?:public|private|protected|final)_+)?const_+(?:\\w+_+)?([A-Z]\\w*) =")],
  ],
  rb: [
    ["class", pattern("^ (?:class|module)_+([\\w:]+)")],
    ["function", pattern("^ (?:\\w+_+)?def_+(?:self\\.)?([\\w?!=\\[\\]+*/<>~%-]{1,80})")],
    ["const", pattern("^([A-Z][A-Z\\d_]+) =(?!=)")],
  ],
  sol: [
    ["class", TYPES],
    ["type", pattern("^ (?:struct|enum|event|error)_+(\\w+)")],
    ["function", pattern("^ (?:function|modifier)_+(\\w+)|^ (constructor|receive|fallback)\\b")],
  ],
  ex: [
    ["class", pattern("^ (?:defmodule|defprotocol|defimpl)_+([\\w.]+)")],
    ["function", pattern("^ (?:def|defp|defmacro|defmacrop|defguard|defdelegate)_+([\\w?!]+)")],
  ],
  lua: [
    ["function", pattern("^ (?:local_+)?function_+([\\w.:]+)")],
    ["function", pattern("^ (?:local_+)?([\\w.]+) = function\\b")],
  ],
  sh: [["function", pattern("^ (?:function_+([\\w:.-]+)|([\\w:.-]+) \\( \\))")]],
  ps1: [
    ["function", pattern("^ (?:function|filter)_+([\\w:-]+)", "gim")],
    ["class", pattern("^ class_+(\\w+)", "gim")],
  ],
  pl: [
    ["class", pattern("^ package_+([\\w:]+)")],
    ["function", pattern("^ sub_+(\\w+)")],
  ],
  sql: [
    [
      "table",
      pattern(
        '^ create_+(?:or_+replace_+)?(?:(?:temp|temporary|unique|materialized|global|local|unlogged|external|recursive|virtual|clustered)_+){0,3}(?:table|view|function|procedure|proc|trigger|index|type|schema|sequence|policy|role|event|domain)_+(?:concurrently_+)?(?:if_+not_+exists_+)?([\\w."`\\[\\]]+)',
        "gim",
      ),
    ],
  ],
  r: [["function", pattern("^ ([\\w.]+) (?:<-|=) function\\b")]],
  jl: [
    ["function", pattern("^ (?:function|macro)_+([\\w.!]+)")],
    ["type", pattern("^ (?:mutable_+)?(?:struct|module)_+(\\w+)")],
  ],
  hs: [
    ["function", pattern("^(\\w[\\w']*) ::")],
    ["type", pattern("^(?:data|newtype|type|class|instance|module)_+([\\w.]+)")],
  ],
  erl: [["function", pattern("^([a-z]\\w*)\\([^\\n]{0,300}(?:->|when\\b)")]],
  clj: [
    [
      "function",
      pattern("^ \\((?:defn-?|defmacro|defmulti|def|ns|defprotocol|defrecord)_+([^\\s()\\[\\]]{1,80})"),
    ],
  ],
  zig: [
    ["function", pattern("^ (?:pub_+)?(?:export_+)?(?:inline_+)?fn_+(\\w+)")],
    ["type", pattern("^ (?:pub_+)?const_+(\\w+) = (?:packed_+|extern_+)?(?:struct|enum|union)\\b")],
  ],
  proto: [
    ["type", pattern("^ (?:message|service|enum)_+(\\w+)")],
    ["function", pattern("^ rpc_+(\\w+)")],
  ],
  graphql: [
    ["type", pattern("^(?:extend_+)?(?:type|input|enum|interface|union|scalar|directive)_+@?(\\w+)")],
  ],
  tf: [
    [
      "block",
      pattern(
        '^(resource|data|module|variable|output|provider|locals|terraform)\\b(?: "([^"\\n]{1,100})")?(?: "([^"\\n]{1,100})")? \\{',
      ),
    ],
  ],
  make: [["target", pattern("^([\\w./%-]+)(?:_+[\\w./%-]+){0,8} :(?!=)")]],
  just: [["recipe", pattern("^@?([\\w-]+)(?:_+[^:=\\n]{1,200})? :(?!=)")]],
  md: [["heading", /^#{1,4}[ \t]+([^\n]{1,160})/gm]],
  toml: [["section", /^\[{1,2}([^\]\n]{1,160})\]/gm]],
  ini: [["section", /^\[([^\]\n]{1,160})\]/gm]],
  yaml: [["key", /^([\w."'@/-]{1,100}):(?=\s|$)/gm]],
  json: [["key", /^(?: {2}|\t)"([^"\n]{1,100})"\s{0,3}:/gm]],
};
DEFINITIONS.groovy = DEFINITIONS.java;
DEFINITIONS.star = DEFINITIONS.py;

const BY_INDENT = {
  py: undefined,
  star: undefined,
  rb: /^(?:end|else|elsif|rescue|ensure|when|in)\b/,
  ex: /^(?:end|else|rescue|catch|after|do)\b/,
  lua: /^(?:end|else|elseif|until)\b/,
  jl: /^(?:end|else|elseif|catch|finally)\b/,
};
/** In these languages a definition is a single line, and names can be quoted. */
const BY_LINE = new Set(["make", "just", "md", "sql", "toml", "ini", "yaml", "json", "r", "hs", "erl"]);
const NO_NAME = new Set(
  "if for foreach while switch catch return new throw else do sizeof typeof await yield case assert synchronized function defined alignof decltype static_assert void int char bool float double long short unsigned signed".split(
    " ",
  ),
);
const JS_CONTROL = /^(?:if|for|while|switch|catch|with|function|return|do|else|super|await)$/;
const ENDS_LINE = new Set(["js", "go", "kt", "swift", "scala", "groovy", "graphql"]);

/** Maps each bracket to the position of its partner, or to 0 if it has none. */
export function partnersOf(bare) {
  const partner = new Int32Array(bare.length);
  const open = [];
  let braces = 0;
  for (let i = 0; i < bare.length; i++) {
    const c = bare.charCodeAt(i);
    if (c === 40 || c === 91 || c === 123) {
      open.push(i);
      if (c === 123) braces++;
    } else if (c === 41 || c === 93 || c === 125) {
      const opener = c === 41 ? 40 : c - 2;
      if (c === 125 && !braces) continue;
      // Drop brackets inside the braces that were never closed.
      while (c === 125 && bare.charCodeAt(open.at(-1)) !== 123) open.pop();
      if (!open.length || bare.charCodeAt(open.at(-1)) !== opener) continue;
      if (c === 125) braces--;
      const start = open.pop();
      partner[start] = i;
      partner[i] = start;
    }
  }
  return partner;
}

/** Whether a statement can end at this line break, in languages without semicolons. */
export const isWhole = (bare, from, at) =>
  !/(?:[,(=+\-*/&|<>:?.\\]|\b(?:extends|implements|where|with))\s{0,20}$/.test(
    bare.slice(Math.max(from, at - 40), at),
  ) &&
  !/^\s{0,80}(?:[{.?:&|=+]|->|where\b|throws\b|extends\b|implements\b|with\b)/.test(bare.slice(at, at + 100));

/** Finds the braces of the definition that starts at `from`, or at least its end: [open, end]. */
function bodyOf(bare, partner, from, family) {
  const last = Math.min(bare.length, from + 6000);
  for (let i = from; i < last; i++) {
    const c = bare[i];
    if (c === "(" || c === "[") {
      if (partner[i] <= i) break;
      i = partner[i];
    } else if (c === "{") {
      const end = partner[i] > i ? partner[i] + 1 : bare.length;
      // In TypeScript an object type can come before the body: (): { a: string } {
      if (family !== "js" || !/^\s{0,20}\{/.test(bare.slice(end, end + 24))) return [i, end];
      i = end - 1;
    } else if (c === "`" && family === "js") i = Math.max(i, bare.indexOf("`", i + 1));
    else if (c === ";" || c === "}" || c === ")" || c === "]") return [undefined, i];
    else if (c === "\n" && ENDS_LINE.has(family) && isWhole(bare, from, i)) return [undefined, i];
  }
  return [undefined, endOfLine(bare, from)];
}

/** A line like `public List<T> name(` can be a definition or a call. -> the name if it is a definition */
function nameInCall(bare, partner, paren, start, family, isHeader) {
  const before = bare.slice(start, paren);
  const name = before.match(/((?:[\w$]{1,80}::){0,4}~?[\w$]{1,80})\s{0,20}$/)?.[1];
  if (!name || NO_NAME.has(name) || !partner[paren]) return undefined;
  const words = before.slice(0, before.lastIndexOf(name)).trim();
  if (
    /^(?:return|throw|new|else|await|case|goto|delete|yield|using|import|assert)\b|^[^\w<[@~*]|(?:[.=@?]|[^:]:)$/.test(
      words,
    )
  )
    return undefined;
  const after = bare.slice(partner[paren] + 1, partner[paren] + 400);
  const between = after.match(/^[^{;}=]{0,300}/)[0];
  const stop = after[between.length];
  const isAlone = family === "c" && bare[start - 1] !== " " && bare[start - 1] !== "\t"; // in C the type may be on the line above
  if (stop === "{")
    return (words || isAlone || name.includes("::") || name.startsWith("~") || /^[A-Z]\w+$/.test(name)) &&
      /^\s*(?:$|const\b|noexcept|override|final|throws\b|where\b|:|->|async|sync|&|try\b|[A-Z_]{3,}\b)/.test(
        between,
      )
      ? name
      : undefined;
  if (!words) return undefined;
  if (stop === "=")
    return /^=\s{0,4}(?:>|0|default|delete)/.test(after.slice(between.length)) ? name : undefined;
  return stop === ";" &&
    (isHeader || family !== "c") &&
    /^\s*(?:$|const|throws\b|noexcept|override|[A-Z_]{3,})/.test(between)
    ? name
    : undefined;
}

/**
 * Lists the definitions of a file in order: { kind, name, start, open, end, up }. `open` is
 * where the body starts, `up` the enclosing definition. This uses patterns and not a
 * grammar, so a few may be missing or wrong.
 */
export function definitionsOf(bare, language, partner = partnersOf(bare), name = "") {
  const family = DEFINITIONS[language] ? language : familyOf(language);
  const found = new Map(); // keyed by start position; the first pattern wins
  const lines = family in BY_INDENT ? linesOf(bare) : undefined;
  for (const [kind, shape] of DEFINITIONS[family] ?? []) {
    for (const hit of bare.matchAll(shape)) {
      const start = hit.index + hit[0].match(/^\s{0,2000}/)[0].length;
      if (found.has(start)) continue;
      const paren = hit.index + hit[0].length - 1;
      const own =
        kind === "call"
          ? nameInCall(bare, partner, paren, start, family, /\.h\w{0,2}$/.test(name))
          : (kind === "block"
              ? hit.slice(1).filter(Boolean).slice(-2).join(".")
              : (hit[1] ?? hit[2] ?? "")
            ).trim();
      if (own === undefined || (kind === "method" && JS_CONTROL.test(own))) continue;
      const [open, end] =
        kind === "macro" && family === "c"
          ? [
              undefined,
              start + bare.slice(start, start + 20_000).match(/^(?:[^\n]*\\\n){0,400}[^\n]*/)[0].length,
            ]
          : BY_LINE.has(family)
            ? [undefined, endOfLine(bare, start)]
            : lines
              ? [undefined, endByIndent(lines, lines.at(start), BY_INDENT[family])]
              : bodyOf(bare, partner, start, family);
      if (family === "js") {
        const arrow =
          hit[0].endsWith("(") && kind !== "method"
            ? bare.slice(partner[paren] + 1, partner[paren] + 200)
            : undefined;
        if (arrow !== undefined && !/^\s{0,20}(?::[^=]{1,150})?=>/.test(arrow)) continue; // (a + b), not (a, b) => …
        if (
          kind === "method" &&
          hit[0].endsWith("(") &&
          !hit[0].includes("=") &&
          (!open || !/^\s{0,20}(?::|\{)/.test(bare.slice(partner[paren] + 1, open + 1)))
        )
          continue; // a call
        if (
          kind === "method" &&
          hit[0].includes("=") &&
          !/^\s{0,20}(?::[^=]{1,150})?=>|^$/.test(
            hit[0].endsWith("(") ? bare.slice(partner[paren] + 1, partner[paren] + 200) : "",
          )
        )
          continue;
      }
      if (!open && ((family === "c" && kind === "class") || (family === "rs" && /\bmod\b/.test(hit[0]))))
        continue; // struct name variable; and mod name;
      found.set(start, {
        kind: kind === "call" ? "function" : kind,
        name: own || (kind === "export" ? "default" : own),
        start,
        open,
        end,
      });
    }
  }
  const all = [...found.values()].sort((a, b) => a.start - b.start);
  const around = [];
  for (const item of all) {
    while (around.length && around.at(-1).end <= item.start) around.pop();
    item.up = around.at(-1);
    if (item.end > item.start) around.push(item);
  }
  return all;
}

/** A block defined by indentation ends before the first line that is not indented deeper. */
function endByIndent(lines, line, closes) {
  const depth = (text) => text.match(/^[ \t]*/)[0].length;
  const own = depth(lines.text(line));
  let last = line;
  for (let next = line + 1; next <= lines.count; next++) {
    const text = lines.text(next);
    if (!text.trim()) continue;
    const isClosing = /^\s*[)\]}]/.test(text) || closes?.test(text.trim());
    const isEndOfString = /^\s*["'`]\s*[)\]},.]/.test(text);
    if (depth(text) <= own && !isEndOfString && !(isClosing && depth(text) === own)) break;
    last = next;
    if (depth(text) === own && /^\s*end\b/.test(text)) break;
  }
  return lines.start(last) + lines.text(last).length;
}

// ---------------------------------------------------------------- files

const LARGEST = 1_500_000; // bytes; bigger files are data or generated
const LONGEST_LINE = 2000;
const PATIENCE = 40_000; // ms per question

const PLACES = [
  [
    "vendored",
    /(?:^|\/)(?:vendor|vendored|third[-_]?party|extern|external|deps|site-packages|dist-packages|bower_components|jspm_packages|Carthage|wwwroot\/lib|(?:public|static|assets)\/(?:vendor|libs?|plugins))\/|(?:^|\/)(?:jquery|bootstrap|angular|lodash|underscore|moment|d3|three|react(?:-dom)?|vue|chart|popper)[\w.-]{0,30}\.js$/i,
  ],
  [
    "generated",
    /(?:^|\/)(?:dist|build|out|target|coverage|generated|__generated__|gen|storybook-static|bazel-\w{1,20}|_build|htmlcov)\/|\.(?:min|bundle|chunk|generated|gen|pb|designer|g|freezed)\.\w{1,5}$|\.snap$|_pb2?(?:_grpc)?\.\w{2,3}$/i,
  ],
  [
    "test",
    /(?:^|\/)(?:tests?|__tests__|specs?|e2e|testdata|test[-_]?(?:utils?|support|helpers?|fixtures?)|fixtures?|mocks?|__mocks__|cypress|playwright|integration[-_]?tests?)\/|(?:^|\/)(?:test_[^/]{1,100}\.\w{1,5}|tests?\.\w{1,5}|conftest\.py)$|[._-](?:tests?|spec|e2e|stories|mock)s?\.\w{1,5}$|(?:Test|Tests|TestCase|Spec|IT)\.(?:java|kt|cs|scala|swift|php|groovy)$/,
  ],
  [
    "example",
    /(?:^|\/)(?:examples?|samples?|demos?|docs?|documentation|tutorials?|bench(?:es|marks?)?|playgrounds?|templates?\/examples?)\//i,
  ],
];
/** Classifies a file by its name: "test", "example", "vendored", "generated" or "". */
export const placeOf = (name) => PLACES.find(([, shape]) => shape.test(name))?.[0] ?? "";
/** Whether the code was not written in this project: packages and build output. */
const isForeign = (place) => place === "vendored" || place === "generated";

/** Decodes text in any common encoding. Returns undefined for binary data. */
function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  if (bytes.subarray(0, 8000).includes(0)) return undefined;
  return bytes.toString("utf8").replace(/^\ufeff/, "");
}

/**
 * Truncates very long lines, which are usually generated. They make regexes slow and are of
 * no use in an answer.
 */
function cutLines(text) {
  const parts = [];
  let from = 0;
  for (let start = 0; start < text.length;) {
    const end = endOfLine(text, start);
    if (end - start > LONGEST_LINE) {
      parts.push(text.slice(from, start + LONGEST_LINE));
      from = end;
    }
    start = end + 1;
  }
  return parts.length ? parts.join("") + text.slice(from) : text;
}

/** A source file. Its parts are only computed when a tool needs them. */
export class Source {
  #parts = {};

  constructor(name, text, language = languageOf(name, text)) {
    Object.assign(this, { name, text, language });
  }

  #once(part, make) {
    return (this.#parts[part] ??= make());
  }

  get marks() {
    return this.#once("marks", () => marksOf(this.text, this.language));
  }

  /** The text without comments. */
  get code() {
    return this.#once("code", () => hide(this.text, this.marks));
  }

  /** The text without comments and without the contents of strings. */
  get bare() {
    return this.#once("bare", () => hide(this.text, this.marks, true));
  }

  get lines() {
    return this.#once("lines", () => linesOf(this.text));
  }

  get partner() {
    return this.#once("partner", () => partnersOf(this.bare));
  }

  get definitions() {
    return this.#once("definitions", () =>
      definitionsOf(
        BY_LINE.has(this.language) || this.language === "tf" ? this.code : this.bare,
        this.language,
        this.partner,
        this.name,
      ),
    );
  }

  get place() {
    return this.#once(
      "place",
      () =>
        placeOf(this.name) ||
        (/@generated|code generated by|do not edit|auto-?generated/i.test(this.text.slice(0, 600))
          ? "generated"
          : ""),
    );
  }

  lineAt(at) {
    return this.lines.at(at);
  }

  /** Like `place`, but also detects Rust tests, which are in the same file as the code. */
  placeAt(at) {
    return this.place !== "test" &&
      this.language === "rs" &&
      this.definitions.some((item) => /^tests?$/.test(item.name) && item.start <= at && at < item.end)
      ? "test"
      : this.place;
  }

  /** The innermost function around a position. */
  functionAt(at) {
    return this.definitions.findLast((item) => item.start <= at && at < item.end && isFunction(item));
  }
}

export const isFunction = ({ kind }) => kind === "function" || kind === "method" || kind === "macro";
export const oneLine = (text, most = 160) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > most ? `${line.slice(0, most - 1)}…` : line;
};

/**
 * Yields the readable files below a path one at a time, without blocking the rest of the
 * app. `seen` counts what was read and what was skipped.
 */
export async function* sourcesIn(
  { folder, signal },
  place,
  { wants = isProgram, seen = {}, max = LARGEST, cut = true, patience = PATIENCE } = {},
) {
  const breathe = breather();
  const until = Date.now() + patience;
  Object.assign(seen, { files: 0, read: 0, large: 0, closed: 0, stopped: false });
  for await (const { name, size } of folder.files({ from: String(place || ".") })) {
    signal?.throwIfAborted();
    seen.files++;
    if (Date.now() > until) {
      seen.stopped = true;
      return;
    }
    const guess = languageOf(name);
    if (guess ? !wants(guess, name) : /\.\w{1,8}$/.test(name) && !wants("", name)) continue;
    if (size > max) {
      seen.large++;
      continue;
    }
    let text;
    try {
      text = decode(folder.read(name, { max }).bytes);
    } catch (error) {
      if (!(error instanceof No)) throw error;
      seen.closed++; // deleted in the meantime, or no permission to read it
    }
    const language = text === undefined ? undefined : (guess ?? languageOf(name, text));
    if (text !== undefined && wants(language ?? "", name)) {
      seen.read++;
      yield new Source(name, cut ? cutLines(text) : text, language);
    }
    await breathe();
  }
}

/** Lists what a tool did not look at, for the end of its answer. */
export const leftOut = (seen) =>
  [
    seen.stopped &&
      `Stopped after ${seen.files} files because it took too long. Ask for a subfolder to see the rest.`,
    seen.files >= 50_000 &&
      "Only the first 50,000 files were looked at. Ask for a subfolder to see the rest.",
    seen.large && `${seen.large} very large ${seen.large === 1 ? "file was" : "files were"} skipped.`,
    seen.closed && `${seen.closed} ${seen.closed === 1 ? "file" : "files"} could not be read.`,
  ].filter(Boolean);

// ------------------------------------------------------- project facts

/**
 * What well-known packages say about a project: "package=Label". Without a label the package
 * name is shown.
 */
const KNOWN = {
  "Built with":
    "next=Next.js nuxt=Nuxt react=React react-native=React_Native expo=Expo vue=Vue svelte=Svelte @sveltejs/kit=SvelteKit @angular/core=Angular solid-js=Solid preact=Preact astro=Astro @remix-run/react=Remix react-router=React_Router express=Express fastify=Fastify koa=Koa hono=Hono @nestjs/core=NestJS @hapi/hapi=hapi elysia=Elysia graphql=GraphQL @trpc/server=tRPC socket.io=Socket.IO electron=Electron @tauri-apps/api=Tauri three=three.js django=Django djangorestframework=Django_REST flask=Flask fastapi=FastAPI starlette=Starlette tornado=Tornado aiohttp celery=Celery pydantic=Pydantic streamlit=Streamlit numpy=NumPy pandas=pandas torch=PyTorch tensorflow=TensorFlow scrapy=Scrapy pyqt5=PyQt pyside6=PySide axum=Axum actix-web=Actix rocket=Rocket warp tokio=Tokio tonic=tonic_(gRPC) ratatui=Ratatui clap=clap bevy=Bevy tauri=Tauri leptos=Leptos rails=Rails sinatra=Sinatra sidekiq=Sidekiq grape=Grape laravel/framework=Laravel symfony/framework-bundle=Symfony symfony/http-kernel=Symfony slim/slim=Slim yiisoft/yii2=Yii cakephp/cakephp=CakePHP github.com/gin-gonic/gin=Gin github.com/labstack/echo/v4=Echo github.com/gofiber/fiber/v2=Fiber github.com/gofiber/fiber/v3=Fiber github.com/go-chi/chi/v5=chi github.com/gorilla/mux=gorilla/mux google.golang.org/grpc=gRPC github.com/spf13/cobra=Cobra org.springframework.boot:spring-boot-starter-web=Spring_Boot org.springframework.boot:spring-boot-starter-webflux=Spring_WebFlux org.springframework.boot:spring-boot-starter-parent=Spring_Boot io.quarkus:quarkus-core=Quarkus io.micronaut:micronaut-http-server-netty=Micronaut io.ktor:ktor-server-core=Ktor androidx.compose.ui:ui=Jetpack_Compose androidx.core:core-ktx=Android phoenix=Phoenix phoenix_live_view=LiveView flutter=Flutter vapor/vapor=Vapor Microsoft.AspNetCore.OpenApi=ASP.NET Microsoft.Maui.Controls=MAUI",
  Database:
    "prisma=Prisma @prisma/client=Prisma drizzle-orm=Drizzle typeorm=TypeORM sequelize=Sequelize knex=Knex kysely=Kysely mongoose=MongoDB mongodb=MongoDB pymongo=MongoDB pg=PostgreSQL postgres=PostgreSQL psycopg2=PostgreSQL psycopg2-binary=PostgreSQL psycopg=PostgreSQL asyncpg=PostgreSQL tokio-postgres=PostgreSQL github.com/lib/pq=PostgreSQL github.com/jackc/pgx/v5=PostgreSQL org.postgresql:postgresql=PostgreSQL Npgsql=PostgreSQL postgrex=PostgreSQL mysql2=MySQL mysql=MySQL pymysql=MySQL mysqlclient=MySQL github.com/go-sql-driver/mysql=MySQL better-sqlite3=SQLite sqlite3=SQLite rusqlite=SQLite github.com/mattn/go-sqlite3=SQLite redis=Redis ioredis=Redis github.com/redis/go-redis/v9=Redis sqlalchemy=SQLAlchemy alembic=Alembic sqlx=sqlx diesel=Diesel sea-orm=SeaORM gorm.io/gorm=GORM org.springframework.boot:spring-boot-starter-data-jpa=JPA Microsoft.EntityFrameworkCore=EF_Core ecto_sql=Ecto @supabase/supabase-js=Supabase supabase=Supabase firebase=Firebase firebase-admin=Firebase @elastic/elasticsearch=Elasticsearch elasticsearch=Elasticsearch doctrine/orm=Doctrine",
  "Sign-in":
    "next-auth=NextAuth @auth/core=Auth.js better-auth passport=Passport jsonwebtoken=JWT jose=JWT pyjwt=JWT python-jose=JWT jsonwebtoken=JWT @clerk/nextjs=Clerk @clerk/clerk-sdk-node=Clerk lucia django-allauth=allauth flask-login=Flask-Login devise=Devise laravel/sanctum=Sanctum laravel/passport=Passport github.com/golang-jwt/jwt/v5=JWT org.springframework.boot:spring-boot-starter-security=Spring_Security",
  AI: "openai=OpenAI anthropic=Anthropic @anthropic-ai/sdk=Anthropic ai=AI_SDK langchain=LangChain langgraph=LangGraph llama-index=LlamaIndex @modelcontextprotocol/sdk=MCP mcp=MCP rmcp=MCP transformers=Transformers @google/generative-ai=Gemini google-genai=Gemini @google/genai=Gemini litellm=LiteLLM ollama=Ollama",
  "Tests with":
    "jest=Jest vitest=Vitest mocha=Mocha ava=AVA @playwright/test=Playwright playwright=Playwright cypress=Cypress pytest=pytest tox insta=insta proptest wiremock rspec-rails=RSpec rspec=RSpec minitest=Minitest phpunit/phpunit=PHPUnit pestphp/pest=Pest org.junit.jupiter:junit-jupiter=JUnit junit:junit=JUnit xunit=xUnit NUnit=NUnit github.com/stretchr/testify=testify",
  "Builds and checks with":
    "vite=Vite webpack=webpack rollup=Rollup esbuild=esbuild turbo=Turborepo nx=Nx tsup typescript=TypeScript eslint=ESLint prettier=Prettier @biomejs/biome=Biome oxlint=Oxlint ruff=Ruff black=Black mypy=mypy pyright=Pyright rubocop=RuboCop phpstan/phpstan=PHPStan",
};
const IS_SERVER =
  /^(?:PostgreSQL|MySQL|MariaDB|MongoDB|SQLite|Redis|SQL Server|MSSQL|Oracle|Cassandra|Elasticsearch|ClickHouse|DynamoDB|Neo4j)$/;
const LABELS = new Map(
  Object.entries(KNOWN).flatMap(([group, names]) =>
    names
      .split(" ")
      .map((entry) => [entry.split("=")[0], [group, (entry.split("=")[1] ?? entry).replaceAll("_", " ")]]),
  ),
);

const LOCKS = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
  ["deno.lock", "deno"],
  ["uv.lock", "uv"],
  ["poetry.lock", "Poetry"],
  ["pdm.lock", "PDM"],
  ["Pipfile.lock", "Pipenv"],
  ["requirements.txt", "pip"],
  ["Cargo.lock", "Cargo"],
  ["go.mod", "Go modules"],
  ["Gemfile.lock", "Bundler"],
  ["composer.lock", "Composer"],
  ["pom.xml", "Maven"],
  ["build.gradle", "Gradle"],
  ["build.gradle.kts", "Gradle"],
  ["mix.lock", "Mix"],
  ["pubspec.lock", "Pub"],
  ["Package.swift", "SwiftPM"],
  ["Podfile.lock", "CocoaPods"],
  ["flake.nix", "Nix"],
  ["MODULE.bazel", "Bazel"],
  ["WORKSPACE", "Bazel"],
  ["CMakeLists.txt", "CMake"],
];
/** Usual commands for projects that contain a certain file. */
const USUAL = [
  ["Cargo.toml", "cargo build, cargo test"],
  ["go.mod", "go build ./..., go test ./..."],
  ["mvnw", "./mvnw verify"],
  ["pom.xml", "mvn verify"],
  ["gradlew", "./gradlew build, ./gradlew test"],
  ["manage.py", "python manage.py runserver, python manage.py test"],
  ["bin/rails", "bin/rails server, bin/rails test"],
  ["artisan", "php artisan serve, php artisan test"],
  ["mix.exs", "mix deps.get, mix test"],
  ["pubspec.yaml", "flutter run, flutter test"],
  ["Package.swift", "swift build, swift test"],
  ["tox.ini", "tox"],
  ["noxfile.py", "nox"],
  ["pytest.ini", "pytest"],
  ["conftest.py", "pytest"],
  ["phpunit.xml", "vendor/bin/phpunit"],
  ["phpunit.xml.dist", "vendor/bin/phpunit"],
  ["CMakeLists.txt", "cmake -B build && cmake --build build"],
  ["deno.json", "deno task"],
];
const MANIFESTS =
  /(?:^|\/)(?:package\.json|composer\.json|pubspec\.yaml|Cargo\.toml|pyproject\.toml|Gemfile|mix\.exs|Package\.swift|setup\.py|Pipfile|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|[\w.-]{0,60}requirements[\w.-]{0,60}\.txt|requirements\/[\w.-]{1,60}\.txt|[\w.-]{1,60}\.versions\.toml|[\w.-]{1,100}\.(?:cs|fs)proj)$/;
const ENTRIES =
  /^(?:(?:[\w.-]+\/){0,3}(?:src\/)?(?:main|index|server|app|cli|manage|__main__|Program|Main|Application|main_test)\.(?:rs|go|py|ts|tsx|js|mjs|cjs|java|kt|cs|c|cpp|cc|rb|php|swift|dart|ex)|(?:[\w.-]+\/){0,3}cmd\/[\w.-]+\/main\.go|(?:[\w.-]+\/){0,3}src\/bin\/[\w.-]+(?:\/main)?\.rs|public\/index\.php|bin\/[\w.-]+)$/;
const CI = [
  [/^\.github\/workflows\/[^/]+\.ya?ml$/, "GitHub Actions"],
  [/^\.gitlab-ci\.yml$/, "GitLab CI"],
  [/^\.circleci\/config\.yml$/, "CircleCI"],
  [/^Jenkinsfile$/, "Jenkins"],
  [/^azure-pipelines\.ya?ml$/, "Azure Pipelines"],
  [/^\.travis\.yml$/, "Travis"],
  [/^bitbucket-pipelines\.yml$/, "Bitbucket"],
  [/^\.buildkite\//, "Buildkite"],
  [/^\.drone\.yml$/, "Drone"],
  [/^\.woodpecker/, "Woodpecker"],
];
const RUNS_ON = [
  [/(?:^|\/)(?:Dockerfile|Containerfile)[^/]{0,40}$|\.dockerfile$/, "Dockerfile"],
  [/(?:^|\/)(?:docker-)?compose[\w.-]{0,40}\.ya?ml$/, "Compose"],
  [/(?:^|\/)Chart\.yaml$/, "Helm"],
  [/(?:^|\/)kustomization\.ya?ml$|(?:^|\/)(?:k8s|kubernetes|manifests)\/.{1,200}\.ya?ml$/, "Kubernetes"],
  [/\.tf$/, "Terraform"],
  [/(?:^|\/)serverless\.(?:yml|ts)$/, "Serverless"],
  [
    /(?:^|\/)(?:fly\.toml|vercel\.json|netlify\.toml|wrangler\.(?:toml|jsonc?)|render\.yaml|railway\.json|app\.yaml|Procfile)$/,
    "hosting settings",
  ],
  [/(?:^|\/)\.devcontainer\//, "dev container"],
];
const FOR_AGENTS =
  /^(?:(?:[\w.-]+\/){0,3}(?:AGENTS(?:\.override)?\.md|CLAUDE\.md|GEMINI\.md)|\.cursorrules|\.windsurfrules|\.clinerules.{0,100}|\.cursor\/rules\/.{1,100}|\.github\/copilot-instructions\.md|CONVENTIONS\.md|llms\.txt)$/;
const RUNTIMES = [
  [".nvmrc", "Node"],
  [".node-version", "Node"],
  [".python-version", "Python"],
  [".ruby-version", "Ruby"],
  [".tool-versions", ""],
  [".java-version", "Java"],
  [".go-version", "Go"],
];

export const count = (number, one, many = `${one}s`) =>
  `${number.toLocaleString("en")} ${number === 1 ? one : many}`;
const bareVersion = (version) =>
  version
    .replace(/^[\^~>=<v\s]{1,5}/, "")
    .split(/[\s,|]/)[0]
    .slice(0, 20);
const some = (names, most = 6) =>
  `${names.slice(0, most).join(", ")}${names.length > most ? ` and ${names.length - most} more` : ""}`;

/** Collects the names of all files and counts the lines per language. */
async function survey({ folder, signal }, place) {
  const found = {
    names: [],
    bytes: 0,
    lines: new Map(),
    folders: new Map(),
    largest: [],
    tests: 0,
    stopped: false,
  };
  const breathe = breather();
  const until = Date.now() + PATIENCE / 2;
  for await (const { name, size } of folder.files({ from: place })) {
    signal?.throwIfAborted();
    found.names.push(name);
    found.bytes += size;
    const language = languageOf(name);
    const where = placeOf(name);
    if (where === "test") found.tests++;
    if (!language || !isProgram(language) || size > LARGEST || isForeign(where)) continue;
    let lines = Math.ceil(size / 38); // estimate from the average line length, used when time is up
    if (Date.now() < until) {
      const { bytes } = folder.read(name, { max: LARGEST });
      lines = 0;
      for (let at = bytes.indexOf(10); at >= 0; at = bytes.indexOf(10, at + 1)) lines++;
    } else found.stopped = true;
    found.lines.set(language, (found.lines.get(language) ?? 0) + lines);
    const inner = place === "." ? name : name.slice(place.replace(/\/$/, "").length + 1);
    const top = inner.includes("/") ? inner.slice(0, inner.indexOf("/")) : ".";
    found.folders.set(top, (found.folders.get(top) ?? 0) + lines);
    if (where !== "test") found.largest.push([lines, name]);
    if (found.largest.length > 500) found.largest = found.largest.sort((a, b) => b[0] - a[0]).slice(0, 5);
    await breathe();
  }
  found.largest = found.largest.sort((a, b) => b[0] - a[0]).slice(0, 5);
  return found;
}

/** Finds out how this project is built, tested and started, from its config files. */
async function commandsOf(folder, names, at) {
  const has = new Set(names);
  const rows = [];
  const inRoot = names.filter((name) => name.startsWith(at) && !name.slice(at.length).includes("/"));
  const manager = LOCKS.slice(0, 7).find(([file]) => has.has(at + file))?.[1] ?? "npm";
  for (const name of names
    .filter((one) => /(?:^|\/)package\.json$/.test(one) && !placeOf(one))
    .sort((a, b) => a.length - b.length)
    .slice(0, 8)) {
    const { scripts, packageManager } = parsed(folder, name);
    const known = Object.entries(scripts ?? {}).filter(([, value]) => typeof value === "string");
    if (!known.length) continue;
    const runner = typeof packageManager === "string" ? packageManager.split("@")[0] : manager;
    const useful = known.sort((a, b) => rank(a[0]) - rank(b[0]));
    const isMain = name === `${at}package.json`;
    rows.push(
      `${runner} run${isMain ? "" : ` in ${name.slice(0, -13) || "the root"}`}: ${useful
        .slice(0, 10)
        .map(([key, value]) => (isMain ? `${key} (${oneLine(value, 60)})` : key))
        .join(", ")}${useful.length > 10 ? ` and ${useful.length - 10} more` : ""}`,
    );
  }
  for (const [file, runner, shape] of [
    [
      /^(?:GNU)?[Mm]akefile$/,
      "make",
      /^([A-Za-z][\w-]{0,60})(?:[ \t]+[\w./%-]{1,100}){0,8}[ \t]*:(?![=:])/gm,
    ],
    [/^\.?[jJ]ustfile$/, "just", /^@?([a-z][\w-]{0,60})(?:[ \t]+[^:=\n]{1,200})?[ \t]*:(?!=)/gm],
    [/^Taskfile\.ya?ml$/, "task", /^ {2}([a-z][\w:-]{0,60}):[ \t]*$/gm],
  ]) {
    const name = inRoot.find((one) => file.test(one.slice(at.length)));
    if (!name) continue;
    const targets = [
      ...new Set([...folder.textOr(name).slice(0, 300_000).matchAll(shape)].map(([, target]) => target)),
    ].sort((a, b) => rank(a) - rank(b));
    if (targets.length) rows.push(`${runner}: ${some(targets, 20)}`);
  }
  const python = await readToml(folder.textOr(`${at}pyproject.toml`));
  const starts = { ...python.project?.scripts, ...python.tool?.poetry?.scripts };
  if (Object.keys(starts).length)
    rows.push(
      `Python commands: ${some(Object.entries(starts).map(([key, value]) => `${key} (${oneLine(String(value), 50)})`))}`,
    );
  const composer = Object.keys(parsed(folder, `${at}composer.json`).scripts ?? {});
  if (composer.length) rows.push(`composer: ${some(composer, 12)}`);
  const usual = USUAL.filter(([file]) =>
    names.some(
      (name) =>
        name === at + file ||
        (name.endsWith(`/${file}`) && name.slice(at.length).split("/").length <= 2 && !placeOf(name)),
    ),
  );
  const isDone = new Set(usual.map(([file]) => file));
  const shown = usual
    .filter(
      ([file]) =>
        !(file === "pom.xml" && isDone.has("mvnw")) && !(file === "conftest.py" && isDone.has("pytest.ini")),
    )
    .map(([, command]) => command);
  if (inRoot.some((name) => /\.(?:sln|slnx|csproj)$/.test(name))) shown.push("dotnet build, dotnet test");
  if (shown.length) rows.push(`usual for these files: ${shown.join("; ")}`);
  return rows;
}
const rank = (name) => {
  const at = [
    "dev",
    "start",
    "build",
    "test",
    "check",
    "lint",
    "fmt",
    "format",
    "typecheck",
    "run",
    "serve",
    "e2e",
    "install",
    "deploy",
    "migrate",
  ].findIndex((word) => name === word || name.startsWith(`${word}:`) || name.startsWith(`${word}-`));
  return at < 0 ? 50 : at;
};
function parsed(folder, name) {
  try {
    const value = readJsonc(folder.textOr(name, "{}"));
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

/** The first paragraph of a readme that consists of sentences. */
function firstWords(readme) {
  const plain = readme
    .slice(0, 20_000)
    .replace(/<!--[\s\S]{0,5000}?-->|<[^<>]{0,300}>|!\[[^\]\n]{0,200}\]\([^)\n]{0,500}\)/g, "")
    .replace(/\[([^\]\n]{0,200})\]\([^)\n]{0,500}\)/g, "$1")
    .replace(/[*_`]{1,3}/g, "");
  const words = plain
    .split(/\n\s{0,100}\n/)
    .map((part) => oneLine(part, 220))
    .find((part) => /^["\p{L}\d][^|]{39}/u.test(part) && part.split(" ").length > 6);
  return words && `"${words}"`;
}

async function projectFacts(ctx, place) {
  const { folder } = ctx;
  const { names, bytes, lines, folders, largest, tests, stopped } = await survey(ctx, place);
  if (!names.length) return "There are no files here yet.";
  const at =
    place === "." || names[0] === place
      ? ""
      : `${folder.relative(`${folder.root}/${place}`)}/`.replace(/^\/$/, "");
  const within = names.map((name) => name.slice(at.length));
  const total = [...lines.values()].reduce((sum, one) => sum + one, 0);
  const rows = [
    `${count(names.length, "file")}, ${bytes > 1e6 ? `${Math.round(bytes / 1e6)} MB` : `${Math.ceil(bytes / 1000)} kB`}, ${count(total, "line")} of code without generated and vendored files${stopped ? " (partly estimated)" : ""}.`,
  ];
  const row = (label, value) => value && rows.push(`${label}: ${value}`);

  const own = (shape) => folder.textOr(at + (within.find((name) => shape.test(name)) ?? "?"));
  row("The readme says", firstWords(own(/^readme(?:\.\w{2,4})?$/i)));
  row(
    "Languages",
    some(
      [...lines]
        .sort((a, b) => b[1] - a[1])
        .filter(([, one]) => one > total / 500)
        .map(
          ([language, one]) =>
            `${languageName(language)} ${one.toLocaleString("en")} (${Math.max(1, Math.round((one / total) * 100))}%)`,
        ),
      8,
    ),
  );

  const groups = new Map();
  const breathe = breather();
  for (const name of names
    .filter(
      (one) => MANIFESTS.test(one) && !["test", "vendored", "example", "generated"].includes(placeOf(one)),
    )
    .sort((a, b) => a.split("/").length - b.split("/").length)
    .slice(0, 200)) {
    for (const { name: own, version } of await asksFor(
      name,
      folder.textOr(name).slice(0, 2_000_000),
      breathe,
    )) {
      const [group, label] = LABELS.get(own) ?? [];
      if (!group) continue;
      if (!groups.has(group)) groups.set(group, new Map());
      // For a database, the version is that of its client package.
      const [name, number] = IS_SERVER.test(label)
        ? [`${label} (${own} ${bareVersion(version)})`.replace(" )", ")"), ""]
        : [label, bareVersion(version)];
      if (!groups.get(group).get(name)) groups.get(group).set(name, number);
    }
    await breathe();
  }
  for (const group of Object.keys(KNOWN))
    if (groups.has(group))
      row(
        group,
        some(
          [...groups.get(group)].map(
            ([label, version]) => `${label}${/^\d/.test(version) ? ` ${version}` : ""}`,
          ),
          14,
        ),
      );
  const migrations = [
    ...new Set(
      names
        .filter((name) => /(?:^|\/)(?:migrations?|migrate|alembic\/versions)\/[^/]+$/.test(name))
        .map((name) => name.slice(0, name.lastIndexOf("/"))),
    ),
  ];
  row("Database migrations", some(migrations, 4));

  row(
    "Package managers",
    some(
      [
        ...new Map(
          LOCKS.flatMap(([file, manager]) =>
            names
              .filter((name) => (name === file || name.endsWith(`/${file}`)) && !placeOf(name))
              .slice(0, 1)
              .map((name) => [manager, name]),
          ),
        ),
      ].map(([manager, name]) => `${manager} (${name})`),
      8,
    ),
  );
  const { engines, workspaces } = parsed(folder, `${at}package.json`);
  const pinned = RUNTIMES.filter(([file]) => within.includes(file)).map(([file, runtime]) =>
    `${runtime} ${oneLine(folder.textOr(at + file), 40)}`.trim(),
  );
  const channel = names.find((name) => /(?:^|\/)rust-toolchain(?:\.toml)?$/.test(name));
  if (channel)
    pinned.push(`Rust ${folder.textOr(channel).match(/\d+\.\d+(?:\.\d+)?|stable|nightly[\w-]*/)?.[0] ?? ""}`);
  if (engines?.node) pinned.push(`Node ${oneLine(String(engines.node), 30)}`);
  row("Runtime versions", some(pinned));
  row(
    "Workspaces",
    workspaces &&
      some((Array.isArray(workspaces) ? workspaces : (workspaces.packages ?? [])).map(String), 10),
  );

  const commands = await commandsOf(folder, names, at);
  if (commands.length) rows.push("Commands:", ...commands.map((command) => `  ${command}`));
  row(
    "Entry points",
    some(
      names
        .filter((name) => ENTRIES.test(name.slice(at.length)) && !placeOf(name))
        .sort((a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1)),
      10,
    ),
  );

  const matching = (table) =>
    table
      .map(([shape, label]) => [label, within.filter((name) => shape.test(name))])
      .filter(([, found]) => found.length)
      .map(
        ([label, found]) =>
          `${label} (${some(
            found.map((name) => (label === "GitHub Actions" ? name.split("/").pop() : name)),
            4,
          )})`,
      )
      .join("; ");
  row("CI", matching(CI));
  row("Containers and hosting", matching(RUNS_ON));
  const compose = names.find((name) => RUNS_ON[1][0].test(name));
  if (compose)
    row(
      "Compose services",
      some(Object.keys((await readYaml(folder.textOr(compose), breathe)).services ?? {}), 12),
    );
  row(
    "Tests",
    tests &&
      `${count(tests, "file")} in ${some([...new Set(names.filter((name) => placeOf(name) === "test" && name.includes("/")).map((name) => name.split("/").slice(0, -1).slice(0, 2).join("/")))], 6) || "the main folder"}`,
  );
  row(
    "Settings it reads",
    some(
      [
        ...new Set(
          names
            .filter((name) => /(?:^|\/)\.env\.(?:example|sample|template|dist)$/.test(name))
            .flatMap((name) =>
              [...folder.textOr(name).matchAll(/^(?:export )?([A-Z][A-Z\d_]{1,60})=/gm)].map(
                ([, key]) => key,
              ),
            ),
        ),
      ],
      15,
    ),
  );
  row(
    "Instructions for agents",
    some(
      names.filter((name) => FOR_AGENTS.test(name)),
      8,
    ),
  );
  row(
    "License",
    oneLine(
      own(/^(?:LICENSE|LICENCE|COPYING)(?:\.\w+)?$/i)
        .split("\n")
        .filter((line) => line.trim())
        .slice(0, 2)
        .join(" "),
      80,
    ),
  );
  row(
    "Largest folders",
    folders.size > 1 &&
      some(
        [...folders]
          .sort((a, b) => b[1] - a[1])
          .map(([name, one]) => `${name}/ ${one.toLocaleString("en")} lines`),
        8,
      ),
  );
  row(
    "Largest source files",
    some(
      largest.map(([one, name]) => `${name} (${one.toLocaleString("en")})`),
      5,
    ),
  );
  return rows.join("\n");
}

// -------------------------------------------------------------- outline

const ROUGH = "Found by patterns, not by a compiler: something may be missing.";
const FILE_BUDGET = 12_000; // max. characters of an outline
const FOLDER_BUDGET = 14_000;

/** The first lines of a definition: its name, parameters and return type. */
function headOf({ text, bare, partner }, { start, open }) {
  const line = endOfLine(bare, start);
  const paren = bare.indexOf("(", start);
  const last =
    open ?? (paren > 0 && paren < line && partner[paren] > paren ? endOfLine(bare, partner[paren]) : line);
  const head = bare.slice(start, Math.min(last, start + 600));
  const arrow = head.search(/=>|\s*[{:;]?\s*$/);
  return oneLine(text.slice(start, start + (arrow < 0 ? head.length : arrow)), 150);
}

const isInside = (item, test) => {
  for (let up = item.up; up; up = up.up) if (test(up)) return true;
  return false;
};
const levelOf = (item) => (item.up ? levelOf(item.up) + 1 : 0);

function outlineFile(source) {
  const { definitions, lines, name, language } = source;
  const shown = definitions.filter((item) => item.name && !isInside(item, isFunction));
  if (!shown.length)
    return `${name} (${languageName(language)}, ${lines.count} lines): nothing is defined here that these patterns know.`;
  const head = `${name} (${languageName(language)}, ${lines.count} lines). ${ROUGH}`;
  const row = (item, what) =>
    `${String(source.lineAt(item.start)).padStart(5)} ${"  ".repeat(levelOf(item))}${what}`;
  const full = shown.map((item) => row(item, headOf(source, item)));
  if (full.join("\n").length <= FILE_BUDGET) return [head, ...full].join("\n");
  const short = shown.map((item) => row(item, `${item.kind} ${item.name}`));
  if (short.join("\n").length <= FILE_BUDGET * 1.5)
    return [head, `${shown.length} definitions, so only their names.`, ...short].join("\n");
  const top = shown.filter((item) => !item.up).map((item) => `${item.name}:${source.lineAt(item.start)}`);
  return [
    head,
    `${shown.length} definitions, so only the outer ones, as name:line.`,
    shorten(top, FILE_BUDGET, "find_symbol shows where a name is defined."),
  ].join("\n");
}

/** Returns as many entries as fit, and how many are missing. */
function shorten(entries, budget, more) {
  let size = 0;
  const fits = entries.filter((entry) => (size += entry.length + 2) <= budget);
  return `${fits.join(", ")}${fits.length < entries.length ? ` … and ${entries.length - fits.length} more. ${more}` : ""}`;
}

/** Whether other files can use a definition, as far as its first characters show. */
function isPublic({ text, language }, { name, start }) {
  if (language === "py") return !name.startsWith("_");
  if (language === "go") return /^[A-Z]/.test(name);
  return /^(?:export|pub|public|open|module\.exports|exports)\b/.test(text.slice(start, start + 20));
}

async function outlineFolder(ctx, place, seen) {
  const files = [];
  const folders = new Map(); // folder -> [files, lines, definitions]
  for await (const source of sourcesIn(ctx, place, { seen })) {
    if (isForeign(source.place)) continue;
    const outer = source.definitions.filter(
      (item) => item.name && !["const", "impl", "heading"].includes(item.kind) && !item.up,
    );
    const others = outer.filter((item) => !isPublic(source, item));
    files.push({
      name: source.name,
      isTest: source.place === "test",
      lines: source.lines.count,
      outer: [...outer.filter((item) => !others.includes(item)), ...others].map(
        (item) => `${item.name}:${source.lineAt(item.start)}`,
      ),
    });
    const dir = source.name.includes("/") ? source.name.slice(0, source.name.lastIndexOf("/")) : ".";
    const sums = folders.get(dir) ?? [0, 0, 0];
    folders.set(dir, [sums[0] + 1, sums[1] + source.lines.count, sums[2] + outer.length]);
  }
  if (!files.length) return "There is no source code here.";
  files.sort((a, b) => a.isTest - b.isTest || (a.name < b.name ? -1 : 1));
  const head = `${files.length} source files, ${files.reduce((sum, file) => sum + file.lines, 0).toLocaleString("en")} lines. Names with their lines, public ones first. ${ROUGH}`;
  const [full, empty] = [
    files.filter((file) => file.outer.length),
    files.filter((file) => !file.outer.length),
  ];
  const rest = empty.length
    ? [
        `Nothing defined in: ${shorten(
          empty.map(({ name, lines }) => `${name} (${lines})`),
          800,
          "",
        )}`,
      ]
    : [];
  for (const most of [16, 6, 3]) {
    const rows = full.map(
      ({ name, lines, outer }) =>
        `${name} (${lines}): ${outer.slice(0, most).join(", ")}${outer.length > most ? ` +${outer.length - most}` : ""}`,
    );
    if (rows.join("\n").length <= FOLDER_BUDGET) return [head, ...rows, ...rest].join("\n");
  }
  return [
    head,
    "Too much for one answer, so only the folders. Ask for one of them, or for a file.",
    folderTable(folders),
  ].join("\n");
}

/** Totals per folder. Folders are merged into their parents until the table is short enough. */
function folderTable(folders, most = 70) {
  for (let depth = 12; ; depth--) {
    const sums = new Map();
    for (const [dir, numbers] of folders) {
      const key = dir.split("/").slice(0, depth).join("/");
      sums.set(
        key,
        (sums.get(key) ?? numbers.map(() => 0)).map((sum, i) => sum + numbers[i]),
      );
    }
    if (sums.size > most && depth > 1) continue;
    const rows = [...sums].sort((a, b) => b[1][1] - a[1][1]);
    return [
      ...rows
        .slice(0, most)
        .map(
          ([dir, [files, lines, names]]) =>
            `${dir}/: ${files} files, ${lines.toLocaleString("en")} lines, ${names} definitions`,
        ),
      ...(rows.length > most ? [`… and ${rows.length - most} smaller folders`] : []),
    ].join("\n");
  }
}

// ------------------------------------------------------------- symbols

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

/** "Server.start", "Server::start" or "start" -> { owner, name } */
function readName(value) {
  const text = String(value ?? "")
    .trim()
    .replace(/\(\)?$/, "");
  const [, owner, name] =
    text.match(/^(?:([\w$@.:<>]{1,120})(?:\.|::|#|->))?([#@$]?[\p{L}\w$-]{1,100}[?!]?)$/u) ?? [];
  if (!name)
    throw new No(`"${oneLine(text, 60)}" is not a name. Give one word such as parseConfig, or Server.start.`);
  return { owner: owner?.split(/\.|::/).at(-1), name };
}
const wholeWord = (name) => new RegExp(`(?<![\\w$])${escape(name)}(?![\\w$])`, "g");

// Variables and settings are not in the outline, but find_symbol should find them too.
const VARIABLE = (word) =>
  new RegExp(
    `(?:\\b(?:const|let|var|val|static|final|my|our|local|readonly|export|define|type|typedef)\\s{1,4}(?:[\\w<>\\[\\],.?*&]{1,60}\\s{1,4}){0,3}|^\\s{0,40}(?:self\\.|this\\.|@)?)${word}\\s{0,4}(?::[^=\\n]{1,80})?(?:=(?![=>])|:=)|^\\s{0,40}["']?${word}["']?\\s{0,4}:(?!:)|#\\s{0,4}define\\s{1,4}${word}\\b`,
  );

async function findSymbol(ctx, { name: given, kind }) {
  const { owner, name } = readName(given);
  const word = wholeWord(name);
  const variable = VARIABLE(`${escape(name)}(?![\\w$])`);
  const seen = {};
  const defined = [];
  const used = new Map(); // file -> { isTest, lines }
  let [uses, mentions] = [0, 0];
  let kept = 0;
  for await (const source of sourcesIn(ctx, ".", { seen, wants: (language) => language !== "" })) {
    if (!source.text.includes(name)) continue;
    const isData = !isProgram(source.language);
    const places = new Set(
      isData
        ? []
        : source.definitions
            .filter(
              (item) =>
                item.name === name &&
                (!owner || item.up?.name.split(/[\s<(]/).some((part) => part === owner) || !item.up),
            )
            .map((item) => source.lineAt(item.start)),
    );
    const told = new Set();
    for (const { index } of source.text.matchAll(word)) {
      const line = source.lineAt(index);
      if (told.has(line)) continue;
      told.add(line);
      const text = oneLine(source.lines.text(line), 170);
      if (!isData && markAt(source.marks, index)?.[2]) mentions++;
      else if (
        places.has(line) ||
        (!isData && !owner && variable.test(source.lines.text(line)) && !markAt(source.marks, index))
      ) {
        const item = source.definitions.find((one) => one.name === name && source.lineAt(one.start) === line);
        defined.push({
          file: source.name,
          line,
          text,
          kind: item?.kind ?? "variable",
          up: item?.up?.name,
          place: source.placeAt(index),
        });
      } else {
        uses++;
        if (!used.has(source.name)) used.set(source.name, { place: source.place, lines: [], more: 0 });
        const file = used.get(source.name);
        if (file.lines.length < 40 && ++kept < 20_000) file.lines.push(`  ${line}: ${text}`);
        else file.more++;
      }
    }
  }
  return showSymbol({ name: given, defined, used, uses, mentions, kind, seen });
}

const FUNCTIONS = ["function", "method", "macro"];
const KINDS = {
  function: FUNCTIONS,
  type: ["class", "type", "impl", "table"],
  variable: ["variable", "const", "property", "export"],
};
const byPlace = ({ place }) => ["", "example", "generated", "vendored", "test"].indexOf(place);

function showSymbol({ name, defined, used, uses, mentions, kind, seen }) {
  if (!defined.length && !uses)
    return [
      `"${name}" is not in this folder${mentions ? `, except in ${mentions} comments` : ""}. Check the spelling and the upper and lower case.`,
      ...leftOut(seen),
    ].join("\n");
  // If the name is also defined as a function or type, places that look like variables of that
  // name are only assignments.
  const real = defined.filter((item) => item.kind !== "variable");
  const wanted = (
    KINDS[kind] ? defined.filter((item) => KINDS[kind].includes(item.kind)) : real.length ? real : defined
  ).sort((a, b) => byPlace(a) - byPlace(b));
  const lines = [
    `${name}: ${wanted.length} definition${wanted.length === 1 ? "" : "s"}, ${uses} use${uses === 1 ? "" : "s"} in ${used.size} files${mentions ? `, ${mentions} mentions in comments` : ""}.`,
  ];
  if (kind !== "use") {
    lines.push(
      "",
      wanted.length
        ? "Defined:"
        : "No definition found here. It may come from a package or be made at run time.",
    );
    for (const { file, line, text, up, place } of wanted.slice(0, 25))
      lines.push(
        `${file}:${line}  ${text}${up ? `  (in ${oneLine(up, 50)})` : ""}${place ? `  [${place}]` : ""}`,
      );
    if (wanted.length > 25)
      lines.push(
        `… and ${wanted.length - 25} more. Name the type as well, for example Server.${readName(name).name}.`,
      );
  }
  if (!kind || kind === "use") {
    const files = [...used].sort(
      (a, b) =>
        byPlace(a[1]) - byPlace(b[1]) || b[1].lines.length + b[1].more - a[1].lines.length - a[1].more,
    );
    const most = files.length > 40 ? 2 : files.length > 12 ? 4 : 12;
    let left = kind === "use" ? 14_000 : 6000;
    let told = 0;
    lines.push("", "Used:");
    for (const [file, { place, lines: rows, more }] of files) {
      const rest = more + Math.max(0, rows.length - most);
      const part = [
        `${file}${place ? ` [${place}]` : ""}`,
        ...rows.slice(0, most),
        ...(rest ? [`  … ${rest} more here`] : []),
      ].join("\n");
      if ((left -= part.length) < 0) break;
      lines.push(part);
      told++;
    }
    if (told < files.length)
      lines.push(
        `… and ${files.length - told} more files${kind ? "" : '. Ask with kind "use" to see more of them'}.`,
      );
  }
  return [...lines, ...leftOut(seen)].join("\n");
}

// --------------------------------------------------------------- calls

const NOT_CALLED = new Set(
  "async if for foreach while switch catch return new throw else do sizeof typeof await yield case function fn func def fun sub and or not in is with using lock match unless until when elif print super self this assert del lambda select where import require include echo isset empty unset array list Ok Err Some None Box Vec String".split(
    " ",
  ),
);
const ANY_CALL =
  /(\.|->)?(?<![\w$])([A-Za-z_$][\w$]{0,80})\s{0,3}(?:::<[^<>()\n]{0,60}>|<[^<>()\n]{0,60}>|!|\?\.)?\(/g;
// Method names that are ignored because nearly every language has them built in.
const READY_MADE = new Set(
  "push pop shift map filter forEach reduce find findIndex some every includes indexOf slice splice concat join split trim replace replaceAll match matchAll test exec toString valueOf keys values entries get set has add delete clear then catch finally apply call bind log error warn info debug append extend insert remove sort reverse copy update items format strip lower upper startswith endswith encode decode read write close open iter into_iter collect clone unwrap expect unwrap_or unwrap_or_else unwrap_or_default ok err is_some is_none is_ok is_err as_ref as_mut as_str as_deref as_bytes to_string to_owned to_vec into from try_into try_from len is_empty contains push_str and_then map_err ok_or ok_or_else next take skip chain zip enumerate fold any all min max sum count first last get_mut entry or_insert or_default lock borrow borrow_mut cloned copied iter_mut drain retain extend_from_slice starts_with ends_with parse chars bytes lines size isEmpty equals hashCode stream addAll put containsKey println printf print display path name id send recv flush join_all context with_context".split(
    " ",
  ),
);
const AFTER_DOT = new Set(["js", "py", "rs", "go", "php"]); // languages that never call a method by its bare name
const MOST_CALLERS = 12;
const COMMON = 8; // with this many functions of the same name, a call can no longer be matched to one

const callOf = (name) =>
  new RegExp(
    `(\\.|::|->)?\\s{0,4}(?<![\\w$])${escape(name)}\\s{0,4}(?:::<[^<>()\\n]{0,60}>|<[^<>()\\n]{0,60}>|!|\\?\\.)?\\s{0,4}\\(`,
    "g",
  );
const passedOn = (name, owned) =>
  new RegExp(
    `[(,=:{\\[&]\\s{0,20}${owned === false ? "&?" : "(?:this|self)\\."}${escape(name)}\\s{0,4}[),;}\\]\\n]`,
    "g",
  );
const IMPORT = /(?:^|\n)\s{0,20}(?:import|export|from|use|pub use|using|require)\b[^;=()]{0,400}$/;
/** Describes one definition for the call tree. */
const placeIn = (source, item) => ({
  name: item.name,
  file: source.name,
  line: source.lineAt(item.start),
  start: item.start,
  end: item.end,
  up: item.up?.name,
  owned: Boolean(item.up && !isFunction(item.up)),
  family: familyOf(source.language),
  place: source.placeAt(item.start),
});

/** One pass over the project: finds the callers of `callees` and the definitions of the names in `wanted`. */
async function lookForCalls(ctx, callees, wanted, families, seen, withForeign = true) {
  const breathe = breather();
  const callers = new Map(callees.map(({ name }) => [name, new Map()]));
  const places = new Map(wanted.map((name) => [name, []]));
  const anyWanted = wanted.length
    ? new RegExp(`(?<![\\w$])(?:${wanted.map(escape).join("|")})(?![\\w$])`)
    : undefined;
  const shapes = callees.map((callee) => ({
    ...callee,
    call: callOf(callee.name),
    passed: passedOn(callee.name, callee.owned),
  }));
  for await (const source of sourcesIn(ctx, ".", { seen })) {
    const family = familyOf(source.language);
    if ((families.size && !families.has(family)) || (!withForeign && isForeign(source.place))) continue;
    if (anyWanted?.test(source.text))
      for (const item of source.definitions)
        if (isFunction(item)) places.get(item.name)?.push(placeIn(source, item));
    for (const { name, owned, call, passed } of shapes) {
      if (!source.text.includes(name)) continue;
      await breathe();
      for (const [shape, how] of [
        [call, ""],
        [passed, " (passed on)"],
      ]) {
        if (source.text.search(shape) < 0) continue;
        for (const { 0: text, 1: dot, index } of source.bare.matchAll(shape)) {
          const at = index + text.indexOf(name);
          if (
            !how &&
            AFTER_DOT.has(family) &&
            (owned === true ? !dot : owned === false && family === "rs" && dot === ".")
          )
            continue;
          const isImport = IMPORT.test(source.bare.slice(Math.max(0, at - 400), at));
          const own = source.definitions.some(
            (item) => item.name === name && source.lineAt(item.start) === source.lineAt(at),
          );
          if (isImport || own) continue;
          const around = source.functionAt(at);
          const key = `${source.name}:${around?.start ?? "top"}`;
          const found = callers.get(name);
          if (!found.has(key))
            found.set(key, {
              ...(around
                ? placeIn(source, around)
                : { name: "(outside any function)", file: source.name, place: source.place }),
              at: source.lineAt(at),
              how,
              isTop: !around,
              times: 0,
            });
          found.get(key).times++;
        }
      }
    }
  }
  for (const [name, found] of callers)
    callers.set(
      name,
      [...found.values()].sort((a, b) => byPlace(a) - byPlace(b)),
    );
  return { callers, places };
}

/**
 * The names of the functions that a function calls, in order. Names after a dot are only
 * included if the project defines them.
 */
function callsIn(folder, { file, start, end }) {
  const { bare } = new Source(file, cutLines(decode(folder.read(file, { max: LARGEST }).bytes) ?? ""));
  const calls = new Map(); // name -> whether it comes after a dot
  for (const { 1: dot, 2: name, index } of bare.slice(start, end).matchAll(ANY_CALL)) {
    if (
      NOT_CALLED.has(name) ||
      /\b(?:function|def|func|fn|fun|sub)\s{1,4}$/.test(
        bare.slice(Math.max(0, start + index - 12), start + index),
      )
    )
      continue;
    if (!calls.has(name) && !(dot && READY_MADE.has(name))) calls.set(name, Boolean(dot));
  }
  return [...calls].slice(0, 100);
}

async function traceCalls(ctx, { name: given, depth }) {
  const { owner, name } = readName(given);
  const deep = Math.min(3, Math.max(1, Math.trunc(Number(depth)) || 1));
  const seen = {};
  const everywhere = (await lookForCalls(ctx, [], [name], new Set(), seen)).places.get(name);
  const withForeign = everywhere.every(({ place }) => isForeign(place)); // use vendored and built copies only if there is nothing else, they would show everything twice
  const all = everywhere.filter(({ place }) => withForeign || !isForeign(place));
  const targets = all
    .filter((item) => !owner || item.up?.split(/[\s<(]/).includes(owner))
    .sort((a, b) => byPlace(a) - byPlace(b));
  const lines = targets
    .slice(0, 5)
    .map(({ file, line, up }) => `${name}  ${file}:${line}${up ? `  (in ${oneLine(up, 60)})` : ""}`);
  if (!targets.length)
    lines.push(
      `No function called ${given} is defined here${all.length ? `, but ${all.length} called ${name} ${all.length === 1 ? "is" : "are"}` : ""}.`,
    );
  if (targets.length > 5)
    lines.push(`… and ${targets.length - 5} more with this name. Their calls cannot be told apart.`);

  const families = new Set(targets.map((item) => item.family));
  const sameOwned = (items) =>
    items.every((item) => item.owned) ? true : items.some((item) => item.owned) ? undefined : false;
  const levels = new Map(); // name -> its callers
  const calls = new Map(targets.length ? [[name, callsIn(ctx.folder, targets[0])]] : []); // name -> what it calls
  const places = new Map([[name, targets]]);
  let callees = [{ name, owned: targets.length ? sameOwned(targets) : undefined }];
  let wanted = (calls.get(name) ?? []).map(([callee]) => callee).filter((callee) => callee !== name);
  for (let level = 1; level <= deep && !seen.stopped; level++) {
    const found = await lookForCalls(ctx, callees, wanted, families, seen, withForeign);
    callees = [];
    for (const [callee, callers] of found.callers) {
      levels.set(callee, callers);
      for (const caller of callers.slice(0, MOST_CALLERS))
        if (
          !caller.isTop &&
          !levels.has(caller.name) &&
          !callees.some((other) => other.name === caller.name) &&
          callees.length < 40
        )
          callees.push({ name: caller.name, owned: caller.owned });
    }
    wanted = [];
    for (const [callee, there] of found.places) {
      places.set(
        callee,
        there.filter((item) => item.place !== "test"),
      );
      if (level < deep && places.get(callee).length === 1) calls.set(callee, callsIn(ctx.folder, there[0]));
      wanted.push(
        ...(calls.get(callee) ?? [])
          .map(([next]) => next)
          .filter((next) => !places.has(next) && !wanted.includes(next)),
      );
    }
    wanted = wanted.slice(0, 300);
  }

  const showCallers = (callee, level, done) => {
    const callers = levels.get(callee) ?? [];
    for (const { name: caller, file, at, times, how, up, place, isTop } of callers.slice(0, MOST_CALLERS)) {
      lines.push(
        `${"  ".repeat(level)}${caller}${up ? ` (in ${oneLine(up, 40)})` : ""}  ${file}:${at}${times > 1 ? ` and ${times - 1} more` : ""}${how}${place ? `  [${place}]` : ""}`,
      );
      if (!isTop && level < deep && !done.has(caller))
        (done.add(caller), showCallers(caller, level + 1, done));
    }
    if (callers.length > MOST_CALLERS)
      lines.push(`${"  ".repeat(level)}… and ${callers.length - MOST_CALLERS} more callers`);
  };
  lines.push("", levels.get(name)?.length ? "Called by:" : "Nothing here calls it by name.");
  showCallers(name, 1, new Set([name]));

  const [outside, common] = [new Set(), new Set()];
  const showCalls = (caller, level, done) => {
    for (const [callee, hasDot] of calls.get(caller) ?? []) {
      if (done.has(callee)) continue;
      done.add(callee);
      const there = places.get(callee) ?? [];
      if (!there.length) !hasDot && level === 1 && outside.add(callee);
      else if (there.length > COMMON) common.add(callee);
      else {
        lines.push(
          `${"  ".repeat(level)}${callee}  ${there.length > 2 ? `one of ${there.length} with this name` : there.map(({ file, line }) => `${file}:${line}`).join(" or ")}`,
        );
        if (level < deep) showCalls(callee, level + 1, done);
      }
    }
  };
  lines.push("", "Calls:");
  showCalls(name, 1, new Set([name]));
  if (lines.at(-1) === "Calls:") lines.push("  nothing that is defined here");
  if (common.size) lines.push(`  too common to tell apart: ${shorten([...common], 300, "")}`);
  if (outside.size) lines.push(`  from outside this folder: ${shorten([...outside], 500, "")}`);
  return [
    cutRows(lines, 9000),
    "",
    "Matched by name only: functions with the same name are mixed up, and calls through variables are missed.",
    ...leftOut(seen),
  ].join("\n");
}

/** Cuts a list of lines to a size and adds how many are missing. */
export function cutRows(rows, budget) {
  let size = 0;
  const fits = rows.findIndex((row) => (size += row.length + 1) > budget);
  return fits < 0
    ? rows.join("\n")
    : [...rows.slice(0, fits), `… and ${rows.length - fits} more lines. Ask for a smaller part.`].join("\n");
}

// -------------------------------------------------------------- routes

const VERBS = "get|post|put|patch|delete|options|head";
// Matches login and role checks: requireAuth, @login_required, Depends(get_current_user), …
const GUARD =
  /(?<![\w$])@?[\w$.:]{0,40}?(?:auth(?!or(?!i[sz])|enticity)|log(?:ged)?_?in(?!dex|e|g|t)|sign(?:ed)?_?in(?!g)|current_?user|require_?(?:user|role|session|admin)|is_?admin|admin_?(?:only|required)|permission|guard|protect(?!ion)|jwt|(?<!pa)roles?(?!play)|verify_?token|check_?token|api_?key|bearer|principal|identity|acl(?![aeio])|policy)[\w$!?]{0,40}/i;
// The same inside a handler, where "token" or "login" alone would match too much.
const CHECK =
  /\b(?:req|request|ctx|c|locals|context|session|this)\??\.(?:user|auth|currentUser|state\.user|session\??\.user)\b|\b(?:getServerSession|getSession|getUser|currentUser|current_user|requireUser|require[A-Z]?\w{0,20}Auth\w{0,20}|requireRole\w{0,20}|assertAuth\w{0,20}|ensure(?:Auth|LoggedIn|Admin)\w{0,20}|check(?:Auth|Permission|Access|Role)\w{0,20}|has_?(?:Permission|perm|Role)\w{0,20}|is_?(?:Authenticated|Authorized|Admin)|verify_?(?:Token|Jwt|Session|Signature|IdToken)|jwt_?(?:\.verify|Verify|_required)|validateRequest|constructEvent|timingSafeEqual|denyAccessUnlessGranted|authenticate!?|authorize!?|protected!)(?![\w$])|\bauth\(\)|\b40[13]\b|\b(?:Unauthorized|Forbidden|UNAUTHORIZED|FORBIDDEN|StatusUnauthorized|StatusForbidden)\b/i;
const OPEN_TO_ALL =
  /@(?:Public|SkipAuth|PermitAll|Anonymous|AllowAnonymous|csrf_exempt)\b|\bAllowAny\b|\[AllowAnonymous\]|AllowAnonymous\(\)|\bauth\s{0,3}:\s{0,3}false\b|__return_true|permitAll\(\)/;
// These paths have to be public, so a missing check is expected.
const USUALLY_OPEN =
  /(?:^|[/._ -])(?:log-?in|log-?out|sign-?(?:in|up|out)|register|forgot|reset-?password|verify-?email|callback|oauth2?|health(?:z|check)?|live(?:z|ness)?|ready(?:z|ness)?|status|ping|metrics|favicon[\w.]*|robots\.txt|sitemap[\w.]*|webhooks?|csrf|openapi(?:\.json)?|docs|swagger[\w.-]*|\.well-known|static|assets|public)(?:$|[/.?:_ -])/i;
const SENSITIVE =
  /admin|user|account|delete|remove|upload|import|export|download|internal|debug|config|setting|payment|order|invoice|token|key|password|role|exec|run|file|backup|sql|query/i;

const guardIn = (...texts) => {
  for (const text of texts) {
    if (!text) continue;
    const open = text.match(OPEN_TO_ALL)?.[0];
    if (open) return { open };
    const guard = text.match(GUARD)?.[0];
    if (guard) return { guard };
  }
  return {};
};
const checkIn = (body) => body?.slice(0, 3000).match(CHECK)?.[0];
const joinPath = (...parts) =>
  `/${parts.filter(Boolean).join("/")}`.replace(/\/{2,20}/g, "/").replace(/(?<=.)\/$/, "");
const stringsIn = (code) =>
  [...code.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.){0,300})\1/g)].map(([, , text]) => text);
/** The code inside the parentheses that open at `paren`. */
const inside = (source, paren) =>
  source.partner[paren] > paren
    ? source.code.slice(paren + 1, Math.min(source.partner[paren], paren + 8000))
    : "";
/** The decorators and annotations directly before a position. */
const before = (source, at) => {
  const text = source.code.slice(Math.max(0, at - 1500), at);
  return text.slice(
    Math.max(source.bare.slice(Math.max(0, at - 1500), at).search(/[;{}][^;{}]{0,1500}$/) + 1, 0),
  );
};
/**
 * The code in front of each enclosing block of a position, innermost first:
 * "authenticate(\"jwt\")", "Route::middleware('auth')->group(function ()".
 */
export function headsAround(source, at) {
  const heads = [];
  const { bare, partner, code } = source;
  for (let i = at - 1; i >= 0 && heads.length < 12; i--) {
    const c = bare[i];
    if ((c === "}" || c === ")" || c === "]") && partner[i] < i && partner[i] > 0) i = partner[i];
    else if (c === "{" && partner[i] > at) {
      let start = i;
      while (start > 0 && i - start < 400 && !";{}".includes(bare[start - 1]))
        start =
          "})]".includes(bare[start - 1]) && partner[start - 1] < start - 1 ? partner[start - 1] : start - 1;
      heads.push({ head: code.slice(start, i).trim(), open: i, end: partner[i] });
    }
  }
  return heads;
}
/** The same for languages with indentation-based blocks. */
export function linesAround(source, at) {
  const { lines } = source;
  const heads = [];
  let line = source.lineAt(at);
  let depth = lines.text(line).search(/\S/);
  for (let steps = 0; line > 1 && depth > 0 && steps < 3000; steps++) {
    const text = lines.text(--line);
    const own = text.search(/\S/);
    if (own < 0 || own >= depth || /^\s*#/.test(text)) continue;
    depth = own;
    heads.push({ head: text.trim(), line });
  }
  return heads;
}
/** The position of the innermost open bracket around `at`, or -1. */
function openerOf({ bare, partner }, at) {
  for (let i = at - 1; i >= 0; i--) {
    if (")]}".includes(bare[i]) && partner[i] > 0 && partner[i] < i) i = partner[i];
    else if ("([{".includes(bare[i]) && partner[i] > at) return i;
  }
  return -1;
}
const functionAfter = (source, at) =>
  source.definitions.find((item) => item.start >= at && item.kind !== "const");
const bodyOfItem = (source, item) =>
  item
    ? source.code.slice(item.open ?? item.start, Math.min(item.end, (item.open ?? item.start) + 3000))
    : "";
const lastWord = (text) =>
  text.match(/([\w$]+)\W{0,20}$/)?.[1].replace(/^(?:move|async|await|true|false|null)$/, "") ?? "";

const NOT_ROUTERS =
  /^(?:axios|https?|\$http|request|fetch|client|agent|superagent|got|ky|needle|nock|page|cy|\w*[cC]lient|\$|jQuery|cache|map|params|headers|cookies?|store|storage|redis|session|config|env|searchParams|formData|query|localStorage|sessionStorage|db|knex|i18n|registry|mock\w*|res|response|req|this\.http|supertest|expect|Reflect|_)$/;
const JS_FRAMEWORKS =
  /\b(?:from|require\()\s{0,3}["'](express|fastify|koa|@koa\/router|koa-router|hono|polka|restify|elysia|itty-router|@hapi\/hapi|find-my-way|@oak\/oak)["'/]/;
const JS_ROUTE = new RegExp(
  `(?:\\b([\\w$.]{1,60})|\\))\\s{0,60}\\.(${VERBS}|del|all|use)\\s{0,3}(?:<[^<>()\\n]{0,80}>)?\\(\\s{0,60}(["'\`])([^"'\`\\n]{0,200})\\3`,
  "g",
);

/** The module from which a name was imported. */
const importOf = (code, name) =>
  name &&
  code.match(
    new RegExp(
      `(?:import|const|let|var)\\s{1,9}[^;="'\`]{0,300}?(?<![\\w$])${escape(name)}(?![\\w$])[^;="'\`]{0,300}?(?:from\\s{0,9}|=\\s{0,9}(?:await\\s{1,3}import|require)\\(\\s{0,9})["'\`]([^"'\`\\n]{1,200})["'\`]`,
    ),
  )?.[1];

function jsRouters(source) {
  const { code } = source;
  const framework = code.match(JS_FRAMEWORKS)?.[1];
  const routes = [];
  const used = []; // checks that apply to everything after them: app.use(requireAuth)
  for (const { index } of code.matchAll(/\.use\(/g)) {
    const args = inside(source, index + 4);
    const guard =
      !/^\s*["'`]\/.{0,200}(?:=>|function)/.test(args) &&
      args.length < 400 &&
      guardIn(args.replace(/(["'`])(?:(?!\1).){0,200}\1/g, "")).guard;
    if (guard)
      used.push({
        index,
        guard,
        path: stringsIn(args)[0] ?? "",
        object: lastWord(code.slice(Math.max(0, index - 60), index)),
      });
  }
  for (const hit of code.matchAll(JS_ROUTE)) {
    const [text, object = "", verb, , path] = hit;
    const name = object.split(".").pop();
    const paren = hit.index + text.lastIndexOf("(", text.length - path.length - 2);
    const args = inside(source, paren).slice(path.length + 2);
    if (
      NOT_ROUTERS.test(name) ||
      NOT_ROUTERS.test(object) ||
      !/^(?:[/*:]|$)/.test(path) ||
      (!path && !framework)
    )
      continue;
    const isMount = verb === "use";
    const rest = args.replace(/^\s*,?\s*/, "");
    if (
      !rest ||
      (!framework && !/=>|\bfunction\b/.test(rest) && !/(?:app|router|server|routes?|api)$/i.test(name)) ||
      (!/=>|\bfunction\b/.test(rest) && /^[{["'`\d]/.test(rest) && verb !== "get")
    )
      continue;
    const handler = /=>|\bfunction\b/.test(rest) ? "" : lastWord(rest);
    const whole = rest.split(/=>|\bfunction\b/)[0];
    const parts = isMount && handler ? whole.slice(0, whole.lastIndexOf(handler)) : whole; // "authRouter" is the router being mounted, not a check
    const mounts = isMount && {
      name: handler,
      from:
        rest.match(/\brequire\(\s{0,9}["'`]([^"'`\n]{1,200})["'`]\s{0,9}\)(?:\.\w{1,40})?\s{0,9}$/)?.[1] ??
        importOf(code, handler),
    };
    const { guard, open } = guardIn(
      parts.replace(/(["'`])(?:(?!\1).){0,200}\1/g, (one) => (/auth|jwt|role/i.test(one) ? one : "")),
    );
    const outer = used.findLast(
      (use) =>
        use.index < hit.index &&
        (!use.path || path.startsWith(use.path.replace(/\*$/, ""))) &&
        (!name || use.object === name),
    );
    routes.push({
      at: hit.index + text.indexOf(`.${verb}`) + 1,
      method: isMount ? "MOUNT" : verb === "del" ? "DELETE" : verb === "all" ? "ANY" : verb.toUpperCase(),
      path: path || "/",
      handler,
      object: name,
      mounts,
      guard: guard ?? (open ? undefined : outer?.guard),
      open,
      body: checkIn(rest),
      kind: framework ?? "router",
    });
  }
  for (const hit of code.matchAll(/\.route\(\s{0,60}(?:(["'`])([^"'`\n]{1,200})\1\s{0,60}\)|\{)/g)) {
    const paren = hit.index + 6;
    if (hit[2] === undefined) {
      const args = inside(source, paren);
      const path = args.match(/\b(?:url|path)\s{0,9}:\s{0,9}["'`]([^"'`\n]{1,200})/)?.[1];
      const methods = args.match(/\bmethod\s{0,9}:\s{0,9}(\[[^\]]{0,200}\]|["'`][\w*]{1,10}["'`])/)?.[1];
      if (path && methods)
        routes.push({
          at: hit.index,
          method: stringsIn(methods).join(","),
          path,
          handler: args.match(/\bhandler\s{0,9}:\s{0,9}([\w$.]{1,80})/)?.[1],
          ...guardIn(args.split(/\bhandler\b/)[0]),
          body: checkIn(args),
          kind: framework ?? "router",
        });
      continue;
    }
    for (let at = source.partner[paren] + 1, n = 0; n < 8; n++) {
      const next = code.slice(at, at + 200).match(new RegExp(`^\\s{0,150}\\.(${VERBS}|all)\\(`));
      if (!next) break;
      const open = at + next[0].length - 1;
      const args = inside(source, open);
      routes.push({
        at: open - next[1].length,
        method: next[1] === "all" ? "ANY" : next[1].toUpperCase(),
        path: hit[2],
        handler: /=>|\bfunction\b/.test(args) ? "" : lastWord(args),
        ...guardIn(args.split(/=>|\bfunction\b/)[0]),
        body: checkIn(args),
        kind: framework ?? "router",
      });
      at = source.partner[open] + 1;
      if (at < 2) break;
    }
  }
  return routes;
}

/**
 * Decorated classes: NestJS, Spring, JAX-RS, Micronaut and ASP.NET all set the path on the
 * class and on the method.
 */
function decorated(source, { classPath, method: shape, kind }) {
  const { code } = source;
  const routes = [];
  for (const hit of code.matchAll(shape)) {
    const item = functionAfter(source, hit.index);
    if (!item || markAt(source.marks, hit.index)) continue;
    const paren = code[hit.index + hit[0].length - 1] === "(" ? hit.index + hit[0].length - 1 : -1;
    const args = paren < 0 ? "" : inside(source, paren);
    if (!isFunction(item)) continue; // the decorator belongs to the class
    const owner = item.up;
    const near = before(source, hit.index) + code.slice(hit.index, item.open ?? item.end);
    const atClass = owner ? before(source, owner.start) : "";
    const prefix = owner
      ? (atClass
          .match(classPath)
          ?.slice(1)
          .find((text) => text !== undefined) ?? "")
      : "";
    const own = stringsIn(
      args.replace(
        /\b(?:produces|consumes|headers|name|params|Name|Order)\s{0,3}=\s{0,3}(?:\{[^}]{0,300}\}|["'][^"']{0,200}["'])/g,
        "",
      ),
    ).filter((text) => !/^(?:[A-Z]+|application\/.*)$/.test(text));
    const verb =
      (hit.groups?.verb ?? "").replace(/^Request$/, "") ||
      args.match(/\bmethod\s{0,3}=\s{0,3}\{?\s{0,3}(?:RequestMethod\.)?(\w{3,7})/)?.[1] ||
      near.match(/@(GET|POST|PUT|PATCH|DELETE)\b/)?.[1] ||
      "ANY";
    const extra = kind(source) === "JAX-RS" ? near.match(/@Path\(\s{0,9}"([^"\n]{0,200})"/)?.[1] : undefined;
    const paths = extra !== undefined ? [extra] : own.length ? own : [""];
    for (const path of paths)
      routes.push({
        at: hit.index,
        method: verb.toUpperCase().replace("MAPPING", ""),
        path: joinPath(
          prefix.replace("[controller]", owner?.name.replace(/Controller$/, "").toLowerCase() ?? ""),
          path.replace("[action]", item.name),
        ),
        handler: item.name,
        ...guardIn(near.replace(hit[0] + args, ""), atClass),
        body: checkIn(bodyOfItem(source, item)),
        kind: kind(source),
      });
  }
  return routes;
}
const JAVA_PATH =
  /@(?:RequestMapping|Path|Controller)\(\s{0,9}(?:(?:value|path)\s{0,3}=\s{0,3})?\{?\s{0,9}"([^"\n]{0,200})"/;

/** File-based routes: Next.js, Remix, SvelteKit, Nuxt, Astro. */
function fileRoutes(source) {
  const { name, code, definitions } = source;
  const exported = (names) =>
    names.filter((one) =>
      new RegExp(
        `\\bexport\\s{1,9}(?:(?:async\\s{1,9})?function\\s{1,9}|(?:const|let)\\s{1,9})${one}\\b|\\bexport\\s{0,9}(?:const\\s{0,9})?\\{[^}]{0,500}\\b${one}\\b`,
      ).test(code),
    );
  const clean = (path) =>
    joinPath(
      path
        .split("/")
        .filter((part) => !/^\(.{1,60}\)$|^@/.test(part))
        .map((part) =>
          part.replace(/^\[\[?\.\.\.([\w-]{1,60})\]\]?$/, "*$1").replace(/\[([\w-]{1,60})\]/g, ":$1"),
        )
        .join("/"),
    );
  const of = (verb, path, kind) => {
    const item = definitions.find((one) => one.name === verb);
    const isWrapped = item?.kind === "const"; // export const GET = withAuth(handler)
    return {
      at: item?.start ?? 0,
      method: verb,
      path,
      ...(isWrapped && guardIn(headOf(source, item).split("=")[1])),
      body: checkIn(item && !isWrapped ? bodyOfItem(source, item) : code),
      kind,
    };
  };
  const all = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
  let part;
  if ((part = name.match(/(?:^|\/)app\/(?:(.{0,300})\/)?route\.[jt]sx?$/)))
    return exported(all).map((verb) => of(verb, clean(part[1] ?? ""), "Next.js"));
  if ((part = name.match(/(?:^|\/)pages\/(api\/.{1,300})\.[jt]sx?$/))) {
    const verbs = [
      ...new Set(
        [
          ...code.matchAll(
            /\bmethod\s{0,3}(?:===?|!==?)\s{0,3}["'](\w{3,7})["']|\bcase\s{1,3}["'](GET|POST|PUT|PATCH|DELETE)["']/g,
          ),
        ].map(([, a, b]) => a ?? b),
      ),
    ];
    return [
      {
        at: 0,
        method: verbs.join(",") || "ANY",
        path: clean(part[1].replace(/\/index$/, "")),
        ...guardIn(code.match(/export\s{1,9}default\s{1,9}([\w$]{1,60}\()/)?.[1]),
        body: checkIn(code),
        kind: "Next.js",
      },
    ];
  }
  if ((part = name.match(/(?:^|\/)src\/routes\/(?:(.{0,300})\/)?\+server\.[jt]s$/)))
    return exported(all).map((verb) => of(verb, clean(part[1] ?? ""), "SvelteKit"));
  if (
    (part = name.match(/(?:^|\/)src\/routes\/(?:(.{0,300})\/)?\+page\.server\.[jt]s$/)) &&
    exported(["actions"]).length
  )
    return [
      {
        at: code.indexOf("actions"),
        method: "POST",
        path: clean(part[1] ?? ""),
        body: checkIn(code.slice(code.indexOf("actions"))),
        kind: "SvelteKit",
      },
    ];
  if (
    (part = name.match(
      /(?:^|\/)server\/(api|routes)\/(.{1,300}?)(?:\.(get|post|put|patch|delete))?\.[mc]?[jt]s$/,
    )) &&
    /\b(?:define)?(?:Cached)?EventHandler\(/i.test(code)
  )
    return [
      {
        at: 0,
        method: part[3]?.toUpperCase() ?? "ANY",
        path: clean(`${part[1] === "api" ? "api/" : ""}${part[2].replace(/(?:^|\/)index$/, "")}`),
        body: checkIn(code),
        kind: "Nuxt",
      },
    ];
  if ((part = name.match(/(?:^|\/)src\/pages\/(.{1,300})\.[jt]s$/)) && exported(all).length)
    return exported(all).map((verb) => of(verb, clean(part[1].replace(/(?:^|\/)index$/, "")), "Astro"));
  if (
    (part = name.match(/(?:^|\/)app\/routes\/(.{1,300}?)(?:\/route)?\.[jt]sx?$/)) &&
    exported(["loader", "action"]).length
  ) {
    const path = part[1]
      .replace(/\[(.)\]/g, "$1")
      .split(/[./]/)
      .filter((one) => one && !one.startsWith("_"))
      .map((one) => one.replace(/^\$$/, "*").replace(/^\$/, ":").replace(/_$/, ""))
      .join("/");
    return exported(["loader", "action"]).map((one) => ({
      ...of(one, joinPath(path), "Remix"),
      method: one === "loader" ? "GET" : "POST",
    }));
  }
  return [];
}

/** Functions that a browser can call directly: server actions, tRPC and GraphQL. */
function jsRemote(source) {
  const { code, definitions } = source;
  const routes = [];
  if (/^\s{0,200}["']use server["']/.test(code))
    for (const item of definitions)
      if (isFunction(item) && !item.up && /^export\b/.test(code.slice(item.start, item.start + 10)))
        routes.push({
          at: item.start,
          method: "ACTION",
          path: item.name,
          body: checkIn(bodyOfItem(source, item)),
          kind: "Next.js server action",
        });
  for (const { 1: name, 2: procedure, index } of code.matchAll(
    /([\w$]{1,60})\s{0,3}:\s{0,3}([\w$.]{0,60}[pP]rocedure)\b/g,
  )) {
    const chain = code.slice(index, index + 4000).match(/\.(query|mutation|subscription)\(/)?.[1];
    if (chain)
      routes.push({
        at: index,
        method: chain.toUpperCase(),
        path: name,
        ...(/public|base/i.test(procedure)
          ? { open: procedure }
          : /^t?\.?procedure$/.test(procedure)
            ? {}
            : { guard: procedure }),
        body: checkIn(code.slice(index, index + 1500)),
        kind: "tRPC",
      });
  }
  for (const { 1: type, index, 0: text } of code.matchAll(
    /\b(Query|Mutation|Subscription)\s{0,3}:\s{0,3}\{/g,
  )) {
    const open = index + text.length - 1;
    for (let at = open + 1; at < source.partner[open]; at++) {
      const [space, name] =
        source.bare
          .slice(at, at + 200)
          .match(/^(\s{0,90})(?:async\s{1,3})?([A-Za-z_]\w{0,60})\s{0,3}[:(]/)
          ?.slice(1) ?? [];
      const end = nextComma(source, at, source.partner[open]);
      if (name)
        routes.push({
          at: at + space.length,
          method: type.toUpperCase(),
          path: name,
          ...guardIn(
            code
              .slice(at, Math.min(end, at + 200))
              .split("{")[0]
              .replace(name, ""),
          ),
          body: checkIn(code.slice(at, end)),
          kind: "GraphQL",
        });
      at = end;
    }
  }
  for (const { 1: type, index } of code.matchAll(/@(Query|Mutation|Subscription)\(/g)) {
    const item = functionAfter(source, index);
    if (
      item &&
      isFunction(item) &&
      !/@(?:Body|Param|Headers|Req)\b/.test(headOf(source, item)) &&
      /graphql/i.test(code)
    )
      routes.push({
        at: index,
        method: type.toUpperCase(),
        path: item.name,
        ...guardIn(before(source, item.start), item.up ? before(source, item.up.start) : ""),
        body: checkIn(bodyOfItem(source, item)),
        kind: "GraphQL",
      });
  }
  return routes;
}
/** The position of the next comma at this level of an object or list. */
function nextComma({ bare, partner }, from, last) {
  for (let i = from; i < last; i++) {
    if ("([{".includes(bare[i]) && partner[i] > i) i = partner[i];
    else if (bare[i] === ",") return i;
  }
  return last;
}

/** Servers without a router, which compare the path themselves. */
function plainServer(source) {
  const { code } = source;
  if (
    !/\bcreateServer\(|\bBun\.serve\(|\bDeno\.serve\(|\baddEventListener\(\s{0,9}["']fetch["']|\basync fetch\(\s{0,9}req/.test(
      code,
    )
  )
    return [];
  const routes = [];
  for (const { 1: a, 2: b, index } of code.matchAll(
    /(?:pathname|\burl|\bpath)\s{0,3}={2,3}\s{0,3}["'`](\/[^"'`\n]{0,200})["'`]|\bcase\s{1,3}["'](\/[^"'\n]{0,200})["']\s{0,3}:/g,
  )) {
    const rest = code.slice(index, index + 1200);
    routes.push({
      at: index,
      method: rest.slice(0, 300).match(/method\s{0,3}[!=]={1,2}\s{0,3}["'](\w{3,7})["']/)?.[1] ?? "ANY",
      path: a ?? b,
      body: checkIn(rest.slice(1).split(/\bcase\s{1,3}["']\/|(?:pathname|\burl)\s{0,3}={2,3}/)[0]),
      kind: "Node server",
    });
  }
  return routes;
}

/**
 * Resolves the argument of include_router(items.router):
 * { module: "app.routers.items", name: "router" }. Without a module, the router is in the
 * same file.
 */
function pythonTarget(code, target) {
  const [first, ...rest] = target.split(".");
  const [, module, own] =
    code.match(
      new RegExp(
        `^from\\s{1,9}([\\w.]{1,200})\\s{1,9}import\\s{1,9}(?:\\([^)]{0,600}?|[^\\n(]{0,400}?)(?:\\b(\\w{1,80})\\s{1,9}as\\s{1,9})?(?<!\\w)${first}(?!\\w)`,
        "m",
      ),
    ) ?? [];
  if (module)
    return rest.length
      ? { module: `${module}${module.endsWith(".") ? "" : "."}${own ?? first}`, name: rest.at(-1) }
      : { module, name: own ?? first };
  const [, plain] =
    code.match(new RegExp(`^import\\s{1,9}([\\w.]{1,200})(?:\\s{1,9}as\\s{1,9}${first}\\b)`, "m")) ?? [];
  if (plain) return { module: plain, name: rest.at(-1) };
  return rest.length
    ? { module: target.slice(0, target.lastIndexOf(".")), name: rest.at(-1) }
    : { name: first };
}

function pythonRoutes(source) {
  const { code, name } = source;
  const routes = [];
  for (const { 1: object, 2: how, index, 0: text } of code.matchAll(
    /\b(\w{1,60})\.(include_router|register_blueprint|mount)\(/g,
  )) {
    const args = inside(source, index + text.length - 1);
    const target = args.match(
      how === "mount"
        ? /^\s{0,60}["'][^"'\n]{0,200}["']\s{0,9},\s{0,60}([A-Za-z_][\w.]{0,120})/
        : /^\s{0,60}(?:\w{1,20}\s{0,3}=\s{0,3})?([A-Za-z_][\w.]{0,120})/,
    )?.[1];
    const prefix = args.match(
      how === "mount"
        ? /^\s{0,60}["']([^"'\n]{0,200})/
        : /\b(?:url_)?prefix\s{0,3}=\s{0,3}["']([^"'\n]{0,200})/,
    )?.[1];
    if (target)
      routes.push({
        at: index,
        method: "MOUNT",
        path: prefix || "/",
        handler: target,
        object,
        mounts: pythonTarget(code, target),
        guard: guardIn(args.match(/dependencies\s{0,3}=[\s\S]{0,300}/)?.[0]).guard,
        kind: how === "register_blueprint" ? "Flask" : "FastAPI",
      });
  }
  const prefixes = new Map(); // variable -> { prefix, guard }
  for (const { 1: variable, 2: kind, index, 0: text } of code.matchAll(
    /^(\w{1,60})\s{0,3}(?::[^=\n]{1,60})?=\s{0,3}(?:\w{1,40}\.)?(APIRouter|Blueprint|FastAPI|Flask|Sanic|Quart|Bottle|Router|Starlette)\(/gm,
  )) {
    const args = inside(source, index + text.length - 1);
    prefixes.set(variable, {
      kind,
      prefix: args.match(/\b(?:url_)?prefix\s{0,3}=\s{0,3}["']([^"'\n]{0,200})/)?.[1] ?? "",
      guard: guardIn(args.match(/dependencies\s{0,3}=[\s\S]{0,300}/)?.[0]).guard,
    });
  }
  for (const { 1: variable, index } of code.matchAll(/^@(\w{1,60})\.before_(?:app_)?request\b/gm)) {
    const item = functionAfter(source, index);
    const guard =
      item &&
      (guardIn(code.slice(index + 1, item.start).replace(/before_\w+/, "")).guard ??
        guardIn(item.name).guard ??
        checkIn(bodyOfItem(source, item)));
    if (guard && prefixes.has(variable)) prefixes.get(variable).guard ??= guard;
  }
  for (const hit of code.matchAll(
    new RegExp(`^[ \\t]{0,40}@([\\w.]{1,80})\\.(route|${VERBS}|websocket|api_route)\\(`, "gm"),
  )) {
    const paren = hit.index + hit[0].length - 1;
    const args = inside(source, paren);
    const path = args.match(/^\s{0,60}(?:(?:path|rule)\s{0,3}=\s{0,3})?r?["']([^"'\n]{0,200})["']/)?.[1];
    if (path === undefined || !/^(?:[/^<{:]|$)/.test(path) || /mock|patch|respx|responses/.test(hit[1]))
      continue;
    const item = functionAfter(source, hit.index);
    const router = prefixes.get(hit[1].split(".").pop());
    const above = item
      ? code.slice(source.lines.start(firstDecorator(source, source.lineAt(item.start))), item.start)
      : "";
    const head = item ? headOf(source, item) : "";
    const given =
      head.match(/(?:Depends|Security)\(\s{0,9}([\w.]{1,80})/g)?.find((one) => GUARD.test(one)) ??
      head.match(/\b\w{0,40}(?:CurrentUser|current_user|AuthUser)\w{0,40}/)?.[0];
    const methods = args.match(/\bmethods\s{0,3}=\s{0,3}[[({]([^\])}]{0,200})/)?.[1];
    routes.push({
      at: hit.index,
      method: methods
        ? stringsIn(methods).join(",").toUpperCase()
        : /^(?:route|api_route)$/.test(hit[2])
          ? "GET"
          : hit[2].toUpperCase(),
      path: joinPath(router?.prefix, path),
      object: hit[1].split(".").pop(),
      handler: item?.name,
      guard:
        given ??
        guardIn(
          above.replace(
            /@[\w.]{1,80}\.(?:route|get|post|put|patch|delete|websocket|api_route)\(\s{0,60}r?["'][^"'\n]{0,200}["']/g,
            "",
          ),
        ).guard ??
        router?.guard,
      open: above.match(OPEN_TO_ALL)?.[0],
      body: checkIn(bodyOfItem(source, item)),
      kind:
        router && router.kind !== "Router"
          ? router.kind.replace("APIRouter", "FastAPI").replace("Blueprint", "Flask")
          : /fastapi/i.test(code)
            ? "FastAPI"
            : "Flask",
    });
  }
  if (/\burlpatterns\b/.test(code) || /(?:^|\/)urls\.py$/.test(name)) {
    for (const hit of code.matchAll(
      /\b(path|re_path|url)\(\s{0,60}r?(["'])([^"'\n]{0,200})\2\s{0,60},\s{0,60}([\w.]{1,120})/g,
    )) {
      const args = inside(source, hit.index + hit[1].length);
      const isMount = hit[4] === "include";
      if (/^(?:admin\.site|static)\b/.test(hit[4])) continue;
      routes.push({
        at: hit.index,
        method: isMount ? "MOUNT" : "ANY",
        path: joinPath(hit[3]),
        handler: hit[4].replace(/\.as_view$/, ""),
        ...guardIn(
          args.replace(hit[4], "").replace(/^[^,]{0,300},/, ""),
          /^(?:login_required|permission_required|staff_member_required)$/.test(hit[4]) ? hit[4] : "",
        ),
        kind: "Django",
      });
    }
  }
  for (const { 1: path, 2: view, index } of code.matchAll(
    /\brouter\.register\(\s{0,9}r?["']([^"'\n]{0,200})["']\s{0,9},\s{0,9}([\w.]{1,100})/g,
  ))
    routes.push({ at: index, method: "CRUD", path: joinPath(path), handler: view, kind: "Django REST" });
  for (const { 1: path, 2: view, 3: rest, index } of code.matchAll(
    /\b(?:Route|WebSocketRoute)\(\s{0,60}["'](\/[^"'\n]{0,200})["']\s{0,9},\s{0,60}(?:endpoint\s{0,3}=\s{0,3})?([\w.]{1,100})([^\n]{0,200})/g,
  ))
    routes.push({
      at: index,
      method: stringsIn(rest.match(/methods\s{0,3}=\s{0,3}\[([^\]]{0,100})/)?.[1] ?? "").join(",") || "GET",
      path,
      handler: view,
      ...guardIn(view),
      kind: "Starlette",
    });
  for (const { 1: verb, 2: path, 3: view, index } of code.matchAll(
    /\b(?:router\.add_|web\.)(get|post|put|patch|delete|view)\(\s{0,60}["'](\/[^"'\n]{0,200})["']\s{0,9},\s{0,60}([\w.]{1,100})/g,
  ))
    routes.push({
      at: index,
      method: verb.toUpperCase(),
      path,
      handler: view,
      ...guardIn(view),
      kind: "aiohttp",
    });
  for (const { 1: path, 2: view, index } of code.matchAll(
    /\(\s{0,60}r?["'](\/[^"'\n]{0,200})["']\s{0,9},\s{0,60}([\w.]{1,80}Handler)\b/g,
  ))
    routes.push({ at: index, method: "ANY", path, handler: view, kind: "Tornado" });
  return routes;
}
function firstDecorator({ lines }, line) {
  let first = line;
  for (let at = line - 1; at > 0 && line - at < 40; at--) {
    const text = lines.text(at);
    if (/^\s*@/.test(text)) first = at;
    else if (!text.trim() || /^\s*(?:def|class|return|import|from)\b/.test(text)) break;
  }
  return first;
}

function kotlinRoutes(source) {
  const { code } = source;
  if (!/io\.ktor/.test(code)) return [];
  return [
    ...code.matchAll(
      /\b(get|post|put|patch|delete|head|options)(?:<[^<>\n]{1,80}>)?\s{0,3}(?:\(\s{0,9}"([^"\n]{0,200})"[^)\n]{0,100}\))?\s{0,3}\{/g,
    ),
  ].map(({ 1: verb, 2: path = "", index, 0: text }) => {
    const heads = headsAround(source, index).map(({ head }) => head);
    const outer = heads
      .map((head) => head.match(/\broute\(\s{0,9}"([^"\n]{0,200})"/)?.[1])
      .filter(Boolean)
      .reverse();
    return {
      at: index,
      method: verb.toUpperCase(),
      path: joinPath(...outer, path),
      ...guardIn(...heads.filter((head) => /\b(?:authenticate|authorize|withRole)/.test(head))),
      body: checkIn(inside(source, index + text.length - 1)),
      kind: "Ktor",
    };
  });
}

function csharpRoutes(source) {
  const { code } = source;
  const routes = decorated(source, {
    classPath: /\[Route\(\s{0,9}"([^"\n]{0,200})"/,
    method: /\[Http(?<verb>Get|Post|Put|Patch|Delete|Head|Options)\b\(?/g,
    kind: () => "ASP.NET",
  });
  const groups = new Map();
  const chainOf = (paren) =>
    code.slice(source.partner[paren] + 1, source.partner[paren] + 600).match(/^[^;]{0,600}/)[0];
  for (const { 1: variable, 2: path, index, 0: text } of code.matchAll(
    /\b(\w{1,60})\s{0,3}=\s{0,3}\w{1,60}\.MapGroup\(\s{0,9}"([^"\n]{0,200})"/g,
  ))
    groups.set(variable, {
      path,
      ...guardIn(chainOf(index + text.indexOf("(")).match(/RequireAuthorization\([^)\n]{0,100}\)/)?.[0]),
    });
  for (const { 1: object, 2: verb, 3: path, index, 0: text } of code.matchAll(
    /\b(\w{1,60})\.Map(Get|Post|Put|Patch|Delete|Methods)\(\s{0,60}"([^"\n]{0,200})"/g,
  )) {
    const paren = index + text.indexOf("(");
    const group = groups.get(object);
    const chain = chainOf(paren);
    routes.push({
      at: index,
      method: verb === "Methods" ? "ANY" : verb.toUpperCase(),
      path: joinPath(group?.path, path),
      guard:
        chain.match(/RequireAuthorization\([^)\n]{0,100}\)/)?.[0] ??
        guardIn(before(source, index + text.length + 200).match(/\[Authorize[^\]\n]{0,100}\]/)?.[0]).guard ??
        group?.guard,
      open: chain.match(OPEN_TO_ALL)?.[0],
      body: checkIn(inside(source, paren)),
      kind: "ASP.NET",
    });
  }
  return routes;
}

function phpRoutes(source) {
  const { code, name, text: all } = source;
  const routes = [];
  for (const hit of code.matchAll(
    /\bRoute::(?:([\w]{1,20}\([^;{]{0,300}?\))->)?(get|post|put|patch|delete|options|any|match|resource|apiResource|view)\(/g,
  )) {
    const paren = hit.index + hit[0].length - 1;
    const args = inside(source, paren);
    const chain = code.slice(source.partner[paren] + 1, source.partner[paren] + 500).match(/^[^;]{0,500}/)[0];
    const heads = headsAround(source, hit.index).map(({ head }) => head);
    const [first, second] = stringsIn(args);
    const isMatch = hit[2] === "match";
    const prefix = heads
      .map((head) => head.match(/prefix(?:\(|['"]\s{0,3}=>)\s{0,3}['"]([^'"\n]{0,200})/)?.[1])
      .filter(Boolean)
      .reverse();
    const middle = [hit[1], chain, ...heads].map(
      (part) => part?.match(/(?:middleware|can|auth)\w{0,20}(?:\(|['"]\s{0,3}=>)[^)]{0,200}/)?.[0],
    );
    const pathText = isMatch ? args.slice(args.indexOf("]")).match(/['"]([^'"\n]{0,200})/)?.[1] : first;
    const controller =
      args
        .match(/\[\s{0,9}([\w\\]{1,200})::class\s{0,9},\s{0,9}['"](\w{1,80})/)
        ?.slice(1)
        .join(".") ??
      args.match(/([\w\\]{1,200})::class/)?.[1] ??
      (second?.includes("@") ? second.replace("@", ".") : "");
    if (pathText !== undefined)
      routes.push({
        at: hit.index,
        method: isMatch
          ? args
              .slice(0, args.indexOf("]"))
              .match(/\w{3,7}/g)
              ?.join(",")
              .toUpperCase()
          : /resource/i.test(hit[2])
            ? "CRUD"
            : hit[2].toUpperCase(),
        path: joinPath(/(?:^|\/)routes\/api\.php$/.test(name) ? "api" : "", ...prefix, pathText),
        handler: controller.split("\\").pop(),
        ...guardIn(...middle),
        body: /function|fn\s{0,3}\(/.test(args) ? checkIn(args) : undefined,
        kind: "Laravel",
      });
  }
  for (const hit of all.matchAll(
    /(?:#\[|@)Route\(\s{0,9}(?:path\s{0,3}[:=]\s{0,3})?["']([^"'\n]{0,200})["']([^\n]{0,400})/g,
  )) {
    const item = functionAfter(source, hit.index);
    if (!item || !isFunction(item)) continue;
    const above = all
      .slice(Math.max(0, item.start - 900), item.start)
      .split(/[;{}]\s*\n/)
      .pop();
    const atClass = item.up ? all.slice(Math.max(0, item.up.start - 900), item.up.start) : "";
    const prefix = atClass.match(
      /(?:#\[|@)Route\(\s{0,9}(?:path\s{0,3}[:=]\s{0,3})?["']([^"'\n]{0,200})/,
    )?.[1];
    routes.push({
      at: hit.index,
      method:
        stringsIn(hit[2].match(/methods\s{0,3}[:=]\s{0,3}[[{]([^\]}]{0,100})/)?.[1] ?? "").join(",") || "ANY",
      path: joinPath(prefix, hit[1]),
      handler: item.name,
      ...guardIn(
        above.match(/IsGranted[^\n]{0,100}|Security\([^\n]{0,100}/)?.[0],
        atClass.match(/IsGranted[^\n]{0,100}/)?.[0],
      ),
      body: checkIn(bodyOfItem(source, item)),
      kind: "Symfony",
    });
  }
  for (const hit of code.matchAll(
    /\$(\w{1,60})->(get|post|put|patch|delete|any|map)\(\s{0,60}(?:\[[^\]]{0,100}\]\s{0,9},\s{0,9})?['"](\/[^'"\n]{0,200}|)['"]\s{0,9},/g,
  )) {
    if (/client|http|request|response|cache|session|crawler|this$/i.test(hit[1])) continue;
    const paren = hit.index + hit[0].indexOf("(");
    const chain = code.slice(source.partner[paren] + 1, source.partner[paren] + 300).match(/^[^;]{0,300}/)[0];
    routes.push({
      at: hit.index,
      method: hit[2].toUpperCase(),
      path: hit[3] || "/",
      ...guardIn(
        chain,
        ...headsAround(source, hit.index).map(({ head }) => head.match(/middleware[^)]{0,200}/)?.[0]),
      ),
      body: checkIn(inside(source, paren)),
      kind: "Slim or Lumen",
    });
  }
  for (const hit of code.matchAll(
    /\bregister_rest_route\(\s{0,60}['"]([^'"\n]{1,200})['"]\s{0,9},\s{0,60}['"]([^'"\n]{1,300})['"]/g,
  )) {
    const args = inside(source, hit.index + 19);
    const permission = args.match(
      /permission_callback['"]\s{0,9}=>\s{0,9}(['"]?[\w\\]{1,100}|\[[^\]]{0,200}\]|function[\s\S]{0,400}|fn[^,]{0,200})/,
    )?.[1];
    routes.push({
      at: hit.index,
      method:
        args
          .match(/['"]methods['"]\s{0,9}=>\s{0,9}['"]?([\w:]{1,60})/)?.[1]
          ?.replace(/^.*::/, "")
          .toUpperCase() ?? "GET",
      path: joinPath("wp-json", hit[1], hit[2]),
      handler: "",
      guard:
        permission && !/__return_true/.test(permission)
          ? `permission_callback ${oneLine(permission, 40)}`
          : undefined,
      open: /__return_true/.test(permission ?? "") ? "__return_true" : undefined,
      kind: "WordPress",
    });
  }
  for (const { 1: open, 2: action, 3: handler = "", index } of code.matchAll(
    /\badd_action\(\s{0,9}['"]wp_ajax_(nopriv_)?(\w{1,100})['"]\s{0,9},\s{0,9}(?:\[[^\]]{0,60}['"](\w{1,80})['"]|['"](\w{1,80})['"])?/g,
  ))
    routes.push({
      at: index,
      method: "AJAX",
      path: action,
      handler,
      ...(open ? { open: "nopriv" } : { guard: "signed-in users only (any role)" }),
      kind: "WordPress",
    });
  return routes;
}

const CRUD = ["index", "show", "new", "create", "edit", "update", "destroy"];
function rubyRoutes(source) {
  const { code, name } = source;
  const routes = [];
  if (
    /(?:^|\/)config\/routes(?:\/.{1,100})?\.rb$|Rails\.application\.routes/.test(name) ||
    /\.routes\.draw\b/.test(code)
  ) {
    for (const hit of code.matchAll(
      /^[ \t]{0,60}(get|post|put|patch|delete|match|root|resources?|mount)\b[ (]{0,3}([^\n]{0,400})/gm,
    )) {
      const at = hit.index + hit[0].search(/\S/);
      const heads = linesAround(source, at).map(({ head }) => head);
      const outer = heads
        .map(
          (head) =>
            head.match(
              /^(?:namespace|scope|resources?)[ (]{1,3}(?:path:\s{0,3})?[:"']{1,2}\/?([\w/-]{1,100})/,
            )?.[1],
        )
        .filter(Boolean)
        .reverse();
      const module = heads
        .map((head) => head.match(/^namespace[ (]{1,3}[:"']{1,2}([\w/]{1,100})/)?.[1])
        .filter(Boolean)
        .reverse();
      const [first] = [hit[2].match(/^[:"']{1,2}\/?([\w/:.*()-]{0,200})/)?.[1] ?? ""];
      const to =
        hit[2].match(/(?:to:|=>)\s{0,3}["']([\w/]{1,100}#\w{1,60})/)?.[1] ??
        (hit[1] === "root" ? hit[2].match(/["']([\w/]{1,100}#\w{1,60})/)?.[1] : undefined);
      const isCrud = hit[1].startsWith("resource");
      const only = hit[2].match(/\bonly:\s{0,3}(?:%i)?\[?([^\]\n]{0,200})/)?.[1]?.match(/\w+/g);
      const except = hit[2].match(/\bexcept:\s{0,3}(?:%i)?\[?([^\]\n]{0,200})/)?.[1]?.match(/\w+/g) ?? [];
      const actions = isCrud
        ? (only?.filter((one) => CRUD.includes(one)) ?? CRUD.filter((one) => !except.includes(one)))
        : [];
      routes.push({
        at,
        method: isCrud ? "CRUD" : hit[1] === "root" ? "GET" : hit[1].toUpperCase(),
        path: joinPath(...outer, hit[1] === "root" ? "" : first) + (isCrud ? ` (${actions.join(" ")})` : ""),
        handler: [...module, to ?? (isCrud ? first : "")].filter(Boolean).join("/").replace("#", "."),
        ...guardIn(...heads.filter((head) => /^(?:authenticated?|constraints)\b/.test(head))),
        kind: "Rails",
      });
    }
    return routes;
  }
  if (!/\bsinatra\b|Sinatra::|Grape::API/i.test(code)) return routes;
  const general = [
    ...code.matchAll(
      /^[ \t]{0,40}before(?:[ (]{1,3}[^\n]{0,100})?\s{1,3}(?:do|\{)([\s\S]{0,400}?)(?:^[ \t]{0,40}end|\})/gm,
    ),
  ]
    .map(([, body]) => checkIn(body))
    .find(Boolean);
  for (const { 1: verb, 2: path, index } of code.matchAll(
    /^[ \t]{0,40}(get|post|put|patch|delete)[ (]{1,3}["']([^"'\n]{0,200})["'][^\n]{0,200}\bdo\b/gm,
  )) {
    const line = source.lineAt(index + 1);
    routes.push({
      at: index + 1,
      method: verb.toUpperCase(),
      path: joinPath(
        ...linesAround(source, index + 1)
          .map(
            ({ head }) =>
              head.match(/^(?:resource|namespace|route_param)[ (]{1,3}[:"']{1,2}([\w/-]{1,100})/)?.[1],
          )
          .filter(Boolean)
          .reverse(),
        path,
      ),
      guard: general,
      body: checkIn(code.slice(index, source.lines.start(line + 25)).split(/\n[ \t]{0,40}end\b/)[0]),
      kind: /Grape::API/.test(code) ? "Grape" : "Sinatra",
    });
  }
  return routes;
}

function goRoutes(source) {
  const { code } = source;
  const kind = code.match(/"[\w.]{1,40}\/(gin-gonic|labstack|gofiber|go-chi|gorilla|julienschmidt)\//)?.[1];
  const routes = [];
  const groups = new Map(); // variable -> { path, guard }
  for (const { 1: variable, 2: parent, 3: path, 4: rest, index } of code.matchAll(
    /\b(\w{1,60})\s{0,3}:?=\s{0,3}(\w{1,60})\.Group\(\s{0,9}"([^"\n]{0,200})"([^\n]{0,300})/g,
  ))
    groups.set(variable, {
      path: joinPath(groups.get(parent)?.path, path),
      guard: guardIn(rest).guard ?? groups.get(parent)?.guard,
      index,
    });
  const uses = [...code.matchAll(/\b(\w{1,60})\.Use\(([^\n]{0,300})/g)]
    .map(({ 1: variable, 2: rest, index }) => ({
      variable,
      index,
      guard: guardIn(rest).guard,
      around: headsAround(source, index)[0]?.open,
    }))
    .filter(({ guard }) => guard);
  for (const hit of code.matchAll(
    /\b([\w.]{1,80}(?:\([^()\n]{0,200}\))?)\.(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|Any|Get|Post|Put|Patch|Delete|Handle|HandleFunc|Method|MethodFunc|All)\(\s{0,60}(?:(?:"(\w{3,7})"|http\.Method(\w{3,7}))\s{0,9},\s{0,9})?(["`])([^"`\n]{0,200})\5\s{0,9},/g,
  )) {
    const path = hit[6].match(/^(?:([A-Z]{3,7}) )?([\w.-]{0,100}(?:\/.{0,200})?|)$/);
    if (
      !path ||
      (!path[2].includes("/") && path[2]) ||
      /^(?:http\.(?!Handle)|client|c|ctx|req|resty)/.test(hit[1] === "http" ? "http.Handle" : hit[1])
    )
      continue;
    const paren = hit.index + hit[0].indexOf("(", hit[1].length + 1);
    const args = inside(source, paren);
    const chain = code
      .slice(source.partner[paren] + 1, source.partner[paren] + 120)
      .match(/^\.Methods\(([^)\n]{0,100})/)?.[1];
    const variable = hit[1].split(/[.(]/)[0];
    const group = groups.get(variable);
    const heads = headsAround(source, hit.index);
    const outer = heads
      .map(({ head }) => head.match(/\.Route\(\s{0,9}"([^"\n]{0,200})"/)?.[1])
      .filter(Boolean)
      .reverse();
    const use = uses.findLast(
      (one) =>
        one.variable === variable &&
        one.index < hit.index &&
        (one.around === undefined || heads.some(({ open }) => open === one.around)),
    );
    const verb =
      hit[3] ??
      hit[4] ??
      path[1] ??
      (chain
        ? stringsIn(chain.replace(/http\.Method(\w+)/g, '"$1"')).join(",")
        : /^(?:Handle|HandleFunc|Any|All)$/.test(hit[2])
          ? "ANY"
          : hit[2]);
    const handlers = args.slice(args.indexOf(",") + 1);
    routes.push({
      at: hit.index,
      method: verb.toUpperCase(),
      path: joinPath(...outer, group?.path, path[2]),
      handler: /\bfunc\(/.test(handlers) ? "" : lastWord(handlers),
      guard:
        guardIn(
          hit[1].includes("With(") ? hit[1] : "",
          handlers.split(/\bfunc\(/)[0].replace(/[\w.]{1,80}\s{0,9}$/, ""),
        ).guard ??
        use?.guard ??
        group?.guard,
      body: checkIn(/\bfunc\(/.test(handlers) ? handlers : ""),
      kind:
        { "gin-gonic": "Gin", labstack: "Echo", gofiber: "Fiber", "go-chi": "chi", gorilla: "gorilla/mux" }[
          kind
        ] ?? "net/http",
    });
  }
  return routes;
}

function rustRoutes(source) {
  const { code } = source;
  const routes = [];
  const layers = [...code.matchAll(/\.(?:route_layer|layer|wrap)\(/g)]
    .map(({ 0: text, index }) => ({ index, guard: guardIn(inside(source, index + text.length - 1)).guard }))
    .filter(({ guard }) => guard);
  for (const hit of code.matchAll(/\.route\(\s{0,60}"([^"\n]{0,200})"\s{0,9},/g)) {
    const args = inside(source, hit.index + 6);
    const around = source.functionAt(hit.index);
    const layer = layers.find(
      (one) =>
        one.index > hit.index &&
        one.index < (around?.end ?? 0) &&
        !/;/.test(source.bare.slice(hit.index, one.index)) &&
        openerOf(source, one.index) === openerOf(source, hit.index),
    );
    for (const { 1: verb, 2: handler } of args.matchAll(
      /\b(get|post|put|patch|delete|head|options|any)(?:_service)?\(\s{0,60}([\w:]{0,120})/g,
    ))
      routes.push({
        at: hit.index,
        method: verb.toUpperCase(),
        path: hit[1],
        handler: lastWord(handler),
        ...guardIn(args.match(/\.(?:route_layer|layer)\([^\n]{0,200}/)?.[0]),
        ...(layer && { guard: layer.guard }),
        kind: /actix_web/.test(code) ? "Actix" : "Axum",
      });
  }
  for (const hit of code.matchAll(
    /#\[(?:\w{1,20}::)?(get|post|put|patch|delete|head|route)\(\s{0,9}"([^"\n]{0,200})"([^\]\n]{0,300})/g,
  )) {
    const item = functionAfter(source, hit.index);
    if (!item) continue;
    const head = headOf({ ...source, text: source.text, bare: source.bare, partner: source.partner }, item);
    const given = head
      .match(
        /:\s{0,3}(?:&|web::|Extension<|Option<){0,3}\w{0,40}(?:User|Admin|Auth|Claims|Session|ApiKey|Token|Identity)\w{0,40}/,
      )?.[0]
      .replace(/^:\s*/, "");
    routes.push({
      at: hit.index,
      method: hit[1] === "route" ? stringsIn(hit[3]).join(",").toUpperCase() || "ANY" : hit[1].toUpperCase(),
      path: hit[2].split("?")[0],
      handler: item.name,
      guard: given ?? guardIn(hit[3]).guard,
      body: checkIn(bodyOfItem(source, item)),
      kind: /rocket/.test(code) ? "Rocket" : "Actix",
    });
  }
  for (const hit of code.matchAll(/web::resource\(\s{0,9}"([^"\n]{0,200})"\)([^;]{0,600})/g))
    for (const { 1: verb, 2: handler } of hit[2].matchAll(
      /web::(get|post|put|patch|delete)\(\)[^)]{0,40}\.to\(\s{0,9}([\w:]{1,100})/g,
    ))
      routes.push({
        at: hit.index,
        method: verb.toUpperCase(),
        path: hit[1],
        handler: handler.split("::").pop(),
        ...guardIn(hit[2].match(/\.wrap\([^\n]{0,200}/)?.[0]),
        kind: "Actix",
      });
  return routes;
}

function elixirRoutes(source) {
  const { code } = source;
  if (!/use\s{1,3}(?:Phoenix\.Router|[\w.]{1,80},\s{0,3}:router)/.test(code)) return [];
  return [
    ...code.matchAll(
      /^[ \t]{1,40}(get|post|put|patch|delete|live|resources|forward)[ (]{1,3}"([^"\n]{0,200})"\s{0,3},\s{0,3}([\w.]{1,120})(?:\s{0,3},\s{0,3}:(\w{1,60}))?/gm,
    ),
  ].map(({ 1: verb, 2: path, 3: module, 4: action, index }) => {
    const heads = linesAround(source, index + 1);
    const outer = heads
      .map(({ head }) => head.match(/^scope[ (]{1,3}"([^"\n]{0,200})"/)?.[1])
      .filter(Boolean)
      .reverse();
    const pipes = heads
      .flatMap(({ line }) => [1, 2, 3].map((n) => source.lines.text(line + n)))
      .filter((line) => /\b(?:pipe_through|on_mount)\b/.test(line));
    return {
      at: index + 1,
      method: verb === "resources" ? "CRUD" : verb.toUpperCase(),
      path: joinPath(...outer, path),
      handler: [module.split(".").pop(), action].filter(Boolean).join("."),
      ...guardIn(...pipes, ...heads.map(({ head }) => (head.startsWith("live_session") ? head : ""))),
      kind: "Phoenix",
    };
  });
}

/** Services described in a schema language: gRPC and GraphQL. */
function schemaRoutes(source) {
  if (source.language === "proto")
    return source.definitions
      .filter((item) => item.kind === "function")
      .map((item) => ({
        at: item.start,
        method: "RPC",
        path: `${item.up?.name ?? "?"}/${item.name}`,
        handler: "",
        kind: "gRPC",
        isSchema: true,
      }));
  return source.definitions
    .filter((item) => /^(?:Query|Mutation|Subscription)$/.test(item.name) && item.open)
    .flatMap((item) =>
      [
        ...source.bare
          .slice(item.open, item.end)
          .matchAll(/^\s{0,20}(\w{1,60})\s{0,3}(?:\([^)]{0,2000}\)\s{0,3})?:[^\n]{0,300}/gm),
      ].map(({ 1: field, 0: text, index }) => ({
        at: item.open + index + text.search(/\S/),
        method: item.name.toUpperCase(),
        path: field,
        ...guardIn(text.match(/@\w{1,60}/g)?.join(" ")),
        kind: "GraphQL schema",
        isSchema: true,
      })),
    );
}

/** Which files can contain routes, detected with one quick regex, and the function that reads them. */
const ROUTE_READERS = [
  [
    ["js"],
    /\.(?:get|post|put|patch|delete|del|all|use|route)\s{0,3}(?:<[^<>()\n]{0,80}>)?\(\s{0,60}["'`{]/,
    jsRouters,
  ],
  [
    ["js"],
    /@Controller\b/,
    (source) =>
      decorated(source, {
        classPath:
          /@Controller\(\s{0,9}(?:["'`]([^"'`\n]{0,200})|\{[^}]{0,300}?path\s{0,3}:\s{0,3}["'`]([^"'`\n]{0,200}))/,
        method: /@(?<verb>Get|Post|Put|Patch|Delete|All|Options|Head|Sse)\(/g,
        kind: () => "NestJS",
      }),
  ],
  [["js"], /\b(?:export|EventHandler)\b/i, fileRoutes],
  [["js"], /["']use server["']|[pP]rocedure\b|\b(?:Query|Mutation|Subscription)\b/, jsRemote],
  [["js"], /createServer\(|\.serve\(|fetch/, plainServer],
  [
    ["py"],
    /@[\w.]{1,80}\.(?:route|get|post|put|patch|delete|websocket|api_route)\(|urlpatterns|\bpath\(|\b(?:Route|register|add_get|add_post|include_router|register_blueprint)\(|\bweb\.|Handler\b/,
    pythonRoutes,
  ],
  [
    ["java", "kt", "groovy"],
    /@(?:\w{3,7}Mapping|Path|Controller)\b/,
    (source) =>
      decorated(
        source,
        /@Path\b/.test(source.code) && /\b(?:javax|jakarta)\.ws\.rs\b/.test(source.code)
          ? {
              classPath: JAVA_PATH,
              method: /@(?<verb>GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g,
              kind: () => "JAX-RS",
            }
          : {
              classPath: JAVA_PATH,
              method: /micronaut/.test(source.code)
                ? /@(?<verb>Get|Post|Put|Patch|Delete)\b\(?/g
                : /@(?<verb>Get|Post|Put|Patch|Delete|Request)Mapping\b\(?/g,
              kind: ({ code }) => (/micronaut/.test(code) ? "Micronaut" : "Spring"),
            },
      ),
  ],
  [["kt"], /io\.ktor/, kotlinRoutes],
  [["cs"], /\[Http\w{3,7}|\.Map(?:Get|Post|Put|Patch|Delete|Methods)\(/, csharpRoutes],
  [
    ["php"],
    /Route::|Route\(|->(?:get|post|put|patch|delete|any|map)\(|register_rest_route|wp_ajax_/,
    phpRoutes,
  ],
  [["rb"], /\b(?:get|post|put|patch|delete|resources?|root|mount)\b/, rubyRoutes],
  [
    ["go"],
    /\.(?:GET|POST|PUT|PATCH|DELETE|Any|Get|Post|Put|Patch|Delete|Handle|HandleFunc|Method|MethodFunc|All)\(/,
    goRoutes,
  ],
  [
    ["rs"],
    /\.route\(|#\[(?:\w{1,20}::)?(?:get|post|put|patch|delete|head|route)\(|web::resource/,
    rustRoutes,
  ],
  [["ex"], /:router|Phoenix\.Router/, elixirRoutes],
  [["proto", "graphql"], /./, schemaRoutes],
];

/** Looks for checks in the handler itself, for routes that have none where they are declared. */
async function lookAtHandlers(ctx, routes, seen) {
  const open = routes.filter(
    (route) =>
      route.handler && !route.guard && !route.open && !route.body && !["MOUNT"].includes(route.method),
  );
  if (!open.length) return;
  const wanted = new Map(); // last name -> routes
  const last = ({ handler }) => handler.split(/[./]/).filter(Boolean).pop() ?? "";
  for (const route of open) wanted.set(last(route), [...(wanted.get(last(route)) ?? []), route]);
  const shape = new RegExp(
    `(?<![\\w$])(?:${[...wanted.keys()].filter(Boolean).slice(0, 400).map(escape).join("|") || "(?!)"})(?![\\w$])`,
  );
  const railsOf = (route) => (route.kind === "Rails" ? route.handler.split(/[./]/).filter(Boolean) : []);
  let everywhere; // the check that the base controller requires
  for await (const source of sourcesIn(ctx, ".", { seen })) {
    if (source.place === "test") continue;
    const isController = source.language === "rb" && /_controller\.rb$/.test(source.name);
    if (!isController && !shape.test(source.text)) continue;
    if (isController) {
      const own = source.name.match(/([\w]+)_controller\.rb$/)[1];
      const asks = source.code.match(
        /^\s{0,20}before_action\s{0,3}\(?\s{0,3}:(\w{0,60}(?:auth|login|logged|require|admin|signed|user)\w{0,60}[!?]?)([^\n]{0,200})/m,
      );
      if (own === "application") everywhere = asks?.[1];
      for (const route of open)
        if (railsOf(route).includes(own) || railsOf(route).at(-2) === own)
          route.guard ??= asks
            ? `before_action :${asks[1]}${asks[2].match(/\b(?:only|except):.{1,80}/)?.[0] ? ` (${oneLine(asks[2].match(/\b(?:only|except):.{1,80}/)[0], 60)})` : ""}`
            : undefined;
      continue;
    }
    for (const item of source.definitions) {
      if (!wanted.has(item.name) || item.kind === "const") continue;
      const isClass = !isFunction(item);
      const owner = item.up && !isFunction(item.up) ? item.up : undefined;
      const above =
        source.language === "py"
          ? source.code.slice(
              source.lines.start(firstDecorator(source, source.lineAt(item.start))),
              item.start,
            )
          : before(source, item.start);
      const head = isClass
        ? source.code.slice(item.start, Math.min(item.end, item.start + 1500))
        : headOf(source, item);
      const fromOwner =
        owner &&
        source.code
          .slice(owner.start, Math.min(owner.end, owner.start + 2500))
          .match(
            /\$this->middleware\([^)\n]{0,200}|permission_classes\s{0,3}=\s{0,3}[[(][^\])]{0,200}|LoginRequiredMixin|\[Authorize[^\]\n]{0,100}/,
          )?.[0];
      const { guard, open: isOpen } = guardIn(
        above,
        isClass
          ? head.match(
              /LoginRequiredMixin|PermissionRequiredMixin|UserPassesTestMixin|permission_classes\s{0,3}=\s{0,3}[[(][^\])]{0,200}|\$this->middleware\([^)\n]{0,200}/,
            )?.[0]
          : head.match(
              /(?:Depends|Security)\([^)]{0,100}\)|:\s{0,3}(?:Extension<)?\w{0,30}(?:User|Admin|Auth|Claims|Session)\w{0,30}/,
            )?.[0],
        fromOwner,
      );
      const body = isClass ? undefined : checkIn(bodyOfItem(source, item));
      for (const route of wanted.get(item.name)) {
        if (route.family !== familyOf(source.language) || route.kind === "Rails") continue;
        const [module] = route.handler.split(/[./]/).filter(Boolean).slice(-2);
        if (owner && module && module !== item.name && /^[A-Z]/.test(module) && owner.name !== module)
          continue;
        route.guard ??= guard;
        route.open ??= isOpen;
        route.body ??= body;
      }
    }
  }
  if (everywhere)
    for (const route of open)
      if (route.kind === "Rails" && !route.guard)
        route.guard = `before_action :${everywhere} in ApplicationController`;
}

const GLOBAL = [
  [/\bauthorizeHttpRequests\b|\bauthorizeRequests\b/, "Spring Security rules"],
  [/^(?:src\/)?(?:middleware|proxy)\.[jt]s$/, "Next.js middleware"],
  [/REST_FRAMEWORK[\s\S]{0,2000}DEFAULT_PERMISSION_CLASSES/, "default permissions of Django REST"],
  [/\bFallbackPolicy\b|\bRequireAuthenticatedUser\b/, "ASP.NET fallback policy"],
  [/\bAPP_GUARD\b/, "a NestJS guard for the whole app"],
  [/LoginRequiredMiddleware/, "Django's LoginRequiredMiddleware"],
];

const parentOf = (name) => (name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "");
/** Finds the file that an import refers to, among those that have routes. */
function fileOf(files, { file, mounts: { from, module } }) {
  if (from) {
    if (!/^\.{1,2}(?:\/|$)|^[@~]\//.test(from)) return undefined; // imported from a package
    const bare = from.replace(/\.[mc]?[jt]sx?$/, "");
    const isAlias = /^[@~]\//.test(bare);
    const wanted = isAlias
      ? bare.slice(2)
      : path.posix.normalize(path.posix.join(parentOf(file) || ".", bare));
    return files.find((name) => {
      const own = name.replace(/\.[mc]?[jt]sx?$/, "");
      return [wanted, `${wanted}/index`].some((one) => own === one || (isAlias && own.endsWith(`/${one}`)));
    });
  }
  const [, dots, names] = module.match(/^(\.{0,10})(.{0,300})$/);
  const wanted = names.replaceAll(".", "/");
  let folder = parentOf(file);
  for (let up = 1; up < dots.length; up++) folder = parentOf(folder);
  const start = dots && folder ? `${folder}/` : "";
  return files.find((name) =>
    [`${start}${wanted}.py`, `${start}${wanted}/__init__.py`].some(
      (one) => name === one || (!dots && name.endsWith(`/${one}`)),
    ),
  );
}

/**
 * A router often gets its path and its check where it is mounted: app.use("/api/orders",
 * requireAuth, orders).
 */
function applyMounts(routes) {
  const files = [...new Set(routes.map(({ file }) => file))];
  const mounted = new Map(); // "file\0router" -> where it is mounted; "*" is the module's export
  for (const mount of routes) {
    if (!mount.mounts) continue;
    const { from, module, name } = mount.mounts;
    const file = from || module ? fileOf(files, mount) : mount.file;
    if (!file || (file === mount.file && name === mount.object)) continue;
    const key = `${file}\0${from ? "*" : name}`;
    if (!mounted.has(key)) mounted.set(key, mount);
  }
  const whereIs = ({ file, object }) =>
    mounted.get(`${file}\0${object}`) ??
    (/^(?:app|server)$/.test(object) ? undefined : mounted.get(`${file}\0*`));
  const changes = [];
  for (const route of routes) {
    if (!route.object) continue;
    const prefixes = [];
    let guard;
    for (let mount = whereIs(route), depth = 0; mount && depth < 6; mount = whereIs(mount), depth++) {
      prefixes.unshift(mount.path);
      guard ??= mount.guard;
    }
    if (prefixes.length) changes.push([route, prefixes, guard]);
  }
  for (const [route, prefixes, guard] of changes) {
    route.path = joinPath(...prefixes, route.path);
    if (!route.open) route.guard ??= guard;
  }
}

/** Lists every route below a path: { method, path, file, line, handler, guard, body, open, kind, place }. */
async function routesOf(ctx, place, { seen = {}, general = [] } = {}) {
  const routes = [];
  const wants = (language) => isProgram(language) || language === "proto";
  for await (const source of sourcesIn(ctx, place, { seen, wants })) {
    const family = familyOf(source.language);
    for (const [shape, what] of GLOBAL)
      if (
        source.place !== "test" &&
        (shape.source.startsWith("^")
          ? shape.test(source.name) && GUARD.test(source.code)
          : /\.(?:java|kt|py|cs|ts)$/.test(source.name) && shape.test(source.text))
      )
        general.push(`${what} in ${source.name}:${source.lineAt(Math.max(0, source.text.search(shape)))}`);
    for (const [families, quick, read] of ROUTE_READERS) {
      if ((!families.includes(family) && !families.includes(source.language)) || !quick.test(source.text))
        continue;
      for (const route of read(source))
        if (!markAt(source.marks, route.at)?.[2] || route.kind === "Symfony")
          routes.push({
            ...route,
            family,
            file: source.name,
            line: source.lineAt(route.at),
            place: source.placeAt(route.at),
          });
    }
  }
  applyMounts(routes);
  await lookAtHandlers(ctx, routes, {});
  return routes;
}

async function mapRoutes(ctx, place) {
  const seen = {};
  const general = [];
  const routes = await routesOf(ctx, place, { seen, general });
  const written = routes.filter(({ place }) => place !== "test" && !isForeign(place));
  const own = written.length ? written : routes.filter(({ place }) => place !== "test");
  const others = routes.filter((route) => !own.includes(route));
  if (!own.length)
    return [
      `No routes found${routes.length ? `, except ${routes.length} in tests` : ""}. Looked for Express, Fastify, Koa, Hono, NestJS, Next.js, Remix, SvelteKit, Nuxt, Flask, FastAPI, Django, Starlette, Spring, JAX-RS, Ktor, ASP.NET, Laravel, Symfony, Rails, Sinatra, Gin, Echo, Fiber, chi, net/http, Axum, Actix, Rocket, Phoenix, tRPC, GraphQL and gRPC.`,
      ...leftOut(seen),
    ].join("\n");
  const note = others.length
    ? [
        "",
        `Left out: ${count(others.length, "route")} in test, built and foreign files, such as ${others[0].file}. Name such a folder as path to see them.`,
      ]
    : [];
  return [...showRoutes(own, general), ...note, ...leftOut(seen)].join("\n");
}

function showRoutes(routes, general) {
  const real = routes.filter((route) => route.method !== "MOUNT" && !route.isSchema);
  const kinds = new Map();
  for (const { kind } of routes) kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  const isChange = ({ method }) => /POST|PUT|PATCH|DELETE|ANY|CRUD|ACTION|MUTATION|AJAX|MATCH/.test(method);
  const weight = (route) =>
    (isChange(route) ? 2 : 0) +
    (SENSITIVE.test(`${route.path} ${route.handler}`) ? 1 : 0) +
    (route.open ? 0.5 : 0);
  const row = ({ method, path, file, line, handler, guard, body, open }) =>
    `${method.padEnd(6)} ${oneLine(path, 90)}  ${file}:${line}${handler ? `  ${handler}` : ""}${guard ? `  [${oneLine(guard, 50)}]` : body ? `  [${oneLine(body, 40)} in the handler]` : open ? `  [open on purpose: ${oneLine(open, 40)}]` : ""}`;
  const without = real.filter((route) => !route.guard && !route.body);
  const natural = without.filter((route) => USUALLY_OPEN.test(route.path));
  const leads = without
    .filter((route) => !natural.includes(route))
    .sort((a, b) => weight(b) - weight(a) || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  const checked = real.filter((route) => route.guard || route.body);
  const rows = [
    `${count(real.length, "route")} in ${count(new Set(real.map(({ file }) => file)).size, "file")} (${[...kinds].map(([kind, one]) => `${kind} ${one}`).join(", ")}). ${leads.length} without a visible login or role check: leads to look at, not findings. A check may sit in a place this does not see.`,
  ];
  if (general.length)
    rows.push(
      `Rules for the whole app: ${some([...new Set(general)], 4)}. They may cover routes listed as unchecked.`,
    );
  const part = (title, list, budget) => {
    if (!list.length) return;
    rows.push("", title, cutRows(list.map(row), budget));
  };
  part("No check seen, the ones that change something first:", leads, 7000);
  part("Open to everybody by nature:", natural, 1500);
  part("With a check:", checked, 4000);
  part(
    "Described in a schema (the code behind them decides who may call):",
    routes.filter((route) => route.isSchema),
    2000,
  );
  part(
    "Mounted under a path:",
    routes.filter((route) => route.method === "MOUNT"),
    1500,
  );
  return rows;
}

// ---------------------------------------------------------------- tools

const PLACE = { type: "string", description: "A file or folder of the project; all of it by default" };

export default {
  id: "code",
  name: "Understand code",
  icon: "file",
  about:
    "Gives a model a quick overview of a project: what it is made of, where things are defined, who calls whom, and which addresses it answers. Nothing is run.",
  when: () => "needed",
  tools: [
    {
      id: "project_facts",
      name: "Get to know a project",
      about:
        "One look at a project: languages, frameworks, how to build, test and start it, where it begins, what it needs.",
      description:
        "Start here in a folder you do not know. One call tells the languages by lines, frameworks and versions, package managers, commands to build, test and run, entry points, CI, containers, database, tests, expected settings, instructions for agents and the largest parts. It replaces the first ten commands.",
      input: { path: { ...PLACE, description: "A folder of the project; all of it by default" } },
      reach: "folder",
      sample: {},
      expect: /\d+ files[^]*JavaScript/,
      run: ({ path = "." }, ctx) => projectFacts(ctx, String(path || ".")),
    },
    {
      id: "outline_code",
      name: "Outline a file or folder",
      about:
        "Lists the functions, classes and types of a file with their lines, or of a whole folder in short form.",
      description:
        "Table of contents of source code: functions, classes, methods and types with line numbers and signatures. For a folder, the same per file in short form. Use it before you read a large file, then read only the lines you need. Knows over 25 languages. It works by patterns, so a few entries may be missing.",
      input: { path: { ...PLACE, description: "A file, or a folder; the whole project by default" } },
      reach: "folder",
      sample: { path: "." },
      expect: /hello\.js \(7\): greeting:1, hello:5/,
      async run({ path = "." }, ctx) {
        const seen = {};
        const place = String(path || ".");
        if (ctx.folder.isFolder(place))
          return [await outlineFolder(ctx, place, seen), ...leftOut(seen)].join("\n");
        for await (const source of sourcesIn(ctx, place, { seen, wants: (language) => language !== "" }))
          return outlineFile(source);
        return [`"${oneLine(place, 100)}" is not source code that can be read here.`, ...leftOut(seen)].join(
          "\n",
        );
      },
    },
    {
      id: "find_symbol",
      name: "Find where a name is used",
      about: "Finds where a function, class or variable is defined and every place that uses it.",
      description:
        'Find a name in the whole project: definitions first, then uses grouped by file with their lines, tests last. Whole words only, comments counted separately. Better than grep for "where does this come from" and "what breaks if I change it".',
      input: {
        name: { type: "string", description: "For example parseConfig, or Server.start for one type" },
        kind: {
          type: "string",
          enum: ["definition", "use", "function", "type", "variable"],
          description: "Only definitions, only uses, or only definitions of this kind",
        },
      },
      required: ["name"],
      reach: "folder",
      sample: { name: "greeting" },
      expect: /1 definition[^]*hello\.js:1/,
      run: (args, ctx) => findSymbol(ctx, args),
    },
    {
      id: "map_routes",
      name: "List the addresses it answers",
      about:
        "Lists every web address the code answers, with the line behind it, and marks those where no login or role check is in sight.",
      description:
        "Map the HTTP endpoints that code defines: method, path, file:line, handler, and whether a login or role check is visible (middleware, decorator, guard, or in the handler). Knows Express, Fastify, Koa, Hono, NestJS, Next.js, Remix, SvelteKit, Flask, Django, FastAPI, Spring, JAX-RS, ASP.NET, Laravel, Symfony, Rails, Go routers, Axum, Actix, Phoenix, tRPC, GraphQL, gRPC and more. Good for reviews and security work.",
      input: { path: PLACE },
      reach: "folder",
      sample: {},
      expect: /GET +\/search +shop\.js:7/,
      run: ({ path = "." }, ctx) => mapRoutes(ctx, String(path || ".")),
    },
    {
      id: "trace_calls",
      name: "Follow calls",
      about: "Shows who calls a function and what it calls itself, up to three steps away.",
      description:
        "Call tree around one function: who calls it, and which functions of the project it calls, up to 3 steps away, with file and line. By name only, so functions with the same name are mixed up.",
      input: {
        name: { type: "string", description: "For example parseConfig, or Server.start for one type" },
        depth: { type: "integer", description: "1 to 3 steps, 1 by default" },
      },
      required: ["name"],
      reach: "folder",
      rare: true,
      sample: { name: "greeting" },
      expect: /Called by:\n {2}hello +hello\.js:6/,
      run: (args, ctx) => traceCalls(ctx, args),
    },
  ],
};
