// Reads which packages a project uses from the lockfiles and manifests of the common package
// managers. The small parsers for TOML, YAML, JSON and XML only support what such files
// contain, not the whole languages. A broken file only affects its own entries.
import path from "node:path";

const plain = () => Object.create(null); // so that a key named __proto__ is just a key
const endOfLine = (text, i) => {
  const end = text.indexOf("\n", i);
  return end < 0 ? text.length : end;
};
const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const list = (value) => (Array.isArray(value) ? value : []);
const map = (value) => (isMap(value) ? value : {});
const word = (value) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");

// ------------------------------------------------------------- readers

const TOML_KEY = /[A-Za-z\d_-]{1,200}/y;
const TOML_WORD = /[^\s,\]}#=]{1,200}/y;
const ESCAPES = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", e: "\x1b" };
const DEEPEST = 40;

/**
 * Parses TOML: tables, arrays of tables, strings, arrays and inline tables. Lines it does
 * not understand are skipped.
 */
export async function readToml(text, breathe = async () => {}) {
  let i = 0;
  const root = plain();
  let table = root;

  const space = (lines) => {
    for (; i < text.length; i++) {
      if (text[i] === "#") i = endOfLine(text, i);
      if (text[i] === "\n" ? !lines : text[i] !== " " && text[i] !== "\t" && text[i] !== "\r") return;
    }
  };
  const string = () => {
    const quote = text[i];
    const close = text.startsWith(quote.repeat(3), i) ? quote.repeat(3) : quote;
    const from = i + close.length;
    let end = from;
    for (; end < text.length; end++) {
      if (text[end] === "\\" && quote === '"') end++;
      else if (text[end] === quote && text.startsWith(close, end)) break;
      else if (text[end] === "\n" && close.length === 1) break;
    }
    i = Math.min(text.length, end + close.length);
    const inner = text.slice(from, end);
    return quote === '"' && inner.includes("\\")
      ? inner.replace(/\\(?:u([\da-f]{4})|U([\da-f]{8})|([\s\S]))/gi, (_, short, long, letter) =>
          letter
            ? (ESCAPES[letter] ?? letter)
            : String.fromCodePoint(Math.min(0x10ffff, parseInt(short ?? long, 16))),
        )
      : inner;
  };
  const keys = () => {
    const parts = [];
    for (;;) {
      space(false);
      TOML_KEY.lastIndex = i;
      if (text[i] === '"' || text[i] === "'") parts.push(string());
      else if (TOML_KEY.test(text)) parts.push(text.slice(i, (i = TOML_KEY.lastIndex)));
      else return parts;
      space(false);
      if (text[i] !== ".") return parts;
      i++;
    }
  };
  const into = (target, part) => {
    const next = Array.isArray(target[part]) ? target[part].at(-1) : target[part];
    return isMap(next) ? next : (target[part] = plain());
  };
  const put = (target, parts, value) => {
    if (parts.length) parts.slice(0, -1).reduce(into, target)[parts.at(-1)] = value;
  };
  const value = (depth = 0) => {
    const c = text[i];
    if (c === '"' || c === "'") return string();
    if ((c === "[" || c === "{") && depth < DEEPEST) {
      const close = c === "[" ? "]" : "}";
      const found = c === "[" ? [] : plain();
      for (i++; space(true), i < text.length && text[i] !== close;) {
        const before = i;
        if (text[i] === ",") i++;
        else if (c === "[") found.push(value(depth + 1));
        else {
          const parts = keys();
          space(false);
          if (text[i] === "=") (i++, space(false), put(found, parts, value(depth + 1)));
        }
        if (i === before) i++;
      }
      i++;
      return found;
    }
    TOML_WORD.lastIndex = i;
    const bare = TOML_WORD.exec(text)?.[0];
    if (bare === undefined) return undefined;
    i += bare.length;
    return bare === "true"
      ? true
      : bare === "false"
        ? false
        : /^[+-]?\d[\d_]{0,30}$/.test(bare)
          ? Number(bare.replaceAll("_", ""))
          : bare;
  };

  for (let n = 0; space(true), i < text.length; n++) {
    if (n % 500 === 0) await breathe();
    if (text[i] === "[") {
      const isList = text[i + 1] === "[";
      i += isList ? 2 : 1;
      const parts = keys();
      const last = parts.pop();
      if (last !== undefined) {
        const parent = parts.reduce(into, root);
        if (isList)
          (Array.isArray(parent[last]) ? parent[last] : (parent[last] = [])).push((table = plain()));
        else table = into(parent, last);
      }
    } else {
      const parts = keys();
      space(false);
      if (text[i] === "=") (i++, space(false), put(table, parts, value()));
    }
    i = endOfLine(text, i);
  }
  return root;
}

const YAML_ITEM = /^-(?:\s|$)/;

