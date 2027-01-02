// Finds weaknesses in code, settings and packages by reading them. Regexes find a lot but
// understand little, so every answer calls its results leads. Nothing is executed, and only
// the names and versions of packages leave the computer.
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { scoreVector, severityOf } from "../cvss.mjs";
import { No, breather } from "../reach.mjs";
import {
  Source,
  count,
  cutRows,
  familyOf,
  headsAround,
  hide,
  isProgram,
  isWhole,
  languageName,
  languageOf,
  leftOut,
  linesAround,
  markAt,
  marksOf,
  oneLine,
  partnersOf,
  placeOf,
  sourcesIn,
} from "./code.mjs";
import { CONFIG_RULES, KINDS, RULES } from "./codesec-rules.mjs";
import { NAMED, NOT_SECRET_NAME, PLACEHOLDER, SECRETS, WEAK_WORD } from "./codesec-secrets.mjs";
import { compareVersions, purlOf, readPackages } from "./lockfiles.mjs";

const LEVELS = ["info", "low", "medium", "high", "critical"];

// ---------------------------------------------------------- user input

// Where a program receives input from others. The second list is input typed by the person
// who runs the program.
const INPUT = {
  js: /\b(?:req|request|ctx\.request|ctx\.req|ctx|c\.req|event|this\.request)\??\.(?:query|params?|body|headers|cookies|(?<!,\s{0,9}\w{1,9}\.)url|url(?!\s{0,3}\))|originalUrl|hostname|files?\b|rawBody|queryStringParameters|pathParameters|multiValueQueryStringParameters|nextUrl|header\(|json\(\)|formData\(\)|text\(\))|\bsearchParams\??\.(?:(?:get|getAll)\(|\w{1,40}(?![\w(]))|\bawait\s{1,3}(?:props\.)?(?:searchParams|params)\b|\bnew URLSearchParams\(|\b(?:window\.|document\.)?location\.(?:hash|search|href)\b(?!\s{0,3}=[^=])|\bdocument\.(?:URL|documentURI|referrer|cookie)\b(?!\s{0,3}=[^=])|\bwindow\.name\b|\b(?:e|ev|evt|event|msg|message)\.data\b|\bformData\.get\(|\brequest\.params\.arguments\b|\buse(?:SearchParams|Params)\(/,
  py: /\b(?:flask\.)?request\.(?:args|forms?|values|json|data|files|cookies|headers|GET|POST|FILES|META|query_params|path_params|get_json\(|get_data\(|body\b|stream|url\b|path\b|full_path|query_string|query\b|params|match_info|rel_url|json\(\)|form\(\))|\bself\.get_(?:query_|body_)?arguments?\(|\bparse_qs\(|\bself\.(?:rfile|kwargs)\b|\bevent\[|\bws\.receive|\bwebsocket\.receive/,
  php: /\$_(?:GET|POST|REQUEST|COOKIE|FILES)\b|\$_SERVER\s{0,3}\[\s{0,3}["']?(?:HTTP_|REQUEST_URI|QUERY_STRING|PHP_SELF|PATH_INFO)|php:\/\/input|\$(?:this->)?request->(?:input|get|query|post|all|header|cookie|file|route|json|only|except|string|getContent|request|attributes)\b|(?<![\w>$])request\(\s{0,3}["']|\bInput::(?:get|all)\(|\$\w{0,20}[rR]equest->get(?:QueryParams|ParsedBody|CookieParams|UploadedFiles|Header(?:Line)?|Uri)\(|\bfilter_input\(\s{0,3}INPUT_(?:GET|POST|COOKIE|REQUEST|SERVER)\b(?![^)\n]{0,100}_(?:INT|FLOAT|BOOL\w{0,3})\b)/,
  java: /\b\w{0,40}[rR]eq(?:uest)?\.get(?:Parameter(?:Values|Map|Names)?|Headers?|QueryString|Cookies|RequestURI|RequestURL|PathInfo|InputStream|Reader|Parts?)\(|\bgetIntent\(\)\.get\w{2,20}Extra|\bintent\.(?:get\w{2,20}Extra|data\b)|\bgetQueryParameter\(|\bcall\.(?:parameters|receive|request\.queryParameters)|\bexchange\.getRequest(?:URI|Headers|Body)\(|\b(?:ctx|context|routingContext|rc)\.(?:queryParam|pathParam|formParam|body|bodyAsClass|request\(\)\.(?:getParam|getHeader|params))\(/,
  cs: /\b(?:HttpContext\.)?Request\.(?:Query|Form|QueryString|Params|Headers|Cookies|Body|RouteValues|Path)\b|\bRequest\[/,
  go: /\b(?:r|req|request|c\.Request|ctx\.Request)\.(?:URL\.Query\(\)|URL\.(?:Path|RawQuery)|FormValue\(|PostFormValue\(|Form\b|PostForm\b|Header\.Get\(|Body\b|Cookie\(|PathValue\(|FormFile\(|Host\b)|\bc\.(?:Param|Query|QueryArray|DefaultQuery|PostForm|DefaultPostForm|GetHeader|FormValue|QueryParam|Params|Body|FormFile|Get|(?:Should|Must)?Bind\w{0,12}|BodyParser|QueryParser|ParamsParser)\(|\bmux\.Vars\(|\bchi\.URLParam\(/,
  rb: /(?<![:.\w@])params(?:\[|\.(?:fetch|require|permit|dig|to_unsafe_h)|\b(?=\)|,|\s{0,3}$))|\bcookies\[|\brequest\.(?:params|headers|env|body|path|referer|referrer|query_string|fullpath|url|host)\b/,
  c: /\bargv\s{0,3}\[|\bgetenv\s{0,3}\(|\b(?:recv|recvfrom|fgets|gets|fread|read)\s{0,3}\(/,
  rs: /\b(?:Path|Query|Form)\((?:\w{1,40}|\([\w, ]{1,100}\))\)\s{0,3}:/,
  ex: /\bconn\.(?:params|query_params|body_params|req_headers)\b|\bparams\[/,
  sh: /\$(?:[1-9@*]|\{[1-9@*]\})/,
};
INPUT.kt = INPUT.java;
INPUT.scala = INPUT.java;
INPUT.groovy = INPUT.java;
const TYPED = {
  js: /\bprocess\.argv\b|\bargv\._?\b/,
  py: /\bsys\.argv\b|(?<![\w.])input\(/,
  php: /\$argv\b/,
  java: /\bargs\[\d/,
  go: /\bos\.Args\b|\bflag\.Arg\(/,
  rb: /\bARGV\b/,
  rs: /\benv::args\(/,
};
/**
 * Parameters that a framework fills with input: [what the function's signature has to look
 * like, the parameter names].
 */
const PARAMETERS = {
  java: [
    [
      ,
      /@(?:RequestParam|PathVariable|RequestBody|RequestHeader|CookieValue|ModelAttribute|QueryParam|PathParam|FormParam|HeaderParam)\b(?:\([^)]{0,200}\))?\s{1,20}(?:@\w{1,40}(?:\([^)]{0,100}\))?\s{1,9}|final\s{1,9}){0,4}(?!(?:int|long|Integer|Long|UUID|boolean|Boolean|double|Double|LocalDate)\b)[\w<>[\],.?]{1,80}\s{1,9}(\w{1,60})/g,
    ],
  ],
  kt: [
    [
      ,
      /@(?:RequestParam|PathVariable|RequestBody|RequestHeader|CookieValue|ModelAttribute)\b(?:\([^)]{0,200}\))?\s{1,20}(\w{1,60})\s{0,3}:\s{0,3}(?!\s|Int\b|Long\b|UUID\b|Boolean\b)/g,
    ],
  ],
  cs: [
    [
      ,
      /\[From(?:Query|Body|Route|Form|Header)[^\]\n]{0,100}\]\s{0,9}(?!(?:int|long|Guid|bool|DateTime)\b)[\w<>[\]?.]{1,80}\s{1,9}(\w{1,60})/g,
    ],
    [
      /\b(?:IActionResult|ActionResult|JsonResult|ViewResult|PartialViewResult|ContentResult|IHttpActionResult|HttpResponseMessage)\b[<>\w, ]{0,80}\s\w{1,60}\s{0,3}\(|\.Map(?:Get|Post|Put|Patch|Delete)\(/,
      /\b(?:string\??|IFormFile|\w{1,40}(?:Model|Request|Dto|DTO|Input|Command))\s{1,5}(\w{1,60})(?=\s{0,3}[,)=])/g,
    ],
  ],
  js: [
    [
      ,
      /@(?:Query|Param|Body|Headers)\([^)\n]{0,100}\)\s{0,9}(\w{1,60})(?!\s{0,3}\??:\s{0,3}(?:number|boolean)\b)/g,
    ],
    [
      /\(\s{0,9}\{(?:[^{}]|\{[^{}]{0,100}\}){1,200}\}[^,()]{0,80},\s{0,9}(?:res|response|reply)\b/,
      /(?<=[{,]\s{0,9})(?:query|params|body|headers|cookies|url)(?:\s{0,3}:\s{0,3}(\w{1,60}|\{[^{}]{1,100}\}))?(?=\s{0,9}[,}])/g,
    ],
    [
      ,
      /\b(?:\w{0,20}[sS]ocket|ws|client|conn|connection|req|request)\.on\(\s{0,9}["'`](?!error|close|open|connect|disconnect|end\b|finish|exit|abort|response|socket|timeout|information|continue|upgrade)[\w:. -]{1,60}["'`]\s{0,3},\s{0,9}(?:async\s{1,3})?(?:function\s{0,3}\w{0,40}\s{0,3})?\(?\s{0,3}(\{[^{}]{1,200}\}|\w{1,60})/g,
    ],
    [/\.(?:tool|registerTool|addTool)\(/, /\(\s{0,9}(\{[^{}]{1,300}\})[^()]{0,100}\)\s{0,3}=>\s{0,3}$/g],
  ],
};
/** Calls in Go that write input into a variable: Decode(&user) */
const FILLS =
  /\.(?:Decode|Unmarshal\w{0,6}|ReadJSON|(?:Should|Must)?Bind\w{0,12}|BodyParser|QueryParser|ParamsParser)\((?:[^()\n]{0,100},)?\s{0,9}&?([A-Za-z_]\w{0,60})\s{0,9}\)/;

/** Python functions that handle requests or tool calls of a model. */
const ANSWERS = /@[\w.]{1,60}\.(?:route|get|post|put|patch|delete|api_route|websocket|tool)\b/;

/**
 * Calls that make a value safe, by the kind of attack. "all" converts it to a number or
 * something similar.
 */
const CLEANING = {
  all: /(?<![\w$])(?:parseInt|parseFloat|Number|BigInt|Boolean|z\.number|z\.coerce\.number|int|float|bool|len|UUID|uuid\.UUID|Decimal|intval|floatval|boolval|count|sizeof|Integer|(?:Integer|Long|Double|UUID|Boolean)\.(?:parse\w{0,10}|valueOf|fromString)|strconv\.(?:Atoi|Parse\w{2,8})|uuid\.(?:Parse|validate)|(?:int|long|Guid|double|decimal)\.(?:Parse|TryParse)|Convert\.ToInt\d{2}|crypto\.\w{5,20}|createHash|etag|hashlib\.\w{3,10}|md5|sha1|hash|password_hash|bcrypt\.\w{4,20})\(/g,
  xss: /(?<![\w$])(?:escapeHtml|escapeHTML|escape_html|html\.escape|htmlspecialchars|htmlentities|DOMPurify\.sanitize|sanitizeHtml|sanitize\w{0,12}|encodeURIComponent|strip_tags|esc_html|esc_attr|esc_url|urlencode|Encode\.for\w{3,20}|HtmlUtils\.htmlEscape|StringEscapeUtils\.escape\w{3,12}|template\.HTMLEscapeString|html\.EscapeString|h|CGI\.escapeHTML|ERB::Util\.html_escape|markupsafe\.escape|escape|conditional_escape|bleach\.clean|JSON\.stringify|json_encode|json\.dumps|jsonify|HttpUtility\.HtmlEncode|WebUtility\.HtmlEncode)\(/g,
  command:
    /(?<![\w$])(?:shlex\.quote|pipes\.quote|escapeshellarg|escapeshellcmd|Shellwords\.escape|Shellwords\.shellescape|shellescape|shellQuote|shell_quote|quote)\(/g,
  path: /(?<![\w$])(?:path\.basename|basename|os\.path\.basename|secure_filename|filepath\.Base|path\.Base|File\.basename|Path\.GetFileName|FilenameUtils\.getName|safe_join|sanitizeFilename|sanitize_file_name)\(/g,
  sql: /(?<![\w$])(?:mysqli_real_escape_string|\$\w{1,20}->(?:real_escape_string|quote|escape)|pg_escape_\w{4,10}|addslashes|esc_sql|(?:connection|mysql|pool|db)\.escape(?:Id)?|pgp\.as\.\w{3,8}|quote_ident|quote_literal|sanitize_sql\w{0,12}|(?:ActiveRecord::Base\.)?connection\.quote)\(/g,
  ssrf: /(?<![\w$])(?:encodeURIComponent|quote|quote_plus|urllib\.parse\.quote(?:_plus)?|urlencode|url\.QueryEscape|url\.PathEscape|URLEncoder\.encode|CGI\.escape)\(/g,
  redirect:
    /(?<![\w$])(?:encodeURIComponent|url_for|\w{1,60}_(?:path|url)|reverse|urllib\.parse\.quote(?:_plus)?|urlencode|url\.QueryEscape|route|safeRedirect|getSafeRedirect)\(/g,
  redos:
    /(?<![\w$])(?:re\.escape|escapeRegExp|escapeRegex|_\.escapeRegExp|Regexp\.escape|preg_quote|Pattern\.quote|regexp\.QuoteMeta)\(/g,
  ldap: /(?<![\w$])(?:escape_filter_chars|ldap_escape|escapeLDAPSearchFilter|ldap\.EscapeFilter|LdapEncoder\.filterEncode)\(/g,
};
const TO_NUMBER =
  /^\s{0,9}\(\s{0,3}(?:int|integer|float|double|bool|boolean|long)\s{0,3}\)|\.(?:to_i|to_f|toInt\(\)|toLong\(\)|toIntOrNull\(\)|toDouble\(\))\s{0,3}$/;
/** Calls whose result is no longer the user's input. Query builders pass their values separately. */
const OTHER_VALUE =
  /(?:\b|\.)(?:where|filter_by|filter|having|values|order_by|returning|scalars?|query|execute|exec\w{0,8}|find\w{0,20}|fetch\w{0,12}|select\w{0,8}|first|one|count\w{0,8}|exists\w{0,8}|save|create\w{0,12}|update\w{0,12}|delete\w{0,12}|insert\w{0,12}|authenticate\w{0,10}|login|verify\w{0,12}|compare\w{0,10}|check\w{0,12}|validate\w{0,12}|includes|has|test|startsWith|endsWith|indexOf|in_array|isset|empty|is_\w{2,12}|send|write|log|info|warn|error|debug|print\w{0,3}|echo|status|setHeader)\(/g;
const CHECKS_VALUE =
  /\b(?:includes|has|test|match(?:es)?|starts[Ww]ith|ends[Ww]ith|is_relative_to|relative_to|commonpath|commonprefix|indexOf|in_array|preg_match|isValid\w{0,20}|validate\w{0,20}|is_valid\w{0,20}|allowed\w{0,20}|ALLOW\w{0,20}|whitelist\w{0,10}|fullmatch|contains(?:Key)?|HasPrefix|IsLocal|array_key_exists|ctype_\w{4,8}|filter_var|not in|in [A-Z_]{3,}|starts_with|url_has_allowed_host_and_scheme|include\?|key\?)/;

const all = (shapes) =>
  Object.fromEntries(Object.entries(shapes).map(([family, shape]) => [family, new RegExp(shape, "g")]));
const INPUTS = [
  [all(INPUT), false],
  [all(TYPED), true],
];

const INSIDE = {
  js: /\$\{(?:[^{}]|\{[^{}]{0,300}\}){0,800}\}/g,
  py: /\{(?!\{)[^{}\n]{1,300}\}/g,
  rb: /#\{[^{}\n]{1,300}\}/g,
  ex: /#\{[^{}\n]{1,300}\}/g,
  php: /\{\$[^{}\n]{1,300}\}|\$\w{1,80}(?:->\w{1,60}|\[[^\]\n]{1,60}\])?/g,
  kt: /\$\{[^{}\n]{1,300}\}|\$[a-zA-Z_]\w{0,60}/g,
  swift: /\\\([^()\n]{0,200}(?:\([^()\n]{0,200}\)[^()\n]{0,100}){0,3}\)/g,
  cs: /\{(?!\{)[^{}\n]{1,300}\}/g,
};
INSIDE.scala = INSIDE.kt;
INSIDE.dart = INSIDE.kt;
INSIDE.groovy = INSIDE.kt;

/** Yields the ranges of code embedded in a string, such as ${name}: [start, end]. */
function* codeInside(source, [start, end]) {
  const family = familyOf(source.language);
  const quote = source.text[start];
  const before = source.text.slice(Math.max(0, start - 3), start);
  if (family === "js" && quote !== "`") return;
  if (family === "py" && !/[fF][rR]?$|[rR][fF]$/.test(before)) return;
  if (family === "cs" && !/\$@?$|@\$$/.test(before)) return;
  if (["rb", "php", "ex", "groovy"].includes(family) && quote === "'") return;
  if (family === "scala" && !/[sf]$/.test(before)) return;
  if (!INSIDE[family]) return;
  for (const { index, 0: code } of source.text.slice(start, end).matchAll(INSIDE[family]))
    yield [start + index, start + index + code.length];
}

const lives = new WeakMap(); // source -> its code with blanked strings, except for ${…} in them
function liveOf(source) {
  if (lives.has(source)) return lives.get(source);
  const parts = [];
  let at = 0;
  for (const mark of source.marks) {
    if (mark[2]) continue;
    for (const [start, end] of codeInside(source, mark)) {
      const code = source.text
        .slice(start, end)
        .replace(familyOf(source.language) === "php" ? /(?!)/ : /^[$#](?=[\w{])/, " "); // "$name" is a variable, and #{ does not start a comment
      parts.push(source.bare.slice(at, start), hide(code, marksOf(code, source.language), true));
      at = end;
    }
  }
  const live = parts.length ? parts.join("") + source.bare.slice(at) : source.bare;
  lives.set(source, live);
  return live;
}

const BY_LINE = new Set(["js", "py", "go", "rb", "kt", "swift", "scala", "groovy", "ex", "lua", "sh"]);
const HAS_BRACES = new Set([
  "js",
  "java",
  "kt",
  "cs",
  "go",
  "php",
  "c",
  "rs",
  "swift",
  "scala",
  "groovy",
  "dart",
  "sol",
]);
const BLOCK_HEAD =
  /^\s{0,200}(?:\}\s{0,20})?(?:if|else|for|foreach|while|do|switch|select|match|try|catch|finally|func|fn|function|class|struct|interface|enum|impl|trait|loop|unsafe|pub|export|public|private|protected|static|async|abstract|declare|namespace|module|when|with|using|lock|synchronized|return\s{1,5}(?:async\s{1,5})?function|return\s{1,5}func)\b/;
// What comes before a { that belongs to a value. In these languages every other { opens a
// block.
const BEFORE_VALUE = {
  java: /[=,([\]]$/,
  cs: /[=,([\]]$|\b(?:is|with|switch|and|or|not)$|\bnew\b[\w.<>[\], ?]{0,100}(?:\([^(){}]{0,200}\))?$/,
  c: /[=,([\]]$|\breturn$/,
  php: /(?:->|::|\$)$/,
  dart: /[=,([:>?]$|\breturn$/,
  sol: /[=,([:]$|\.\w{1,40}$|\bnew\s{1,3}\w{1,60}$/,
};
for (const family of ["kt", "scala", "groovy", "swift"]) BEFORE_VALUE[family] = /(?!)/;

/**
 * Whether { opens a block of statements and not an object or a list. `depth` is the number
 * of open brackets.
 */
function opensBlock(bare, start, i, family, depth) {
  const before = bare.slice(Math.max(start, i - 300), i).trimEnd();
  if (!before) return true;
  if (BEFORE_VALUE[family]) return !BEFORE_VALUE[family].test(before);
  if (family === "go")
    return (
      (depth === 0 &&
        BLOCK_HEAD.test(
          bare
            .slice(Math.max(0, i - 300), i)
            .split("\n")
            .at(-1),
        )) ||
      /^func\b(?:[^{}]|\{\s{0,3}\}){0,300}$/.test(before.slice(Math.max(0, before.lastIndexOf("func")))) ||
      /\b(?:struct|interface)$|[;{}]$/.test(before)
    );
  if (/[)>]$/.test(before) || /^\s{0,200}(?:case\b[^;{}]{1,200}|default\s{0,3}):$/.test(before)) return true;
  if (/[(,:=[?&|!+]$|\b(?:return|default|in|of|yield|await)$/.test(before)) return false;
  if (/\)\s{0,3}:\s{0,3}[\w$.<>[\]|&"' ,]{1,200}$/.test(before)) return true; // a method with its return type
  return (
    BLOCK_HEAD.test(bare.slice(start, i)) ||
    /\b(?:else|do|try|finally|async|then|object|static|unsafe|loop)$|[;{}]$/.test(before)
  );
}

/** Whether a statement ends at this line break. */
function endsAt(bare, start, i, family) {
  const before = bare.slice(Math.max(start, i - 120), i);
  if (family === "py") return !/\\\s{0,20}$/.test(before);
  if (/\bdo\s{0,5}(?:\|[^|\n]{0,100}\|)?\s{0,20}$/.test(before)) return true; // start of a Ruby or Elixir block
  return isWhole(bare, start, i);
}

/**
 * Yields the statements of a range in order, and where blocks open and close: ["statement" |
 * "open" | "close", start, end].
 */
function* statementsOf({ bare, language }, from, to) {
  const family = familyOf(language);
  const braces = HAS_BRACES.has(family);
  const blocks = []; // bracket depth at the start of each open block
  let [depth, start] = [0, from];
  for (let i = from; i < to; i++) {
    const c = bare[i];
    if (c === "(" || c === "[" || (c === "{" && (!braces || !opensBlock(bare, start, i, family, depth))))
      depth++;
    else if (c === "{") {
      yield ["open", start, i];
      if (blocks.push(depth) > 300) return; // crafted to nest too deeply
      [depth, start] = [0, i + 1];
    } else if (c === "}" && depth === 0 && blocks.length) {
      yield ["statement", start, i];
      yield ["close", i, i + 1];
      [depth, start] = [blocks.pop(), i + 1];
    } else if (c === ")" || c === "]" || c === "}") depth = Math.max(0, depth - 1);
    else if (
      depth === 0 &&
      (c === ";" || (c === "\n" && BY_LINE.has(family) && endsAt(bare, start, i, family)))
    ) {
      yield ["statement", start, i];
      start = i + 1;
    }
  }
  yield ["statement", start, to];
}

const SET = {
  js: /^\s{0,200}(?:export\s{1,5})?(?:(const|let|var)\s{1,5})?(\{[^{}=]{0,400}(?:=[^{}]{0,200})?\}|\[[^\]=]{0,300}\]|[\w$.]{1,100}(?:\[[^\]]{0,80}\])?)\s{0,5}(?::[^=]{1,120})?(\+|\?\?|\|\|)?=(?![=>])/,
  py: /^\s{0,200}()([\w.]{1,100}(?:\[[^\]]{0,80}\])?(?:\s{0,3},\s{0,3}[\w.]{1,80}){0,8})\s{0,5}(?::[^=]{1,120})?(\+|\|)?=(?!=)/,
  php: /^\s{0,200}()(\$[\w>-]{1,100}(?:\[[^\]]{0,80}\]){0,3}|\[[^\]=]{0,300}\]|list\([^)]{0,300}\))\s{0,5}(\.|\?\?|\+)?=(?![=>])/,
  java: /^\s{0,200}((?:final\s{1,5}|var\s{1,5}|val\s{1,5})?(?:[\w.<>[\],?]{1,100}\s{1,5}){0,2})([\w.]{1,100}(?:\[[^\]]{0,60}\])?)\s{0,5}(?::[^=]{1,100})?(\+)?=(?!=)/,
  go: /^\s{0,200}(var\s{1,5})?([\w.]{1,100}(?:\s{0,3},\s{0,3}[\w.]{1,80}){0,5})\s{0,3}(?:[\w.[\]*]{1,60}\s{0,3})?(\+|:)?=(?!=)/,
  rb: /^\s{0,200}()(@{0,2}[\w.]{1,100}(?:\[[^\]]{0,80}\])?(?:\s{0,3},\s{0,3}@?\w{1,60}){0,5})\s{0,5}(\+|\|\||<)?=(?![=~>])/,
};
for (const family of ["kt", "cs", "scala", "groovy", "dart", "swift", "c"]) SET[family] = SET.java;
const EACH = {
  js: /\bfor\s{0,3}(?:await\s{0,3})?\(\s{0,3}(?:const|let|var)\s{1,5}([\w$]{1,60}|\[[^\]]{0,100}\]|\{[^}]{0,100}\})\s{1,5}of\s{1,5}([\s\S]{1,400})/,
  py: /^\s{0,200}(?:async\s{1,3})?(?:for\s{1,5}([\w, ()]{1,100}?)\s{1,5}in\s{1,5}([\s\S]{1,400})|with\s{1,5}([\s\S]{1,300}?)\s{1,5}as\s{1,5}(\w{1,60}))/,
  php: /\bforeach\s{0,3}\(([\s\S]{1,300}?)\s{1,5}as\s{1,5}([^)]{1,100})/,
  java: /\bfor\s{0,3}\(\s{0,3}(?:final\s{1,3})?(?:[\w.<>[\],?]{1,80}\s{1,3})?(\w{1,60})\s{0,3}(?::|in\b)\s{0,3}([\s\S]{1,300})/,
  go: /\bfor\s{1,3}([\w, ]{1,60}?)\s{0,3}:=\s{0,3}range\s{1,3}([\s\S]{1,300})/,
};
EACH.kt = EACH.java;
EACH.cs = /\bforeach\s{0,3}\(\s{0,3}[\w.<>[\],?]{1,80}\s{1,3}(\w{1,60})\s{1,3}in\s{1,3}([\s\S]{1,300})/;
const ADDS =
  /^\s{0,200}([$@]?[\w$.>-]{1,80}?)(?:\.|->)(?:push|append|add|concat|unshift|extend|update|put|set|insert|WriteString|Append|<<)\(/;
const NAME = /[$@]{0,2}[A-Za-z_][\w$]{0,80}(?:(?:\??\.|->)[A-Za-z_][\w$]{0,80}){0,6}/g;

/** The names that an assignment sets: "{ a, b: c, ...d }" -> a, c, d */
const namesIn = (target) =>
  /^[{[(]|,/.test(target) || target.startsWith("list(")
    ? (target
        .replace(/^list\(/, "")
        .replace(/[\w$'"]{1,60}\s{0,3}:(?!:)/g, "")
        .replace(/=[^,}\]]{0,200}/g, "")
        .match(/[$@]{0,2}[A-Za-z_][\w$]{0,60}/g) ?? [])
    : [target.replace(/\[[^\]]{0,80}\]$/, "").replace(/(?:\??\.|->)/g, ".")];

/**
 * Taint tracking: follows user input through variables and knows which names hold it at
 * which position. It covers one file and simple statements, not calls between functions.
 * After read(), use reads() for any range of the file.
 */
class Trail {
  #source;
  #family;
  #live;
  #partner; // bracket partners of the live text, including brackets inside ${…}
  #changes = new Map(); // name -> [{ at, value }], in order; without a value, the name is clean again

  constructor(source) {
    this.#source = source;
    this.#family = familyOf(source.language);
    this.#live = liveOf(source);
  }

  async read(breathe) {
    if (!this.hasInput) return this;
    this.#partner = partnersOf(this.#live);
    for (const [from, to, isFunction] of this.#regions()) await this.#walk(from, to, isFunction, breathe);
    return this;
  }

  get hasInput() {
    const family = this.#family;
    const shapes = [
      INPUT[family],
      TYPED[family],
      ...(PARAMETERS[family] ?? []).map(([head, name]) => head ?? name),
      family === "py" && ANSWERS,
    ];
    return shapes.some((shape) => shape && this.#source.code.search(shape) >= 0);
  }

  /**
   * Python and Ruby have one scope per function. For the other languages the file is processed
   * as a whole, block by block.
   */
  #regions() {
    if (HAS_BRACES.has(this.#family)) return [[0, this.#live.length, false]];
    const functions = this.#source.definitions
      .filter((item) => item.kind === "function")
      .slice(0, 20_000)
      .map((item) => [item.start, item.end, true]);
    const regions = [];
    let at = 0; // the parts outside of all functions
    for (const [start, end] of functions) {
      if (start > at) regions.push([at, start, false]);
      at = Math.max(at, end);
    }
    return [...functions, ...regions, [at, this.#live.length, false]].sort((a, b) => a[0] - b[0]);
  }

  #change(name, at, value) {
    if (!this.#changes.has(name)) this.#changes.set(name, []);
    const changes = this.#changes.get(name);
    changes.splice(changes.findLastIndex((one) => one.at <= at) + 1, 0, { at, value });
  }

  #now(name, at) {
    const changes = this.#changes.get(name);
    if (!changes) return undefined;
    for (let i = changes.length - 1; i >= 0; i--) if (changes[i].at <= at) return changes[i].value;
    return undefined;
  }

  async #walk(from, to, isFunction, breathe) {
    const { code } = this.#source;
    const family = this.#family;
    const region = new Map(); // the values these names had before the function
    const scopes = isFunction ? [{ own: region }] : [];
    for (const [name, value] of isFunction ? this.#parameters(from) : []) {
      region.set(name, this.#now(name, from));
      this.#change(name, from, value);
    }
    let steps = 0;
    for (const [kind, start, end] of statementsOf(this.#source, from, to)) {
      if (++steps % 100 === 0) await breathe();
      const text = this.#live.slice(start, Math.min(end, start + 3000));
      if (kind === "close") {
        for (const [name, before] of scopes.pop()?.own ?? []) this.#change(name, start, before);
        continue;
      }
      const given =
        kind === "statement" && text.includes("=>")
          ? this.#given(text, start).map(([name, value]) => [name, value, this.#now(name, start)])
          : [];
      for (const [name, value] of given) this.#change(name, start, value);
      if (kind === "open") scopes.push({ own: this.#enter(text, start, end), end: this.#partner[end] });
      const scope = scopes.findLast(({ own }) => own)?.own;
      this.#assign(
        text,
        code.slice(start, start + text.length),
        start,
        start + text.length,
        scope,
        isFunction || (family === "php" && scope),
        kind === "open" ? scopes.at(-2) : scopes.at(-1),
        to,
      );
      for (const [name, , before] of given) this.#change(name, end, before);
    }
    for (const [name, before] of region) this.#change(name, to, before);
  }

  /**
   * Enters a block and records its own names with their outer values. PHP has local names only
   * in functions.
   */
  #enter(text, start, end) {
    const family = this.#family;
    const own = new Map();
    const list = text.match(
      /\(([^()]{0,1500}(?:\([^()]{0,300}\)[^()]{0,500}){0,12})\)[^()]{0,200}$|([\w$]{1,60})\s{0,3}=>\s{0,3}$/,
    );
    const isFunction =
      list &&
      !/^\s{0,200}(?:\}\s{0,20})?(?:else\s{1,5})?(?:if|for|foreach|while|switch|match|using|lock|with|synchronized)\b/.test(
        text,
      );
    if (!isFunction) return family === "php" ? undefined : own;
    const hidden = new Set((list[1] ?? list[2]).match(/[$@]?[A-Za-z_][\w$]{0,60}/g) ?? []);
    if (family === "php")
      for (const name of this.#changes.keys())
        if (this.#now(name, end) && !new RegExp(`use\\s{0,3}\\([^)]{0,300}\\${name}\\b`).test(text))
          hidden.add(name);
    for (const name of hidden) {
      own.set(name, this.#now(name, start));
      this.#change(name, end, undefined);
    }
    for (const [name, value] of this.#given(text, start)) this.#change(name, end, value);
    return own;
  }

  /** Parameters that a framework fills with input, such as @RequestParam String name. */
  #given(text, start) {
    const code = this.#source.code.slice(start, start + text.length);
    return (PARAMETERS[this.#family] ?? [])
      .filter(([head]) => !head || head.test(code))
      .flatMap(([, shape]) =>
        [...code.matchAll(shape)].flatMap(({ index, 0: whole, 1: name = whole }) =>
          namesIn(name).map((own) => [own, this.#first(start + index)]),
        ),
      );
  }

  /** The parameters of a Python function that handles requests. */
  #parameters(from) {
    if (this.#family !== "py") return [];
    const { code, lines } = this.#source;
    const line = lines.at(from);
    let above = "";
    for (
      let at = line - 1;
      at > 0 && line - at < 12 && /^\s{0,40}(?:@|\)|["'\w].{0,200}[,(]$)/.test(lines.text(at));
      at--
    )
      above = `${lines.text(at)}\n${above}`;
    if (!ANSWERS.test(above)) return [];
    const head =
      code
        .slice(from, from + 2000)
        .match(
          /^\s{0,200}(?:async\s{1,3})?def\s{1,3}\w{1,80}\(([\s\S]{0,1500}?)\)\s{0,5}(?:->[^:\n]{0,100})?:/,
        )?.[1] ?? "";
    return head.split(",").flatMap((part) => {
      const [, name, type = ""] = part.match(/^\s{0,60}(\w{1,60})\s{0,3}(?::\s{0,3}([^=\n]{1,80}))?/) ?? [];
      if (
        !name ||
        name === "self" ||
        /Depends|Request\b|Session|Response|BackgroundTasks|\b(?:int|float|bool|UUID)\b/.test(type + part) ||
        new RegExp(`<(?:int|float|uuid):${name}>`).test(above)
      )
        return [];
      return [[name, this.#first(from)]];
    });
  }

  #first(at, typed = false) {
    const line = this.#source.lineAt(at);
    return { line, steps: [line], clean: new Set(), typed };
  }

  /** Processes one statement. Its block ends at `block.end`, and the range being read ends at `to`. */
  #assign(live, code, start, end, own, isLocal, block, to) {
    const family = this.#family;
    const each = live.match(EACH[family] ?? /(?!)/);
    if (each) {
      const [target, value] = each[3]
        ? [each[4], each[3]]
        : family === "php"
          ? [each[2], each[1]]
          : [each[1], each[2]];
      const taint = this.reads(
        start + live.indexOf(value, each.index),
        start + live.indexOf(value, each.index) + value.length,
        undefined,
        true,
      );
      for (const name of target.replace(/=>/g, ",").match(/[$@]?[A-Za-z_][\w$]{0,60}/g) ?? [])
        this.#set(name, taint, end, own, true);
      return;
    }
    const filled = family === "go" && live.match(FILLS)?.[1];
    if (filled && filled !== "nil") {
      const taint = this.reads(start, end);
      if (taint) this.#set(filled, taint, end, own, true);
    }
    const head = live.match(
      /^\s{0,200}(?:\}\s{0,20})?(?:else\s{1,5}if|elsif|elif|if|while|switch|unless|guard|assert|case)\b\s{0,3}\(?/,
    )?.[0];
    if (head && CHECKS_VALUE.test(code)) this.#checked(start, end);
    const set = live.slice(head?.length ?? 0).match(SET[family] ?? /(?!)/);
    if (!set) {
      const adds = live.match(ADDS);
      if (adds) {
        const taint = this.reads(start + adds[0].length, end, undefined, true);
        if (taint) this.#set(adds[1].replace(/->/g, "."), taint, end, own, false);
      }
      return;
    }
    const [text, declares, target, operator] = set;
    const from = start + (head?.length ?? 0) + text.length;
    const taint = this.reads(from, end, undefined, true);
    const keeps = operator && operator !== ":"; // += and similar
    const isNew = Boolean(isLocal || declares?.trim() || operator === ":");
    for (const name of namesIn(target)) {
      const before = this.#now(name, start);
      if (!taint && (keeps || !before)) continue;
      const isCleaner =
        before && (!taint || taint.clean.size > before.clean.size || (taint.typed && !before.typed));
      const isMaybe = isCleaner && (head || (family === "rb" && /\s(?:if|unless)\s/.test(live)));
      // An assignment in one branch does not clean the value for the others. quote(name) still
      // counts as a possible check, a fixed default such as "x" does not.
      const elsewhere =
        isCleaner && this.#live.slice(from, end).includes(name)
          ? { ...before, checked: before.checked ?? this.#source.lineAt(end - 1) }
          : before;
      this.#set(name, isMaybe ? elsewhere : taint, end, own, isNew);
      if (!isCleaner || isMaybe) continue;
      const until =
        block?.end === undefined ? this.#dedent(start) : block.own?.has(name) ? undefined : block.end;
      if (until > end && until < to) this.#change(name, until, elsewhere);
    }
  }

  /** Finds the end of the indented block around a statement, in Python and Ruby. */
  #dedent(start) {
    const { lines } = this.#source;
    if (HAS_BRACES.has(this.#family)) return undefined;
    const line = lines.at(start + this.#live.slice(start, start + 400).search(/\S/));
    const depth = lines.text(line).search(/\S/);
    for (let next = line + 1; next <= Math.min(lines.count, line + 400); next++)
      if (/\S/.test(lines.text(next)) && lines.text(next).search(/\S/) < depth) return lines.start(next);
    return undefined;
  }

  #set(name, taint, at, own, declares) {
    if (own && declares && !own.has(name)) own.set(name, this.#now(name, at));
    const line = this.#source.lineAt(at - 1);
    this.#change(name, at, taint && { ...taint, steps: [...taint.steps, line].slice(-6) });
    // If a field holds input, the whole object is tainted.
    const parent =
      name.includes(".") && !/^(?:this|self|@)/.test(name) ? name.slice(0, name.lastIndexOf(".")) : undefined;
    if (taint && parent) this.#change(parent, at, { ...taint, steps: [...taint.steps, line].slice(-6) });
  }

  /** An `if` that uses a name may be a check that only lets good values through. */
  #checked(start, end) {
    const line = this.#source.lineAt(start + this.#live.slice(start, end).search(/\S/));
    for (const { 0: name } of this.#live.slice(start, end).matchAll(NAME)) {
      const parts = name.replace(/\??\.|->/g, ".").split(".");
      for (let n = parts.length; n > 0; n--) {
        const own = parts.slice(0, n).join(".");
        const value = this.#now(own, start);
        if (value) this.#change(own, end, { ...value, checked: line });
      }
    }
  }

  /** Parts of a range that only select a value: the condition of a ? b : c, and the key in COLUMNS[key]. */
  #choices(from, to) {
    const live = this.#live.slice(from, to);
    const found = [];
    const inside = (open) => this.#partner[open] > open && found.push([open, this.#partner[open]]);
    for (const { index } of live.matchAll(/[\w$)\]]\[/g)) inside(from + index + 1);
    for (const { index, 0: call } of live.matchAll(
      /(?<![\w$.:])(?!(?:HTTPS?|HTTPX|REST|API|URLS?|URI|CURL|NET|AXIOS|CLIENT|SESSION)\.)[A-Z][A-Z0-9_]{2,60}\.(?:get|fetch|at)\(/g,
    ))
      inside(from + index + call.length - 1);
    if (this.#family === "py") {
      for (const { index, 0: part } of live.matchAll(/\bif\b[^\n]{1,300}?\belse\b/g))
        found.push([from + index, from + index + part.length]);
      return found;
    }
    for (const { index } of live.matchAll(/(?<!\?)\?(?![.?:])/g)) {
      // Go back to the start of this expression: an open bracket, a comma, or the "=" of an
      // assignment.
      let at = index - 1;
      for (let depth = 0; at >= 0 && index - at < 400; at--) {
        const sign = live[at];
        if (")]}".includes(sign)) depth++;
        else if ("([{".includes(sign) && depth-- === 0) break;
        else if (
          depth === 0 &&
          (",;".includes(sign) ||
            (sign === "=" && !"=!<>".includes(live[at - 1]) && !"=>".includes(live[at + 1])) ||
            (sign === ">" && live[at - 1] === "="))
        )
          break;
      }
      found.push([from + at, from + index]);
    }
    return found;
  }

  /**
   * Whether only the number of items is used and not their content: list.length, list.map((_,
   * i) => …), for _ in list.
   */
  #isCounted(live, index, name) {
    return (
      /^[\w$.?[\]]{1,200}?(?:\.length\b|\.map\(\s{0,3}(?:\(\s{0,3}\)|\(?\s{0,3}_\w{0,10}\s{0,3}[,)=]))/.test(
        live.slice(index, index + name.length + 60),
      ) || /\bfor\s{1,3}_\w{0,10}\s{1,3}in\s{1,3}$/.test(live.slice(Math.max(0, index - 30), index))
    );
  }

  /** Parts of a range whose value is safe, such as the arguments of parseInt(…). */
  #without(from, to, shapes) {
    const skipped = this.#choices(from, to);
    for (const shape of shapes) {
      if (this.#live.slice(from, to).search(shape) < 0) continue;
      for (const { index, 0: call } of this.#live.slice(from, to).matchAll(shape)) {
        const paren = from + index + call.length - 1;
        if (this.#partner[paren] > paren) skipped.push([paren, this.#partner[paren]]);
      }
    }
    return skipped;
  }

  /**
   * Whether a range uses user input: { line, steps, checked, direct }, or undefined. With a
   * group ("sql"), values cleaned for that group do not count. For an assignment, results of
   * database queries and similar calls do not count either.
   */
  reads(from, to, group, isAssignment = false) {
    if (to <= from || !this.#partner) return undefined; // this file receives no input
    const live = this.#live.slice(from, to);
    if (TO_NUMBER.test(live)) return undefined;
    const skipped = this.#without(from, to, [
      CLEANING.all,
      ...(CLEANING[group] ? [CLEANING[group]] : []),
      ...(isAssignment ? [OTHER_VALUE] : []),
    ]);
    const isFree = (at) => !skipped.some(([start, end]) => at > start && at < end);
    let byHand; // typed by the person who runs the program: only used if there is no other input
    for (const [{ [this.#family]: shape }, typed] of INPUTS) {
      if (!shape || live.search(shape) < 0) continue;
      const hit = [...live.matchAll(shape)].find(
        ({ index, 0: name }) => isFree(from + index) && !this.#isCounted(live, index, name),
      );
      const found = hit && {
        ...this.#first(from + hit.index, typed),
        direct: true,
        clean: this.#cleaned(from, to),
      };
      if (found && !typed) return found;
      byHand ??= found;
    }
    if (!this.#changes.size) return byHand;
    for (const { 0: name, index } of live.matchAll(NAME)) {
      if (!isFree(from + index) || this.#isKey(live, index, name) || this.#isCounted(live, index, name))
        continue;
      const parts = name.replace(/\??\.|->/g, ".").split(".");
      for (let n = parts.length; n > 0; n--) {
        const own = parts.slice(0, n).join(".");
        const value = this.#now(own, from);
        if (!value) continue;
        const found = !value.clean.has(group) && {
          ...value,
          direct: false,
          name: own,
          clean: new Set([...value.clean, ...this.#cleaned(from, to)]),
        };
        if (found && !value.typed) return found;
        byHand ??= found || undefined;
        break;
      }
    }
    return byHand;
  }

  /** The groups that the cleaning calls in this range cover. */
  #cleaned(from, to) {
    const live = this.#live.slice(from, to);
    return new Set(
      Object.keys(CLEANING).filter((group) => group !== "all" && live.search(CLEANING[group]) >= 0),
    );
  }

  /** In { id: 5 } and f(id=5) the name is only a key. */
  #isKey(live, index, name) {
    const after = live.slice(index + name.length, index + name.length + 3);
    if (this.#family === "py" && /^\s{0,2}=(?!=)/.test(after)) return true;
    return /^\s{0,2}:(?!:)/.test(after) && /[{,(]\s{0,60}$/.test(live.slice(Math.max(0, index - 61), index));
  }
}

const trails = new WeakMap();
function trailOf(source, breathe) {
  if (!trails.has(source)) trails.set(source, new Trail(source).read(breathe));
  return trails.get(source);
}

// ---------------------------------------------------------- code scan

/** The arguments of a call as ranges: f(a, b) -> [[start, end], [start, end]] */
function argumentsAt({ bare, partner }, paren) {
  const last = partner[paren];
  const found = [];
  if (!(last > paren)) return found;
  let start = paren + 1;
  for (let i = paren + 1; i < last; i++) {
    if ("([{".includes(bare[i]) && partner[i] > i) i = partner[i];
    else if (bare[i] === ",") (found.push([start, i]), (start = i + 1));
  }
  return bare.slice(start, last).trim() || found.length ? [...found, [start, last]] : found;
}

/**
 * Finds the end of a statement that continues at `from`. With `isPart`, stops at the end of
 * the current argument.
 */
function endOfStatement({ bare, partner, language }, from, isPart = false) {
  const byLine = BY_LINE.has(familyOf(language));
  for (let i = from; i < Math.min(bare.length, from + 4000); i++) {
    const c = bare[i];
    if ("([{".includes(c) && partner[i] > i) i = partner[i];
    else if (c === ";" || c === ")" || c === "]" || c === "}" || (isPart && c === ",")) return i;
    else if (
      c === "\n" &&
      (byLine ? isWhole(bare, from, i) : /^\s{0,20}(?:\n|$)/.test(bare.slice(i + 1, i + 22)))
    )
      return i;
  }
  return Math.min(bare.length, from + 4000);
}

const parenOf = ({ bare }, { index, 0: text }) => {
  if (bare[index + text.length - 1] === "(") return index + text.length - 1;
  const first = bare.indexOf("(", index);
  return first >= 0 && first < index + text.length ? first : -1;
};

// Names that do not make a value dynamic: keywords, and helpers that only convert or join
// text.
const PLAIN = new Set(
  "true false null undefined None True False nil NULL nullptr new const let var final String str bytes r b f u rb R L u8 raw __dirname __filename __file__ __DIR__ __FILE__ format string char int as in and or not is typeof sizeof function return async await vec String.raw path.join path.resolve path.dirname os.path.join os.path.dirname import.meta.dirname import.meta.url import.meta.filename textwrap.dedent fileURLToPath".split(
    " ",
  ),
);
const isPlain = (name) => PLAIN.has(name) || /^[A-Z][A-Z\d_]+$/.test(name.split(/\??\.|->|::/).at(-1));
const FORMATTED =
  /(?:\b(?:Sprintf|sprintf|snprintf|asprintf|vsprintf|String\.format|string\.Format|string\.format|Printf|format|format!|formatdoc!|write!|concat!|str::format)|\bformat!)\s{0,3}\(\s{0,40}(?:[\w&.]{1,60}\s{0,3},\s{0,9}){0,2}$/;

const NUMBER_TYPE =
  "(?:u?int(?:8|16|32|64)?|[iu](?:8|16|32|64|size)|long|short|byte|float(?:32|64)?|f(?:32|64)|double|decimal|number|bool(?:ean)?|Int(?:eger)?|Long|Short|Double|Float|Boolean|BigDecimal|BigInteger|UUID|Guid|DateTime|LocalDate|Duration)";
// The code before and after a name that is set to a number, and after one that is set to any
// value.
const TYPE_NOTE = "(?::(?:[^=\\n,()<>[\\]]|<[^=\\n()<>]{0,60}>|\\[[^=\\n()[\\]]{0,60}\\]){1,60})?";
const TYPE_BEFORE = new RegExp(`(?<![\\w$.])${NUMBER_TYPE}\\??\\s{1,3}$`);
const NUMBER_AFTER = new RegExp(
  `^(?:(?:\\s{0,3}\\??:\\s{0,3}|\\s)${NUMBER_TYPE}(?!\\s{0,3}[|<[(.]|[\\w$])|(?:\\s{0,3},\\s{0,3}\\w{1,40}){0,2}\\s{0,3}${TYPE_NOTE}:?=\\s{0,9}(?:await\\s{1,3})?(?:\\(\\s{0,3}(?:int|integer|float|double|bool|long)\\s{0,3}\\)|-?\\d[\\w.]{0,30}\\s{0,3}(?:[;,)\\n]|$)|${CLEANING.all.source}|[^\\n;]{1,150}\\.to_[if]\\s{0,3}(?:[\\n;]|$)))`,
);
const LOOP_AFTER = /^(?:\s{0,3},\s{0,3}\w{1,40})?\s{1,3}in\s{1,3}(?:range|enumerate)\(/;
const SET_AFTER = new RegExp(
  `^(?:\\s{0,3}${TYPE_NOTE}(?:\\+|\\.|\\|\\||\\?\\?|:)?=(?![=>])|\\s{0,3}<<|(?:\\.|->)(?:push|append|add|unshift|extend|insert|put|set|concat)\\()`,
);
const DECLARED =
  /(?:^|[^\w$.])(?!(?:return|case|in|of|and|or|not|else|await|yield|throw|new|typeof)\s)[\w$.<>[\]?]{1,60}\s{1,3}$/;

/**
 * Whether a name holds a number or a similar type here, judged by its declared type and its
 * assignments. The nearest one counts.
 */
function isNumber(source, name, at) {
  const { bare } = source;
  const from = Math.max(0, source.functionAt(at)?.start ?? 0, at - 6000);
  for (let i = bare.lastIndexOf(name, at - 1); i >= from; i = i > 0 ? bare.lastIndexOf(name, i - 1) : -1) {
    if (/[\w$.]/.test(bare[i - 1] ?? "") || /[\w$]/.test(bare[i + name.length] ?? "")) continue;
    const before = bare.slice(Math.max(0, i - 70), i);
    const after = bare.slice(i + name.length, i + name.length + 250);
    const isOne =
      TYPE_BEFORE.test(before) ||
      NUMBER_AFTER.test(after) ||
      (/\bfor\s{1,3}$/.test(before) && LOOP_AFTER.test(after));
    if (
      (isOne ||
        SET_AFTER.test(after) ||
        /^\s{0,3}\??:\s{0,3}[A-Za-z]/.test(after) ||
        (/^\s{0,3}[,);]/.test(after) && DECLARED.test(before))) &&
      reaches(source, i, at)
    )
      return isOne;
  }
  return false;
}

/** Whether a name declared at one position is still in scope at a later one. */
function reaches({ bare, partner, language }, declared, at) {
  if (!HAS_BRACES.has(familyOf(language))) return true;
  for (let i = declared; i < at; i++) {
    if ("([{".includes(bare[i]) && partner[i] > i) i = partner[i];
    else if (")]}".includes(bare[i])) {
      // The enclosing scope ends here. Only a parameter is still visible in the function body that
      // follows.
      const body = bare[i] === ")" ? bare.slice(i, i + 200).indexOf("{") : -1;
      return body >= 0 && partner[i + body] >= at;
    }
  }
  return true;
}

/** Whether a range contains more than string literals, numbers and constants. */
function isDynamic(source, [start, end], depth = 0) {
  const live = liveOf(source).slice(start, end);
  for (const { 0: name, index } of live.matchAll(NAME)) {
    if (isPlain(name) || live[index - 1] === ".") continue; // "a".trim() is as constant as "a"
    if (
      depth < 3 &&
      /^[\w$]+$/.test(name) &&
      (isConstant(source, name, start + index, depth) || isNumber(source, name, start + index))
    )
      continue;
    return true;
  }
  return false;
}

const constants = new WeakMap(); // source -> name -> range where it has a constant value: [from, to]
/** Whether a name is set exactly once, to a constant, in the block around this position. */
function isConstant(source, name, at, depth) {
  if (!constants.has(source)) constants.set(source, new Map());
  const known = constants.get(source);
  if (!known.has(name)) {
    known.set(name, [0, 0]); // placeholder while it is computed, also stops recursion for names that refer to themselves
    const [first, second] = setsOf(source.bare, name);
    if (
      first?.isPlain &&
      !second &&
      !isDynamic(source, [first.value, endOfStatement(source, first.value)], depth + 1)
    )
      known.set(name, scopeAt(source, first.at));
  }
  const [from, to] = known.get(name);
  return at >= from && at < to;
}

/** The first two places where a name is assigned or extended. Gives up on names that occur too often. */
function setsOf(bare, name) {
  const found = [];
  let left = 3000;
  for (let at = bare.indexOf(name); at >= 0 && found.length < 2; at = bare.indexOf(name, at + name.length)) {
    if (!left--) return [];
    if (/[\w$.>-]/.test(bare[at - 1] ?? "")) continue;
    const sets = bare.slice(at + name.length, at + name.length + 80).match(SET_AFTER)?.[0];
    if (sets) found.push({ at, value: at + name.length + sets.length, isPlain: sets.endsWith("=") });
  }
  return found;
}

/** The block or function in which a name declared here is visible. */
function scopeAt(source, at) {
  const around = HAS_BRACES.has(familyOf(source.language)) ? blockAt(source, at) : source.functionAt(at);
  return around ? [around.open ?? around.start, around.end] : [0, Infinity];
}

const blocks = new WeakMap(); // source -> its blocks in order, each with its outer block
function blockAt(source, at) {
  if (!blocks.has(source)) blocks.set(source, blocksOf(source));
  const list = blocks.get(source);
  let [low, high] = [0, list.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (list[middle].open < at) low = middle + 1;
    else high = middle;
  }
  let block = list[low - 1]; // the last block that opens before this position
  while (block && block.end < at) block = block.outer;
  return block;
}

function blocksOf({ bare, partner }) {
  const list = [];
  let outer;
  for (let open = bare.indexOf("{"); open >= 0; open = bare.indexOf("{", open + 1)) {
    if (!(partner[open] > open)) continue;
    while (outer && outer.end < open) outer = outer.outer;
    list.push((outer = { open, end: partner[open], outer }));
  }
  return list;
}

/** The whole expression around a string that is built at run time, or undefined if the string is constant. */
function builtText(source, at) {
  const { bare, text, partner } = source;
  const mark = markAt(source.marks, at);
  if (!mark || mark[2]) return undefined;
  const family = familyOf(source.language);
  const before = text.slice(Math.max(0, mark[0] - 80), mark[0]);
  if (
    family === "js" &&
    text[mark[0]] === "`" &&
    /[\w$)\]>]$/.test(before) &&
    !/\b(?:return|case|in|of|typeof|await|yield)$/.test(before)
  )
    return undefined; // sql`…` binds its values as parameters
  if ([...codeInside(source, mark)].length) return [mark[0], endOfStatement(source, mark[1], true)];
  const inner = text.slice(mark[0], mark[1]);
  if (FORMATTED.test(before) && /%(?:\d{1,2}\$)?[-+\d.]{0,6}[svq@]|\{[\w:?#]{0,40}\}/.test(inner)) {
    const paren = bare.lastIndexOf("(", mark[0]);
    return partner[paren] > mark[1] ? [paren + 1, partner[paren]] : undefined;
  }
  // What can follow the string: + name, . $name, .. name, <> name, % (…), .format(…)
  let end = mark[1];
  for (let n = 0; n < 60; n++) {
    const next = bare
      .slice(end, end + 200)
      .match(
        /^\s{0,160}(?:\+|\.\.|<>|&(?!&)|\|\||\.(?=\s{0,9}[$"'])|%(?=\s{0,3}[\w({])|\.(?:format|formatted|concat)(?=\())\s{0,30}/,
      )?.[0];
    if (next === undefined || (next.trim() === "%" && !/%(?:\(\w{1,60}\))?[-+\d.]{0,6}[sra]/.test(inner)))
      return undefined; // %d does not accept text
    const following = markAt(source.marks, end + next.length);
    if (
      following &&
      !following[2] &&
      following[0] === end + next.length &&
      ![...codeInside(source, following)].length
    ) {
      end = following[1];
      continue;
    }
    const range = [mark[0], endOfStatement(source, end, true)];
    return isDynamic(source, [end, range[1]]) ? range : undefined;
  }
  return undefined;
}

/** Names for columns, tables and placeholders. These usually come from the code and not from users. */
const OWN_NAMES =
  /^[\w$.]*(?:table|column|cols?|field|placeholder|marks?|clause|where|order|sort|schema|index|limit|offset|join|set|condition|filter|quer|sql|select|prefix|suffix|types?|count|length|map|keys|fill|repeat|values|direction|asc|desc|cte|view|database|db)[\w$]*$/i;
const REVIEWED =
  /\b(?:nosec|nosemgrep|NOSONAR|NOLINT|noqa:\s?S\d|lgtm\b|codeql\[|brakeman:ignore|bearer:disable|snyk:ignore|checkov:skip|tfsec:ignore|trivy:ignore|hadolint ignore|zizmor:\s?ignore|phpcs:ignore|eslint-disable[\w-]{0,12}\s[^\n]{0,200}(?:security|no-eval|no-unsafe|no-implied-eval|danger))/i;
const PATTERN_CALL =
  /(?:\bre\.\w{1,12}|Pattern\.(?:compile|matches)|RegExp|Regex|\bpreg_\w{1,20}|\bregexp?\.\w{1,20}|\.(?:matches|replaceAll|match|gsub|sub|scan)|@Pattern)\(\s{0,20}(?:regexp?\s{0,3}=\s{0,3})?[rbu@]{0,2}$/;

const rulesFor = new Map(); // language -> its rules
export function rulesOf(language) {
  if (!rulesFor.has(language)) {
    const family = familyOf(language);
    rulesFor.set(
      language,
      RULES.filter(
        ([, , languages]) =>
          languages === "*" || languages.split(" ").some((one) => one === language || one === family),
      ),
    );
  }
  return rulesFor.get(language);
}

/** The range in which a rule looks for text that must or must not be there. */
function windowOf(source, hit, paren, { lines, back, block, chain, function: whole }) {
  const { partner, bare } = source;
  const line = source.lineAt(hit.index);
  const brace = block ? bare.indexOf("{", hit.index) : -1;
  let end =
    brace >= 0 && partner[brace] > brace
      ? partner[brace] + 1
      : paren >= 0 && partner[paren] > paren && !chain
        ? partner[paren] + 1
        : endOfStatement(source, hit.index + hit[0].length);
  if (whole) end = source.functionAt(hit.index)?.end ?? end;
  if (lines !== undefined) end = Math.max(end, source.lines.start(line + lines + 1));
  const start =
    back !== undefined
      ? source.lines.start(Math.max(1, line - back))
      : whole
        ? (source.functionAt(hit.index)?.start ?? hit.index)
        : hit.index;
  return source.code.slice(start, Math.min(Math.max(end, hit.index + hit[0].length), start + 6000));
}

// A first argument that is only a handle: the context in Go, the connection in PHP.
const PASSED_ALONG = {
  go: /^\s{0,99}(?:\w{0,20}[cC]tx|[\w.]{0,60}(?:Context|Background|TODO)\(\))\s{0,99}$/,
  php: /^\s{0,99}\$(?:this->)?\w{0,20}(?:conn?|connection|link|dbh?|mysqli)\s{0,99}$/i,
};

/** The range that user input must not reach, for one match of a rule. */
function targetOf(source, hit, paren, flow) {
  if (flow === "text") return builtText(source, hit.index);
  // After "x.href =" only the new value counts, but a match of "echo $_GET" contains the value
  // itself.
  if (flow === "line" || paren < 0)
    return [
      /[=(:,]\s{0,60}$/.test(hit[0]) ? hit.index + hit[0].length : hit.index,
      endOfStatement(source, hit.index + hit[0].length, /[:,]\s{0,60}$/.test(hit[0])),
    ];
  const list = argumentsAt(source, paren);
  if (list.length > 1 && PASSED_ALONG[source.language]?.test(source.bare.slice(...list[0]))) list.shift();
  if (flow === 0) return [paren + 1, Math.max(paren + 1, source.partner[paren])];
  const chosen = list.at(flow < 0 ? flow : flow - 1);
  const wrapped =
    chosen && source.bare.slice(...chosen).match(/^\s{0,99}new\s{1,3}(?:\w{1,20}\.)?Request\(/)?.[0]; // in new Request(url, options) only the URL matters
  return wrapped ? argumentsAt(source, chosen[0] + wrapped.length - 1)[0] : chosen;
}

/** function exec(command) { … } is a definition, not a call. */
const definesHere = ({ bare, partner, language }, at, paren, isLoose) =>
  /\b(?:def|function|func|fn|fun|sub)\s{1,5}$/.test(bare.slice(Math.max(0, at - 20), at)) ||
  (isLoose &&
    ["js", "java", "cs", "php", "c"].includes(familyOf(language)) &&
    partner[paren] > paren &&
    /^\s{0,5}(?::\s{0,3}[\w<>[\]|. ]{1,60})?\s{0,5}\{/.test(
      bare.slice(partner[paren] + 1, partner[paren] + 80),
    ) &&
    /(?:^|[\n;{}])\s{0,200}(?:[\w<>[\], ]{1,80}\s)?$/.test(bare.slice(Math.max(0, at - 300), at)));

const PIECE = 60_000; // characters per regex run, so that even the slowest text cannot block the app
const OVERLAP = 4000;

/**
 * Splits a text into pieces, at line ends where possible: [start, end, the piece plus a
 * little of the next one].
 */
function* piecesOf(text) {
  for (let from = 0; from < text.length;) {
    const line = text.indexOf("\n", from + PIECE);
    const to = line < 0 || line > from + PIECE + OVERLAP ? Math.min(text.length, from + PIECE) : line + 1;
    yield [from, to, text.slice(from, to + OVERLAP)];
    from = to;
  }
}

/** Finds all matches in a text of any size, with a pause after every piece. */
async function findAll(text, shape, breathe) {
  if (text.length <= PIECE) return text.matchAll(shape);
  const hits = [];
  for (const [from, to, piece] of piecesOf(text)) {
    for (const hit of piece.matchAll(shape)) {
      if (from + hit.index >= to) break; // found again in the next piece
      hit.index += from;
      hits.push(hit);
    }
    await breathe();
  }
  return hits;
}

/** Yields to the event loop, and throws when the request was cancelled. */
function pauser(signal) {
  const breathe = breather();
  return () => {
    signal?.throwIfAborted();
    return breathe();
  };
}

/** Finds all matches of the rules in one file. -> [{ rule, at, line, level, input, silenced }] */
export async function lookInto(source, rules, breathe) {
  const found = [];
  const isBig = source.text.length > PIECE;
  for (const rule of rules) {
    const [, group, , severity, , shape, , , more = {}] = rule;
    if (more.file && !more.file.test(source.name)) continue;
    await breathe();
    if (
      (more.hint && !more.hint.test(source.text)) ||
      (!isBig && source.text.search(shape) < 0) ||
      (more.near && !more.near.test(source.text))
    )
      continue;
    let left = 5000; // max. matches of one rule per file; more than that is a file crafted to be slow
    for (const hit of await findAll(source.code, shape, breathe)) {
      await breathe();
      if (!left--) break;
      if (found.length > 3000) return found;
      const at = hit.index + hit[0].search(/\S/);
      const mark = markAt(source.marks, at);
      const isPattern = mark && !mark[2] && source.text[mark[0]] === "/";
      if (mark?.[2] || (mark && at > mark[0] && !more.pattern && (!more.text || isPattern))) continue;
      if (
        more.pattern &&
        !(
          mark &&
          (source.text[mark[0]] === "/" ||
            PATTERN_CALL.test(source.text.slice(Math.max(0, mark[0] - 60), mark[0])))
        )
      )
        continue;
      const paren = parenOf(source, hit);
      if (paren >= 0 && !more.method && definesHere(source, at, paren, more.arg !== undefined || more.input))
        continue;
      let level = LEVELS.indexOf(severity);
      let isOwn = false;
      if (more.built) {
        const range = builtText(source, at);
        if (!range) continue;
        const names = [
          ...liveOf(source)
            .slice(...range)
            .replace(/\b\w{0,40}(?:quot|escap|ident)\w{0,20}\([^()]{0,200}\)/gi, "")
            .matchAll(NAME),
        ]
          .map(([name]) => name)
          .filter((name) => !/^[\w$]+$/.test(name) || !isNumber(source, name, at));
        if (!names.length) continue;
        isOwn =
          group === "sql" && names.every((name) => OWN_NAMES.test(name.split(".").at(-1)) || isPlain(name));
      }
      if (more.arg !== undefined) {
        const range = targetOf(source, hit, paren, more.arg);
        if (!range || !isDynamic(source, range)) continue;
      }
      if (more.with || more.without || more.also) {
        const window = windowOf(source, hit, paren, more);
        if (
          (more.with && !more.with.test(window)) ||
          (more.also && !more.also.test(window)) ||
          more.without?.test(window)
        )
          continue;
      }
      if (more.names) {
        const range = targetOf(source, hit, paren, 0);
        if (
          ![
            ...liveOf(source)
              .slice(...range)
              .matchAll(NAME),
          ].some(([name]) => more.names.test(name))
        )
          continue;
      }
      if (
        more.later &&
        !new RegExp(more.later.replace("NAME", () => `${hit[1].replace(/[$.]/g, "\\$&")}(?![\\w$])`)).test(
          source.code.slice(hit.index + hit[0].length, hit.index + hit[0].length + 300),
        )
      )
        continue;
      let input;
      if (more.input || more.flow !== undefined) {
        const range = targetOf(source, hit, paren, more.flow ?? more.arg ?? "line");
        input = range && (await trailOf(source, breathe)).reads(...range, group);
        if (more.input && (!input || input.typed)) continue;
      }
      if (input) level += input.typed || input.checked ? 0 : 1;
      else if (isOwn) level--;
      const line = source.lineAt(at);
      const place = source.placeAt(at);
      if (place) level -= place === "test" || place === "example" ? 2 : 1;
      found.push({
        rule,
        at,
        text: hit[0],
        line,
        level: Math.min(LEVELS.length - 1, Math.max(0, level)),
        input,
        place,
        silenced: REVIEWED.test(source.lines.text(line)) || REVIEWED.test(source.lines.text(line - 1)),
      });
    }
  }
  return onePerLine(found);
}

const ALONE = new Set([
  "sql",
  "command",
  "code",
  "template",
  "xss",
  "path",
  "ssrf",
  "redirect",
  "deserialize",
  "header",
  "random",
]);
/** Several rules can match the same mistake. Only the most severe match is kept. */
function onePerLine(found) {
  const best = new Map();
  for (const hit of found) {
    const [id, group] = hit.rule;
    const key = `${hit.line} ${ALONE.has(group) ? group : id}`;
    if (!best.has(key) || best.get(key).level < hit.level) best.set(key, hit);
  }
  return [...best.values()];
}

// ------------------------------------------------------------- answers

const PLACES_SHOWN = 40;
const PER_RULE = { critical: 10, high: 8, medium: 5, low: 2, info: 1 };
const LEAD = "These are leads, not findings: read the code around each one before you report it.";
/** A line of code for the answer. If `hit` found a secret in it, only its beginning is shown. */
function lineOf(source, line, hit) {
  let text = oneLine(source.lines.text(line), hit ? 1000 : 150);
  if (!hit) return text;
  const quoted = [...hit.matchAll(/(["'`])([^"'`\n]{5,1000})(?:\1|$)/g)].map(([, , value]) => value);
  const last = hit
    .trim()
    .match(/[^\s"'`:=]{5,1000}["'`]?$/)?.[0]
    .replace(/["'`]$/, "");
  for (const value of new Set([...quoted, last].filter(Boolean)))
    text = text.replaceAll(value, `${value.slice(0, 4)}… (${value.length} characters)`);
  return oneLine(text, 150);
}
const HIDES = new Set(["jwt-fixed-key", "fixed-app-key"]);

/** Parses `only` into rules and languages: "injection, python, js-eval". */
function chosenRules(only) {
  const words = [only ?? []]
    .flat()
    .flatMap((text) =>
      String(text)
        .toLowerCase()
        .split(/[\s,]+/),
    )
    .filter(Boolean);
  if (!words.length) return { rules: new Set(RULES), languages: undefined };
  const groups = {
    injection: ["sql", "nosql", "ldap", "xpath", "command", "code", "template"],
    secrets: ["leak"],
    web: ["xss", "csrf", "cookie", "cors", "redirect", "header"],
    ...Object.fromEntries(RULES.map(([, group]) => [group, [group]])),
  };
  const languages = new Set(
    words.map((word) => languageOf(`x.${word}`) ?? RULES_LANGUAGES.get(word)).filter(Boolean),
  );
  const rules = RULES.filter(([id, group]) =>
    words.some((word) => word === id || groups[word]?.includes(group)),
  );
  const unknown = words.filter(
    (word) =>
      !groups[word] &&
      !RULES.some(([id]) => id === word) &&
      !languageOf(`x.${word}`) &&
      !RULES_LANGUAGES.has(word),
  );
  if (unknown.length)
    throw new No(
      `"${unknown[0]}" is neither a language nor a group of rules. Groups: ${Object.keys(groups).join(", ")}.`,
    );
  return { rules: new Set(rules.length ? rules : RULES), languages: languages.size ? languages : undefined };
}
const RULES_LANGUAGES = new Map(
  [
    "js",
    "ts",
    "py",
    "go",
    "rs",
    "java",
    "kt",
    "cs",
    "c",
    "cpp",
    "rb",
    "php",
    "swift",
    "scala",
    "sh",
    "sql",
    "sol",
    "ex",
    "lua",
    "dart",
    "html",
    "xml",
    "json",
  ].flatMap((id) => [
    [id, id],
    [languageName(id).toLowerCase(), id],
  ]),
);

const minimum = (severity) => {
  if (!severity) return 0;
  const level = LEVELS.indexOf(String(severity).toLowerCase());
  if (level < 0) throw new No(`"${severity}" is not a severity. Use low, medium, high or critical.`);
  return level;
};

async function scanCode(ctx, { path = ".", only, severity }) {
  const { rules, languages } = chosenRules(only);
  const least = minimum(severity);
  const breathe = pauser(ctx.signal);
  const seen = {};
  const looked = new Map(); // language -> files
  const hits = [];
  let [silenced, minified] = [0, 0];
  const wants = (language, name) =>
    languages
      ? languages.has(language) || languages.has(familyOf(language))
      : isProgram(language) || language === "xml" || /manifest[\w.]{0,20}\.json$/.test(name);
  for await (const source of sourcesIn(ctx, path, { seen, wants })) {
    if (isMinified(source.text)) {
      minified++;
      continue;
    }
    looked.set(source.language, (looked.get(source.language) ?? 0) + 1);
    for (const hit of await lookInto(
      source,
      rulesOf(source.language).filter((rule) => rules.has(rule)),
      breathe,
    )) {
      if (hit.silenced) silenced++;
      else if (hit.level >= least && hits.length < 20_000)
        hits.push({
          ...hit,
          file: source.name,
          text: lineOf(source, hit.line, HIDES.has(hit.rule[0]) && hit.text),
        });
    }
  }
  const files = [...looked.values()].reduce((sum, one) => sum + one, 0);
  if (!files) return ["There is no source code here that these rules know.", ...leftOut(seen)].join("\n");
  const langs = [...looked]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([language, one]) => `${languageName(language)} ${one}`)
    .join(", ");
  const notes = [
    silenced && `${count(silenced, "place")} marked as reviewed (nosec and the like) left out.`,
    minified && `${count(minified, "minified file")} skipped.`,
    ...leftOut(seen),
  ].filter(Boolean);
  if (!hits.length)
    return [
      `Looked at ${count(files, "file")} (${langs}) with ${rules.size} rules: nothing fits${least ? ` at ${severity} or above` : ""}. That does not mean the code is safe: patterns miss logic errors and missing checks.`,
      ...notes,
    ].join("\n");
  return [
    `Looked at ${count(files, "file")} (${langs}) with ${rules.size} rules: ${count(hits.length, "place")} fit${hits.length === 1 ? "s" : ""}. ${LEAD}`,
    "",
    ...showHits(hits),
    "",
    ...notes,
    "Tests, examples and foreign code rank lower. find_risky_flows shows the paths from input to harm.",
  ].join("\n");
}

/** Called after long lines were cut, so a file with a single line is never longer than that limit. */
const isMinified = (text) =>
  text.length > 1500 && text.length / (text.match(/\n/g)?.length || 1) > (text.length < 5000 ? 500 : 300);

/** Matches grouped by rule, the most severe first, and the rest as counts. */
function showHits(hits) {
  const groups = new Map();
  for (const hit of hits) groups.set(hit.rule, [...(groups.get(hit.rule) ?? []), hit]);
  const weigh = (hit) => hit.level * 10 + (hit.input ? (hit.input.direct ? 4 : 3) : 0) - (hit.place ? 2 : 0);
  const sorted = [...groups.values()]
    .map((list) => list.sort((a, b) => weigh(b) - weigh(a)))
    .sort((a, b) => weigh(b[0]) - weigh(a[0]) || a.length - b.length);
  const rows = [];
  const rest = [];
  let left = PLACES_SHOWN;
  for (const list of sorted) {
    const [id, , , , cwe, , why, fix] = list[0].rule;
    const level = LEVELS[list[0].level];
    const shown = list.slice(0, Math.min(left, PER_RULE[level]));
    if (!shown.length || rows.join("\n").length > 9000) {
      rest.push(`${id} ${list.length}`);
      continue;
    }
    left -= shown.length;
    rows.push(`[${level}] ${id} (CWE-${cwe}): ${why}. ${fix}.`);
    for (const { file, line, text, input, place, level: own } of shown)
      rows.push(
        `  ${LEVELS[own] === level ? "" : `(${LEVELS[own]}) `}${file}:${line}  ${text}${input ? `  <- ${inputNote(input, line)}` : ""}${place ? `  [${place}]` : ""}`,
      );
    if (list.length > shown.length)
      rows.push(
        `  and ${list.length - shown.length} more: ${[...new Set(list.slice(shown.length).map(({ file, line }) => `${file}:${line}`))].slice(0, 4).join(", ")}${list.length - shown.length > 4 ? ", …" : ""}`,
      );
  }
  if (rest.length)
    rows.push(
      `Not shown, by rule: ${rest.join(", ")}. Ask for a subfolder${rest.some((one) => RULES.some(([id]) => one.startsWith(`${id} `))) ? ', or name a rule in "only",' : ""} to see them.`,
    );
  return rows;
}

const inputNote = ({ direct, name, line, typed, checked }, at) =>
  `${typed ? "typed by who runs it" : "user input"}${direct ? "" : ` in ${oneLine(name, 40)}`}${line === at ? "" : ` from line ${line}`}${checked ? `, looked at in line ${checked}` : ""}`;

// --------------------------------------------------------------- flows

const FLOW_RULES = RULES.filter(([, , , , , , , , more]) => more?.flow !== undefined);
const FLOW_LANGUAGES = new Set(["js", "py", "php", "java", "kt", "go", "rb", "cs"]);
const FLOW_LIMITS =
  "Only names inside one file are followed, through simple statements. Paths through other functions and files are missed, and whether a check in between is good enough is for you to judge.";

/**
 * If a statement is built in one line and run in another, both are one finding: the first
 * line shows the mistake, the second where it is used.
 */
function joinSteps(hits) {
  const joined = [];
  for (const hit of hits.toSorted((a, b) => a.line - b.line)) {
    const first = joined.find(
      (one) =>
        one.rule[1] === hit.rule[1] &&
        one.input.line === hit.input.line &&
        one.built < hit.line &&
        hit.input.steps.includes(one.built),
    );
    if (!first) joined.push({ ...hit, built: hit.line });
    else if (first.line === first.built)
      Object.assign(first, { line: hit.line, input: hit.input, level: Math.max(first.level, hit.level) });
  }
  return joined;
}

async function findFlows(ctx, { path = "." }) {
  const breathe = pauser(ctx.signal);
  const seen = {};
  const flows = [];
  let typed = 0;
  let files = 0;
  for await (const source of sourcesIn(ctx, path, {
    seen,
    wants: (language) => FLOW_LANGUAGES.has(familyOf(language)),
  })) {
    if (isMinified(source.text)) continue;
    files++;
    if (!(await trailOf(source, breathe)).hasInput) continue;
    const hits = (
      await lookInto(
        source,
        rulesOf(source.language).filter((rule) => FLOW_RULES.includes(rule)),
        breathe,
      )
    ).filter(({ input, silenced }) => input && !silenced);
    const sent = hits.filter(({ input }) => !input.typed);
    typed += hits.length - sent.length;
    flows.push(
      ...joinSteps(sent).map((hit) => ({
        ...hit,
        file: source.name,
        steps: [...new Set([...hit.input.steps, hit.line])].map((line) => [line, lineOf(source, line)]),
      })),
    );
  }
  if (!files)
    return [
      "There is no JavaScript, TypeScript, Python, PHP, Java, Kotlin, Go, Ruby or C# here.",
      ...leftOut(seen),
    ].join("\n");
  const byHand = typed
    ? `${count(typed, "more path")} start${typed === 1 ? "s" : ""} at the command line, where the person who types is the one who would be harmed.`
    : undefined;
  if (!flows.length)
    return [
      `No path from user input to a dangerous call found in ${count(files, "file")}.`,
      FLOW_LIMITS,
      byHand,
      ...leftOut(seen),
    ]
      .filter(Boolean)
      .join("\n");
  flows.sort(
    (a, b) =>
      b.level - a.level ||
      Boolean(a.place) - Boolean(b.place) ||
      Boolean(a.input.checked) - Boolean(b.input.checked) ||
      (a.file < b.file ? -1 : 1),
  );
  const shown = flows.slice(0, 30);
  const rows = shown.flatMap(({ rule: [id, , , , cwe], file, level, steps, input, place, line }, n) => [
    `${n + 1}. [${LEVELS[level]}] ${id} (CWE-${cwe}) ${file}:${line}${place ? ` [${place}]` : ""}`,
    ...steps.map(
      ([at, text], i) =>
        `   ${String(at).padStart(5)}  ${text}${at === line ? "  <- danger" : i === 0 ? "  <- input" : ""}`,
    ),
    ...(input.checked && input.checked !== line
      ? [`   Line ${input.checked} looks at the value first. Is that check complete?`]
      : []),
  ]);
  const reasons = [...new Set(shown.map(({ rule }) => rule))].map(
    ([id, , , , , , why, fix]) => `${id}: ${why}. ${fix}.`,
  );
  return [
    `${count(flows.length, "path")} from user input to a dangerous call in ${count(new Set(flows.map(({ file }) => file)).size, "file")}. Worth reading first. ${LEAD}`,
    "",
    cutRows(rows, 9000),
    ...(flows.length > 30 ? [`… and ${flows.length - 30} more. Ask for a subfolder.`] : []),
    "",
    ...reasons,
    "",
    FLOW_LIMITS,
    byHand,
    ...leftOut(seen),
  ]
    .filter((row) => row !== undefined)
    .join("\n");
}

// ------------------------------------------------------------ settings

const SETTINGS_FILES =
  /\.(?:ya?ml|json|tf|tfvars|hcl|conf|cnf|ini|toml|rules|sql|properties|plist|entitlements|template|nginx)$|(?:^|\/)(?:(?:Docker|Container|Caddy)file[\w.-]{0,60}|[\w.-]{1,60}\.dockerfile|\.env[\w.-]{0,40}|\.htaccess|\.npmrc|\.yarnrc|sshd_config|sudoers|nginx[\w.-]{0,60}|[\w.-]{0,60}requirements[\w.-]{0,60}\.txt|(?:next|vite|webpack|vue|forge)\.config\.[mc]?[jt]s|electron-builder[\w.-]{0,30}\.[jt]s)$|(?:^|\/)sites-(?:available|enabled)\//;
const KIND_NAMES = {
  gha: "GitHub Actions",
  gitlab: "GitLab CI",
  docker: "Dockerfile",
  compose: "Compose",
  helm: "Helm values",
  k8s: "Kubernetes",
  tf: "Terraform",
  sls: "serverless.yml",
  cfn: "CloudFormation",
  iam: "IAM policy",
  ansible: "Ansible",
  nginx: "nginx",
  apache: "Apache",
  caddy: "Caddy",
  phpini: "php.ini",
  firebase: "Firebase rules",
  firebasejson: "Firebase rules",
  supabase: "Supabase",
  supabasesql: "SQL",
  sql: "SQL",
  spring: "Spring",
  env: ".env",
  server: "server settings",
  dockerd: "Docker daemon",
  npmrc: ".npmrc",
  pip: "pip",
  package: "package.json",
  next: "Next.js",
  vite: "build settings",
  electronbuilder: "Electron builder",
  plist: "property list",
};

/** Whether a line of a workflow is part of a script and not of env: or with:. */
function inScript(source, at) {
  if (/^\s{0,100}-?\s{0,3}(?:run|script)\s{0,3}:/.test(source.lines.text(source.lineAt(at)))) return true;
  const key = linesAround(source, at).find(({ head }) =>
    /^(?:-\s{1,3})?[\w-]{1,60}:\s{0,3}(?:[|>][+-]?\d?)?$/.test(head),
  );
  return Boolean(key && /^(?:-\s{1,3})?(?:run|script):/.test(key.head));
}

/** The braces block around a position, or the lines around it if there are no braces: { heads, text } */
function blockAround(source, at) {
  const heads = source.language === "yaml" ? linesAround(source, at) : headsAround(source, at);
  const [first] = heads;
  if (first?.open !== undefined)
    return { heads, text: source.code.slice(first.open, Math.min(first.end, first.open + 6000)) };
  const line = source.lineAt(at);
  return {
    heads,
    text: source.code.slice(source.lines.start(Math.max(1, line - 6)), source.lines.start(line + 7)),
  };
}

/** One item of a YAML list: its line and the more deeply indented lines below it. */
function itemAt({ lines, code }, line) {
  const depth = lines.text(line).search(/\S/);
  let last = line;
  while (
    last < lines.count &&
    last - line < 60 &&
    (!lines.text(last + 1).trim() || lines.text(last + 1).search(/\S/) > depth)
  )
    last++;
  return code.slice(lines.start(line), lines.start(last + 1));
}

/** Finds all matches of a rule in one settings file. */
export async function lookIntoSettings(source, rule, breathe) {
  const [, , , severity, , shape, , , more = {}] = rule;
  const { code } = source;
  if (more.needs && !more.needs.test(code)) return [];
  let hits = [...(await findAll(code, shape, breathe))].slice(0, 200);
  if (more.absent) {
    hits = more.last ? hits.slice(-1) : hits.slice(0, 1);
    if (!hits.length || more.absent.test(more.last ? code.slice(hits[0].index) : code)) return [];
  }
  const stages = more.stage
    ? new Set(
        [...code.matchAll(/^FROM\s[^\n]{1,300}\sAS\s{1,9}([\w.-]{1,100})/gim)].map(([, name]) =>
          name.toLowerCase(),
        ),
      )
    : undefined;
  return hits.flatMap((hit) => {
    const at = hit.index + hit[0].search(/\S/);
    if (markAt(source.marks, at)?.[2] || (more.run && !inScript(source, at))) return [];
    if (
      stages?.has(
        hit[0]
          .replace(/^FROM\s{1,9}(?:--platform=\S{1,60}\s{1,9})?/i, "")
          .trim()
          .toLowerCase(),
      )
    )
      return [];
    const line = source.lineAt(at);
    if (more.with || more.without || more.inside || more.outside) {
      const { heads, text } = more.around || more.inside || more.outside ? blockAround(source, at) : {};
      const window = more.around
        ? text
        : more.item
          ? itemAt(source, line)
          : source.code.slice(
              source.lines.start(Math.max(1, line - (more.back ?? 0))),
              Math.max(hit.index + hit[0].length, source.lines.start(line + (more.lines ?? 0) + 1)),
            );
      const names = heads?.map(({ head }) => head).join("\n");
      if (
        (more.with && !more.with.test(window)) ||
        more.without?.test(window) ||
        (more.inside && !more.inside.test(names)) ||
        (more.outside && (more.outside.test(names) || /\btype\s{0,20}=\s{0,3}"egress"/.test(text)))
      )
        return [];
    }
    const place = source.place;
    const level =
      LEVELS.indexOf(severity) - (place === "test" || place === "example" || place === "vendored" ? 2 : 0);
    return [
      {
        rule,
        line,
        level: Math.max(0, level),
        place,
        text: lineOf(source, line, more.hides && hit[0]),
        silenced: REVIEWED.test(source.lines.text(line)) || REVIEWED.test(source.lines.text(line - 1)),
      },
    ];
  });
}

async function checkConfig(ctx, { path = "." }) {
  const breathe = pauser(ctx.signal);
  const seen = {};
  const kinds = new Map(); // kind -> files
  const hits = [];
  let silenced = 0;
  for await (const file of sourcesIn(ctx, path, {
    seen,
    wants: (_, name) => SETTINGS_FILES.test(name),
    max: 600_000,
  })) {
    const own = KINDS.filter(([, , is]) => is(file.name, file.text));
    for (const [kind] of own) kinds.set(KIND_NAMES[kind], (kinds.get(KIND_NAMES[kind]) ?? 0) + 1);
    const read = new Map(); // language -> the file parsed with its comments
    for (const rule of CONFIG_RULES) {
      const kind = own.find(([name]) => rule[2].split(" ").includes(name));
      if (!kind || file.text.search(rule[5]) < 0) continue;
      if (!read.has(kind[1])) read.set(kind[1], new Source(file.name, file.text, kind[1]));
      for (const hit of await lookIntoSettings(read.get(kind[1]), rule, breathe))
        hit.silenced ? silenced++ : hits.push({ ...hit, file: file.name });
    }
    await breathe();
  }
  if (!kinds.size)
    return ["There are no settings files here that these rules know.", ...leftOut(seen)].join("\n");
  const what = [...kinds]
    .sort((a, b) => b[1] - a[1])
    .map(([kind, files]) => `${kind} ${files}`)
    .join(", ");
  const notes = [
    silenced && `${count(silenced, "place")} marked as reviewed left out.`,
    ...leftOut(seen),
  ].filter(Boolean);
  if (!hits.length)
    return [
      `Looked at settings files (${what}) with ${CONFIG_RULES.length} rules: nothing fits.`,
      ...notes,
    ].join("\n");
  return [
    `Looked at settings files (${what}) with ${CONFIG_RULES.length} rules: ${count(hits.length, "place")} fit${hits.length === 1 ? "s" : ""}. Check each against how it is really used.`,
    "",
    ...showHits(hits),
    "",
    ...notes,
  ]
    .join("\n")
    .trimEnd();
}

// ------------------------------------------------------------- secrets

const MARKS = [...new Set(SECRETS.flatMap(([, , marks]) => marks))].sort((a, b) => b.length - a.length);
const SECRET_MARKS = new RegExp(
  MARKS.map((mark) => mark.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&")).join("|"),
  "g",
);
const SECRET_NAMES =
  /passw|passphrase|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|encryption[_-]?key|signing[_-]?key|credential/i;
const IS_LOCK =
  /(?:^|\/)(?:[\w.-]{0,60}[.-]lock(?:\.\w{1,5})?|package-lock\.json|npm-shrinkwrap\.json|go\.sum|[\w.-]{0,60}\.sum)$/;
const SETTINGS = new Set(["ini", "yaml", "toml", "docker", "tf", "make", ""]);

/** Shannon entropy in bits per character: 0 for "aaaa", at most 4 for hex, 5 to 6 for random letters. */
function randomness(text) {
  const counts = new Map();
  for (const letter of text) counts.set(letter, (counts.get(letter) ?? 0) + 1);
  return -[...counts.values()].reduce((sum, n) => sum + (n / text.length) * Math.log2(n / text.length), 0);
}
const RISING = /0123456|1234567|abcdefg|bcdefgh|ABCDEFG|qwerty|(.)\1{5}|(..)\2{4}|(.{4})\3{2}/;
/** Whether a token with a known prefix was made up for documentation or a test. */
const isMadeUp = (given) => {
  const value = given.replace(/^A{20,}/, ""); // Twitter tokens start with many A's
  const body = value.replace(/^[A-Za-z-]{2,12}[_.-]/, "").slice(0, 300);
  return (
    /example|xxxx|your[_-]?|placeholder|\.{3}|\*{3}|fake|dummy|sample|changeme|redacted|notreal|not_real/i.test(
      value,
    ) ||
    RISING.test(value) ||
    randomness(body) < Math.min(3.1, Math.log2(body.length) * 0.72)
  );
};

const kindsIn = (value) => [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((kind) => kind.test(value)).length;
/** Whether a value is a placeholder. "MyPassword2024!" is a bad password, but still a real one. */
const isPlaceholder = (value) =>
  PLACEHOLDER.test(value) || (WEAK_WORD.test(value) && (kindsIn(value) < 3 || value.length > 40));

/** Whether the value of a name such as "password" is a real secret. */
function isRealValue(name, value) {
  if (
    NOT_SECRET_NAME.test(name) ||
    isPlaceholder(value) ||
    RISING.test(value) ||
    /hash|digest|checksum|etag|\bsha/i.test(name)
  )
    return false;
  if (
    /^(?:https?:|file:|data:|\/|\.{1,2}\/|~\/|\w:\\|@|#|--?[a-z])|\.(?:json|pem|key|txt|ya?ml|js|ts|py|env|html|png)$/i.test(
      value,
    )
  )
    return false;
  if (
    /^[a-z]{1,30}(?:[-_./: ][a-z]{1,30}){0,8}$/i.test(value) ||
    /^[a-z]{1,30}(?:[A-Z][a-z]{1,30}){0,6}$/.test(value) ||
    /^[\w$]{1,60}(?:\.[\w$]{1,60}){1,6}(?:\(.{0,100}\))?$/.test(value)
  )
    return false; // words, not a secret
  const kinds = kindsIn(value);
  if (/passw|pwd|passphrase/i.test(name)) return kinds >= 2 && randomness(value) > 2.5;
  return (
    value.length >= 12 && kinds >= 2 && /\d/.test(value) && randomness(value) > (value.length < 20 ? 3 : 3.4)
  );
}

/** Finds secrets in a text: [{ kind, severity, value, at, note }], and the positions of made-up ones. */
export function secretsIn(text, { language = "", name = "" } = {}) {
  const found = [];
  const madeUp = [];
  const judged = []; // [start, end] of ranges that a pattern already covered
  const isNew = (at, length) =>
    !judged.some(([start, end]) => at < end && start < at + length) && judged.push([at, at + length]);
  const present = [...new Set(text.match(SECRET_MARKS))];
  for (const [kind, severity, marks, shape] of SECRETS) {
    if (marks.length && !marks.some((mark) => present.some((one) => one.includes(mark)))) continue;
    for (const hit of text.matchAll(shape)) {
      const value = hit.slice(1).find((group) => group !== undefined);
      const at = hit.index + hit[0].lastIndexOf(value);
      if (!value || !isNew(at, value.length)) continue;
      const isKey = value.startsWith("-----BEGIN");
      const isLogin = /^(?:Login|Password|Netrc|Ansible|Package)/.test(kind);
      if (
        !isKey &&
        (isLogin
          ? isPlaceholder(value) ||
            /^(?:[a-z]{1,40}|[A-Z]{1,40}|[A-Z]?[a-z]{1,40}(?:[A-Z][a-z]{2,40}){0,6})$/.test(value) ||
            (/@(?:example|host|localhost|127\.)/.test(hit[0]) && value.length < 12)
          : isMadeUp(value))
      ) {
        madeUp.push(at);
        continue;
      }
      if (
        kind === "JSON Web Token" &&
        /John Doe|"sub":"1234567890"/.test(Buffer.from(value.split(".")[1], "base64url").toString("latin1"))
      ) {
        madeUp.push(at); // the example token used in tutorials
        continue;
      }
      if (
        kind === "AWS secret key" &&
        (/^[a-f0-9]{40}$/.test(value) || !/[A-Z]/.test(value) || !/\d/.test(value))
      )
        continue;
      found.push({ kind, severity, value, at, note: kind === "JSON Web Token" ? tokenNote(value) : "" });
      if (found.length > 500) return { found, madeUp };
    }
  }
  if (IS_LOCK.test(name) || !SECRET_NAMES.test(text)) return { found, madeUp };
  for (const { index, 0: whole, 1: quoted, 2: bare } of text.matchAll(NAMED)) {
    const value = quoted ?? bare;
    const at = index + whole.lastIndexOf(value);
    const [before] = text.slice(Math.max(0, index - 40), index).match(/[\w./-]{0,40}$/);
    const label = before + whole.match(/^[\w-]{1,40}/)[0];
    if (label.includes("/") || (bare !== undefined && !SETTINGS.has(language)) || !isNew(at, value.length))
      continue;
    if (!isRealValue(label, value)) {
      if (isPlaceholder(value)) madeUp.push(at);
      continue;
    }
    found.push({
      kind: `Value of ${oneLine(label, 40)}`,
      severity: /passw|pwd|secret|private/i.test(label) ? "high" : "medium",
      value,
      at,
      note: "",
    });
    if (found.length > 500) break;
  }
  return { found, madeUp };
}

/** Says until when a token is valid, which decides how urgent it is. */
function tokenNote(value) {
  try {
    const { exp, iss } = JSON.parse(Buffer.from(value.split(".")[1], "base64url").toString("utf8"));
    return [
      Number.isFinite(exp)
        ? exp * 1000 < Date.now()
          ? `expired ${new Date(exp * 1000).toISOString().slice(0, 10)}`
          : `valid until ${new Date(Math.min(exp * 1000, 8e15)).toISOString().slice(0, 10)}`
        : "never expires",
      iss && `from ${oneLine(String(iss), 40)}`,
    ]
      .filter(Boolean)
      .join(", ");
  } catch {
    return "";
  }
}

/** The git state of these files: name -> "in git", "ignored by git" or "not in git yet". */
async function gitStates(ctx, names) {
  const states = new Map();
  // Only names without special characters for the shell or git are put into the command.
  const plain = [...new Set(names)]
    .filter((name) => /^[\w.][\w./@+=-]{0,250}$/.test(name) && !name.includes(".."))
    .slice(0, 60);
  if (!plain.length) return states;
  const list = plain.map((name) => `'${name}'`).join(" ");
  const answer = await ctx
    .run(
      `git -c core.fsmonitor=false ls-files -- ${list} && echo :: && git -c core.fsmonitor=false check-ignore -- ${list}`,
      { timeoutMs: 20_000 },
    )
    .catch(() => undefined);
  const [tracked, ignored] = (answer?.stdout ?? "").split(/^::$/m).map((part) => new Set(part.split("\n")));
  if (!ignored) return states; // not a git repository, or git cannot be run
  for (const name of plain)
    states.set(name, tracked.has(name) ? "in git" : ignored.has(name) ? "ignored by git" : "not in git yet");
  return states;
}

const HISTORY = 400; // commits
/** Short prefixes match too much on their own, so the rest of a token has to follow. */
const token = (mark) => `${mark}[A-Za-z0-9_-]${"[A-Za-z0-9_.-]".repeat(11)}`;
const SHORT_MARKS = MARKS.filter(
  (mark) => mark.length <= 3 && /^[\w:.-]+$/.test(mark) && !["eyJ", "00D"].includes(mark),
).map((mark) => token(mark.replace(".", "[.]")));
const HISTORY_MARKS = MARKS.filter(
  (mark) => mark.length > 3 && !/["'\\]|^(?:Basic|Bearer|bearer|secret|Secret|SECRET)/.test(mark),
).map((mark) => mark.replace(/[.$*+?()[\]{}|]/g, "[$&]").replaceAll("/", "\\/"));
/**
 * The newest changes of all branches, reduced by awk to lines that may hold a
 * secret, because the engine returns at most a megabyte. The command is fixed.
 * With these options a repository cannot make git start other programs, and a
 * partial clone cannot make it download what is missing.
 */
const HISTORY_COMMAND = `env GIT_NO_LAZY_FETCH=1 GIT_ALLOW_PROTOCOL=none git --no-pager -c core.fsmonitor=false log -p --all --no-color --no-ext-diff --no-textconv --no-show-signature --diff-filter=AM --unified=0 -n ${HISTORY} --format='commit %h %as' | env LC_ALL=C awk '/^commit /{c=$2 " " $3;next} /^[+][+][+] /{f=substr($0,7);next} /^[+]/ && /${[...HISTORY_MARKS, ...SHORT_MARKS].join("|")}|:\\/\\/[^ ]*:[^ ]*@|([Pp]assw|PASSW|[Ss]ecret|SECRET|[Tt]oken|TOKEN|[Aa]pi_?[Kk]ey|API_?KEY)[A-Za-z_]*["]? *[:=] *["]?[^" ][^" ][^" ][^" ][^" ][^" ][^" ][^" ]/{print c "\t" f "\t" substr($0,2,700)}' | head -c 900000`;

async function historySecrets(ctx, current) {
  const { exitCode, stdout, stderr } = await ctx.run(HISTORY_COMMAND, { timeoutMs: 100_000 });
  if (!stdout && exitCode)
    throw new No(
      `The git history cannot be read here: ${oneLine(stderr || `git ended with ${exitCode}`, 200)}`,
    );
  const known = new Set(current.map(({ value }) => value));
  const found = new Map(); // value -> where it was first found, which is the newest commit
  const breathe = pauser(ctx.signal);
  let lines = 0;
  for (const row of stdout.split("\n")) {
    const [commit, name, text] = [
      row.slice(0, row.indexOf("\t")),
      ...row.slice(row.indexOf("\t") + 1).split("\t", 1),
      row.split("\t").slice(2).join("\t"),
    ];
    if (!text) continue;
    lines++;
    for (const secret of secretsIn(text, { language: languageOf(name) ?? "", name }).found)
      if (!known.has(secret.value) && !found.has(secret.value))
        found.set(secret.value, { ...secret, commit, file: name, place: placeOf(name) });
    await breathe();
  }
  return {
    found: [...found.values()],
    isCut: stdout.length >= 899_000 || /^fatal:/m.test(stderr ?? ""),
    lines,
  };
}

const secretRow = ({ kind, value, file, line, commit, note, state, place, also }) =>
  `  ${file}${line ? `:${line}` : ""}  ${kind}${value.startsWith("-----") ? "" : `, ${value.slice(0, 4)}… (${value.length} characters)`}${note ? `, ${note}` : ""}${commit ? `, commit ${commit}` : state ? `, ${state}` : ""}${place ? `  [${place}]` : ""}${also?.length ? `, also ${also.slice(0, 2).join(", ")}${also.length > 2 ? ` and ${also.length - 2} more places` : ""}` : ""}`;

/** Merges the places of a secret that occurs more than once. */
function onceEach(secrets) {
  const known = new Map();
  for (const secret of secrets) {
    const key = secret.value.startsWith("-----") ? `${secret.file}:${secret.line}` : secret.value;
    const first = known.get(key);
    if (!first) known.set(key, { ...secret, also: [] });
    else if (first.file !== secret.file || first.line !== secret.line)
      first.also.push(`${secret.file}:${secret.line}`);
  }
  return [...known.values()];
}

async function scanSecrets(ctx, { path = ".", history = false }) {
  const breathe = pauser(ctx.signal);
  const seen = {};
  const secrets = [];
  const madeUp = []; // "file:line"
  for await (const source of sourcesIn(ctx, path, { seen, wants: () => true, max: 8_000_000, cut: false })) {
    for (const [from, to, piece] of piecesOf(source.text)) {
      const { found, madeUp: more } = secretsIn(piece, source);
      for (const at of more) if (from + at < to) madeUp.push(`${source.name}:${source.lineAt(from + at)}`);
      for (const secret of found)
        if (from + secret.at < to)
          secrets.push({
            ...secret,
            file: source.name,
            line: source.lineAt(from + secret.at),
            place: source.placeAt(from + secret.at),
          });
      await breathe();
    }
    if (secrets.length > 5000) break;
  }
  const states = await gitStates(
    ctx,
    secrets.map(({ file }) => file),
  );
  const all = onceEach(secrets.sort((a, b) => Boolean(a.place) - Boolean(b.place))).map((secret) => ({
    ...secret,
    state: states.get(secret.file),
    level: LEVELS.indexOf(secret.severity) - (secret.place && secret.place !== "generated" ? 2 : 0),
  }));
  const rows = [];
  const show = (list, most) => {
    const sorted = list.sort(
      (a, b) =>
        b.level - a.level ||
        (a.state === "in git" ? 0 : 1) - (b.state === "in git" ? 0 : 1) ||
        (a.file < b.file ? -1 : 1),
    );
    const minor = sorted.filter((secret) => secret.place && secret.level < 2); // mostly made for tests
    const shown = sorted
      .filter((secret) => !minor.includes(secret) || minor.indexOf(secret) < 10)
      .slice(0, most);
    for (const level of [4, 3, 2, 1, 0]) {
      const part = shown.filter((secret) => Math.max(0, secret.level) === level);
      if (part.length) rows.push(`[${LEVELS[level]}]`, ...part.map(secretRow));
    }
    if (sorted.length > shown.length)
      rows.push(`… and ${sorted.length - shown.length} more of lower rank. Ask for a subfolder to see them.`);
  };
  if (all.length) {
    rows.push(
      `${count(all.length, "possible secret")} in ${count(new Set(all.map(({ file }) => file)).size, "file")} of ${seen.read}. Only the beginning is shown.`,
      "",
    );
    show(all, 40);
  } else rows.push(`No secret found in ${count(seen.read ?? 0, "file")}.`);
  if (history) {
    const { found, isCut, lines } = await historySecrets(ctx, secrets);
    rows.push(
      "",
      found.length
        ? `${count(found.length, "more secret")} only in the git history (newest ${HISTORY} commits of all branches). Who can clone it can read them:`
        : `Nothing more in the newest ${HISTORY} commits of the git history (${lines} suspicious lines).`,
    );
    show(
      found.map((secret) => ({ ...secret, level: LEVELS.indexOf(secret.severity) - (secret.place ? 2 : 0) })),
      25,
    );
    if (isCut)
      rows.push(
        "Not all of it could be read: it is very large, or this is a partial clone without its older files. Older commits may hold more.",
      );
  }
  // Show where they are, because the guess can be wrong.
  const places = [...new Set(madeUp)];
  if (places.length)
    rows.push(
      "",
      `${count(places.length, "value")} left out that look${places.length === 1 ? "s" : ""} like a placeholder or test value: ${places.slice(0, 12).join(", ")}${places.length > 12 ? ` and ${places.length - 12} more` : ""}.`,
    );
  if (all.some(({ state }) => state === "in git") || history)
    rows.push("What was committed stays in the history: revoke the key first, then remove it.");
  return [...rows, ...leftOut(seen)].join("\n");
}

// ------------------------------------------------------------ packages

const OSV = "https://api.osv.dev/v1";
const AT_ONCE = 8;
const MOST_DETAILS = 600;
const CACHE = "cache/osv.json"; // cached details of single vulnerabilities, which rarely change
const CACHED = 4000;

/** The base score of a CVSS 3 vector, calculated as in the specification. */
function scoreOld(vector) {
  const has = Object.fromEntries(
    vector
      .split("/")
      .slice(1)
      .map((part) => part.split(":")),
  );
  const value = (metric, values) => values[has[metric]];
  const isWide = has.S === "C";
  const impacts = ["C", "I", "A"].map((metric) => value(metric, { H: 0.56, L: 0.22, N: 0 }));
  const base = 1 - impacts.reduce((left, impact) => left * (1 - impact), 1);
  const impact = isWide ? 7.52 * (base - 0.029) - 3.25 * (base - 0.02) ** 15 : 6.42 * base;
  const ease =
    8.22 *
    value("AV", { N: 0.85, A: 0.62, L: 0.55, P: 0.2 }) *
    value("AC", { L: 0.77, H: 0.44 }) *
    value("PR", isWide ? { N: 0.85, L: 0.68, H: 0.5 } : { N: 0.85, L: 0.62, H: 0.27 }) *
    value("UI", { N: 0.85, R: 0.62 });
  const sum = impact <= 0 ? 0 : Math.min(10, isWide ? 1.08 * (impact + ease) : impact + ease);
  return Math.ceil(Math.round(sum * 100_000) / 10_000) / 10;
}

function severityIn({ database_specific: own, severity = [] }) {
  const given = String(own?.severity ?? "")
    .toLowerCase()
    .replace("moderate", "medium");
  if (LEVELS.includes(given)) return given;
  for (const { type, score } of severity) {
    try {
      if (type === "CVSS_V4") return scoreVector(score).severity;
      if (type === "CVSS_V3") return severityOf(scoreOld(score));
    } catch {
      // Not a valid vector.
    }
  }
  return undefined;
}

/** The fields of a database entry that are kept. */
const shortEntry = (entry) => ({
  id: entry.id,
  names: [entry.id, ...(entry.aliases ?? [])],
  gone: Boolean(entry.withdrawn),
  summary: oneLine(String(entry.summary ?? entry.details ?? ""), 140),
  severity: severityIn(entry),
  affected: (entry.affected ?? [])
    .slice(0, 60)
    .map(({ package: own, ranges, database_specific: more }) => ({
      name: own?.name,
      ecosystem: own?.ecosystem,
      note: more?.informational,
      ranges: (ranges ?? [])
        .filter(({ type }) => type !== "GIT")
        .flatMap(({ events = [] }) =>
          events.map((event) => [event.introduced ?? "", event.fixed ?? "", event.last_affected ?? ""]),
        ),
    })),
});

/** Asks which known vulnerabilities each package has. -> key -> [id], and id -> when it was last changed */
async function askForPackages(ctx, packages) {
  const found = new Map();
  const changed = new Map();
  for (let i = 0; i < packages.length; i += 1000) {
    let open = packages.slice(i, i + 1000).map((entry) => ({ entry }));
    for (let round = 0; open.length && round < 5; round++) {
      const { results = [] } =
        (await ctx.lookUp(`${OSV}/querybatch`, {
          json: {
            queries: open.map(({ entry, page }) => ({
              package: { ecosystem: entry.ecosystem, name: entry.name },
              version: entry.version,
              ...(page && { page_token: page }),
            })),
          },
        })) ?? {};
      const next = [];
      for (const [n, { entry }] of open.entries()) {
        for (const { id, modified } of results[n]?.vulns ?? []) {
          found.set(entry, [...(found.get(entry) ?? []), id]);
          changed.set(id, modified);
        }
        if (results[n]?.next_page_token) next.push({ entry, page: results[n].next_page_token });
      }
      open = next;
    }
  }
  return { found, changed };
}

/** The details of each vulnerability, from the cache or from the database. */
async function entriesOf(ctx, changed) {
  const { store } = ctx.app;
  let kept = {};
  try {
    kept = store.read(CACHE, {});
  } catch {
    // A damaged cache only means more requests.
  }
  const entries = new Map();
  const missing = [];
  for (const [id, modified] of changed)
    kept[id]?.modified === modified ? entries.set(id, kept[id]) : missing.push(id);
  const asked = missing.slice(0, MOST_DETAILS);
  for (let i = 0; i < asked.length; i += AT_ONCE) {
    const answers = await Promise.all(
      asked.slice(i, i + AT_ONCE).map((id) => ctx.lookUp(`${OSV}/vulns/${encodeURIComponent(id)}`)),
    );
    // The date in the list and in the entry can differ. Keep the one from the list, because it
    // is compared next time.
    for (const answer of answers)
      if (answer?.id) entries.set(answer.id, { ...shortEntry(answer), modified: changed.get(answer.id) });
  }
  if (asked.length)
    store.write(
      CACHE,
      Object.fromEntries(
        [...Object.entries(kept).filter(([id]) => !entries.has(id)), ...entries].slice(-CACHED),
      ),
    );
  return { entries, skipped: missing.length - asked.length };
}

/** The first version after the installed one that fixes this vulnerability. */
function fixFor(entry, { name, ecosystem, version }) {
  const same = (other) =>
    other?.toLowerCase().replace(/[-_.]{1,9}/g, "-") === name.toLowerCase().replace(/[-_.]{1,9}/g, "-");
  const fixes = entry.affected
    .filter((one) => one.ecosystem?.startsWith(ecosystem) && same(one.name))
    .flatMap(({ ranges }) => ranges.map(([, fixed]) => fixed))
    .filter((fixed) => fixed && compareVersions(fixed, version) > 0);
  return fixes.sort(compareVersions)[0];
}

/** Several databases describe the same vulnerability. Entries that share an id are merged. */
function joinSame(entries) {
  const groups = [];
  for (const entry of entries) {
    const same = groups.filter((group) => entry.names.some((name) => group.names.has(name)));
    const joined = {
      entries: [entry, ...same.flatMap((group) => group.entries)],
      names: new Set([...entry.names, ...same.flatMap((group) => [...group.names])]),
    };
    groups.splice(0, groups.length, ...groups.filter((group) => !same.includes(group)), joined);
  }
  return groups.map(({ entries: all, names }) => {
    const best = all.toSorted(
      (a, b) =>
        LEVELS.indexOf(b.severity) - LEVELS.indexOf(a.severity) || b.summary.length - a.summary.length,
    )[0];
    const isMalware = [...names].some((name) => name.startsWith("MAL-"));
    return {
      ...best,
      severity: isMalware ? "critical" : best.severity,
      title: isMalware ? `This version is malware. ${best.summary}` : best.summary,
      label: [...names].find((name) => name.startsWith("CVE-")) ?? best.id,
      all,
      note: all.flatMap(({ affected }) => affected.map(({ note }) => note)).find(Boolean),
    };
  });
}

const pathOf = ({ direct, via }) =>
  direct
    ? "direct"
    : via.length
      ? `through ${via.slice(-3).join(" > ")}`
      : direct === false
        ? "indirect"
        : "";

/** What the lockfiles did not tell, for the end of an answer. */
const gapsOf = ({ loose, failed, without, inTests }) =>
  [
    failed.length && `Could not read: ${failed.slice(0, 8).join("; ")}.`,
    without.length &&
      `No lockfile for ${without.slice(0, 8).join(", ")}${without.length > 8 ? ` and ${without.length - 8} more` : ""}, so its versions are unknown.`,
    loose.length &&
      `Without an exact version, so not covered: ${loose.slice(0, 10).join(", ")}${loose.length > 10 ? ` and ${loose.length - 10} more` : ""}.`,
    inTests.length &&
      `Left out in test and example folders: ${inTests.slice(0, 3).join(", ")}${inTests.length > 3 ? ` and ${inTests.length - 3} more` : ""}. Name one as path to include it.`,
  ].filter(Boolean);

const readLocks = (ctx, path) =>
  readPackages(ctx.folder, {
    place: String(path || "."),
    breathe: pauser(ctx.signal),
    signal: ctx.signal,
    isTest: (name) => ["test", "example", "vendored"].includes(placeOf(name)),
  });

async function checkDependencies(ctx, { path = ".", include_dev: withDev = false }) {
  const read = await readLocks(ctx, path);
  const wanted = read.packages.filter((entry) => withDev || !entry.dev);
  const unique = new Map(); // the same version in several files is only requested once
  for (const entry of wanted) {
    if (entry.foreign) continue;
    const key = `${entry.ecosystem} ${entry.name} ${entry.version}`;
    const first = unique.get(key);
    if (!first) unique.set(key, { ...entry, files: [entry.file] });
    else {
      if (!first.files.includes(entry.file)) first.files.push(entry.file);
      if (entry.direct && !first.direct) Object.assign(first, { direct: true, via: [] });
      first.dev &&= entry.dev;
    }
  }
  const files = `${count(read.files.length, "file")} (${[...new Set(read.files.map(({ name }) => name))].slice(0, 6).join(", ")}${read.files.length > 6 ? ", …" : ""})`;
  const foreign = wanted.filter((entry) => entry.foreign).length;
  const dev = read.packages.length - wanted.length;
  const notes = [
    dev &&
      `${count(dev, "package")} that only development needs ${dev === 1 ? "was" : "were"} left out. include_dev checks them too.`,
    foreign && `${count(foreign, "package")} from git, a folder or an address cannot be looked up.`,
    ...gapsOf(read),
  ].filter(Boolean);
  if (!unique.size)
    return [
      read.files.length
        ? `${files} name no published packages to check.`
        : "There are no lockfiles or package lists here.",
      ...notes,
    ].join("\n");

  const { found, changed } = await askForPackages(ctx, [...unique.values()]);
  const { entries, skipped } = await entriesOf(ctx, changed);
  const [bad, notices] = [[], []];
  for (const [entry, ids] of found) {
    const issues = joinSame(ids.map((id) => entries.get(id)).filter((one) => one && !one.gone));
    const real = issues
      .filter(({ note, severity }) => !note || severity)
      .map((issue) => ({
        ...issue,
        fix: issue.all
          .map((one) => fixFor(one, entry))
          .filter(Boolean)
          .sort(compareVersions)[0],
      }));
    if (real.length)
      bad.push({
        ...entry,
        issues: real.sort((a, b) => LEVELS.indexOf(b.severity) - LEVELS.indexOf(a.severity)),
      });
    for (const { note, label } of issues.filter((issue) => issue.note && !issue.severity))
      notices.push(`${entry.name} ${entry.version} is ${note} (${label})`);
  }
  const worst = ({ issues }) => LEVELS.indexOf(issues[0].severity);
  bad.sort(
    (a, b) =>
      worst(b) - worst(a) ||
      Number(b.direct ?? 0) - Number(a.direct ?? 0) ||
      b.issues.length - a.issues.length,
  );
  const head = `Checked ${count(unique.size, "package")} from ${files} with OSV.`;
  if (!bad.length) return [`${head} No known weaknesses.`, ...notices.slice(0, 15), ...notes].join("\n");
  const sums = LEVELS.toReversed()
    .map((level) => [level, bad.filter((entry) => LEVELS[worst(entry)] === level).length])
    .filter(([, n]) => n)
    .map(([level, n]) => `${n} ${level}`)
    .join(", ");
  const rows = bad
    .slice(0, 40)
    .flatMap(({ name, version, ecosystem, issues, files: where, dev: isDev, ...entry }, n) => {
      const fixes = issues.map(({ fix }) => fix);
      const fix = fixes.every(Boolean)
        ? `${fixes.toSorted(compareVersions).at(-1)} repairs ${issues.length === 1 ? "it" : "all"}`
        : fixes.some(Boolean)
          ? "not all are repaired yet"
          : "no repaired version yet";
      const head = `[${issues[0].severity ?? "unknown"}] ${name} ${version} (${[ecosystem, pathOf(entry), isDev && "only for development"].filter(Boolean).join(", ")}): ${fix}. ${where[0]}${where.length > 1 ? ` and ${where.length - 1} more` : ""}`;
      if (n >= 12)
        return [
          `${head}. ${issues
            .slice(0, 3)
            .map(({ label }) => label)
            .join(", ")}${issues.length > 3 ? ` and ${issues.length - 3} more` : ""}`,
        ]; // details for the most severe ones, one line for the rest
      return [
        head,
        ...issues
          .slice(0, 3)
          .map(
            ({ severity, label, title, fix: own }) =>
              `  ${severity ?? "unknown"} ${label}: ${title}${own && fixes.length > 1 ? ` (repaired in ${own})` : ""}`,
          ),
        ...(issues.length > 3
          ? [
              `  and ${issues.length - 3} more: ${issues
                .slice(3, 9)
                .map(({ label }) => label)
                .join(", ")}${issues.length > 9 ? ", …" : ""}`,
            ]
          : []),
      ];
    });
  return [
    `${head} ${count(bad.length, "package has", "packages have")} known weaknesses${sums ? ` (worst of each: ${sums})` : ""}. Whether your code uses the weak part is not checked.`,
    "",
    cutRows(rows, 11_000),
    ...(bad.length > 40
      ? [
          `… and ${bad.length - 40} more packages: ${bad
            .slice(40, 70)
            .map(({ name, version }) => `${name} ${version}`)
            .join(", ")}`,
        ]
      : []),
    ...(notices.length ? ["", `Also: ${notices.slice(0, 15).join("; ")}.`] : []),
    "",
    ...(skipped > 0
      ? [`${count(skipped, "entry", "entries")} could not be asked for in one go. Run it again to see them.`]
      : []),
    ...notes,
  ]
    .join("\n")
    .trimEnd();
}

const LARGEST_SBOM = 26_000; // max. characters that fit into one answer
const GENERATORS = {
  npm: "npm sbom --sbom-format cyclonedx",
  "crates.io": "cargo cyclonedx",
  PyPI: "cyclonedx-py environment",
  Go: "cyclonedx-gomod mod",
  Maven: "mvn org.cyclonedx:cyclonedx-maven-plugin:makeBom",
  NuGet: "dotnet CycloneDX",
  Packagist: "composer CycloneDX:make-sbom",
  RubyGems: "cyclonedx-ruby",
};

async function makeSbom(ctx, { path = ".", format = "cyclonedx" }) {
  if (!["cyclonedx", "list"].includes(format)) throw new No('The format is "cyclonedx" or "list".');
  const read = await readLocks(ctx, path);
  const parts = new Map();
  for (const entry of read.packages) {
    const purl = purlOf(entry);
    const first = parts.get(purl) ?? parts.set(purl, { ...entry, purl, needs: new Set() }).get(purl);
    first.dev &&= entry.dev;
    first.direct ||= entry.direct;
    for (const need of entry.needs)
      first.needs.add(
        purlOf({
          ecosystem: entry.ecosystem,
          name: need.slice(0, need.lastIndexOf("@")),
          version: need.slice(need.lastIndexOf("@") + 1),
        }),
      );
  }
  const gaps = gapsOf(read);
  if (!parts.size) return ["There are no lockfiles or package lists here.", ...gaps].join("\n");
  const all = [...parts.values()].sort((a, b) => (a.purl < b.purl ? -1 : 1));
  const sums = Object.entries(Object.groupBy(all, ({ ecosystem }) => ecosystem))
    .map(([ecosystem, list]) => `${ecosystem} ${list.length}`)
    .join(", ");
  if (format === "list")
    return [
      `${count(all.length, "package")} (${sums}) from ${read.files.map(({ name }) => name).join(", ")}`,
      cutRows(
        all.map(
          ({ ecosystem, name, version, direct, dev }) =>
            `${ecosystem} ${name} ${version}${direct ? " direct" : ""}${dev ? " dev" : ""}`,
        ),
        24_000,
      ),
      ...gaps,
    ].join("\n");
  const bom = {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    serialNumber: `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      tools: { components: [{ type: "application", name: "Manyrein" }] },
      component: { type: "application", name: basename(ctx.folder.root), "bom-ref": "root" },
    },
    components: all.map(({ name, version, purl, dev }) => ({
      type: "library",
      "bom-ref": purl,
      name,
      version,
      purl,
      ...(dev && { scope: "excluded" }),
    })), // "excluded" is the CycloneDX scope for development dependencies
    dependencies: [
      { ref: "root", dependsOn: all.filter(({ direct }) => direct).map(({ purl }) => purl) },
      ...all
        .filter(({ needs }) => needs.size)
        .map(({ purl, needs }) => ({ ref: purl, dependsOn: [...needs].filter((need) => parts.has(need)) })),
    ],
  };
  const text = JSON.stringify(bom);
  if (text.length <= LARGEST_SBOM) return text;
  const commands = [...new Set(all.map(({ ecosystem }) => GENERATORS[ecosystem]).filter(Boolean))];
  return [
    `${count(all.length, "package")} (${sums}). As CycloneDX that is ${Math.round(text.length / 1000)} kB, too much for one answer.`,
    `By file: ${read.files.map(({ name, count: own }) => `${name} ${own}`).join(", ")}.`,
    'Ask for one small lockfile as path and save the answer as sbom.json, or use format "list" for names and versions.',
    `For the whole project a generator writes the file itself: ${commands.slice(0, 3).join("; ")}; or syft dir:. -o cyclonedx-json.`,
    ...gaps,
  ].join("\n");
}

// --------------------------------------------------------------- tools

const PLACE = { type: "string", description: "A file or folder of the project; all of it by default" };

export default {
  id: "codesec",
  name: "Check code for weaknesses",
  icon: "shield",
  about:
    "Reads code, settings and package lists and points at places that look dangerous. Everything stays on this computer, except names and versions of packages when they are looked up.",
  when: () => "needed",
  tools: [
    {
      id: "scan_code",
      name: "Scan code",
      about:
        "Looks through the source code for dangerous patterns: commands and database queries built from text, weak encryption, switched-off checks and more.",
      description: `Fast static scan with ${RULES.length} own rules for over 20 languages: injection, XSS, path traversal, SSRF, deserialization, crypto, TLS, sessions, C memory, Electron, mobile, smart contracts, LLM apps. Follows user input inside a file and ranks those places higher. Returns up to 40 places with file:line. They are leads to verify, not findings.`,
      input: {
        path: PLACE,
        only: {
          type: "array",
          items: { type: "string" },
          description:
            "Languages (python, ts), rule groups (injection, xss, path, ssrf, crypto, auth, llm, …) or rule ids",
        },
        severity: {
          type: "string",
          enum: ["low", "medium", "high", "critical"],
          description: "Only this and above",
        },
      },
      reach: "folder",
      sample: {},
      expect: /\[critical\] sql-built[^]*shop\.js:8/,
      run: (args, ctx) => scanCode(ctx, args),
    },
    {
      id: "scan_secrets",
      name: "Look for secrets",
      about:
        "Finds keys, tokens and passwords that were left in files, and if you ask in older versions too. It shows only their first letters.",
      description: `Find keys, tokens, passwords and private keys in files: ${SECRETS.length} known formats plus named values that look random. Shows file:line, kind, the first 4 characters and whether git has the file. With history it also looks through the newest ${HISTORY} commits. Placeholders and test values are left out.`,
      input: {
        path: PLACE,
        history: { type: "boolean", description: "Also look through the git history. Slower" },
      },
      reach: "folder",
      sample: {},
      expect: /1 possible secret[^]*db\.js:4/,
      run: (args, ctx) => scanSecrets(ctx, args),
    },
    {
      id: "check_dependencies",
      name: "Check packages for known holes",
      about:
        "Reads which packages a project uses and asks the public OSV database which of these versions have known weaknesses.",
      description:
        "Look up known vulnerabilities of the installed package versions in OSV. Reads npm, yarn, pnpm, bun, pip, Pipenv, Poetry, uv, PDM, Cargo, Go, Bundler, Composer, Maven, Gradle, NuGet, Mix, Pub and SwiftPM files. Per package: version, repaired version, severity, CVE, and whether it is direct or came in through another. Names files it could not read.",
      input: {
        path: PLACE,
        include_dev: { type: "boolean", description: "Also packages that only development needs" },
      },
      reach: "lookup",
      asks: ["api.osv.dev"],
      sends: "Names and versions of your packages",
      sample: {},
      expect: /lodash 4\.17\.15[^]*CVE-2021-23337/,
      run: (args, ctx) => checkDependencies(ctx, args),
    },
    {
      id: "make_sbom",
      name: "List all packages",
      about:
        "Writes the bill of materials of a project: every package with its version, in the common CycloneDX form or as a plain list.",
      description:
        "Bill of materials from the lockfiles, as CycloneDX 1.6 JSON or as a list. A small one comes back as text that you can save as sbom.json; for a large one it gives the numbers and says how to get the file. Works offline.",
      input: {
        path: PLACE,
        format: { type: "string", enum: ["cyclonedx", "list"], description: "cyclonedx by default" },
      },
      reach: "folder",
      rare: true,
      sample: { format: "list" },
      expect: /npm lodash 4\.17\.15/,
      run: (args, ctx) => makeSbom(ctx, args),
    },
    {
      id: "check_config",
      name: "Check settings files",
      about:
        "Checks the settings of containers, clouds, build pipelines and web servers for holes: open doors, passwords, missing limits.",
      description: `Check settings files with ${CONFIG_RULES.length} rules: Dockerfile, Compose, Kubernetes, Helm, Terraform, CloudFormation, GitHub Actions and GitLab CI (script injection, untrusted checkout, unpinned actions), nginx, Apache, Caddy, Firebase and Supabase rules, serverless, Spring, .npmrc, Electron builder. Returns file:line, reason, fix and severity.`,
      input: { path: PLACE },
      reach: "folder",
      sample: {},
      expect: /docker-root[^]*Dockerfile/,
      run: (args, ctx) => checkConfig(ctx, args),
    },
    {
      id: "find_risky_flows",
      name: "Follow user input",
      about:
        "Follows what a visitor sends through the code and shows where it reaches something dangerous, step by step.",
      description:
        "Pairs user input (request fields, form data, headers, message events) with dangerous calls it reaches in the same file: SQL, commands, files, redirects, HTML, templates. Shows input line, steps and the dangerous line. For JS/TS, Python, PHP, Java, Kotlin, Go, Ruby, C#. The best leads to read first in a review. Misses paths through other functions and files.",
      input: { path: PLACE },
      reach: "folder",
      sample: {},
      expect: /1 path from user input[^]*shop\.js:8/,
      run: (args, ctx) => findFlows(ctx, args),
    },
  ],
};
