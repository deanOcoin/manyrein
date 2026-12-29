// Reads API descriptions: OpenAPI and Swagger in JSON or common YAML, Postman collections,
// and GraphQL introspection. They come from a target or a file, so nothing in them is
// trusted to be well-formed.
import { No } from "../reach.mjs";
import { readPage } from "./webapp-page.mjs";
import { count, isLogin, line, oneLine, readPlace, send } from "./webapp-traffic.mjs";

const LARGEST = 10_000_000;
const DEEPEST = 60;
const MOST = 5000; // max. endpoints that are read
const SHOWN = 100;

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const listOf = (value) => (Array.isArray(value) ? value : []);
const entriesOf = (value) => (isObject(value) ? Object.entries(value) : []);

// ---------------------------------------------------------------- YAML

const plain = (text) => {
  if (/^(?:null|Null|NULL|~|)$/.test(text)) return null;
  if (/^(?:true|True|TRUE)$/.test(text)) return true;
  if (/^(?:false|False|FALSE)$/.test(text)) return false;
  return /^-?(?:0|[1-9]\d{0,17})(?:\.\d{1,17})?$/.test(text) ? Number(text) : text;
};
const ESCAPES = { n: "\n", t: "\t", r: "\r", 0: "\0" };
function unquote(text) {
  const inside = text.slice(1, -1);
  if (text[0] === "'") return inside.replaceAll("''", "'");
  return inside.replace(/\\(?:x([\da-f]{2})|u([\da-f]{4})|([^]))/gi, (_, x, u, c) =>
    c ? (ESCAPES[c] ?? c) : String.fromCharCode(parseInt(x ?? u, 16)),
  );
}
const QUOTED = /^(?:"(?:[^"\\]|\\[^]){0,100000}"|'(?:[^']|''){0,100000}')/;

/**
 * Parses the subset of YAML that API descriptions use: maps, lists, strings, and [a, b] or
 * {a: b} on one line. Anchors and tags are refused, so a small file cannot expand into a
 * huge one.
 */