/** Parses YAML: maps and lists by indentation, quoted strings, and {…} and […] on one line. */
export async function readYaml(text, breathe = async () => {}) {
  const lines = text.split("\n").map((line) => line.replace(/\s{1,200}$/, ""));
  let n = 0;
  let steps = 0;
  const next = () => {
    while (n < lines.length && /^\s{0,200}(?:#|$|---|%)/.test(lines[n])) n++;
    return n < lines.length ? lines[n].search(/[^ ]/) : -1;
  };
  const literal = (indent) => {
    const rows = [];
    for (; n < lines.length && (!lines[n] || lines[n].search(/[^ ]/) > indent); n++)
      rows.push(lines[n].trim());
    return rows.join("\n");
  };
  const block = async (depth) => {
    const indent = next();
    const isList = YAML_ITEM.test(lines[n].slice(indent));
    const found = isList ? [] : plain();
    while (next() === indent) {
      if (++steps % 500 === 0) await breathe();
      const row = lines[n].slice(indent);
      if (isList !== YAML_ITEM.test(row)) break;
      if (isList) {
        const rest = row.slice(1).trimStart();
        if (rest && keyOf(rest)[0] !== undefined && depth < DEEPEST) {
          lines[n] = " ".repeat(lines[n].length - rest.length) + rest; // the first key is on the same line as the dash
          found.push(await block(depth + 1));
        } else {
          n++;
          found.push(
            rest ? scalar(rest) : next() > indent && depth < DEEPEST ? await block(depth + 1) : null,
          );
        }
        continue;
      }
      const [key, rest] = keyOf(row);
      n++;
      if (key === undefined) continue;
      if (/^[|>][+-]?\d?$/.test(rest)) found[key] = literal(indent);
      else if (rest) found[key] = scalar(rest);
      else {
        const deeper = next();
        found[key] =
          depth < DEEPEST &&
          (deeper > indent || (deeper === indent && YAML_ITEM.test(lines[n].slice(indent))))
            ? await block(depth + 1)
            : null;
      }
    }
    return found;
  };
  let root;
  while (next() >= 0) {
    const before = n;
    const found = await block(0);
    root = isMap(root) && isMap(found) ? Object.assign(root, found) : (root ?? found);
    if (n === before) n++;
  }
  return root ?? plain();
}

/** "key: value" -> [key, value] */
function keyOf(row) {
  const quote = row[0] === '"' || row[0] === "'" ? row[0] : "";
  const end = quote
    ? row.indexOf(quote, 1) + 1
    : row.endsWith(":") && !row.includes(": ")
      ? row.length - 1
      : row.indexOf(": ");
  if (end < 1 || row[end] !== ":" || (row[end + 1] ?? " ") !== " ") return [];
  return [quote ? row.slice(1, end - 1) : row.slice(0, end).trim(), row.slice(end + 1).trim()];
}

function scalar(text) {
  let i = 0;
  const skip = () => {
    while (text[i] === " " || text[i] === ",") i++;
  };
  const read = (depth) => {
    skip();
    const c = text[i];
    if (c === '"' || c === "'") {
      const end = text.indexOf(c, i + 1);
      const inner = text.slice(i + 1, end < 0 ? text.length : end);
      i = end < 0 ? text.length : end + 1;
      return inner;
    }
    if ((c === "[" || c === "{") && depth < DEEPEST) {
      const found = c === "[" ? [] : plain();
      const close = c === "[" ? "]" : "}";
      for (i++; skip(), i < text.length && text[i] !== close;) {
        const before = i;
        const item = read(depth + 1);
        if (c === "[") found.push(item);
        else {
          while (text[i] === " " || text[i] === ":") i++;
          found[word(item)] = text[i] === "," || text[i] === close ? null : read(depth + 1);
        }
        if (i === before) i++;
      }
      i++;
      return found;
    }
    const stop = depth ? text.slice(i).search(/[,\]}]|:(?: |$)/) : text.slice(i).search(/ #/);
    const bare = text.slice(i, stop < 0 ? text.length : i + stop).trim();
    i = stop < 0 ? text.length : i + stop;
    return bare === "true" ? true : bare === "false" ? false : bare === "null" || bare === "~" ? null : bare;
  };
  return read(0);
}

/** Parses JSON with comments and trailing commas, as used by bun and many config files. */
export function readJsonc(text) {
  const parts = [];
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') for (i++; i < text.length && text[i] !== '"'; i++) text[i] === "\\" && i++;
    else if (text[i] === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) {
      const close = text[i + 1] === "/" ? endOfLine(text, i) : text.indexOf("*/", i + 2) + 2;
      parts.push(text.slice(from, i));
      from = close < 2 ? text.length : close;
      i = from - 1;
    } else if (text[i] === ",") {
      if (/^,(?:\s|\/\/[^\n]{0,300}\n|\/\*[^*]{0,300}\*\/){0,300}[}\]]/.test(text.slice(i, i + 1200)))
        (parts.push(text.slice(from, i)), (from = i + 1));
    }
  }
  return JSON.parse(parts.join("") + text.slice(from).replace(/^\ufeff/, ""));
}

const json = (text) => {
  try {
    return map(JSON.parse(text.replace(/^\ufeff/, "")));
  } catch {
    return {};
  }
};

/** Finds the elements called `name` in an XML text and returns their content and attributes. */
function xmlElements(text, name) {
  const found = [];
  const opens = new RegExp(`<${name}(?=[\\s/>])([^<>]{0,2000})>`, "g");
  for (let hit; (hit = opens.exec(text)) && found.length < 20_000;) {
    const isEmpty = hit[1].endsWith("/");
    const end = isEmpty ? opens.lastIndex : text.indexOf(`</${name}>`, opens.lastIndex);
    if (end < 0) break;
    found.push({
      inner: isEmpty ? "" : text.slice(opens.lastIndex, end),
      attributes: Object.fromEntries(
        [...hit[1].matchAll(/([\w.:-]{1,80})\s{0,9}=\s{0,9}["']([^"'<>]{0,500})["']/g)].map(
          ([, key, value]) => [key, value],
        ),
      ),
    });
    opens.lastIndex = end;
  }
  return found;
}
const xmlText = (text, name) => xmlElements(text, name)[0]?.inner.trim() ?? "";
function withoutXmlComments(text) {
  const parts = [];
  let from = 0;
  for (let at; (at = text.indexOf("<!--", from)) >= 0;) {
    parts.push(text.slice(from, at));
    from = text.indexOf("-->", at) < 0 ? text.length : text.indexOf("-->", at) + 3;
  }
  return parts.join("") + text.slice(from);
}

// ------------------------------------------------------------- parsers
// Each gives { packages: Map(key -> { name, version, needs, dev? }), roots, devRoots, loose }:
// what the project asks for itself, and entries without an exact version.

const graph = () => ({ packages: new Map(), roots: [], devRoots: [], loose: [] });
const add = (found, name, version, needs = [], more = {}) =>
  found.packages.set(more.key ?? `${name}@${version}`, { name, version, needs, ...more });

const NPM_KINDS = ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"];
const splitAt = (id) => [id.slice(0, id.lastIndexOf("@")), id.slice(id.lastIndexOf("@") + 1)];

function packageLock(text, near) {
  const found = graph();
  const lock = JSON.parse(text);
  const entries = map(lock.packages);
  /** Resolves a package the way Node does: next to the one that requires it, then in the folders above. */
  const resolve = (from, name) => {
    for (
      let at = from;
      ;
      at = at.includes("/node_modules/") ? at.slice(0, at.lastIndexOf("/node_modules/")) : ""
    ) {
      const key = `${at && `${at}/`}node_modules/${name}`;
      if (entries[key]) return entries[key].link ? entries[key].resolved : key;
      if (!at) return undefined;
    }
  };
  const all = (from, kinds) =>
    kinds.flatMap((kind) =>
      Object.keys(map(entries[from]?.[kind]))
        .map((name) => resolve(from, name))
        .filter(Boolean),
    );
  for (const [key, entry] of Object.entries(entries)) {
    if (!key.includes("node_modules/")) {
      found.roots.push(...all(key, NPM_KINDS.slice(0, 3)));
      found.devRoots.push(...all(key, ["devDependencies"]));
    } else if (word(entry?.version) && !entry.link)
      add(
        found,
        word(entry.name) || key.slice(key.lastIndexOf("node_modules/") + 13),
        entry.version,
        all(key, NPM_KINDS.slice(0, 3)),
        { key, dev: Boolean(entry.dev), foreign: /^(?:git|file:)/.test(word(entry.resolved)) },
      );
  }
  if (lock.packages) return found;

  const walk = (entry, at, depth) => {
    for (const [name, one] of Object.entries(map(entry.dependencies))) {
      if (!isMap(one) || !word(one.version)) continue;
      const key = `${at}/${name}`;
      add(
        found,
        /^npm:/.test(one.version) ? splitAt(one.version.slice(4))[0] : name,
        /^npm:/.test(one.version) ? splitAt(one.version)[1] : one.version,
        Object.keys(map(one.requires)).map((need) => ({ from: key, need })),
        { key, dev: Boolean(one.dev), foreign: /[:/]/.test(one.version) },
      );
      if (depth < DEEPEST) walk(one, key, depth + 1);
    }
  };
  walk(lock, "", 0);
  const outward = ({ from, need }) => {
    for (let at = from; ; at = at.slice(0, at.lastIndexOf("/")))
      if (found.packages.has(`${at}/${need}`) || !at) return `${at}/${need}`;
  };
  for (const entry of found.packages.values()) entry.needs = entry.needs.map(outward);
  const manifest = json(near("package.json"));
  found.roots = Object.keys({ ...map(manifest.dependencies), ...map(manifest.optionalDependencies) }).map(
    (name) => `/${name}`,
  );
  found.devRoots = Object.keys(map(manifest.devDependencies)).map((name) => `/${name}`);
  return found;
}

