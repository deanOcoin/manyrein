// Harmless probes of a single input. A lead requires something in a response that is only
// there because of the probe, so each response is compared with the one to an ordinary
// value. No probe widens a query, writes data or causes long delays.
import { randomBytes, randomInt } from "node:crypto";
import { No } from "../reach.mjs";
import { placeOf, without } from "./webapp-page.mjs";
import { LONGEST_RUN, count, numbers, oneLine, send, trySend } from "./webapp-traffic.mjs";

const MOST = 1_000_000; // max. bytes read of one response
const RANK = ["high", "medium"];

const lead = (how, what, seen, confirm) => ({ how, what, seen, confirm });
const mark = (start = "mr") => start + randomBytes(4).toString("hex");
const quoted = (value) => JSON.stringify(value);
const around = (text, at, length) => oneLine(text.slice(Math.max(0, at - 30), at + length + 30), 200);

// --------------------------------------------------------------- input

const decode = (text) => {
  try {
    return decodeURIComponent(text.replaceAll("+", " "));
  } catch {
    return text;
  }
};

/** Replaces one value in "a=1&b=2" and leaves the rest exactly as it was written. */
function swapPair(text, name, value) {
  const pair = (key) => `${key}=${encodeURIComponent(String(value).toWellFormed())}`;
  const pairs = text.split("&").filter(Boolean);
  const at = pairs.findIndex((one) => decode(one.split("=")[0]) === name);
  return (
    at < 0
      ? [...pairs, pair(encodeURIComponent(name.toWellFormed()))]
      : pairs.with(at, pair(pairs[at].split("=")[0]))
  ).join("&");
}

/** Finds the path to a field of a JSON body: "user.name", or the first field with that name. */
function findField(data, name) {
  const open = [[[], data]];
  let first;
  for (let looked = 0; open.length && looked < 5000; looked++) {
    const [way, value] = open.shift();
    if (!value || typeof value !== "object") continue;
    for (const [key, inner] of Object.entries(value)) {
      const next = [...way, key];
      if (next.join(".") === name) return next;
      if (key === name) first ??= next;
      open.push([next, inner]);
    }
  }
  return first;
}

function parse(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}

function inQuery(request, name) {
  const url = new URL(request.url);
  const put = (value) => {
    const next = new URL(url);
    next.search = swapPair(url.search.slice(1), name, value);
    return { ...request, url: next.href };
  };
  return { place: "query", isNew: !url.searchParams.has(name), value: url.searchParams.get(name) ?? "", put };
}

function inJson(request, name, data) {
  const field = findField(data, name);
  const way = field ?? [name];
  const put = (value) => {
    const copy = structuredClone(data);
    way.slice(0, -1).reduce((part, key) => part[key], copy)[way.at(-1)] = value;
    return { ...request, body: JSON.stringify(copy) };
  };
  const value = way.reduce((part, key) => part?.[key], data);
  return {
    place: "JSON",
    isNew: !field,
    value: value == null || typeof value === "object" ? "" : String(value),
    put,
  };
}