export function parseYaml(text) {
  const lines = text.replace(/^\ufeff/, "").split(/\r?\n/);
  let at = lines.findIndex((one) => one.trim() && !/^\s*#|^%/.test(one));
  if (/^---(?:\s|$)/.test(lines[at] ?? "")) lines[at] = lines[at].slice(3);
  const no = (why) => {
    throw new No(`This YAML cannot be read here: ${why} in line ${at + 1}. Convert it to JSON first.`);
  };
  /** Moves to the next line with content. -> its indentation, or -1 at the end */
  const next = () => {
    while (at < lines.length && /^\s*(?:#|$)/.test(lines[at])) at++;
    if (at >= lines.length || /^(?:---|\.\.\.)(?:\s|$)/.test(lines[at])) return -1;
    const indent = lines[at].search(/[^ ]/);
    return lines[at][indent] === "\t" ? no("a tab at the start") : indent;
  };
  const isItem = (rest) => /^-(?:\s|$)/.test(rest);
  /** "key: rest" -> [key, rest] */
  const keyIn = (rest) => {
    if (/^\?\s|^<<\s*:/.test(rest)) no("a key that takes in other parts");
    const quoted = QUOTED.exec(rest)?.[0];
    const end = quoted
      ? /^\s*:(?=\s|$)/.test(rest.slice(quoted.length))
        ? rest.indexOf(":", quoted.length)
        : -1
      : /^[[{&*!|>%@`"']/.test(rest)
        ? -1
        : rest.search(/:(?=\s|$)/);
    if (end < 0 || (!quoted && /\s#/.test(rest.slice(0, end)))) return undefined;
    return [quoted ? unquote(quoted) : rest.slice(0, end).trim(), rest.slice(end + 1).trim()];
  };
  /** Reads a quoted string or a bracket, which may span many lines. Each character is only read once. */
  const gather = (start, indent) => {
    let [quote, depth, last] = ["", 0, "["];
    const isOver = (part) => {
      for (let i = 0; i < part.length; i++) {
        const c = part[i];
        const isEscape =
          quote && ((quote === '"' && c === "\\") || (quote === "'" && c === "'" && part[i + 1] === "'"));
        if (isEscape) i++;
        else if (quote) quote = c === quote ? "" : quote;
        else if ((c === '"' || c === "'") && "[{,:".includes(last))
          quote = c; // but not the apostrophe in: don't
        else if (c === "[" || c === "{") depth++;
        else if (c === "]" || c === "}") depth--;
        if (!quote && depth <= 0) return true;
        if (c.trim()) last = c;
      }
      return false;
    };
    const parts = [start];
    while (!isOver(parts.at(-1))) {
      const isMore =
        at < lines.length &&
        (!lines[at].trim() || lines[at].search(/\S/) > indent || /^\s*[\]}]/.test(lines[at]));
      if (!isMore) no("a text or bracket that does not end");
      parts.push(` ${lines[at++].trim()}`);
    }
    return parts.join("");
  };
  const inBrackets = (all) => {
    let i = 0;
    const skip = () => {
      while (/\s/.test(all[i] ?? "")) i++;
    };
    const item = (depth, stops) => {
      skip();
      if (depth > DEEPEST) no("too many brackets");
      const closing = { "[": "]", "{": "}" }[all[i]];
      if (!closing) {
        const quoted = QUOTED.exec(all.slice(i, i + 100_000))?.[0];
        if (quoted) return ((i += quoted.length), unquote(quoted));
        const from = i;
        while (
          i < all.length &&
          !stops.includes(all[i]) &&
          !(all[i] === ":" && stops.includes(":") && /\s|$/.test(all[i + 1] ?? ""))
        )
          i++;
        return plain(all.slice(from, i).trim());
      }
      const out = closing === "]" ? [] : {};
      for (i++; ;) {
        skip();
        if (all[i] === closing) return (i++, out);
        if (i >= all.length) no("a bracket that does not end");
        if (closing === "]") out.push(item(depth + 1, ",]"));
        else {
          const key = String(item(depth + 1, ",}:"));
          skip();
          if (all[i] === ":") i++;
          Object.defineProperty(out, key, {
            value: all[i - 1] === ":" ? item(depth + 1, ",}") : null,
            enumerable: true,
            configurable: true,
            writable: true,
          });
        }
        skip();
        if (all[i] === ",") i++;
        else if (all[i] !== closing) no("something odd between brackets");
      }
    };
    return item(0, "");
  };
  /** Parses what comes after "key:" or "- ". */
  const value = (rest, indent, depth) => {
    at++;
    if (!rest || rest.startsWith("#")) {
      const inner = next();
      return inner > indent || (inner === indent && isItem(lines[at].slice(inner)))
        ? block(inner, depth + 1)
        : null;
    }
    if (/^[&*!]/.test(rest)) no("an anchor or a tag");
    if (/^[|>]/.test(rest)) {
      const kept = [];
      while (at < lines.length && (!lines[at].trim() || lines[at].search(/\S/) > indent))
        kept.push(lines[at++]);
      const margin = Math.min(
        ...kept
          .slice(0, 5000)
          .filter((one) => one.trim())
          .map((one) => one.search(/\S/)),
      );
      return kept
        .map((one) => one.slice(margin))
        .join(rest[0] === "|" ? "\n" : " ")
        .trimEnd();
    }
    if (/^["']/.test(rest))
      return unquote(QUOTED.exec(gather(rest, indent))?.[0] ?? no("a text that is too long"));
    if (/^[[{]/.test(rest)) return inBrackets(gather(rest, indent));
    let all = rest.split(/\s#/)[0].trim();
    while (next() > indent && all.length < 200_000) {
      const more = lines[at].trim().split(/\s#/)[0];
      if (keyIn(more)) no("a key below a text");
      all += ` ${more}`;
      at++;
    }
    return plain(all);
  };
  const block = (indent, depth) => {
    if (depth > DEEPEST) no("too many levels");
    const first = lines[at].slice(indent);
    if (isItem(first)) {
      const out = [];
      while (next() === indent && isItem(lines[at].slice(indent))) {
        const column = lines[at].slice(indent + 1).search(/\S/);
        const rest = column < 0 ? "" : lines[at].slice(indent + 1 + column);
        if (rest && (isItem(rest) || keyIn(rest))) {
          lines[at] = " ".repeat(indent + 1 + column) + rest; // "- a: 1" starts a nested map
          out.push(block(indent + 1 + column, depth + 1));
        } else out.push(value(rest, indent, depth));
      }
      return out;
    }
    if (!keyIn(first)) return value(first, indent - 1, depth);
    const out = {};
    while (next() === indent) {
      const pair = keyIn(lines[at].slice(indent));
      if (!pair) no("a line without a key");
      Object.defineProperty(out, pair[0], {
        value: value(pair[1], indent, depth),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return out;
  };
  const start = at < 0 ? -1 : next();
  if (start < 0) no("nothing");
  const all = block(start, 0);
  if (next() >= 0) no("an odd indentation");
  return all;
}

// ------------------------------------------------------------- OpenAPI

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options", "trace"];

/** Resolves a reference such as "#/components/schemas/Note". References to other files are not followed. */
function lookIn(doc, ref) {
  if (!/^#\/.{1,500}$/.test(ref)) return undefined;
  const way = ref
    .slice(2)
    .split("/")
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
  return way.reduce(
    (inner, key) => (isObject(inner) && Object.hasOwn(inner, key) ? inner[key] : undefined),
    doc,
  );
}

/** "yes", "no", "optional", or "not stated" */
function loginOf(security) {
  if (!Array.isArray(security)) return "not stated";
  const needed = security.slice(0, 50).map((one) => entriesOf(one).length > 0);
  return !needed.includes(true) ? "no" : needed.includes(false) ? "optional" : "yes";
}

/** -> [{ method, path, inputs: [text], login, about }] */
function endpointsOfApi(doc) {
  const follow = (value) => {
    for (let hops = 0; typeof value?.$ref === "string" && hops < 20; hops++) value = lookIn(doc, value.$ref);
    return value;
  };
  const seen = new Map(); // an object in the description -> its first keys, cached because many places can refer to the same object
  const namesIn = (value) => {
    if (!isObject(value)) return [];
    if (!seen.has(value)) seen.set(value, Object.keys(value).slice(0, 40));
    return seen.get(value);
  };
  /**
   * The names in a schema and in the schemas it is composed of. Limited, because schemas can
   * refer to each other.
   */
  const fieldsOf = (schema) => {
    const names = new Set();
    const open = [schema];
    for (let looked = 0; open.length && looked < 100 && names.size < 40; looked++) {
      const { properties, items, allOf, oneOf, anyOf } = follow(open.shift()) ?? {};
      for (const name of namesIn(properties)) names.add(name);
      open.push(
        ...[allOf, oneOf, anyOf].flatMap((list) => listOf(list).slice(0, 20)),
        ...(items ? [items] : []),
      );
    }
    return [...names];
  };
  const base = typeof doc.basePath === "string" ? doc.basePath.replace(/\/$/, "") : "";
  return entriesOf(doc.paths)
    .slice(0, MOST)
    .flatMap(([path, entry]) => {
      const item = follow(entry) ?? {};
      return METHODS.filter((method) => isObject(item[method])).map((method) => {
        const {
          parameters,
          requestBody,
          security = doc.security,
          summary,
          description,
          deprecated,
        } = item[method];
        const params = [item.parameters, parameters]
          .flatMap((list) => listOf(list).slice(0, 60))
          .map(follow)
          .filter(isObject);
        const body =
          entriesOf(follow(requestBody)?.content)[0]?.[1]?.schema ??
          params.find((param) => param.in === "body")?.schema;
        const fields = [
          ...new Set([
            ...fieldsOf(body),
            ...params.filter((param) => param.in === "formData").map(({ name }) => name),
          ]),
        ];
        const inputs = params
          .filter((param) => ["path", "query", "header", "cookie"].includes(param.in))
          .map(({ name, in: place }) => `${name} (${place})`);
        if (body || fields.length) inputs.push(fields.length ? `${fields.join(", ")} (body)` : "a body");
        return {
          method: method.toUpperCase(),
          path: base + path,
          inputs,
          login: loginOf(security),
          about: `${deprecated ? "(deprecated) " : ""}${summary ?? description ?? ""}`,
        };
      });
    });
}

function endpointsOfPostman(doc) {
  const out = [];
  const walk = (items, hasLogin, depth) => {
    for (const { item, request, auth, name } of listOf(items).filter(isObject)) {
      const inner = auth ? auth.type !== "noauth" : hasLogin;
      if (item && depth < DEEPEST) walk(item, inner, depth + 1);
      if (!request || out.length >= MOST) continue;
      const {
        method = "GET",
        url,
        body,
        auth: own,
        header,
      } = typeof request === "string" ? { url: request } : request;
      const raw = String((typeof url === "string" ? url : url?.raw) ?? "");
      const [path, query = ""] = raw.split("?");
      const fields = [...listOf(body?.urlencoded), ...listOf(body?.formdata)]
        .map((field) => field?.key)
        .filter(Boolean);
      const inputs = [...new URLSearchParams(query).keys()].map((key) => `${key} (query)`);
      if (body?.raw || fields.length) inputs.push(fields.length ? `${fields.join(", ")} (body)` : "a body");
      const withLogin =
        (own ? own.type !== "noauth" : inner) || listOf(header).some((one) => isLogin(String(one?.key)));
      const place = path.replace(/^(?:https?:\/\/[^/]+|\{\{[^}]{1,60}\}\})(?=\/)/, "");
      out.push({
        method: String(method).toUpperCase(),
        path: place,
        inputs,
        login: withLogin ? "yes" : "not stated",
        about: String(name ?? ""),
      });
    }
  };
  walk(doc.item, Boolean(doc.auth) && doc.auth.type !== "noauth", 0);
  return out;
}

const TOUCHY = [
  [/admin|internal|debug|manage|superuser|impersonat/i, "for administrators or for the inside"],
  [/passw|secret|token|api[-_]?key|credential|\botp\b|2fa|reset/i, "passwords or keys"],
  [
    /pay|refund|transfer|withdraw|voucher|coupon|redeem|checkout|balance|billing/i,
    "money or vouchers. If it may work only once, try race_requests",
  ],
  [/user|account|profile|customer|member|role|permission|invite/i, "accounts of people"],
  [/upload|import|export|download|backup/i, "files going in or out"],
  [/webhook|callback|proxy|fetch|\burl\b|redirect/i, "an address that the server may open"],
];
const ENTRANCE = /log-?in|sign-?in|sign-?up|register|auth|token|forgot|reset|webhook|callback|health/i;

const andMore = (list, most) =>
  `${list.slice(0, most).join(", ")}${list.length > most ? ` and ${list.length - most} more` : ""}`;

function describeApi(title, endpoints, source) {
  if (!endpoints.length) return `${title} (${source}) lists no endpoints.`;
  const show = ({ method, path, inputs, login, about }) => {
    const call = `${method} ${oneLine(path, 160)}${inputs.length ? `: ${oneLine(inputs.join(", "), 200)}` : ""}`;
    return [call, login !== "not stated" && `Login: ${login}`, about.trim() && `"${oneLine(about, 80)}"`]
      .filter(Boolean)
      .join(". ");
  };
  const changes = ({ method }) => !["GET", "HEAD", "OPTIONS"].includes(method);
  const leads = [
    [
      "changes something and states no login",
      (one) => changes(one) && one.login !== "yes" && !ENTRANCE.test(one.path),
    ],
    [
      "shows one thing by its id, so try it with two accounts and compare_access",
      (one) => one.method === "GET" && /\{[^}]{1,60}\}|\/:\w/.test(one.path),
    ],
    ...TOUCHY.map(([pattern, what]) => [
      what,
      ({ path, inputs }) => pattern.test(`${path} ${inputs.join(" ")}`),
    ]),
  ].map(([what, fits]) => [
    what,
    endpoints.filter(fits).map(({ method, path }) => `${method} ${oneLine(path, 120)}`),
  ]);
  return [
    `${title} (${source}): ${count(endpoints.length, "endpoint")}.`,
    ...endpoints.slice(0, SHOWN).map(show),
    ...(endpoints.length > SHOWN
      ? [`… ${endpoints.length - SHOWN} more. Read ${source} itself for the rest.`]
      : []),
    "\nWorth a look first (leads from the names, nothing was tried):",
    ...leads.filter(([, list]) => list.length).map(([what, list]) => `- ${what}: ${andMore(list, 8)}`),
  ].join("\n");
}

// ------------------------------------------------------------- GraphQL

const TYPE = "kind name ofType { kind name ofType { kind name ofType { kind name } } }";
const FIELDS = `fields(includeDeprecated: true) { name args { name type { ${TYPE} } } type { ${TYPE} } }`;
const QUESTION = `query { __schema { queryType { name } mutationType { name } subscriptionType { name } types { kind name ${FIELDS} } } }`;
const PRIVATE = /passw|secret|token|hash|salt|\bssn\b|credit|card|iban|api_?key|private|internal|reset/i;

function typeName(type, depth = 0) {
  if (!isObject(type) || depth > 6) return "?";
  if (type.kind === "LIST") return `[${typeName(type.ofType, depth + 1)}]`;
  return type.kind === "NON_NULL" ? `${typeName(type.ofType, depth + 1)}!` : oneLine(type.name ?? "?", 60);
}

function describeGraph(schema, source) {
  const types = listOf(schema.types).filter((type) => isObject(type) && !String(type.name).startsWith("__"));
  const show = ({ name, args, type }) => {
    const inputs = listOf(args)
      .slice(0, 20)
      .map((arg) => `${oneLine(arg?.name, 60)}: ${typeName(arg?.type)}`);
    return `${oneLine(name, 80)}${inputs.length ? `(${inputs.join(", ")})` : ""}: ${typeName(type)}`;
  };
  const part = (title, root) => {
    const fields = listOf(types.find(({ name }) => root?.name && name === root.name)?.fields).filter(
      isObject,
    );
    return fields.length
      ? [
          `\n${title}`,
          ...fields.slice(0, 60).map(show),
          ...(fields.length > 60 ? [`… ${fields.length - 60} more`] : []),
        ]
      : [];
  };
  const roots = [schema.queryType, schema.mutationType, schema.subscriptionType].map((root) => root?.name);
  const inner = types
    .filter(({ name }) => !roots.includes(name))
    .flatMap(({ name, fields }) => listOf(fields).map((field) => [name, field?.name]));
  const hidden = inner
    .filter(([, field]) => PRIVATE.test(field))
    .map((pair) => pair.map((one) => oneLine(one, 60)).join("."));
  return [
    `GraphQL (${source}): it shows its whole schema, ${count(types.length, "type")}. That is a lead of its own (low): in public it helps an attacker.`,
    ...part("Queries", schema.queryType),
    ...part("Mutations (they change something)", schema.mutationType),
    ...part("Subscriptions", schema.subscriptionType),
    ...(hidden.length ? [`\nFields that should not reach everybody: ${andMore(hidden, 40)}`] : []),
    "\nWorth a look first (nothing was tried): queries with an id as another user, lists of people, and mutations without a login.",
  ].join("\n");
}

const SAYS_GRAPH =
  /must provide (?:a )?query|GET query missing|non-empty .query. field|"message"\s{0,5}:\s{0,5}"[^"]{0,60}\bGraphQL\b/i;
const looksLikeGraph = ({ url, text }) =>
  /\/(?:graphi?ql|gql)(?:\/|$)/i.test(new URL(url).pathname) || SAYS_GRAPH.test(text.slice(0, 5000));

/**
 * Sends the introspection query. In a look-only engagement it uses GET with the query in the
 * URL, because no body may be sent there.
 */
async function askGraph(ctx, url, session) {
  const isPassive = ctx.engagement.passive;
  const where = new URL(url);
  if (isPassive) where.searchParams.set("query", QUESTION);
  const post = !isPassive && {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: QUESTION }),
  };
  const answer = await send(ctx, "read_api_docs", { url: where.href, session, ...post }, { max: LARGEST });
  const data = parseJson(answer.text);
  const schema = data?.data?.__schema;
  if (isObject(schema)) return describeGraph(schema, `#${answer.n}`);
  const why = listOf(data?.errors)[0]?.message;
  return [
    line(answer),
    `This looks like GraphQL, but it does not show its schema${why ? `: "${oneLine(why, 200)}"` : ""}.`,
    ...(isPassive ? ["Only a GET was tried, because this engagement is look-only."] : []),
    "The names of its queries are in the scripts of the site; crawl_site finds the calls.",
  ].join("\n");
}

// ---------------------------------------------------------------- all

const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** -> a readable description, or undefined if the text is something else */
function describe(text, source) {
  const doc =
    parseJson(text) ??
    (/^\s{0,20}["']?(?:openapi|swagger)["']?\s{0,5}:/m.test(text.slice(0, 20_000))
      ? parseYaml(text)
      : undefined);
  if (!isObject(doc)) return undefined;
  if (isObject(doc.data?.__schema ?? doc.__schema))
    return describeGraph(doc.data?.__schema ?? doc.__schema, source);
  if (doc.openapi || doc.swagger) {
    const title = [doc.info?.title ?? "An API", doc.info?.version ?? ""]
      .map((one) => oneLine(one, 80))
      .filter(Boolean)
      .join(" ");
    const servers = doc.host
      ? [doc.host]
      : listOf(doc.servers)
          .slice(0, 5)
          .map((server) => server?.url)
          .filter((address) => address && address !== "/");
    const kind = `${doc.openapi ? "OpenAPI" : "Swagger"} ${oneLine(doc.openapi ?? doc.swagger, 10)}`;
    return describeApi(
      [title, kind, ...(servers.length ? [`served at ${oneLine(servers.join(", "), 200)}`] : [])].join(", "),
      endpointsOfApi(doc),
      source,
    );
  }
  if (Array.isArray(doc.item) && isObject(doc.info))
    return describeApi(
      `${oneLine(doc.info.name ?? "A collection", 80)}, Postman collection`,
      endpointsOfPostman(doc),
      source,
    );
  return undefined;
}

/** Pages such as Swagger UI contain the URL of the description they show. */
const NAMED = /\b(?:spec-?url|url|configUrl)["']?\s{0,5}[=:]\s{0,5}["']([^"'\s<>]{1,300})["']/gi;
const namedIn = (text) =>
  [...text.matchAll(NAMED)]
    .map(([, address]) => address)
    .find((address) => /\.(?:json|ya?ml)(?:\?|$)|api-?docs|swagger|openapi/i.test(address));

export async function readDocs(ctx, { url, file, session }) {
  if (file) {
    const { bytes, size } = ctx.folder.read(file, { max: LARGEST });
    if (size > bytes.length) throw new No("That file is larger than 10 MB.");
    return (
      describe(bytes.toString("utf8"), file) ??
      "That file is no OpenAPI or Swagger description, no Postman collection and no GraphQL schema."
    );
  }
  if (!url) throw new No("Give a url, or a file of the project.");
  const get = (address) =>
    send(ctx, "read_api_docs", { url: readPlace(address).href, session }, { follow: 3, max: LARGEST });
  let answer = await get(url);
  const known = describe(answer.text, `#${answer.n}`);
  if (known) return known;
  if (looksLikeGraph(answer)) return askGraph(ctx, answer.url, session);
  if (/html/i.test(answer.type) && answer.status < 400) {
    const setup = [...readPage(answer.text, answer.url).scripts].find((script) =>
      /swagger-initializer/.test(script),
    );
    const place = namedIn(answer.text) ?? (setup && namedIn((await get(setup)).text));
    if (place) {
      answer = await get(new URL(place, answer.url).href);
      const found = describe(answer.text, `#${answer.n}`);
      if (found) return found;
    }
  }
  return `${line(answer)}\nThat is no API description. Common places: /openapi.json, /swagger.json, /v3/api-docs, /graphql. find_paths with the list "api" looks for them.`;
}