async function yarnLock(text, near, breathe) {
  const found = graph();
  const bySpec = new Map();
  const manifest = json(near("package.json"));
  const asks = (kinds) =>
    kinds.flatMap((kind) => Object.entries(map(manifest[kind])).map(([name, range]) => `${name}@${range}`));
  if (/^__metadata:/m.test(text)) {
    const lock = await readYaml(text, breathe);
    const inside = []; // the dependencies of this project's workspaces
    for (const [specs, entry] of Object.entries(lock)) {
      if (!isMap(entry) || !word(entry.resolution)) continue;
      const needs = Object.entries({ ...map(entry.dependencies) }).map(([name, range]) => `${name}@${range}`);
      const at = entry.resolution.indexOf("@", 1);
      const [name, where] = [entry.resolution.slice(0, at), entry.resolution.slice(at + 1)];
      if (where.startsWith("workspace:")) {
        inside.push(...needs);
        continue;
      }
      const key = entry.resolution;
      add(found, name, word(entry.version), needs, { key, foreign: !where.startsWith("npm:") });
      for (const spec of specs.split(", ")) bySpec.set(spec, key).set(spec.replace("@npm:", "@"), key);
    }
    found.devRoots = asks(["devDependencies"]);
    found.roots = inside.filter((spec) => !found.devRoots.includes(spec.replace("@npm:", "@")));
  } else {
    let entry;
    let inNeeds = false;
    for (const row of text.split("\n")) {
      if (/^\S.*:$/.test(row) && !row.startsWith("#")) {
        const specs = row
          .slice(0, -1)
          .split(", ")
          .map((spec) => spec.replace(/^"|"$/g, ""));
        const alias = specs[0].match(/@npm:(.+)@/)?.[1];
        entry = { name: alias ?? splitAt(specs[0])[0], specs, needs: [] };
        inNeeds = false;
      } else if (entry && /^ {2}version /.test(row)) {
        const version = row.slice(10).replace(/^"|"$/g, "");
        const key = `${entry.name}@${version}`;
        add(found, entry.name, version, entry.needs, {
          key,
          foreign: /^(?:git|https?:|file:)/.test(entry.specs[0].slice(entry.name.length + 1)),
        });
        for (const spec of entry.specs) bySpec.set(spec, key);
      } else if (/^ {2}\w+:$/.test(row)) inNeeds = /ependencies:$/.test(row);
      else if (entry && inNeeds && /^ {4}\S/.test(row)) {
        const [, name, range] = row.match(/^ {4}"?([^\s"]{1,300})"? "?([^"]{0,300})"?$/) ?? [];
        if (name) entry.needs.push(`${name}@${range}`);
      }
    }
    found.roots = asks(["dependencies", "optionalDependencies"]);
    found.devRoots = asks(["devDependencies"]);
  }
  const known = (spec) => bySpec.get(spec) ?? spec;
  for (const entry of found.packages.values()) entry.needs = entry.needs.map(known);
  found.roots = found.roots.map(known);
  found.devRoots = found.devRoots.map(known);
  return found;
}