function inForm(request, name) {
  const body = request.body ?? "";
  if (/^\s*<|name="/.test(body))
    throw new No(
      "This tool reads values in the address, in form fields and in JSON. For XML or uploads use fuzz_request with FUZZ in the body.",
    );
  const form = new URLSearchParams(body);
  const headers = { ...request.headers, "content-type": "application/x-www-form-urlencoded" };
  return {
    place: "form",
    isNew: !form.has(name),
    value: form.get(name) ?? "",
    put: (value) => ({ ...request, headers, body: swapPair(body, name, value) }),
  };
}

/** Finds one input of a request: { place, value, isNew, put(value) -> the request with that value }. */
function inputOf(request, name) {
  const isRead = ["GET", "HEAD"].includes(request.method) && !request.body;
  if (isRead || new URL(request.url).searchParams.has(name)) return inQuery(request, name);
  const data = parse(request.body ?? "");
  return data ? inJson(request, name, data) : inForm(request, name);
}

// --------------------------------------------------- comparing answers

/** Counts how often each word occurs, leaving out the text of the probe, because a page may repeat it. */
function wordsOf({ text, headers }, added) {
  const counts = new Map();
  for (const [word] of without(`${text}\n${headers.location ?? ""}`, added).matchAll(/[\p{L}\p{N}_]{1,60}/gu))
    counts.set(word, (counts.get(word) ?? 0) + 1);
  return counts;
}

/**
 * Compares two ordinary responses to learn what changes by itself. -> a function that tells
 * whether two responses differ by more than that. Each is passed with the text that its
 * probe added.
 */
function comparer(first, again) {
  const changed = (a, b) =>
    [...new Set([...a.keys(), ...b.keys()])].filter((word) => a.get(word) !== b.get(word));
  const restless = new Set(changed(wordsOf(first, ""), wordsOf(again, "")));
  const counts = (word) => !restless.size || !(restless.has(word) || /\d/.test(word) || word.length > 20); // timestamps and tokens change on their own
  return ([a, addedA], [b, addedB]) =>
    Boolean(a.error) !== Boolean(b.error) ||
    a.status !== b.status ||
    changed(wordsOf(a, addedA), wordsOf(b, addedB)).some(counts);
}

// ---------------------------------------------------------- reflection

const RUNS = /html|xml|^$/i; // content types that a browser renders as a page

function describePlace({ where, tag, attribute, quote }) {
  if (where === "attribute") return `in the attribute ${attribute} of <${tag}>`;
  if (where === "script")
    return `inside a script, ${quote === "comment" ? "in a comment" : quote ? `between ${quote} quotes` : "outside of any quotes"}`;
  return (
    { text: "in the text of the page", comment: "inside a comment", tag: "inside a tag" }[where] ??
    `inside <${where}>`
  );
}

/** Whether a quote comes back without a backslash that escapes it. */
const isBare = (got, quote) =>
  [...got.matchAll(/(\\*)(["'`])/g)].some(
    ([, slashes, found]) => found === quote && slashes.length % 2 === 0,
  );
const unchanged = (got, { where }) =>
  [...`<>"'\``].filter((c) => (where === "script" && !"<>".includes(c) ? isBare(got, c) : got.includes(c)));
const AS_ENTITY = {
  "'": /'|&(?:#39|#x27|#039|apos);/i,
  '"': /"|&(?:#34|#x22|quot);/i,
  "`": /`|&#(?:96|x60);/i,
};
const IMAGE = "<img src=x onerror=alert(1)>";

/**
 * Decides whether a value could break out of the place where it ended up, based on the
 * characters that came back unchanged. -> a value to confirm it with
 */
function wayOut({ where, quote, inner }, got) {
  if (where === "script") {
    if (got.includes("<") && got.includes(">")) return `</script>${IMAGE}`;
    if (quote === "comment") return undefined;
    return !quote ? "alert(1)" : isBare(got, quote) ? `${quote};alert(1)//` : undefined;
  }
  if (where === "attribute") {
    const isCode = inner !== undefined && inner !== "comment";
    if (isCode && (!inner || AS_ENTITY[inner].test(got))) return `${inner};alert(1)//`; // the browser decodes the entity before the script runs
    if (!quote) return got.includes(">") ? `x>${IMAGE}` : undefined;
    return got.includes(quote) ? `${quote} autofocus onfocus=alert(1) x=${quote}` : undefined;
  }
  if (where === "comment") return got.includes(">") ? `-->${IMAGE}` : undefined;
  if (where === "tag") return got.includes(">") ? `>${IMAGE}` : undefined;
  return got.includes("<") ? `${where === "text" ? "" : `</${where}>`}${IMAGE}` : undefined;
}

async function reflection({ ask, seen, state }) {
  const [start, end] = [mark("mr"), mark("rm")];
  const between = new RegExp(`${start}([^]{0,300}?)${end}`, "gi"); // case-insensitive, because some pages convert text to upper case
  const plain = (state.marked = await ask(start + end));
  state.inHeader = Object.entries(plain.headers).find(([, value]) => String(value).includes(start))?.[0];
  if (plain.text.search(between) < 0) return seen.push("the value does not come back in the page");
  if (!RUNS.test(plain.type))
    return seen.push(
      `the value comes back in ${plain.type.split(";")[0]}, which a browser does not run as a page`,
    );
  if (plain.headers.location || /^\s*attachment/i.test(plain.headers["content-disposition"]))
    return seen.push(
      "the value comes back in the text of a redirect or a download, which no browser shows as a page",
    );

  /**
   * Finds every place where the value came back, and what was left of the characters between
   * its two markers.
   */
  const back = (answer) => {
    const list = [];
    for (const { 0: whole, 1: got, index } of answer.text.matchAll(between)) {
      if (
        list.push({
          answer,
          got,
          place: placeOf(answer.text, index),
          quote: around(answer.text, index, whole.length),
        }) >= 10
      )
        break;
    }
    return list;
  };
  const list = back(await ask(`${start}<>"'\`${end}`));
  // All characters together can break a query behind the page, and then the value does not
  // come back. So try them separately.
  if (!list.length)
    for (const chars of ["<>", '"', "'", "`"]) list.push(...back(await ask(start + chars + end)));

  const leads = new Map(); // one per kind of place
  const add = ({ answer, place, quote }, value, why) => {
    const where = describePlace(place);
    const policy = /script-src|default-src/.test(answer.headers["content-security-policy"] ?? "")
      ? " A Content-Security-Policy may stop it; see check_headers."
      : "";
    const confirm = `Send ${quoted(value)} and open the answer in a browser: a small window with "1" shows that it runs.${policy}`;
    if (!leads.has(where))
      leads.set(
        where,
        lead(
          "medium",
          `Reflected XSS: the value comes back ${where}, ${why}`,
          `#${answer.n} says "${quote}"`,
          confirm,
        ),
      );
  };
  for (const one of list) {
    const value = wayOut(one.place, one.got);
    const same = unchanged(one.got, one.place);
    if (value)
      add(
        one,
        value,
        same.length
          ? `with ${same.join(" ")} unchanged`
          : "where the browser turns entities back into quotes before the script runs",
      );
  }

  // Some places depend on characters other than these five and need a request of their own.
  const isLeft = (fits) => list.some(({ place }) => fits(place) && !leads.has(describePlace(place)));
  if (isLeft(({ where, quote }) => where === "attribute" && !quote)) {
    const one = back(await ask(`${start} x=${end}`)).find(
      ({ got, place }) => got === " x=" && place.where === "attribute" && !place.quote,
    );
    if (one)
      add(one, "x autofocus onfocus=alert(1)", "which has no quotes around it, so a space ends the value");
  }
  if (isLeft(({ isAddress }) => isAddress)) {
    const answer = await ask(`javascript:${start}${end}`);
    const at = answer.text.indexOf(`javascript:${start}`);
    const place = at < 0 ? {} : placeOf(answer.text, at);
    if (place.isAddress)
      add(
        { answer, place, quote: around(answer.text, at, 40) },
        "javascript:alert(1)",
        "as a whole address, and javascript: is allowed as its beginning",
      );
  }
  if (
    isLeft(({ where, quote }) => where === "script" && /^["'`]$/.test(quote)) &&
    list.some(({ got }) => /\\["'`]/.test(got))
  ) {
    const one = back(await ask(`${start}\\${end}`)).find(
      ({ got, place }) => got === "\\" && place.where === "script",
    );
    if (one)
      add(
        one,
        `\\${one.place.quote};alert(1)//`,
        "where quotes get a backslash but a backslash does not, so one of its own undoes it",
      );
  }
  const places = [...new Set(list.map(({ place }) => describePlace(place)))].slice(0, 4).join(" and ");
  if (!leads.size) seen.push(`the value comes back ${places || "only without special characters"}, disarmed`);
  return [...leads.values()].slice(0, 4);
}

// ------------------------------------------------------------ database

const DATABASES = [
  [
    "MySQL",
    /You have an error in your SQL syntax|check the manual that corresponds to your (?:MySQL|MariaDB)|\bmysqli?_\w{1,30}\(\)|MySqlException|com\.mysql\.|SQLSTATE\[42000\][^\n]{0,80}\b1064\b/i,
  ],
  [
    "PostgreSQL",
    /syntax error at or near|unterminated quoted (?:string|identifier) at or near|\bpg_(?:query|exec|prepare)\(\)|PSQLException|org\.postgresql\.|PG::\w{1,30}Error|psycopg2?\.errors/i,
  ],
  [
    "SQL Server",
    /Unclosed quotation mark (?:after|before) the character string|Incorrect syntax near|\bSqlException\b|SQLServerException|Microsoft OLE DB Provider for|\[SQL Server\]/i,
  ],
  ["Oracle", /\bORA-\d{5}\b|\bPLS-\d{5}\b|quoted string not properly terminated|oracle\.jdbc\./i],
  [
    "SQLite",
    /\bSQLite(?:3)?[ .:_-]{0,3}(?:error|exception)|SQLITE_ERROR|sqlite3\.\w{1,20}Error|unrecognized token: ?["']|near "[^"\n]{0,60}": syntax error/i,
  ],
  [
    "",
    /\bSQL syntax\b|SQLSTATE\[\w{5}\]|\bODBC [\w ]{0,40}Driver\b|DB2 SQL error|JDBCException|HibernateException|QuerySyntaxException|SequelizeDatabaseError|PDOException|unterminated string literal/i,
  ],
];
/** Waits two seconds once per query and not once per row. */
const WAITS = { MySQL: "(SELECT 1 FROM (SELECT SLEEP(2))x)=1", PostgreSQL: "(SELECT 1 FROM PG_SLEEP(2))=1" };

/**
 * Conditions that do not change the result of a query, and the same ones made false: [where
 * they fit, true, false]. Only AND, because OR could affect every row.
 */
const conditions = (n) => [
  ["between single quotes", `' AND '${n}'='${n}`, `' AND '${n}'='${n + 1}`],
  ["between single quotes, in a LIKE", `%' AND '${n}%'='${n}`, `%' AND '${n}%'='${n + 1}`],
  ["as a number", ` AND ${n}=${n}`, ` AND ${n}=${n + 1}`],
  ["between double quotes", `" AND "${n}"="${n}`, `" AND "${n}"="${n + 1}`],
  ["between single quotes, in brackets", `') AND ('${n}'='${n}`, `') AND ('${n}'='${n + 1}`],
];

function databaseError({ text }) {
  for (const [name, pattern] of DATABASES) {
    const hit = pattern.exec(text);
    if (hit) return { name, quote: around(text, hit.index, hit[0].length) };
  }
  return undefined;
}

/**
 * Tests what a single quote does: a database error, or at least an error that disappears
 * with a second quote.
 */
async function lookForErrors({ ask, input, first, again, state }) {
  const isNoisy = [first, again, state.marked].some((answer) => answer && databaseError(answer)); // it always contains an error message, so one proves nothing
  for (const quote of ["'", '"']) {
    const answer = await ask(input.value + quote);
    const error = !isNoisy && databaseError(answer);
    if (error) {
      return {
        quote,
        name: error.name,
        seen: `With ${quote} added, #${answer.n} shows an error of ${error.name || "a database"}: "${error.quote}". The ordinary answer #${first.n} has none`,
      };
    }
    if (answer.status < 500 || first.status >= 500) continue;
    const twice = await ask(input.value + quote + quote);
    if (twice.status >= 500 || twice.error) continue;
    const seen = `With one ${quote} added, #${answer.n} answers ${answer.status}; with two of them, #${twice.n} answers ${twice.status}. That is how a query with the value inside it behaves`;
    return { quote, isWeak: true, seen };
  }
  return undefined;
}

/**
 * Tests whether a condition in the value controls the response. It has to work five times
 * out of five, because some pages change by themselves.
 */
async function lookForConditions({ ask, input, first, again }) {
  const base = input.value;
  const differs = comparer(first, again);
  for (const [where, yes, no] of conditions(randomInt(1000, 9998))) {
    if (where === "as a number" && !/^-?\d{1,20}(?:\.\d{1,10})?$/.test(base)) continue;
    const isUsual = (answer) => !differs([answer, yes], [first, ""]);
    const good = [await ask(base + yes)];
    if (!isUsual(good[0])) continue;
    const bad = [await ask(base + no)];
    if (!differs([bad[0], no], [good[0], yes])) continue;
    let isSteady = true;
    for (let i = 0; i < 4 && isSteady; i++) {
      good.push(await ask(base + yes));
      bad.push(await ask(base + no));
      isSteady = isUsual(good.at(-1)) && !differs([bad.at(-1), no], [bad[0], no]);
    }
    if (!isSteady) continue;
    const list = (answers) => answers.map(({ n }) => `#${n}`).join(", ");
    const says = ({ status, length }) => `status ${status}, ${count(length, "byte")}`;
    return `A condition in the value decides what comes back (it stands ${where}). With ${quoted(base + yes)} the answer is the ordinary one (${list(good)}: ${says(good[0])}), with ${quoted(base + no)} it is another one each time (${list(bad)}: ${says(bad[0])})`;
  }
  return undefined;
}

async function database(tools) {
  const { ask, seen, input, first, again } = tools;
  const error = await lookForErrors(tools);
  const condition = await lookForConditions(tools);
  const wait = error && !condition && WAITS[error.isWeak ? "MySQL" : error.name];
  let waited;
  if (wait) {
    const { quote } = error;
    const slow = await ask(`${input.value}${quote} AND ${wait} AND ${quote}1${quote}<>${quote}`);
    const usual = Math.max(first.ms, again.ms);
    if (!slow.error && slow.ms >= usual + 1900)
      waited = `Told to wait two seconds, the database did: #${slow.n} took ${slow.ms} ms, the usual is ${usual} ms`;
  }
  if (!error && !condition)
    return seen.push("quotes and conditions change nothing that points at a database");
  const isWeak = error?.isWeak && !condition && !waited;
  const what = isWeak
    ? "Perhaps SQL injection: only quotes that do not pair up break it"
    : `SQL injection${error?.name ? ` (${error.name})` : ""}`;
  const confirm = condition
    ? "Send both values again with http_request and compare the answers. That is proof enough; do not read data that is not yours."
    : "Look for the query in the code, or find a condition (AND 1=1, AND 1=2) that changes the answer.";
  return [
    lead(
      isWeak ? "medium" : "high",
      what,
      [error?.seen, condition, waited].filter(Boolean).join(". "),
      confirm,
    ),
  ];
}

// ----------------------------------------------------------- templates

const SYNTAXES = [
  (sum) => `{{${sum}}}`,
  (sum) => `\${${sum}}`,
  (sum) => `<%= ${sum} %>`,
  (sum) => `#{${sum}}`,
];

async function templates({ ask, seen }) {
  const sum = () => [randomInt(2003, 9973), randomInt(2003, 9973)];
  const holds = ({ text, headers }, [a, b]) => `${text}\n${headers.location ?? ""}`.includes(String(a * b));
  for (const write of SYNTAXES) {
    const [one, two, three] = [sum(), sum(), sum()];
    const value = write(one.join("*"));
    const answer = await ask(value);
    if (!holds(answer, one)) continue;
    const other = await ask(write(two.join("*")));
    const bare = await ask(three.join("*"));
    if (!holds(other, two) || holds(bare, three)) continue; // without the brackets it still calculates, so this is not a template
    const result = String(one[0] * one[1]);
    const quote = around(answer.text, answer.text.indexOf(result), result.length);
    const proof = `${value} comes back as ${result} (#${answer.n}: "${quote}"), other numbers work, too (#${other.n}), and without the brackets nothing happens (#${bare.n})`;
    return [
      lead(
        "high",
        "Template injection: the server works out what stands in the value",
        proof,
        "Send another sum. Whether this runs code depends on the template engine; find out which one it is from the code or the documentation, not by trying commands.",
      ),
    ];
  }
  return seen.push("sums in template brackets are not worked out");
}

// --------------------------------------------------------------- files

const UP = "../../../../../../../..";
const ESCAPES = [
  `${UP}/etc/passwd`,
  "/etc/passwd",
  "....//....//....//....//....//....//....//etc/passwd",
  "..%2f..%2f..%2f..%2f..%2f..%2f..%2fetc%2fpasswd",
  "file:///etc/passwd",
  "..\\..\\..\\..\\..\\..\\windows\\win.ini",
];
const KNOWN_FILES = [
  [/root:[^:\n]{0,100}:0:0:[^\n<]{0,100}/, "/etc/passwd"],
  [/; for 16-bit app support|\[(?:mci extensions|fonts)\]/i, "win.ini"],
];

async function files({ ask, seen, input, first }) {
  const folder = input.value.match(/^(?!https?:).{0,200}\//)?.[0];
  for (const value of [...(folder ? [`${folder}${UP}/etc/passwd`] : []), ...ESCAPES]) {
    const answer = await ask(value);
    for (const [pattern, name] of KNOWN_FILES) {
      const hit = pattern.exec(answer.text)?.[0];
      if (!hit || first.text.includes(hit)) continue;
      return [
        lead(
          "high",
          `Files of the server can be read (${name})`,
          `${quoted(value)} brings ${name} in #${answer.n}: "${oneLine(hit, 80)}"`,
          "That one harmless file is proof enough. Do not open files with secrets.",
        ),
      ];
    }
  }
  return seen.push("well-known files do not come back");
}

// ------------------------------------------------ redirects and headers

const PLACE = String.raw`(?:https?:)?\/\/(?:[\w.:-]{1,200}\.)?example\.com`;
/** A page that redirects by itself, with a meta tag or a script. */
const AWAY = new RegExp(
  String.raw`<meta[^>]{1,100}refresh[^>]{1,100}url\s{0,3}=\s{0,3}["']?${PLACE}|location(?:\.href)?\s{0,5}=\s{0,5}["']${PLACE}|location\.(?:replace|assign)\(\s{0,5}["']${PLACE}`,
  "i",
);
const isMove = ({ status }) => status >= 300 && status < 400;

async function redirects({ ask, seen, first, input }) {
  const { hostname } = new URL(first.url);
  const values = [
    "https://example.com/",
    "//example.com/",
    "/\\example.com/",
    "https:example.com/",
    `https://${hostname}.example.com/`,
    `https://example.com/${input.value.replace(/^\//, "")}`,
  ];
  let moves = isMove(first);
  for (const [i, value] of values.entries()) {
    if (i && !moves) break; // it never redirects
    const answer = await ask(value);
    moves ||= isMove(answer);
    const place = String(answer.headers.location ?? "");
    const isAway = isMove(answer) && /(?:^|\.)example\.com$/.test(URL.parse(place, answer.url)?.hostname);
    const inPage = !isMove(answer) && !AWAY.test(first.text) && AWAY.exec(answer.text)?.[0];
    if (!isAway && !inPage) continue;
    const gives = isAway
      ? `Location: ${oneLine(place, 120)}`
      : `a page that moves on by itself: "${oneLine(inPage, 120)}"`;
    return [
      lead(
        "medium",
        "Open redirect: the value decides to which site a visitor is sent",
        `${quoted(value)} gives ${gives} (#${answer.n}, status ${answer.status})`,
        "Open the address in a browser: it should end up at example.com.",
      ),
    ];
  }
  return seen.push("it does not send visitors to another site");
}

/** Only tested if the value comes back in a header, because some servers crash on a line break there. */
async function lineBreaks({ ask, seen, input, state }) {
  if (!state.inHeader) return seen.push("the value does not come back in a header");
  const proof = mark();
  for (const newline of ["\r\n", "\n"]) {
    const answer = await ask(`${input.value}${newline}X-Manyrein-Check: ${proof}`);
    if (!String(answer.headers["x-manyrein-check"] ?? "").includes(proof)) continue;
    const what = `Header injection: a line break in the value ends the header ${state.inHeader} and starts a new one`;
    return [
      lead(
        "medium",
        what,
        `#${answer.n} has the header "x-manyrein-check: ${proof}", which came from the value`,
        "Send it again with another harmless header. With such a hole an attacker can set cookies or write the page.",
      ),
    ];
  }
  return seen.push(
    `a line break in the value does not make a new header (it comes back in ${state.inHeader})`,
  );
}

/** Databases such as MongoDB interpret {"$ne": 1} in JSON as a condition. */
async function operators({ ask, seen, input, first, again }) {
  if (input.place !== "JSON") return undefined;
  const differs = comparer(first, again);
  const other = mark();
  const wrong = await ask(other);
  const isNot = await ask({ $ne: other });
  const is = await ask({ $eq: other });
  const works = (answer) => answer.status < 400 && differs([answer, other], [wrong, other]);
  if (!works(isNot) || differs([is, other], [wrong, other]) || !works(await ask({ $ne: `${other}x` })))
    return seen.push('objects such as {"$ne": …} are not taken for conditions');
  const says = ({ status, length }) => `${status} and ${count(length, "byte")}`;
  const proof = `{"$ne": "${other}"} ("anything but this") gives ${says(isNot)} (#${isNot.n}), while {"$eq": "${other}"} (#${is.n}) and the plain text (#${wrong.n}) give ${says(wrong)}`;
  return [
    lead(
      "high",
      "NoSQL injection: an object in place of the value is taken for a condition",
      proof,
      "Send both objects again and compare. In a login this lets somebody in without the password, so test it only with a test account.",
    ),
  ];
}

// ---------------------------------------------------------------- all

export async function probe(ctx, request, name) {
  const input = inputOf(request, name);
  const options = { max: MOST, learn: false };
  const first = await send(ctx, "probe_input", input.put(input.value), options); // throws if the target is out of scope or down
  const sent = [first];
  let silent = 0; // consecutive requests without a usable response
  /** Sends one value in the input. Stops sending after three requests without a usable response. */
  const ask = async (value) => {
    if (silent >= 3) return sent.at(-1);
    ctx.signal?.throwIfAborted();
    const answer = await trySend(ctx, "probe_input", input.put(value), options);
    sent.push(Object.assign(answer, { value: typeof value === "string" ? value : JSON.stringify(value) }));
    silent = answer.error || [429, 503].includes(answer.status) ? silent + 1 : 0;
    return answer;
  };
  const [seen, leads] = [[], []];
  const tools = { ask, seen, input, first, again: await ask(input.value), state: {} };
  const until = Date.now() + LONGEST_RUN;
  for (const test of [reflection, database, templates, files, redirects, operators, lineBreaks]) {
    if (Date.now() > until) {
      seen.push("the time was over before the other tests, because the target is slow");
      break;
    }
    const before = seen.length;
    const found = await test(tools);
    if (Array.isArray(found)) leads.push(...found);
    if (silent < 3) continue;
    seen.length = before; // this test had no responses to judge
    break;
  }
  const isDown = silent >= 3 || (silent > 0 && Boolean((await ask(input.value)).error)); // check whether the last probe made the target unavailable
  const { status } = sent.at(-1);
  const down = status
    ? `The target asks for a pause (status ${status}), so not everything was tried. Go on later, or with fewer requests per second.`
    : `The target gives no answer any more. It started after the value ${quoted(oneLine(sent.at(-silent).value, 100))}. Check that it still runs, and tell whoever looks after it.`;
  const odd = sent.filter((answer) => answer.error || (answer.status >= 500 && first.status < 500));
  const trips = [
    ...new Set(
      odd.map(
        ({ value, error, n, status: code }) =>
          `${quoted(oneLine(value, 40))} (${error ? "no answer" : `#${n}, status ${code}`})`,
      ),
    ),
  ];
  leads.sort((a, b) => RANK.indexOf(a.how) - RANK.indexOf(b.how));

  const now = input.isNew
    ? "not in the request before"
    : input.value
      ? `now ${quoted(oneLine(input.value, 60))}`
      : "empty";
  const usual = `The ordinary answer is #${first.n}: ${first.status}, ${count(first.length, "byte")}.`;
  return [
    `${request.method} ${request.url}: "${oneLine(name, 80)}" (${input.place}, ${now}). ${count(sent.length, "request")}, ${numbers(sent.map(({ n }) => n))}. ${usual}`,
    ...(first.status >= 400
      ? ["That is an error already, so the probes say little. Start from a request that works."]
      : []),
    ...(isDown ? [`\n${down}`] : []),
    leads.length ? `\n${count(leads.length, "lead")}:` : "\nNo leads.",
    ...leads.map(
      ({ how, what, seen: proof, confirm }, i) =>
        `${i + 1}. ${how}: ${what}.\n   Seen: ${proof}.\n   To confirm: ${confirm}`,
    ),
    ...(trips.length && !isDown
      ? [
          `\nIt trips over ${trips.slice(0, 5).join(", ")}${trips.length > 5 ? ` and ${trips.length - 5} more` : ""}. Its log says why.`,
        ]
      : []),
    ...(seen.length
      ? [`\n${leads.length ? "Apart from that" : isDown ? "Until then" : "Tried"}: ${seen.join("; ")}.`]
      : []),
  ].join("\n");
}