/** "/a/1.0.0_b@2", "/a@1.0.0(b@2)" and "a@1.0.0" all name version 1.0.0 of a. */
function pnpmName(key) {
  const id = key.replace(/^\//, "").replace(/\(.*$/, "");
  if (id.indexOf("@", 1) > 0 && !/^@?[^@]+\/\d/.test(id)) return splitAt(id);
  const parts = id.split("/");
  const version = parts.pop().replace(/_.*$/, "");
  return [parts.join("/"), version];
}

async function pnpmLock(text, near, breathe) {
  const found = graph();
  const lock = await readYaml(text, breathe);
  const old = Number.parseFloat(word(lock.lockfileVersion)) < 6;
  const target = (name, value) => {
    const version = word(isMap(value) ? value.version : value);
    if (!version || /^(?:link|file|workspace):/.test(version)) return undefined;
    if (version.startsWith("/") || (/^@?[^@()]+@\d/.test(version) && !old)) return version.replace(/^\//, ""); // an alias names the real package
    return old ? `${name}/${version}` : `${name}@${version}`;
  };
  const all = (entry, kinds) =>
    kinds.flatMap((kind) =>
      Object.entries(map(entry?.[kind]))
        .map(([name, value]) => target(name, value))
        .filter(Boolean),
    );
  for (const importer of Object.values(lock.importers ?? { ".": lock })) {
    found.roots.push(...all(importer, ["dependencies", "optionalDependencies"]));
    found.devRoots.push(...all(importer, ["devDependencies"]));
  }
  for (const [key, entry] of Object.entries({ ...map(lock.packages), ...map(lock.snapshots) })) {
    const [name, version] = pnpmName(key);
    if (!name || !version) continue;
    if (lock.snapshots && !(key in lock.snapshots)) continue; // `snapshots` lists the same package again, with its dependencies
    add(
      found,
      name,
      word(map(entry).version) || version,
      all(entry, ["dependencies", "optionalDependencies"]),
      {
        key: key.replace(/^\//, ""),
        foreign: /^(?:https?|git|file)|[:/]/.test(version),
        ...(typeof entry?.dev === "boolean" && { dev: entry.dev }),
      },
    );
  }
  return found;
}

function bunLock(text) {
  const found = graph();
  const lock = readJsonc(text);
  const entries = map(lock.packages);
  const resolve = (from, name) => {
    for (let at = from; at; at = at.includes("/") ? at.slice(0, at.lastIndexOf("/")) : "")
      if (entries[`${at}/${name}`]) return `${at}/${name}`;
    return name;
  };
  for (const [key, entry] of Object.entries(entries)) {
    if (!Array.isArray(entry) || !word(entry[0])) continue;
    const [name, version] = [
      entry[0].slice(0, entry[0].indexOf("@", 1)),
      entry[0].slice(entry[0].indexOf("@", 1) + 1),
    ];
    if (/^workspace:/.test(version)) continue;
    const about = map(entry.find(isMap));
    add(
      found,
      name.replace(/^npm:/, ""),
      version.replace(/^npm:/, ""),
      NPM_KINDS.slice(0, 3).flatMap((kind) =>
        Object.keys(map(about[kind])).map((need) => resolve(key, need)),
      ),
      { key, foreign: /[:/]/.test(version.replace(/^npm:/, "")) },
    );
  }
  for (const space of Object.values(map(lock.workspaces))) {
    found.roots.push(...NPM_KINDS.slice(0, 3).flatMap((kind) => Object.keys(map(space?.[kind]))));
    found.devRoots.push(...Object.keys(map(space?.devDependencies)));
  }
  return found;
}

/** Python treats Foo_Bar, foo.bar and foo-bar as one name. */
const pythonName = (name) => name.toLowerCase().replace(/[-_.]{1,20}/g, "-");
const nameIn = (requirement) =>
  pythonName(word(requirement).match(/^\s{0,20}([A-Za-z\d][\w.-]{0,200})/)?.[1] ?? "");

function requirements(text, near, breathe, name) {
  const found = graph();
  const isDev = /(?:^|[-_.])(?:dev|develop|development|tests?|testing|lint|ci|docs?)(?:[-_.]|$)/i.test(
    base(name),
  ); // the boundaries keep "latest" from matching "test"
  // A requirements file can include others. Those with a usual name are read separately.
  const whole = (list, depth) =>
    list.replace(/^\s{0,20}(?:-r|--requirement)[ =]{1,9}([^\s#]{1,200}).{0,200}$/gm, (_, other) =>
      depth > 3 || lockFormat(path.posix.join(folderOf(name), other)) ? "" : whole(near(other), depth + 1),
    );
  let last;
  for (const raw of whole(text, 0)
    .replace(/\\\r?\n/g, " ")
    .split("\n")) {
    const via = raw.match(/^\s{4,8}#\s{1,9}(?:via\s{1,9})?([\w.-]{1,100})\s{0,9}$/)?.[1];
    if (via && last && via !== "via") {
      const parent = pythonName(via);
      last.by.push(parent);
      continue;
    }
    if (/^\s{4,8}#\s{1,9}(?:via\s{1,9})?-r /.test(raw) && last) last.isAsked = true;
    const row = raw.replace(/(?:^|\s)#.{0,2000}$/, "").trim();
    if (!row || row.startsWith("-")) continue;
    const [, given, , version] =
      row.match(
        /^([A-Za-z\d][\w.-]{0,200})\s{0,9}(\[[^\]]{0,200}\])?\s{0,9}={2,3}\s{0,9}([\w.!+-]{1,100})(?=[\s;,]|$)/,
      ) ?? [];
    if (!version) {
      if (nameIn(row)) found.loose.push(row.split(/\s*[;#]/)[0].slice(0, 80));
      continue;
    }
    last = { by: [], isAsked: false };
    add(found, pythonName(given), version, [], { key: pythonName(given), ...last, told: last });
  }
  for (const [key, entry] of found.packages) {
    for (const parent of entry.told.by) found.packages.get(parent)?.needs.push(key);
    if (!entry.told.by.some((parent) => found.packages.has(parent)) || entry.told.isAsked)
      (isDev ? found.devRoots : found.roots).push(key);
  }
  return found;
}

async function pipfileLock(text, near, breathe) {
  const found = graph();
  const lock = JSON.parse(text);
  const manifest = await readToml(near("Pipfile"), breathe);
  for (const [part, asked, isDev] of [
    ["default", "packages", false],
    ["develop", "dev-packages", true],
  ]) {
    for (const [name, entry] of Object.entries(map(lock[part])))
      if (word(entry?.version))
        add(found, pythonName(name), entry.version.replace(/^=+/, ""), [], {
          key: pythonName(name),
          dev: isDev,
        });
    (isDev ? found.devRoots : found.roots).push(...Object.keys(map(manifest[asked])).map(pythonName));
  }
  return found;
}

/** The direct dependencies in a pyproject.toml: [names, names for development] */
async function pythonAsks(near, breathe) {
  const { project, tool, "dependency-groups": groups } = await readToml(near("pyproject.toml"), breathe);
  const poetry = map(map(tool).poetry);
  const normal = [
    ...list(map(project).dependencies).map(nameIn),
    ...Object.values(map(map(project)["optional-dependencies"])).flatMap((extra) => list(extra).map(nameIn)),
    ...Object.keys(map(poetry.dependencies)).map(pythonName),
  ];
  const dev = [
    ...Object.values(map(groups)).flatMap((group) => list(group).map(nameIn)),
    ...Object.values(map(poetry.group)).flatMap((group) =>
      Object.keys(map(group?.dependencies)).map(pythonName),
    ),
    ...Object.keys(map(poetry["dev-dependencies"])).map(pythonName),
    ...list(map(map(tool).uv)["dev-dependencies"]).map(nameIn),
    ...Object.values(map(map(map(tool).pdm)["dev-dependencies"])).flatMap((group) => list(group).map(nameIn)),
  ];
  return [normal.filter((name) => name && name !== "python"), dev.filter(Boolean)];
}

async function pythonLock(text, near, breathe) {
  const found = graph();
  const lock = await readToml(text, breathe);
  for (const entry of [...list(lock.package), ...list(lock.packages)]) {
    const name = pythonName(word(entry.name));
    if (!name) continue;
    const needs = Array.isArray(entry.dependencies)
      ? entry.dependencies.map((need) => (isMap(need) ? pythonName(word(need.name)) : nameIn(need)))
      : Object.keys(map(entry.dependencies)).map(pythonName);
    const source = map(entry.source);
    if (source.virtual ?? source.editable ?? source.workspace ?? (source.directory && lock.version === 1)) {
      found.roots.push(
        ...needs,
        ...Object.values(map(entry["optional-dependencies"])).flatMap((extra) =>
          list(extra).map((need) => pythonName(word(need?.name))),
        ),
      );
      found.devRoots.push(
        ...Object.values(map(entry["dev-dependencies"])).flatMap((group) =>
          list(group).map((need) => pythonName(word(need?.name))),
        ),
      );
      continue;
    }
    const isDev =
      entry.category === "dev" ||
      (Array.isArray(entry.groups) && !entry.groups.some((group) => group === "main" || group === "default"));
    const known = found.packages.has(name) ? `${name}@${word(entry.version)}` : name; // the same package can be listed once per Python version
    if (word(entry.version))
      add(found, name, word(entry.version), needs, {
        key: known,
        foreign: Boolean(source.git ?? source.url ?? source.path),
        ...((entry.category || entry.groups) && { dev: isDev }),
      });
  }
  if (!found.roots.length && !found.devRoots.length)
    [found.roots, found.devRoots] = await pythonAsks(near, breathe);
  return found;
}

async function cargoLock(text, near, breathe, name, manifests = []) {
  const found = graph();
  const entries = list((await readToml(text, breathe)).package).filter(
    (entry) => word(entry.name) && word(entry.version),
  );
  const versions = new Map();
  for (const entry of entries) versions.set(entry.name, [...(versions.get(entry.name) ?? []), entry.version]);
  const target = (need) => {
    const [own, version] = word(need).split(" ");
    return `${own}@${version ?? versions.get(own)?.[0]}`;
  };
  // Cargo.lock does not show what is only needed for tests, but the manifests do.
  const [normal, dev] = [new Set(), new Set()];
  for (const manifest of manifests) {
    const read = await readToml(manifest, breathe);
    for (const part of [read, ...Object.values(map(read.target)).map(map)]) {
      for (const [kind, names] of [
        ["dependencies", normal],
        ["build-dependencies", normal],
        ["dev-dependencies", dev],
      ])
        for (const [own, value] of Object.entries(map(part[kind]))) names.add(word(value?.package) || own);
    }
  }
  for (const { name: own, version, source, dependencies } of entries) {
    const needs = list(dependencies).map(target);
    if (source) add(found, own, version, needs, { foreign: !word(source).includes("index") });
    else
      for (const need of needs)
        (dev.has(splitAt(need)[0]) && !normal.has(splitAt(need)[0]) ? found.devRoots : found.roots).push(
          need,
        );
  }
  return found;
}

function goMod(text, near) {
  const found = graph();
  const replaced = new Map();
  const rows = text.split("\n").map((row) => row.trim());
  let part = "";
  for (const row of rows) {
    if (/^\w+ \($/.test(row)) part = row.split(" ")[0];
    else if (row === ")") part = "";
    else {
      const [, first, rest] = part ? [row, part, row] : (row.match(/^(\w+)\s{1,9}(.{1,1000})$/) ?? []);
      const [from, to] = first === "replace" ? rest.split("=>").map((side) => side.trim().split(/\s+/)) : [];
      if (to) replaced.set(from[0], to);
      if (first === "go" || first === "toolchain")
        add(found, "stdlib", rest.replace(/^go/, "").trim(), [], { key: "stdlib", isTool: true });
      if (first !== "require") continue;
      const [, name, version, note = ""] =
        rest.match(/^(\S{1,300})\s{1,9}v(\S{1,200})(?:\s{1,9}\/\/\s{0,9}(.{0,200}))?$/) ?? [];
      if (!name) continue;
      add(found, name, version.replace("+incompatible", ""), [], { key: name });
      if (!note.includes("indirect")) found.roots.push(name);
    }
  }
  for (const [name, [other, version]] of replaced) {
    if (!found.packages.has(name)) continue;
    if (version) Object.assign(found.packages.get(name), { name: other, version: version.replace(/^v/, "") });
    else found.packages.delete(name); // replaced by a local folder
  }
  // Before Go 1.17, go.mod listed only the direct dependencies. go.sum has the others.
  const [, minor] = text.match(/^go 1\.(\d+)/m) ?? [];
  if (!minor || +minor < 17) {
    for (const row of near("go.sum").split("\n")) {
      const [, name, version] = row.match(/^(\S{1,300}) v([^\s/]{1,200}) h1:/) ?? [];
      if (name && !found.packages.has(name))
        add(found, name, version.replace("+incompatible", ""), [], { key: name });
    }
  }
  return found;
}

function gemfileLock(text, near) {
  const found = graph();
  let part = "";
  let last;
  for (const row of text.split("\n")) {
    if (/^[A-Z]/.test(row)) part = row.trim();
    const [, space, name, version] = row.match(/^( {2,6})([\w.-]{1,200})!?(?: \(([^)]{1,200})\))?$/) ?? [];
    if (!name) continue;
    if (part === "DEPENDENCIES") found.roots.push(name);
    else if (space.length === 4 && version) {
      last = [];
      add(
        found,
        name,
        version.replace(/-(?:x86|x64|arm|aarch|java|ruby|universal|mingw|mswin|jruby).{0,60}$/, ""),
        last,
        { key: name, foreign: part !== "GEM" },
      );
    } else if (space.length === 6) last?.push(name);
  }
  const dev = [
    ...near("Gemfile").matchAll(
      /^\s{0,20}group[ (]{1,3}([^\n]{1,200}?)\)?\s{1,5}do\s{0,5}$([\s\S]{0,10000}?)^\s{0,20}end\b/gm,
    ),
  ]
    .filter(([, groups]) => !/production|default/.test(groups))
    .flatMap(([, , inner]) =>
      [...inner.matchAll(/^\s{0,20}gem[ (]{1,3}["']([\w.-]{1,200})["']/gm)].map(([, name]) => name),
    );
  found.devRoots = found.roots.filter((name) => dev.includes(name));
  found.roots = found.roots.filter((name) => !dev.includes(name));
  return found;
}

function composerLock(text, near) {
  const found = graph();
  const lock = JSON.parse(text);
  const manifest = json(near("composer.json"));
  for (const [part, isDev] of [
    ["packages", false],
    ["packages-dev", true],
  ]) {
    for (const entry of list(lock[part]))
      if (word(entry?.name) && word(entry.version))
        add(
          found,
          entry.name.toLowerCase(),
          entry.version.replace(/^v(?=\d)/, ""),
          Object.keys(map(entry.require)).map((need) => need.toLowerCase()),
          { key: entry.name.toLowerCase(), dev: isDev, foreign: /^dev-/.test(entry.version) },
        );
  }
  found.roots = Object.keys(map(manifest.require)).map((name) => name.toLowerCase());
  found.devRoots = Object.keys(map(manifest["require-dev"])).map((name) => name.toLowerCase());
  return found;
}

function mavenPom(text) {
  const found = graph();
  const pom = withoutXmlComments(text);
  const properties = Object.fromEntries(
    [
      ...xmlElements(pom, "properties")
        .map(({ inner }) => inner)
        .join("\n")
        .matchAll(/<([\w.-]{1,200})>([^<]{0,300})<\/\1>/g),
    ].map(([, key, value]) => [key, value.trim()]),
  );
  const outer = pom.replace(
    /<(dependencies|dependencyManagement|build|profiles|parent)>[\s\S]{0,2000000}?<\/\1>/g,
    "",
  );
  const parent = xmlElements(pom, "parent")[0]?.inner ?? "";
  const own = {
    version: xmlText(outer, "version") || xmlText(parent, "version"),
    groupId: xmlText(outer, "groupId") || xmlText(parent, "groupId"),
  };
  const fill = (value, depth = 0) =>
    depth > 5
      ? value
      : value.replace(
          /\$\{([\w.-]{1,200})\}/g,
          (all, key) =>
            (key.startsWith("project.") || key.startsWith("pom.")
              ? own[key.split(".").pop()]
              : properties[key]) ?? all,
        );
  const managed = new Map();
  const inManagement = xmlElements(pom, "dependencyManagement")
    .map(({ inner }) => inner)
    .join("\n");
  const read = (part) =>
    xmlElements(part, "dependency").map(({ inner }) => {
      const outside = inner.replace(/<exclusions>[\s\S]{0,20000}?<\/exclusions>/g, "");
      return {
        name: `${fill(xmlText(outside, "groupId"))}:${fill(xmlText(outside, "artifactId"))}`,
        version: fill(fill(xmlText(outside, "version"))),
        scope: xmlText(outside, "scope"),
      };
    });
  for (const { name, version } of read(inManagement)) managed.set(name, version);
  for (const { name, version: given, scope } of read(
    pom.replace(/<dependencyManagement>[\s\S]{0,2000000}?<\/dependencyManagement>/g, ""),
  )) {
    const version = given || managed.get(name) || "";
    if (!version || /[${[(,]/.test(version)) {
      found.loose.push(`${name}${version ? ` ${version}` : ""}`);
      continue;
    }
    add(found, name, version, [], { key: name });
    (scope === "test" ? found.devRoots : found.roots).push(name);
  }
  if (parent && xmlText(parent, "artifactId"))
    (add(
      found,
      `${xmlText(parent, "groupId")}:${xmlText(parent, "artifactId")}`,
      xmlText(parent, "version"),
      [],
      { key: "parent" },
    ),
      found.roots.push("parent"));
  return found;
}

function gradleLock(text) {
  const found = graph();
  for (const row of text.split("\n")) {
    const [, name, version, where] =
      row.trim().match(/^([\w.-]{1,200}:[\w.-]{1,200}):([^=\s]{1,100})=(.{0,5000})$/) ?? [];
    if (name) add(found, name, version, [], { dev: where.split(",").every((one) => /test/i.test(one)) });
  }
  return found;
}

async function gradleCatalog(text, near, breathe) {
  const found = graph();
  const { versions, libraries } = await readToml(text, breathe);
  for (const entry of Object.values(map(libraries))) {
    const [group, artifact, inline] = isMap(entry)
      ? [...(word(entry.module) || `${word(entry.group)}:${word(entry.name)}`).split(":")]
      : word(entry).split(":");
    const version =
      inline ?? (isMap(entry?.version) ? word(map(versions)[entry.version.ref]) : word(entry?.version));
    if (!artifact) continue;
    if (/^\d[\w.-]*$/.test(version))
      (add(found, `${group}:${artifact}`, version, [], { key: `${group}:${artifact}` }),
        found.roots.push(`${group}:${artifact}`));
    else found.loose.push(`${group}:${artifact}`);
  }
  return found;
}

function gradleBuild(text) {
  const found = graph();
  for (const [, how, name, version] of text.matchAll(
    /\b(\w{0,60}(?:mplementation|api|ompileOnly|untimeOnly|compile|kapt|ksp|classpath))[ (]{1,3}["']([\w.-]{1,200}:[\w.-]{1,200}):([^"'$\s:@]{1,100})/g,
  )) {
    if (!/^\d[\w.-]*$/.test(version)) continue;
    add(found, name, version, [], { key: name });
    (/^(?:test|androidTest)/.test(how) ? found.devRoots : found.roots).push(name);
  }
  return found;
}

function nugetLock(text) {
  const found = graph();
  for (const frame of Object.values(map(JSON.parse(text).dependencies))) {
    for (const [name, entry] of Object.entries(map(frame))) {
      if (entry?.type === "Project" || !word(entry?.resolved)) continue;
      add(found, name, entry.resolved, Object.keys(map(entry.dependencies)), { key: name });
      if (entry.type === "Direct") found.roots.push(name);
    }
  }
  return found;
}

function csproj(text) {
  const found = graph();
  const project = withoutXmlComments(text);
  const property = (value) =>
    value.replace(/\$\(([\w.]{1,100})\)/g, (all, key) => xmlText(project, key) || all);
  const packages = [
    ...xmlElements(project, "PackageReference"),
    ...xmlElements(project, "PackageVersion"),
    ...xmlElements(project, "GlobalPackageReference"),
    ...xmlElements(project, "package"),
  ];
  for (const { attributes, inner } of packages) {
    const name = attributes.Include ?? attributes.Update ?? attributes.id;
    if (!name) continue;
    const version = property(
      attributes.Version ?? attributes.version ?? attributes.VersionOverride ?? xmlText(inner, "Version"),
    ).replace(/^\[|\]$/g, "");
    if (/^\d[\w.+-]*$/.test(version))
      (add(found, name, version, [], { key: name }),
        (attributes.PrivateAssets === "all" || attributes.developmentDependency === "true"
          ? found.devRoots
          : found.roots
        ).push(name));
    else found.loose.push(`${name}${version ? ` ${version}` : ""}`);
  }
  return found;
}

function mixLock(text, near) {
  const found = graph();
  for (const [, key, name, version, rest] of text.matchAll(
    /^\s{0,9}"([\w.-]{1,200})":\s{0,9}\{:hex,\s{0,9}:"?([\w.-]{1,200})"?,\s{0,9}"([^"]{1,100})"([^\n]{0,20000})/gm,
  ))
    add(
      found,
      name,
      version,
      [...rest.matchAll(/\{:(\w{1,200}), "/g)].map(([, need]) => need),
      { key },
    );
  const manifest = near("mix.exs");
  for (const [, name, rest] of manifest.matchAll(/\{:(\w{1,200}),([^}\n]{0,500})\}/g))
    (/only:\s{0,9}\[?(?::dev|:test)/.test(rest) && !rest.includes(":prod")
      ? found.devRoots
      : found.roots
    ).push(name);
  return found;
}

async function pubspecLock(text, near, breathe) {
  const found = graph();
  for (const [name, entry] of Object.entries(map((await readYaml(text, breathe)).packages))) {
    if (!word(entry?.version) || entry.source === "sdk") continue;
    add(found, name, word(entry.version), [], {
      key: name,
      dev: entry.dependency === "direct dev",
      foreign: entry.source !== "hosted",
    });
    if (/^direct/.test(word(entry.dependency)))
      (entry.dependency === "direct dev" ? found.devRoots : found.roots).push(name);
  }
  return found;
}

function swiftResolved(text) {
  const found = graph();
  const lock = JSON.parse(text);
  for (const pin of list(lock.pins ?? lock.object?.pins)) {
    const name = word(pin?.location ?? pin?.repositoryURL)
      .replace(/^(?:https?:\/\/|ssh:\/\/|git@)(?:[^@/]{1,100}@)?/, "")
      .replace(/^([^/:]{1,200}):/, "$1/")
      .replace(/\.git$/, "")
      .toLowerCase();
    if (name && word(pin.state?.version)) add(found, name, pin.state.version, [], { key: name });
    else if (name) found.loose.push(name);
  }
  return found;
}

/**
 * File names, the ecosystem as OSV calls it, and the parser. A manifest is only used if
 * there is no lockfile next to it.
 */
const FORMATS = [
  [/^(?:package-lock|npm-shrinkwrap)\.json$/, "npm", packageLock],
  [/^yarn\.lock$/, "npm", yarnLock],
  [/^pnpm-lock\.yaml$/, "npm", pnpmLock],
  [/^bun\.lock$/, "npm", bunLock],
  [/^Pipfile\.lock$/, "PyPI", pipfileLock],
  [/^(?:poetry|uv|pdm)\.lock$|^pylock(?:\.[\w-]+)?\.toml$/, "PyPI", pythonLock],
  [/^[\w.-]{0,60}requirements[\w.-]{0,60}\.txt$/, "PyPI", requirements],
  [/^Cargo\.lock$/, "crates.io", cargoLock],
  [/^go\.mod$/, "Go", goMod],
  [/^(?:Gemfile|gems)\.(?:lock|locked)$/, "RubyGems", gemfileLock],
  [/^composer\.lock$/, "Packagist", composerLock],
  [/^pom\.xml$/, "Maven", mavenPom],
  [/^(?:buildscript-)?gradle\.lockfile$/, "Maven", gradleLock],
  [/^[\w.-]{0,60}\.versions\.toml$/, "Maven", gradleCatalog],
  [/^build\.gradle(?:\.kts)?$/, "Maven", gradleBuild, "gradle.lockfile"],
  [/^packages\.lock\.json$/, "NuGet", nugetLock],
  [
    /\.(?:cs|fs|vb)proj$|^Directory\.Packages\.props$|^packages\.config$/,
    "NuGet",
    csproj,
    "packages.lock.json",
  ],
  [/^mix\.lock$/, "Hex", mixLock],
  [/^pubspec\.lock$/, "Pub", pubspecLock],
  [/^Package\.resolved$/, "SwiftURL", swiftResolved],
];
const base = (name) => name.slice(name.lastIndexOf("/") + 1);
const folderOf = (name) => (name.includes("/") ? name.slice(0, name.lastIndexOf("/") + 1) : "");
const lockFormat = (name) =>
  FORMATS.find(([shape]) => shape.test(base(name))) ??
  (/(?:^|\/)requirements\/[\w.-]{1,60}\.txt$/.test(name)
    ? FORMATS.find(([, , read]) => read === requirements)
    : undefined);
/** Manifests that need a lockfile to know the versions, and the names of these lockfiles. */
const NEEDS_LOCK = [
  [
    "package.json",
    ["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"],
  ],
  ["Cargo.toml", ["Cargo.lock"]],
  ["composer.json", ["composer.lock"]],
  ["Gemfile", ["Gemfile.lock"]],
  ["mix.exs", ["mix.lock"]],
  ["pubspec.yaml", ["pubspec.lock"]],
  ["pyproject.toml", ["poetry.lock", "uv.lock", "pdm.lock", "requirements.txt"]],
];

/**
 * All packages below a path.
 * -> { files: [{ name, count }], packages: [{ ecosystem, name, version, direct, dev, via,
 * file, foreign }], loose, failed, without }
 */
export async function readPackages(
  folder,
  { place = ".", breathe = async () => {}, signal, isTest = () => false } = {},
) {
  const all = [];
  for await (const { name, size } of folder.files({ from: place })) {
    signal?.throwIfAborted();
    if (lockFormat(name) || NEEDS_LOCK.some(([manifest]) => manifest === base(name)))
      all.push({ name, size });
  }
  const names = new Set(all.map(({ name }) => name));
  const result = { files: [], packages: [], loose: [], failed: [], without: [], inTests: [] };
  for (const { name, size } of all) {
    signal?.throwIfAborted();
    const [, ecosystem, read, better] = lockFormat(name) ?? [];
    if (isTest(name) && all.length > 1) {
      if (read) result.inTests.push(name);
      continue;
    }
    if (!read) {
      const locks = NEEDS_LOCK.find(([manifest]) => manifest === base(name))[1];
      // In a workspace, the lockfile is in a folder further up.
      const isLocked = [...parents(folderOf(name))].some((dir) =>
        locks.some((lock) => names.has(dir + lock)),
      );
      if (!isLocked) result.without.push(name);
      continue;
    }
    if (better && names.has(folderOf(name) + better)) continue;
    if (size > 30_000_000) {
      result.failed.push(`${name}: too large`);
      continue;
    }
    try {
      const near = (other) => folder.textOr(folderOf(name) + other);
      const manifests =
        read === cargoLock
          ? all
              .filter((other) => base(other.name) === "Cargo.toml" && other.name.startsWith(folderOf(name)))
              .slice(0, 500)
              .map((other) => folder.textOr(other.name))
          : [];
      const found = settle(
        await read(
          folder.text(name, { max: 30_000_000 }).replaceAll("\r\n", "\n"),
          near,
          breathe,
          name,
          manifests,
        ),
      );
      result.files.push({ name, ecosystem, count: found.length });
      for (const entry of found) result.packages.push({ ecosystem, file: name, ...entry });
      result.loose.push(...found.loose.map((entry) => `${entry} (${name})`));
    } catch (error) {
      signal?.throwIfAborted();
      result.failed.push(`${name}: ${error.message.slice(0, 120)}`);
    }
    await breathe();
  }
  return result;
}

/**
 * The direct dependencies in a manifest: [{ name, version, dev }]. The versions are ranges
 * as written there.
 */
export async function asksFor(name, text, breathe) {
  const own = base(name);
  const take = (entries, dev = false) =>
    Object.entries(map(entries)).map(([key, value]) => ({
      name: key,
      version: word(isMap(value) ? value.version : value),
      dev,
    }));
  const python = (rows, dev = false) =>
    list(rows)
      .filter((row) => nameIn(row))
      .map((row) => ({
        name: nameIn(row),
        version: row.match(/[=~<>!]{1,3}\s{0,3}([\d.*]{1,40})/)?.[1] ?? "",
        dev,
      }));
  if (own === "package.json")
    return [...take(json(text).dependencies), ...take(json(text).devDependencies, true)];
  if (own === "composer.json") return [...take(json(text).require), ...take(json(text)["require-dev"], true)];
  if (own === "pubspec.yaml") {
    const read = await readYaml(text, breathe);
    return [...take(read.dependencies), ...take(read.dev_dependencies, true)];
  }
  if (own === "Cargo.toml") {
    const read = await readToml(text, breathe);
    return [
      ...take(read.dependencies),
      ...take(map(read.workspace).dependencies),
      ...take(read["dev-dependencies"], true),
    ].filter(({ version }) => version);
  }
  if (own === "pyproject.toml") {
    const { project, tool, "dependency-groups": groups } = await readToml(text, breathe);
    return [
      ...python(map(project).dependencies),
      ...take(map(map(tool).poetry).dependencies),
      ...Object.values(map(groups)).flatMap((group) =>
        python(
          list(group).filter((row) => typeof row === "string"),
          true,
        ),
      ),
    ];
  }
  if (own === "Gemfile")
    return [
      ...text.matchAll(/^\s{0,20}gem[ (]{1,3}["']([\w.-]{1,200})["'](?:,\s{0,9}["']([^"'\n]{1,60})["'])?/gm),
    ].map(([, gem, version = ""]) => ({ name: gem, version }));
  if (own === "mix.exs")
    return [...text.matchAll(/\{:(\w{1,200}),\s{0,9}"([^"\n]{1,60})"/g)].map(([, dependency, version]) => ({
      name: dependency,
      version,
    }));
  if (own === "Package.swift")
    return [
      ...text.matchAll(
        /\.package\([^)\n]{0,200}github\.com\/([\w./-]{1,200}?)(?:\.git)?"[^)\n]{0,60}?"?(\d[\d.]{0,30})/g,
      ),
    ].map(([, dependency, version]) => ({ name: dependency.toLowerCase(), version }));
  if (own === "setup.py" || own === "Pipfile")
    return python(
      [
        ...text.matchAll(
          /^\s{0,20}["']?([A-Za-z][\w.-]{0,100}(?:\[[^\]\n]{0,60}\])?\s{0,3}(?:[=~<>!]{1,3}\s{0,3}["']?[\d.*]{1,40})?)["']?\s{0,3}(?:,|=|$)/gm,
        ),
      ].map(([, row]) => row),
    );
  const [, , read] = lockFormat(name) ?? [];
  if (![requirements, goMod, mavenPom, gradleBuild, gradleCatalog, csproj].includes(read)) return [];
  const found = await read(text, () => "", breathe, name);
  return [...found.packages.values()]
    .filter((entry) => !entry.isTool)
    .map(({ name: own, version }) => ({ name: own, version }))
    .concat(found.loose.map((row) => ({ name: row.split(/[\s=<>~!]/)[0], version: "" })));
}

function* parents(dir) {
  for (let at = dir; ; at = folderOf(at.slice(0, -1))) {
    yield at;
    if (!at) return;
  }
}

/**
 * Determines which packages are direct, which are only for development, and which package
 * pulled in the others.
 */
function settle({ packages, roots, devRoots, loose }) {
  const seen = new Map(); // key -> { via, dev }
  for (const [start, dev] of [
    [roots, false],
    [devRoots, true],
  ]) {
    let level = [...new Set(start)].filter((key) => packages.has(key) && !seen.has(key));
    for (const key of level) seen.set(key, { via: [], dev });
    while (level.length) {
      const next = [];
      for (const key of level) {
        for (const need of packages.get(key).needs) {
          if (!packages.has(need) || seen.has(need)) continue;
          seen.set(need, { via: [...seen.get(key).via.slice(0, 5), packages.get(key).name], dev });
          next.push(need);
        }
      }
      level = next;
    }
  }
  const hasRoots = roots.length + devRoots.length > 0;
  const found = [...packages]
    .filter(([, entry]) => entry.version)
    .map(([key, { name, version, dev, foreign, needs }]) => ({
      name,
      version,
      direct: hasRoots ? seen.get(key)?.via.length === 0 : undefined,
      via: seen.get(key)?.via ?? [],
      dev: dev ?? seen.get(key)?.dev ?? false,
      foreign: Boolean(foreign),
      needs: needs
        .map((need) => packages.get(need))
        .filter(Boolean)
        .map((need) => `${need.name}@${need.version}`),
    }));
  found.loose = loose;
  return found;
}

// --------------------------------------------------------------- names

const encode = (text) => encodeURIComponent(text).replaceAll("%2F", "/").replaceAll("%3A", ":");
const PURL = {
  npm: "npm",
  PyPI: "pypi",
  "crates.io": "cargo",
  Go: "golang",
  RubyGems: "gem",
  Packagist: "composer",
  Maven: "maven",
  NuGet: "nuget",
  Hex: "hex",
  Pub: "pub",
  SwiftURL: "swift",
};
/** The package URL (purl), a format that all tools understand: pkg:npm/lodash@4.17.21 */
export const purlOf = ({ ecosystem, name, version }) =>
  `pkg:${PURL[ecosystem]}/${encode(ecosystem === "Maven" ? name.replace(":", "/") : name)}@${encode(version)}`;

/** Compares two versions: below 0 if `b` is newer. Good enough for real version numbers. */
export function compareVersions(a, b) {
  const [left, right] = [a, b].map(
    (version) =>
      String(version)
        .replace(/^v/, "")
        .split("+")[0]
        .match(/\d{1,15}|[a-z]{1,40}/gi) ?? [],
  );
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const [x, y] = [left[i], right[i]];
    if (x === y) continue;
    // 1.0.0-beta comes before 1.0.0, and 1.0.1 after it.
    if (x === undefined) return /^\d/.test(y) ? (Number(y) ? -1 : 0) : 1;
    if (y === undefined) return /^\d/.test(x) ? (Number(x) ? 1 : 0) : -1;
    if (/^\d/.test(x) !== /^\d/.test(y)) return /^\d/.test(x) ? 1 : -1;
    const difference = /^\d/.test(x) ? Number(x) - Number(y) : x < y ? -1 : 1;
    if (difference) return difference;
  }
  return 0;
}
