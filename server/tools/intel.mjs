// Known vulnerabilities: what public databases say about a CVE number, a package or a
// product. Only the name that is looked up leaves this computer, never code.
import { setTimeout as sleep } from "node:timers/promises";
import { scoreVector, severityOf } from "../cvss.mjs";
import { readWeakness } from "../cwe.mjs";
import { No, breather } from "../reach.mjs";
import { block, count, list, some, tidy } from "./recon.mjs";

const DAY = 86_400_000;
const OSV = "https://api.osv.dev/v1";
const CVE = /CVE-\d{4}-\d{4,7}/;
const GHSA = /GHSA(?:-[23456789cfghjmpqrvwx]{4}){3}/i;

/**
 * The parts of the context that this pack needs. Its lookUp() accepts only JSON or "not
 * found" (undefined), so an error page is not mistaken for "nothing known".
 */
const careful = ({ app, signal, lookUp }) => ({
  app,
  signal,
  readText: lookUp,
  async lookUp(url, options) {
    const answer = await lookUp(url, options);
    if (answer === null || !["object", "undefined"].includes(typeof answer))
      throw new Error(`${new URL(url).hostname} sent something that cannot be read.`);
    return answer;
  },
});

/** Returns a required field of an answer. "Not found" stays undefined; a missing field is an error. */
function partOf(answer, key) {
  if (answer === undefined) return undefined;
  if (answer[key] == null)
    throw new Error("The service sent something that cannot be read. Try again later.");
  return answer[key];
}

/** The entries of a list that are objects. Anything else that a service put there is dropped. */
const objects = (value) => list(value).filter((entry) => entry && typeof entry === "object");

/** A vulnerability has several ids. The CVE number is the best known. */
const cveOf = ({ id, aliases }) =>
  [id, ...list(aliases)].map((name) => CVE.exec(String(name))?.[0]).find(Boolean);

// ------------------------------------------------------------- versions

const EARLY = /^(?:a|alpha|b|beta|c|canary|cr|dev|ea|m|milestone|next|nightly|pre|preview|rc|snapshot)$/;

function partsOf(version) {
  // The part after a "+" is build metadata for most packages, but for Debian and Ubuntu it is
  // the revision of the fix.
  const parts = [
    ...String(version)
      .slice(0, 200)
      .toLowerCase()
      .replace(/^v(?=\d)|\+(?!(?:deb|ubuntu|esm|nmu|dfsg|ds|b|really|rpi)[\d.]).*$/gs, "")
      .matchAll(/(\d{1,15})|([a-z]{1,20})/g),
  ].slice(0, 20);
  return parts.map(([word, number], n) =>
    number
      ? { weight: Number(number), word: "" }
      : { weight: EARLY.test(word) && (word.length > 1 || parts[n + 1]?.[1]) ? -1 : 0.5, word },
  );
}

/**
 * Compares like a - b. "beta" comes before its release and other letters after it, as in
 * OpenSSL: 1.0-rc1 < 1.0 < 1.0a.
 */
export function compareVersions(a, b) {
  const [left, right] = [partsOf(a), partsOf(b)];
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const [x, y] = [left[i] ?? { weight: 0, word: "" }, right[i] ?? { weight: 0, word: "" }];
    if (x.weight !== y.weight) return x.weight - y.weight;
    if (x.word !== y.word) return x.word < y.word ? -1 : 1;
  }
  return 0;
}
const isStable = (version) => !partsOf(version).some(({ weight }) => weight < 0);

/**
 * Whether a version is in a vulnerable range { from, after, before, last }. -> true, false,
 * or undefined if that cannot be decided
 */
function isIn({ from, after, before, last }, version) {
  const known = [from, after, before, last].filter((edge) => edge !== undefined);
  if (!known.length || known.some((edge) => !/\d/.test(edge) || /\s/.test(edge))) return undefined;
  if (from !== undefined && compareVersions(version, from) < 0) return false;
  if (after !== undefined && compareVersions(version, after) <= 0) return false;
  if (before !== undefined) return compareVersions(version, before) < 0;
  return last === undefined || compareVersions(version, last) <= 0;
}

function sayRange({ from, before, last, only }) {
  if (only !== undefined) return `${only}`;
  const start = from && from !== "0" ? `from ${from}` : "";
  if (before) return `${start} before ${before}`.trim();
  if (last) return `${start} up to ${last}`.trim();
  return start ? `${start} on, no fix listed` : "all versions, no fix listed";
}

/** OSV lists in order where a vulnerability was introduced and where it was fixed. */
function rangesOf(affected) {
  const out = [];
  for (const { type, events } of objects(affected?.ranges)) {
    if (type === "GIT") continue; // commit hashes are of no use in an answer
    for (const event of list(events)) {
      if (event?.introduced !== undefined) out.push({ from: String(event.introduced) });
      else if (event?.fixed && out.length) out.at(-1).before = String(event.fixed);
      else if (event?.last_affected && out.length) out.at(-1).last = String(event.last_affected);
    }
  }
  return out;
}

const NOTHING = /^(?:0|n\/a|unspecified|unknown|all|\*|-|)$/i;
/** CVE records use a different format for ranges: a start, an end, and status changes in between. */
function rangesInRecord({ versions }) {
  const broken = objects(versions).filter(
    (entry) => entry.status === "affected" && entry.versionType !== "git",
  );
  return broken.flatMap(({ version, lessThan, lessThanOrEqual, changes }) => {
    const from = NOTHING.test(version ?? "") ? "0" : tidy(version, 150);
    const isOpen = [lessThan, lessThanOrEqual].some((edge) => /\*/.test(edge ?? ""));
    const end =
      lessThan && !isOpen
        ? { before: tidy(lessThan, 60) }
        : lessThanOrEqual && !isOpen
          ? { last: tidy(lessThanOrEqual, 60) }
          : undefined;
    const steps = objects(changes).filter((change) => change.at);
    if (!steps.length)
      return !end && !isOpen && from !== "0" ? { only: from, from, last: from } : { from, ...end };
    const ranges = [{ from }];
    for (const { at, status } of steps) {
      if (status === "affected") ranges.push({ from: tidy(at, 60) });
      else ranges.at(-1).before ??= tidy(at, 60);
    }
    if (!ranges.at(-1).before) Object.assign(ranges.at(-1), end);
    return ranges;
  });
}

// ------------------------------------------------------------- severity

/** The base score of a CVSS 3 vector, calculated as in the specification. */
export function scoreV3(vector) {
  const m = Object.fromEntries(
    vector
      .split("/")
      .slice(1)
      .map((part) => part.split(":")),
  );
  const changed = m.S === "C";
  const weigh = (table, key) => table[key] ?? NaN;
  const loss = (key) => 1 - weigh({ H: 0.56, L: 0.22, N: 0 }, m[key]);
  const reach =
    8.22 *
    weigh({ N: 0.85, A: 0.62, L: 0.55, P: 0.2 }, m.AV) *
    weigh({ L: 0.77, H: 0.44 }, m.AC) *
    weigh(changed ? { N: 0.85, L: 0.68, H: 0.5 } : { N: 0.85, L: 0.62, H: 0.27 }, m.PR) *
    weigh({ N: 0.85, R: 0.62 }, m.UI);
  const lost = 1 - loss("C") * loss("I") * loss("A");
  const impact = changed ? 7.52 * (lost - 0.029) - 3.25 * (lost - 0.02) ** 15 : 6.42 * lost;
  if (Number.isNaN(impact + reach)) return undefined;
  return impact <= 0
    ? 0
    : Math.ceil(Math.round(Math.min((changed ? 1.08 : 1) * (impact + reach), 10) * 100_000) / 10_000) / 10;
}

/** -> { score, severity, vector }, or undefined if the vector cannot be scored */
function readVector(vector) {
  try {
    const score = /^CVSS:3\.[01]\//.test(vector)
      ? scoreV3(vector)
      : /^CVSS:4\.0\//.test(vector)
        ? scoreVector(vector).score
        : undefined;
    return score === undefined
      ? undefined
      : { score, severity: severityOf(score), vector: tidy(vector, 200) };
  } catch {
    return undefined;
  }
}
const WORDS = { critical: 9.5, high: 8, moderate: 5.5, medium: 5.5, low: 2.5 }; // for databases that only give a word

/** The scores in a CVE record or an NVD answer, newest CVSS version first. */
function scoresIn(metrics) {
  const found = list(metrics).flatMap((metric) =>
    Object.entries(metric ?? {})
      .filter(([key]) => /^cvss/i.test(key))
      .map(([, value]) => value?.cvssData ?? value),
  );
  const newest = found
    .filter((data) => Number.isFinite(data?.baseScore))
    .sort((a, b) => String(b.version).localeCompare(String(a.version)));
  const severity = ({ version, baseScore }) =>
    version === "2.0" && baseScore >= 9 ? "high" : severityOf(baseScore); // CVSS 2 had no "critical"
  return newest.map((data) => ({
    score: data.baseScore,
    severity: severity(data),
    vector: tidy(data.vectorString, 200),
  }));
}

// ------------------------------------------------ exploited, and how likely

const KEV = [
  "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json",
  "https://raw.githubusercontent.com/cisagov/kev-data/develop/known_exploited_vulnerabilities.json",
]; // the second one is CISA's own mirror
const KEV_FILE = "cache/exploited.json";

const readExploited = (entry) => ({
  cve: entry.cveID,
  vendor: tidy(entry.vendorProject),
  product: tidy(entry.product),
  name: tidy(entry.vulnerabilityName, 200),
  about: tidy(entry.shortDescription, 600),
  action: tidy(entry.requiredAction, 400),
  added: tidy(entry.dateAdded, 10),
  due: tidy(entry.dueDate, 10),
  ransomware: entry.knownRansomwareCampaignUse === "Known",
});

/** CISA's list of vulnerabilities that are exploited in the wild, cached for a day. -> { at, list } */
async function exploited({ app, lookUp, signal }) {
  let kept;
  try {
    kept = app.store.read(KEV_FILE);
  } catch {
    // The cached file is damaged and will be downloaded again.
  }
  const usable = Array.isArray(kept?.list);
  if (usable && Math.abs(Date.now() - kept.at) < DAY) return kept;
  for (const address of KEV) {
    const answer = await lookUp(address).catch(() => signal?.throwIfAborted());
    const entries = list(answer?.vulnerabilities).filter((entry) => CVE.test(entry?.cveID));
    if (!entries.length) continue;
    const fresh = { at: Date.now(), list: entries.map(readExploited) };
    app.store.write(KEV_FILE, fresh);
    return fresh;
  }
  if (usable) return kept; // an outdated list is better than none
  throw new Error("CISA's list of exploited vulnerabilities cannot be reached.");
}

/**
 * The probability of attacks in the next 30 days, from the EPSS model of FIRST. -> Map of
 * CVE -> { chance, rank }
 */
async function chances(lookUp, cves) {
  const out = new Map();
  for (let i = 0; i < Math.min(cves.length, 300); i += 100) {
    const answer = await lookUp(
      `https://api.first.org/data/v1/epss?cve=${cves.slice(i, i + 100).join(",")}&limit=100`,
    );
    for (const { cve, epss, percentile } of objects(partOf(answer, "data")))
      if (epss && [epss, percentile].every((part) => part >= 0 && part <= 1))
        out.set(cve, { chance: Number(epss), rank: Number(percentile) });
  }
  return out;
}

const percent = (part) =>
  part >= 0.1 ? `${Math.round(part * 100)}%` : part >= 0.001 ? `${(part * 100).toFixed(1)}%` : "under 0.1%";
const LIKELY = [
  [0.5, "very likely"],
  [0.1, "likely"],
  [0.01, "possible"],
  [0, "unlikely"],
];
const sayChance = ({ chance, rank }) =>
  `${percent(chance)} in the next 30 days, so ${LIKELY.find(([from]) => chance >= from)[1]} (EPSS, more than ${Math.floor(rank * 100)}% of all CVEs)`;

// -------------------------------------------------------------- one CVE

function readId(given) {
  const id = String(given).trim();
  if (/^CVE-\d{4}-\d{4,7}$/i.test(id)) return id.toUpperCase();
  if (new RegExp(`^${GHSA.source}$`, "i").test(id)) return `GHSA${id.slice(4).toLowerCase()}`;
  if (/^[A-Za-z]{2,20}(?:-[A-Za-z0-9.:]{1,30}){1,5}$/.test(id) && /\d/.test(id) && !/^CVE/i.test(id))
    return id;
  throw new No(
    `"${tidy(id, 60)}" is not a number of a vulnerability. It looks like CVE-2021-44228 or GHSA-jfh8-c2jp-5v3q.`,
  );
}

// A kind of link, how databases tag it, and what its URL looks like.
const LINKS = [
  [
    "advisory",
    /vendor-advisory|third-party-advisory|^advisory$/i,
    /\/advisories\/|\/security\/(?:advisor|bulletin)|security-tracker|\/dsa-\d|\/usn-\d/i,
  ],
  ["fix", /^patch$|^fix$/i, /\/commit\/|\/pull\/\d|\/merge_requests\/\d/i],
  ["exploit", /^exploit$|^evidence$/i, /exploit-db\.com|packetstorm/i],
];

/** The links of all databases without duplicates, the useful kinds first. */
function linksOf(references) {
  const kinds = new Map([...LINKS.map(([kind]) => [kind, []]), ["more", []]]);
  const seen = new Set();
  for (const { url, type, tags } of references) {
    if (!/^https?:\/\//.test(url) || seen.has(url) || seen.size > 300) continue;
    seen.add(url);
    const words = [type, ...list(tags)].filter(Boolean);
    const [kind] = LINKS.find(
      ([, tag, address]) => words.some((word) => tag.test(word)) || address.test(url),
    ) ?? ["more"];
    kinds.get(kind).push(tidy(url, 250));
  }
  return [...kinds].flatMap(([kind, urls]) =>
    urls.slice(0, kind === "more" ? 2 : 4).map((url) => (kind === "more" ? url : `${kind}: ${url}`)),
  );
}

const weaknessOf = (cwe) => {
  try {
    const { cwe: id, weakness, owasp } = readWeakness(cwe);
    return `${id} ${weakness}${owasp ? ` (OWASP ${owasp})` : ""}`;
  } catch {
    return cwe; // retired numbers have no name
  }
};

const isMalware = ({ id, summary }) => /^MAL-/.test(id) || /^Malicious (?:package|code)/i.test(summary ?? "");
/** Removes the Markdown from an advisory. */
const plain = (text) =>
  String(text ?? "")
    .slice(0, 6000)
    .replace(/_-=[^=]{0,80}=-_|^\s{0,3}(?:#{1,6}|-{3,})(?=\s|$)|\*\*|`{1,3}/gm, "")
    .replace(/\]\[\d{1,3}\]|\]\([^)\s]{1,300}\)/g, "]");

/** The packages of an OSV entry with their vulnerable versions, one line each. */
const packagesIn = (entry) =>
  [
    ...Map.groupBy(
      objects(entry?.affected).filter((affected) => affected.package?.name),
      ({ package: { ecosystem, name } }) => `${ecosystem} ${name}`,
    ),
  ].map(([name, entries]) => {
    const ranges = entries
      .flatMap(rangesOf)
      .sort((a, b) => compareVersions(a.from, b.from))
      .map(sayRange);
    const single = entries.flatMap(({ versions }) => list(versions)).map(String);
    return `${tidy(name, 120)}: ${
      ranges.length
        ? some(
            [...new Set(ranges)].map((range) => tidy(range, 100)),
            6,
            "; ",
          )
        : single.length
          ? some(
              single.map((version) => tidy(version, 40)),
              8,
            )
          : "versions not listed"
    }`;
  });

const productsIn = (record) =>
  objects(record?.containers?.cna?.affected).flatMap((product) => {
    const ranges = rangesInRecord(product).map(sayRange);
    const name = tidy(
      [product.vendor, product.product ?? product.packageName]
        .filter((part) => part && !/^n\/a$/i.test(part))
        .join(" "),
      120,
    );
    return name && ranges.length
      ? [
          `${name}: ${some(
            ranges.map((range) => tidy(range, 160)),
            6,
            "; ",
          )}`,
        ]
      : [];
  });

/** CISA's own assessment of a CVE (SSVC): whether it is exploited, and whether that can be automated. */
function ssvcOf(record) {
  const options = list(record?.containers?.adp)
    .flatMap((adp) => list(adp?.metrics))
    .map((metric) => metric?.other)
    .find((other) => other?.type === "ssvc")?.content?.options;
  const said = Object.assign({}, ...objects(options));
  return (
    said.Exploitation &&
    `CISA's assessment: ${{ none: "no exploitation known", poc: "example code for an attack is public", active: "it is being exploited" }[said.Exploitation] ?? tidy(said.Exploitation, 40)}, attacks can${said.Automatable === "yes" ? "" : "not"} be automated`
  );
}

const sayAttacks = ({ added, due, action, ransomware }) =>
  `EXPLOITED NOW: attackers use it. On CISA's list since ${added}; US agencies had to act by ${due}${ransomware ? ". Used for ransomware" : ""}. ${action}`;

// ------------------------------------------------------------- packages

const ECOSYSTEMS = [
  "npm",
  "PyPI",
  "crates.io",
  "Go",
  "Maven",
  "RubyGems",
  "Packagist",
  "NuGet",
  "Hex",
  "Pub",
  "GitHub Actions",
  "Debian",
  "Ubuntu",
  "Alpine",
  "Rocky Linux",
  "AlmaLinux",
  "Red Hat",
  "openSUSE",
  "SUSE",
  "Wolfi",
  "Chainguard",
  "Android",
  "Linux",
  "SwiftURL",
  "CRAN",
  "Hackage",
  "Bitnami",
  "ConanCenter",
  "Julia",
];
const NICKNAMES = {
  node: "npm",
  nodejs: "npm",
  yarn: "npm",
  pnpm: "npm",
  javascript: "npm",
  python: "PyPI",
  pip: "PyPI",
  rust: "crates.io",
  cargo: "crates.io",
  crates: "crates.io",
  golang: "Go",
  java: "Maven",
  gradle: "Maven",
  ruby: "RubyGems",
  gem: "RubyGems",
  gems: "RubyGems",
  php: "Packagist",
  composer: "Packagist",
  dotnet: "NuGet",
  ".net": "NuGet",
  "c#": "NuGet",
  elixir: "Hex",
  dart: "Pub",
  flutter: "Pub",
  swift: "SwiftURL",
  rhel: "Red Hat",
  actions: "GitHub Actions",
};

function readEcosystem(given) {
  const [name, release] = String(given).trim().split(/:(.*)/s);
  const known =
    NICKNAMES[name.toLowerCase()] ?? ECOSYSTEMS.find((entry) => entry.toLowerCase() === name.toLowerCase());
  if (!known || (release !== undefined && !/^[\w. :-]{1,40}$/.test(release)))
    throw new No(
      `"${tidy(given, 40)}" is not an ecosystem known here. Use ${ECOSYSTEMS.slice(0, 8).join(", ")}, or a distribution such as Debian:12. Leave it out for servers and other products.`,
    );
  return release === undefined
    ? known
    : `${known}:${known === "Alpine" ? release.replace(/^(?=\d)/, "v") : release}`;
}

const readVersion = (given) => {
  const version = String(given ?? "").trim();
  if (version && (!/^[\w.+~:-]{1,80}$/.test(version) || !/\d/.test(version)))
    throw new No(`"${tidy(version, 40)}" is not a version.`);
  return version || undefined;
};

/**
 * "nginx 1.18.0", "OpenSSH_8.2p1 Ubuntu-4", "Apache/2.4.49 (Unix)" or "lodash@4.17.15" ->
 * [name, version]. In package names, "/v2" is not a version.
 */
export const splitName = (text, isPackage) =>
  (isPackage
    ? /^(\S{1,200}?)[ @]v?(\d\S{0,60})$/
    : /^(.{1,80}?)[ /@_-]v?(\d{1,10}(?:\.\w{1,20}){1,6})(?:[ (;,-].{0,200})?$/
  )
    .exec(text)
    ?.slice(1) ?? [text];

/**
 * All OSV entries for a package, merged per vulnerability.
 * -> { entries: [{ id, cve, title, score, severity, fixed, isMalware }], more: the list was
 * too long }
 */
async function inOsv({ lookUp }, { ecosystem, name, version }) {
  const wanted = ecosystem === "PyPI" ? name.toLowerCase().replace(/[-_.]+/g, "-") : name;
  const question = {
    package: { name: wanted, ecosystem },
    ...(version && { version: ecosystem === "Go" ? version.replace(/^v/, "") : version }),
  };
  const all = [];
  let next;
  for (let page = 0; page < 6 && (next || !page); page++) {
    const answer = await lookUp(`${OSV}/query`, {
      json: { ...question, ...(next && { page_token: next }) },
    }).catch((error) => {
      throw / 400\.$/.test(error.message)
        ? new No(`OSV does not understand "${tidy(name, 80)}" in ${ecosystem}. Check the spelling.`)
        : error;
    });
    // An empty object means that nothing is known. Any other answer without a list is an error.
    if (!answer || (!answer.vulns && Object.keys(answer).length))
      throw new Error(
        "OSV, the database of holes in packages, sent something that cannot be read. Try again later.",
      );
    all.push(...objects(answer.vulns));
    next = answer.next_page_token;
  }
  const same = Map.groupBy(
    all.filter((entry) => typeof entry.id === "string" && !entry.withdrawn),
    (entry) => cveOf(entry) ?? entry.id,
  );
  const entries = [...same].map(([key, entries]) =>
    describeEntries(key, entries, { ecosystem, wanted, version }),
  );
  return { entries, more: Boolean(next) };
}

/** Merges the entries that different databases have for one vulnerability. */
function describeEntries(key, entries, { ecosystem, wanted, version }) {
  const best = entries.find(({ id }) => GHSA.test(id)) ?? entries[0]; // GitHub has the clearest title
  const [vector] = entries
    .flatMap(({ severity }) => objects(severity))
    .map(({ score }) => readVector(score))
    .filter(Boolean);
  const word = String(best.database_specific?.severity ?? "").toLowerCase();
  const named = entries
    .flatMap(({ affected }) => list(affected))
    .filter((affected) => String(affected?.package?.name).toLowerCase() === wanted.toLowerCase());
  const here = named.filter((affected) => affected.package.ecosystem === ecosystem); // Debian 13 may have different fixes than Debian 12
  const ranges = (here.length ? here : named).flatMap(rangesOf);
  const fixes = ranges
    .filter((range) => range.before && (!version || compareVersions(range.before, version) > 0))
    .sort((a, b) => compareVersions(a.before, b.before));
  return {
    id: tidy(best.id, 60),
    cve: CVE.test(key) ? key : undefined,
    title: tidy(best.summary || plain(best.details), 180),
    score: vector?.score,
    weight: vector?.score ?? WORDS[word] ?? 0,
    severity: vector?.severity ?? (WORDS[word] ? word : "unrated"),
    fixed: (version ? (fixes.find((range) => isIn(range, version)) ?? fixes[0]) : fixes.at(-1))?.before,
    last: ranges.find((range) => range.last && !range.before)?.last,
    isMalware: entries.some(isMalware),
  };
}

// ------------------------------------------------------------- products

const NVD = "https://services.nvd.nist.gov/rest/json/cves/2.0?noRejected&";
const FULL_PAGE = 2000;
// Names that servers use for themselves -> the words to search for, and their names in NVD's
// catalogue (vendor:product). Without search words, too many unrelated entries would match.
const PRODUCTS = {
  apache: ["apache http server", "apache:http_server"],
  httpd: ["apache http server", "apache:http_server"],
  "apache httpd": ["apache http server", "apache:http_server"],
  "apache http server": ["apache http server", "apache:http_server"],
  nginx: ["nginx", "f5:nginx", "f5:nginx_open_source"],
  iis: [
    "internet information services",
    "microsoft:internet_information_services",
    "microsoft:internet_information_server",
  ],
  "microsoft iis": [
    "internet information services",
    "microsoft:internet_information_services",
    "microsoft:internet_information_server",
  ],
  tomcat: ["tomcat", "apache:tomcat"],
  "apache tomcat": ["tomcat", "apache:tomcat"],
  jetty: ["jetty", "eclipse:jetty"],
  php: ["", "php:php"],
  openssh: ["openssh", "openbsd:openssh"],
  openssl: ["openssl", "openssl:openssl"],
  mysql: ["mysql server", "oracle:mysql", "oracle:mysql_server"],
  mariadb: ["mariadb", "mariadb:mariadb"],
  postgres: ["postgresql", "postgresql:postgresql"],
  postgresql: ["postgresql", "postgresql:postgresql"],
  redis: ["redis", "redis:redis"],
  mongodb: ["mongodb", "mongodb:mongodb"],
  elasticsearch: ["elasticsearch", "elastic:elasticsearch"],
  exchange: ["exchange server", "microsoft:exchange_server"],
  "microsoft exchange": ["exchange server", "microsoft:exchange_server"],
  weblogic: ["weblogic", "oracle:weblogic_server"],
  "oracle weblogic": ["weblogic", "oracle:weblogic_server"],
  jenkins: ["", "jenkins:jenkins"],
  gitlab: ["gitlab", "gitlab:gitlab"],
  wordpress: ["", "wordpress:wordpress"],
  drupal: ["", "drupal:drupal"],
  joomla: ["", "joomla:joomla\\!"],
  confluence: ["confluence", "atlassian:confluence_data_center", "atlassian:confluence_server"],
  jira: ["jira", "atlassian:jira_data_center", "atlassian:jira_server"],
  vsftpd: ["vsftpd", "vsftpd_project:vsftpd"],
  proftpd: ["proftpd", "proftpd:proftpd"],
  exim: ["exim", "exim:exim"],
  samba: ["samba", "samba:samba"],
  bind: ["isc bind", "isc:bind"],
  "node.js": ["", "nodejs:node.js"],
  "linux kernel": ["", "linux:linux_kernel"],
};
const simple = (text) =>
  String(text)
    .toLowerCase()
    .replace(/\\(.)/g, "$1")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** The products of an NVD entry with their vulnerable versions. -> [{ product: "f5:nginx", ranges }] */
function productsOf(cve) {
  const catalogue = list(cve.configurations)
    .flatMap((entry) => list(entry?.nodes))
    .flatMap((node) => list(node?.cpeMatch))
    .filter((match) => match?.vulnerable)
    .map((match) => {
      const [, , , vendor, product, version, update] = String(match.criteria).split(/(?<!\\):/);
      const {
        versionStartIncluding: from = "0",
        versionStartExcluding: after,
        versionEndExcluding: before,
        versionEndIncluding: last,
      } = match;
      const only = /^[*-]?$/.test(version ?? "")
        ? undefined
        : version.replace(/\\(.)/g, "$1") + (/^[*-]?$/.test(update ?? "") ? "" : update);
      return {
        product: `${vendor}:${product}`,
        range: only ? { only, from: only, last: only } : version === "-" ? {} : { from, after, before, last },
      };
    });
  const reported = objects(cve.affected)
    .flatMap((entry) => objects(entry.affectedData))
    .flatMap((entry) => {
      const ranges = rangesInRecord(entry);
      return (ranges.length ? ranges : [{}]).map((range) => ({
        product: `${tidy(entry.vendor, 60)}:${tidy(entry.product ?? entry.packageName, 80)}`,
        range,
      }));
    });
  return [...catalogue, ...reported];
}

/** Whether an entry is about this product and this version. -> { state: "hit", "other product", "unclear" or undefined, product, fixed, ranges } */
function judge(cve, { names, words, version }) {
  const isSame = ({ product }) =>
    names.includes(simple(product)) ||
    simple(product.split(":")[1]) === words.join(" ") ||
    simple(product) === words.join(" ");
  const about = productsOf(cve).filter(
    (entry) => isSame(entry) || words.every((word) => ` ${simple(entry.product)} `.includes(` ${word} `)),
  );
  const fits = about.map((entry) => ({
    ...entry,
    same: isSame(entry),
    fit: version ? isIn(entry.range, version) : true,
  }));
  const hits = fits.filter(({ fit }) => fit).sort((a, b) => b.same - a.same);
  const [first] = hits;
  if (first)
    return {
      state: first.same ? "hit" : "other product",
      product: first.product,
      fixed: hits.find(({ range }) => range.before)?.range.before,
      last: hits.find(({ range }) => range.last && !range.only)?.range.last,
    };
  return about.length && fits.every(({ fit }) => fit === false) ? {} : { state: "unclear" };
}

async function askNvd({ lookUp }, question) {
  try {
    const answer = await lookUp(`${NVD}${question}&resultsPerPage=${FULL_PAGE}`, { timeout: 60_000 });
    partOf(answer, "totalResults");
    return answer; // undefined if NVD does not accept the query
  } catch (error) {
    if (!/ 403\.| 429\.| 503\.|pause/.test(error.message)) throw error;
    throw new Error(
      "NVD, the US vulnerability database, turned the question away. Without a key it answers only 5 questions in 30 seconds. Try again in half a minute, or name the ecosystem if it is a package.",
    );
  }
}

/**
 * Everything NVD has about a product. Its catalogue is exact but far behind. Its text search
 * also finds new entries but ignores versions, so those are compared here.
 * -> { hits, others, unclear, notes }
 */
async function inNvd(context, { name, version }) {
  const [words, ...names] = PRODUCTS[name.toLowerCase()] ?? [name];
  const catalogue = (names.length ? names : [`*:${simple(name).replaceAll(" ", "_")}`]).map(
    (product) => `virtualMatchString=${encodeURIComponent(`cpe:2.3:*:${product}`)}`,
  );
  const entries = new Map();
  const notes = [];
  const take = (answer) => {
    for (const { cve } of objects(answer?.vulnerabilities)) if (CVE.test(cve?.id)) entries.set(cve.id, cve);
  };
  if (version) {
    const at = encodeURIComponent(version.replace(/p\d+$/, "")); // the catalogue has no "8.2p1"
    for (const product of catalogue) {
      const answer = await askNvd(
        context,
        `${product}&versionStart=${at}&versionStartType=including&versionEnd=${at}&versionEndType=including`,
      );
      if (!answer) notes.push("NVD's catalogue does not understand this name or version.");
      if (answer?.totalResults > FULL_PAGE)
        notes.push(
          `NVD's catalogue has ${answer.totalResults} entries for this. Only the first ${FULL_PAGE} were compared.`,
        );
      take(answer);
    }
  }
  if (words) {
    const question = `keywordSearch=${encodeURIComponent(words.replace(/[^\w.+# -]+/g, " ").trim())}`;
    let answer = await askNvd(context, question);
    if (!answer?.totalResults) {
      await sleep(1500, undefined, { signal: context.signal });
      answer = await askNvd(context, question); // it sometimes returns no results by mistake
    }
    if (answer?.totalResults > FULL_PAGE)
      notes.push(
        `${answer.totalResults} entries mention "${tidy(words, 60)}", too many to compare. Only NVD's catalogue was used, which lacks many new ones.`,
      );
    else take(answer);
    if (!answer?.totalResults && entries.size)
      notes.push("NVD's search by words gave nothing, which happens by mistake. New entries may be missing.");
  } else
    notes.push(
      "Only NVD's catalogue was used, which lacks many new entries, because the name is too common to search for.",
    );
  if (!version && !entries.size) {
    if (notes.length) throw new No(`Too many entries mention "${tidy(name, 60)}". Give the version too.`);
    take(await askNvd(context, catalogue[0]));
  }

  const wanted = { names: names.map(simple), words: simple(words || name).split(" "), version };
  const breathe = breather();
  const found = { hits: [], others: [], unclear: [], notes };
  for (const cve of entries.values()) {
    await breathe();
    const { state, ...where } = judge(cve, wanted);
    const [best] = scoresIn(
      Object.entries(cve.metrics ?? {}).flatMap(([key, values]) =>
        list(values).map((value) => ({ [key]: value })),
      ),
    );
    const entry = {
      id: cve.id,
      cve: cve.id,
      title: tidy(objects(cve.descriptions).find(({ lang }) => lang === "en")?.value, 160),
      score: best?.score,
      weight: best?.score ?? 0,
      severity: best?.severity ?? "unrated",
      ...where,
    };
    if (state) found[{ hit: "hits", "other product": "others", unclear: "unclear" }[state]].push(entry);
  }
  return found;
}

/** Adds whether each entry is exploited, and sorts by urgency. */
async function byUrgency(context, entries) {
  const missed = [];
  const cves = entries.toSorted((a, b) => b.weight - a.weight).flatMap(({ cve }) => cve ?? []);
  const [attacks, likely] = await Promise.all([
    exploited(context).catch((error) => (missed.push(error.message), undefined)),
    chances(context.lookUp, cves).catch(
      (error) => (
        missed.push(`EPSS, the forecast of attacks, is missing (${tidy(error.message, 80)}).`),
        new Map()
      ),
    ),
  ]);
  context.signal?.throwIfAborted();
  const used = new Set(attacks?.list.map(({ cve }) => cve));
  const rated = entries.map((entry) => ({
    ...entry,
    used: used.has(entry.cve),
    chance: likely.get(entry.cve)?.chance ?? 0,
  }));
  return {
    missed,
    entries: rated.sort(
      (a, b) =>
        b.isMalware - a.isMalware ||
        b.used - a.used ||
        b.chance - a.chance ||
        b.weight - a.weight ||
        compareVersions(b.id, a.id),
    ),
  };
}

function sayEntry(
  { id, cve, title, score, severity, fixed, last, used, chance, isMalware, product },
  showProduct,
) {
  const facts = [
    isMalware && "MALICIOUS CODE",
    used && "EXPLOITED NOW",
    `${severity}${score === undefined ? "" : ` ${score}`}`,
    chance > 0 && `chance of attacks ${percent(chance)}`,
    fixed ? `fixed in ${tidy(fixed, 40)}` : last ? `up to ${tidy(last, 40)}` : "no fix listed",
  ];
  return `- ${cve ?? id}: ${facts.filter(Boolean).join(", ")}${showProduct && product ? ` (${tidy(product, 80)})` : ""}. ${title}`;
}
const SHOWN = 15;
const listEntries = (entries, showProduct) => [
  ...entries.slice(0, SHOWN).map((entry) => sayEntry(entry, showProduct)),
  ...(entries.length > SHOWN
    ? [
        `- ${entries.length - SHOWN} less urgent ones, details with lookup_cve: ${some(
          entries.slice(SHOWN).map(({ cve, id }) => cve ?? id),
          40,
        )}`,
      ]
    : []),
];

// ----------------------------------------------------------- registries

const words = (text) => text.split(/\s+/).filter(Boolean);
// Popular packages whose names attackers imitate, by registry.
const POPULAR = {
  npm: words(
    `react react-dom lodash express axios chalk commander debug moment request async bluebird underscore uuid webpack typescript eslint prettier jest mocha chai sinon dotenv body-parser cors mongoose mongodb mysql mysql2 redis ioredis sequelize socket.io jsonwebtoken bcrypt bcryptjs passport helmet morgan nodemon yargs minimist inquirer glob rimraf mkdirp fs-extra semver colors cross-env cross-spawn execa node-fetch superagent cheerio puppeteer playwright jquery bootstrap vue-router vuex angular rxjs redux react-redux react-router react-router-dom next nuxt svelte vite rollup parcel esbuild postcss autoprefixer tailwindcss sass styled-components classnames immer zustand formik joi date-fns dayjs luxon ramda handlebars mustache marked highlight.js sharp multer formidable nodemailer winston pino bunyan log4js event-stream through2 readable-stream safe-buffer query-string form-data mime-types nanoid shortid object-assign core-js regenerator-runtime tslib ts-node vitest supertest graphql apollo-server prisma typeorm electron discord.js telegraf aws-sdk firebase stripe openai web3 ethers crypto-js xml2js js-yaml csv-parse xlsx pdfkit cookie-parser express-session compression validator lru-cache coffee-script gulp grunt browserify uglify-js terser node-sass three chart.js leaflet antd`,
  ),
  PyPI: words(
    `requests urllib3 numpy pandas scipy matplotlib django flask fastapi uvicorn gunicorn starlette pydantic sqlalchemy alembic psycopg2 psycopg2-binary pymysql redis celery boto3 botocore awscli python-dateutil pyyaml jinja2 markupsafe click colorama tqdm rich pytest coverage black flake8 pylint mypy isort setuptools wheel virtualenv poetry cryptography pycryptodome pyopenssl paramiko certifi idna chardet charset-normalizer beautifulsoup4 lxml html5lib scrapy selenium playwright httpx aiohttp websockets tornado twisted pillow opencv-python scikit-learn tensorflow torch torchvision keras transformers openai anthropic langchain nltk spacy gensim sympy networkx seaborn plotly bokeh streamlit jupyter notebook ipython jsonschema attrs protobuf grpcio docker kubernetes ansible fabric psutil python-dotenv simplejson tabulate markdown sphinx faker pexpect pyjwt passlib bcrypt oauthlib discord.py pywin32 web3`,
  ),
  "crates.io": words(
    `serde serde_json tokio rand libc quote regex clap anyhow thiserror reqwest hyper chrono itertools futures bytes base64 rust_decimal num-traits lazy_static once_cell tracing uuid hex sha2 axum actix-web diesel sqlx rayon crossbeam parking_lot openssl rustls env_logger bitflags cfg-if memchr tempfile walkdir`,
  ),
  RubyGems: words(
    `rails rake bundler nokogiri rack sinatra devise puma rspec sidekiq activerecord activesupport actionpack faraday httparty bcrypt rubocop mysql2 redis capistrano jekyll aws-sdk rest-client`,
  ),
  Packagist: words(
    `laravel/framework symfony/symfony symfony/console monolog/monolog guzzlehttp/guzzle phpunit/phpunit doctrine/orm twig/twig phpmailer/phpmailer composer/composer league/flysystem nesbot/carbon ramsey/uuid vlucas/phpdotenv fakerphp/faker predis/predis`,
  ),
  NuGet: words(
    `newtonsoft.json serilog automapper dapper nunit xunit moq entityframework system.text.json mediatr fluentvalidation restsharp nlog log4net castle.core hangfire swashbuckle.aspnetcore humanizer`,
  ),
};

/** The edit distance of two short words, where swapping two letters counts as one edit. */
export function distance(a, b) {
  if (Math.abs(a.length - b.length) > 2 || a.length > 60 || b.length > 60) return 9;
  let [before, last] = [[], Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    [before, last] = [last, row];
  }
  return last[b.length];
}

/** The popular name that this one could be mistaken for. */
export function lookalike(ecosystem, name) {
  const own = name.toLowerCase();
  const known = POPULAR[ecosystem] ?? [];
  if (known.includes(own)) return undefined;
  const bare = (text) => text.replace(/[-_.]/g, "");
  return (
    known.find((other) => bare(other) === bare(own)) ??
    known.find((other) => other.length > 3 && distance(own, other) <= (other.length > 8 ? 2 : 1))
  );
}

const isCode = (url) =>
  /^(?:git\+|git:\/\/|ssh:\/\/git@)?(?:https?:\/\/)?(?:[\w.-]{1,60}@)?(?:www\.)?(?:github|gitlab|bitbucket|codeberg)\./i.test(
    url ?? "",
  );
/** npm stores some fields either as a string or as { type, url }. */
const textIn = (value, key) => [value?.[key], value].find((text) => typeof text === "string");
const downloads = (value, when) =>
  Number.isFinite(value) ? `${value.toLocaleString("en")} downloads ${when}` : undefined;
const oldest = (dates) =>
  dates.filter((date) => !Number.isNaN(Date.parse(date))).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
const newestStable = (versions) => versions.toSorted(compareVersions).findLast(isStable) ?? versions.at(-1);
const own = (object, key) => (object && Object.hasOwn(object, key) ? object[key] : undefined);

// Each asks one registry; `ctx` is what `careful` made. -> nothing if it has no such package, otherwise
//   latest, version: the one asked for or the latest, found: whether that one exists
//   published, created, licence, people, source, downloads, weekly
//   gone: why not to use it, runs: code that runs while it is installed
const REGISTRIES = {
  npm: {
    name: /^(?:@[a-z0-9~*-][\w.~*-]{0,100}\/)?[a-z0-9~*-][\w.~*-]{0,213}$/i,
    async read({ lookUp }, name, wanted) {
      const [all, loads] = await Promise.all([
        lookUp(`https://registry.npmjs.org/${name.replace("/", "%2F")}`),
        lookUp(`https://api.npmjs.org/downloads/point/last-week/${name}`).catch(() => undefined),
      ]);
      if (!partOf(all, "name")) return undefined;
      const latest = all["dist-tags"]?.latest;
      const version = wanted ?? latest;
      const entry = own(all.versions, version);
      const isRemoved = /^0\.0\.1-security/.test(version);
      return {
        latest,
        version,
        found: Boolean(entry),
        published: own(all.time, version),
        created: all.time?.created,
        licence: textIn(entry?.license ?? all.license, "type"),
        people: list(entry?.maintainers ?? all.maintainers).length,
        source: textIn(entry?.repository, "url"),
        weekly: loads?.downloads,
        downloads: downloads(loads?.downloads, "last week"),
        gone: all.time?.unpublished
          ? "it was taken out of npm"
          : isRemoved
            ? "npm replaced it with an empty placeholder, which it mostly does when a package was malicious"
            : entry?.deprecated && `its author marked it as deprecated: ${tidy(entry.deprecated, 300)}`,
        runs: ["preinstall", "install", "postinstall"]
          .filter((key) => entry?.scripts?.[key])
          .map((key) => `${key}: ${tidy(entry.scripts[key], 200)}`),
      };
    },
  },
  PyPI: {
    name: /^[a-z0-9](?:[\w.-]{0,98}[a-z0-9])?$/i,
    async read({ lookUp }, name, wanted) {
      const all = await lookUp(`https://pypi.org/pypi/${name}/json`);
      const info = partOf(all, "info");
      if (!info) return undefined;
      const version = wanted ?? info.version;
      const files = objects(own(all.releases, version));
      const uploads = (some) => oldest(some.map((file) => file?.upload_time_iso_8601));
      const isWithdrawn = files.length > 0 && files.every((file) => file.yanked);
      const isInactive = list(info.classifiers).some((line) => /7 - Inactive/.test(line));
      return {
        latest: info.version,
        version,
        found: files.length > 0,
        published: uploads(files),
        created: uploads(Object.values(all.releases ?? {}).flat()),
        licence:
          info.license_expression ||
          info.license ||
          list(info.classifiers)
            .find((line) => /^License/.test(line))
            ?.split(" :: ")
            .at(-1),
        people: list(all.ownership?.roles).length,
        source: Object.values(info.project_urls ?? {}).find(isCode) ?? info.home_page,
        gone: isWithdrawn
          ? `this version was withdrawn${files[0].yanked_reason ? `: ${tidy(files[0].yanked_reason, 200)}` : ""}`
          : isInactive
            ? "its author marked it as inactive"
            : undefined,
        runs:
          files.length && !files.some((file) => file.packagetype === "bdist_wheel")
            ? ["it comes only as source code, so its setup.py runs"]
            : [],
      };
    },
  },
  "crates.io": {
    name: /^[a-z][\w-]{0,63}$/i,
    async read({ lookUp }, name, wanted) {
      const headers = { "user-agent": "manyrein (local desktop tool)" }; // crates.io asks clients to identify themselves
      const [all, owners] = await Promise.all([
        lookUp(`https://crates.io/api/v1/crates/${name}`, { headers }),
        lookUp(`https://crates.io/api/v1/crates/${name}/owners`, { headers }).catch(() => undefined),
      ]);
      const crate = partOf(all, "crate");
      if (!crate) return undefined;
      const latest = crate.max_stable_version ?? crate.newest_version;
      const version = wanted ?? latest;
      const entry = objects(all.versions).find(({ num }) => num === version);
      return {
        latest,
        version,
        found: Boolean(entry),
        published: entry?.created_at,
        created: crate.created_at,
        licence: entry?.license,
        people: list(owners?.users).length,
        source: crate.repository,
        weekly: crate.recent_downloads / 13,
        downloads: downloads(crate.recent_downloads, "in 90 days"),
        gone: entry?.yanked
          ? `this version was withdrawn${entry.yank_message ? `: ${tidy(entry.yank_message, 200)}` : ""}`
          : undefined,
      };
    },
  },
  RubyGems: {
    name: /^[a-z0-9_][\w.-]{0,100}$/i,
    async read({ lookUp }, name, wanted) {
      const [gem, versions, owners] = await Promise.all([
        lookUp(`https://rubygems.org/api/v1/gems/${name}.json`),
        lookUp(`https://rubygems.org/api/v1/versions/${name}.json`),
        lookUp(`https://rubygems.org/api/v1/gems/${name}/owners.json`).catch(() => undefined),
      ]);
      if (!partOf(gem, "name")) return undefined;
      const version = wanted ?? gem.version;
      const entry = objects(versions).find(({ number }) => number === version);
      return {
        latest: gem.version,
        version,
        found: Boolean(entry),
        published: entry?.created_at,
        created: oldest(objects(versions).map((one) => one.created_at)),
        licence: list(entry?.licenses ?? gem.licenses).join(", "),
        people: list(owners).length,
        source: gem.source_code_uri ?? gem.homepage_uri,
        downloads: downloads(gem.downloads, "in all"),
      };
    },
  },
  Go: {
    name: /^[a-z0-9][a-z0-9.-]{0,100}(?:\/[\w.~-]{1,100}){0,10}$/i,
    async read({ lookUp, readText }, name, wanted) {
      const at = `https://proxy.golang.org/${name.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`)}`; // the proxy escapes capital letters this way
      const isGone = (error) => (/ 410\./.test(error.message) ? undefined : Promise.reject(error)); // also means "not found"
      const maybe = (job) => job.catch(() => undefined);
      const [latest, known] = await Promise.all([
        lookUp(`${at}/@latest`).catch(isGone),
        maybe(readText(`${at}/@v/list`)),
      ]);
      if (!partOf(latest, "Version")) return undefined;
      const version = wanted ? `v${wanted.replace(/^v/, "")}` : latest.Version;
      const first = words(String(known ?? ""))
        .filter((line) => /^v\d/.test(line))
        .sort(compareVersions)[0];
      const [entry, begin, mod] = await Promise.all([
        version === latest.Version ? latest : maybe(lookUp(`${at}/@v/${version}.info`)),
        first && maybe(lookUp(`${at}/@v/${first}.info`)),
        maybe(readText(`${at}/@v/${latest.Version}.mod`)),
      ]);
      const deprecated = /^\/\/ Deprecated: ([^\n]{1,300})/m.exec(String(mod ?? ""))?.[1];
      return {
        latest: latest.Version,
        version,
        found: Boolean(entry?.Version),
        published: entry?.Time,
        created: begin?.Time ?? latest.Time,
        source: latest.Origin?.URL ?? `https://${name}`,
        gone: deprecated && `its author marked it as deprecated: ${tidy(deprecated, 300)}`,
      };
    },
  },
  Packagist: {
    name: /^[a-z0-9][\w.-]{0,100}\/[a-z0-9][\w.-]{0,100}$/i,
    async read({ lookUp }, name, wanted) {
      const all = await lookUp(`https://repo.packagist.org/p2/${name.toLowerCase()}.json`);
      let last = {};
      const versions = objects(partOf(all, "packages")?.[name.toLowerCase()]).map(
        (entry) => (last = { ...last, ...entry }),
      ); // each entry only contains what changed
      if (!versions.length) return undefined;
      const bare = (text) => String(text).replace(/^v/, "");
      const latest = bare(newestStable(versions.map((entry) => entry.version)));
      const version = bare(wanted ?? latest);
      const entry = versions.find((one) => bare(one.version) === version);
      const { abandoned } = versions[0];
      return {
        latest,
        version,
        found: Boolean(entry),
        published: entry?.time,
        created: oldest(versions.map((one) => one.time)),
        licence: list(entry?.license).join(", "),
        source: entry?.source?.url,
        gone: abandoned
          ? `it is abandoned${typeof abandoned === "string" ? `. Its author recommends ${tidy(abandoned, 100)}` : ""}`
          : undefined,
      };
    },
  },
  NuGet: {
    name: /^[a-z0-9_][\w.-]{0,100}$/i,
    async read({ lookUp }, name, wanted) {
      const index = await lookUp(
        `https://api.nuget.org/v3/registration5-gz-semver2/${name.toLowerCase()}/index.json`,
      );
      const pages = objects(partOf(index, "items"));
      if (!pages.length) return undefined;
      // Long lists are paged. The first page, the last one and the one with the version are
      // enough.
      const middle =
        wanted &&
        pages.find(
          ({ lower, upper }) => compareVersions(wanted, lower) >= 0 && compareVersions(wanted, upper) <= 0,
        );
      const parts = await Promise.all(
        [...new Set([pages[0], middle, pages.at(-1)])]
          .filter(Boolean)
          .map((page) => (page.items ? page : lookUp(String(page["@id"])))),
      );
      const entries = parts
        .flatMap((page) => objects(page?.items))
        .map((item) => item.catalogEntry)
        .filter((entry) => entry?.version);
      const listed = entries.filter((entry) => entry.listed !== false);
      const latest = newestStable(listed.map((entry) => entry.version));
      const version = wanted ?? latest;
      const entry = entries.find((one) => one.version === version);
      const { reasons, alternatePackage } = entry?.deprecation ?? {};
      const advice = alternatePackage?.id ? `. Its author recommends ${tidy(alternatePackage.id, 100)}` : "";
      return {
        latest,
        version,
        found: Boolean(entry),
        published: listed.includes(entry) ? entry.published : undefined, // unlisted versions have a fake date
        created: oldest(listed.map((one) => one.published)),
        licence: entry?.licenseExpression || entry?.licenseUrl,
        source: entry?.projectUrl,
        gone: entry?.deprecation
          ? `it is deprecated (${some(
              list(reasons).map((reason) => tidy(reason, 40)),
              3,
            )})${advice}`
          : entry?.listed === false
            ? "its author hid this version"
            : undefined,
      };
    },
  },
  Maven: {
    name: /^[\w.-]{1,150}:[\w.-]{1,150}$/,
    async read({ lookUp }, name, wanted) {
      const [group, artifact] = name.split(":");
      const answer = await lookUp(
        `https://search.maven.org/solrsearch/select?q=${encodeURIComponent(`g:"${group}" AND a:"${artifact}"`)}&core=gav&rows=200&wt=json`,
        { timeout: 45_000 },
      );
      const entries = objects(partOf(answer, "response")?.docs).filter((entry) => entry.v);
      if (!entries.length) return undefined;
      const latest = newestStable(entries.map(({ v }) => v));
      const version = wanted ?? latest;
      const entry = entries.find(({ v }) => v === version);
      const time = (stamp) => (Number.isFinite(stamp) ? new Date(stamp).toISOString() : undefined);
      return {
        latest,
        version,
        found: Boolean(entry),
        published: time(entry?.timestamp),
        created: time(Math.min(...entries.map(({ timestamp }) => timestamp))),
      };
    },
  },
};

const ago = (date) => {
  const days = Math.floor((Date.now() - Date.parse(date)) / DAY);
  if (Number.isNaN(days)) return "on an unknown day";
  return `${new Date(date).toISOString().slice(0, 10)} (${days < 1 ? "today" : days < 90 ? `${count(days, "day")} ago` : days < 730 ? `${Math.round(days / 30.4)} months ago` : `${Math.floor(days / 365.25)} years ago`})`;
};

// ----------------------------------------------------------- weaknesses

// Number, other names (also retired numbers), what goes wrong, how to fix it.
const EXPLAINED = [
  [
    79,
    "xss cross site scripting",
    "Text from a user becomes part of a page as code, so an attacker's script runs in other people's browsers with their session.",
    "Escape on output for the place it lands in (HTML, attribute, script, URL), use a template engine that does so by itself, and add a Content-Security-Policy.",
  ],
  [
    89,
    "sqli sql injection",
    "Input is glued into a database query and changes what the query does: read, change or delete everything.",
    "Use prepared statements with parameters everywhere. Names of tables and columns cannot be parameters, so pick them from a fixed list.",
  ],
  [
    78,
    "os command injection shell",
    "Input ends up in a shell command, so an attacker can add commands of their own.",
    "Call programs without a shell and pass arguments as a list. Better still, use a library instead of a program.",
  ],
  [
    77,
    "command injection",
    "Input changes a command for some interpreter, not only the system's shell.",
    "Keep the command fixed, and pass values only through an interface that separates them from the command.",
  ],
  [
    94,
    "code injection eval",
    "Input is run as program code, for example with eval.",
    "Do not evaluate input. Parse it with a parser for data, and map wishes of users to a fixed list of actions.",
  ],
  [
    1336,
    "ssti template injection",
    "Input becomes part of a template instead of a value in it, which often leads to running code on the server.",
    "Keep templates fixed, hand over input only as values, and use an engine with a sandbox if users must write templates.",
  ],
  [
    943,
    "nosql injection mongodb",
    "Input changes a database query of a document store, for example by sending an object with $ne where a text was expected.",
    "Check types strictly (only text where text belongs) and build queries from checked values.",
  ],
  [
    90,
    "ldap injection",
    "Input changes a search in a directory, which can get around a login.",
    "Escape input for LDAP filters with the library's function, and allow only expected characters.",
  ],
  [
    91,
    "xml injection xpath",
    "Input adds elements to XML or changes an XPath query.",
    "Build XML with a library, use queries with variables, and check input against a fixed form.",
  ],
  [
    113,
    "crlf injection response splitting header",
    "Line breaks in input let an attacker add headers, or a whole second answer.",
    "Reject line breaks in values for headers. Current frameworks do that when their own functions are used.",
  ],
  [
    22,
    "path traversal directory lfi",
    "Input such as ../../ leads a file access out of its folder.",
    "Do not use input as a path. If it must be, resolve the full path including links and check that it still lies inside the folder.",
  ],
  [
    59,
    "symlink link following",
    "The program follows a link that an attacker placed and works on another file.",
    "Open without following links, check what was really opened, and keep temporary files in a private folder.",
  ],
  [
    434,
    "file upload webshell unrestricted",
    "Uploaded files are accepted without limits, so a script can be stored and then run.",
    "Allow only needed types, check the content and not the name, store under a new name outside the web folder, and never run anything there.",
  ],
  [
    98,
    "remote file inclusion rfi php",
    "Input decides which file a PHP program loads as code.",
    "Choose from a fixed list of files, and keep allow_url_include switched off.",
  ],
  [
    352,
    "csrf cross site request forgery",
    "Another website makes a visitor's browser send a request, and the server accepts it because the login cookie comes along.",
    "Use tokens against it (most frameworks have them), SameSite cookies, and never change anything on GET.",
  ],
  [
    918,
    "ssrf server side request forgery",
    "The server fetches an address that a user chose, and so reaches internal systems or the cloud's metadata.",
    "Allow only known hosts, check the resolved address and every redirect, and block internal networks at the firewall.",
  ],
  [
    601,
    "open redirect",
    "The site sends visitors to any address in a parameter, which makes phishing look real and can leak login codes.",
    "Redirect only to paths of the own site or to a fixed list.",
  ],
  [
    611,
    "xxe xml external entity",
    "An XML parser loads files or addresses that the document names.",
    "Switch off external entities and document types in the parser.",
  ],
  [
    502,
    "deserialization unserialize pickle",
    "Untrusted data is turned back into objects, which can run code on the way.",
    "Use plain data formats such as JSON with a schema. If objects are unavoidable, sign them and allow only listed classes.",
  ],
  [
    1321,
    "prototype pollution javascript",
    "Keys such as __proto__ in input change the base of all objects in a JavaScript program.",
    "Reject such keys, use Map or objects without a prototype, and update the merge library.",
  ],
  [
    915,
    "mass assignment autobinding",
    "All fields of a request are copied into a record, also ones a user must not set, such as the role.",
    "List the fields that may be set, and set everything sensitive on the server.",
  ],
  [
    287,
    "improper authentication login bypass",
    "The program does not prove properly who somebody is.",
    "Use a proven login library, check every step on the server, and add a second factor.",
  ],
  [
    306,
    "missing authentication",
    "An important function works without any login.",
    "Demand a login by default, and list the few exceptions.",
  ],
  [
    307,
    "brute force rate limit password guessing",
    "Passwords or codes can be tried without a limit.",
    "Slow down and limit attempts per account and per address, and offer a second factor.",
  ],
  [
    798,
    "hard coded password credentials",
    "A password or key is written into the program, and everybody who has the code has it.",
    "Move it to a secret store or the environment, and replace the exposed one, because history keeps it.",
  ],
  [
    384,
    "session fixation",
    "A session id from before the login stays valid after it, so somebody who planted it is logged in too.",
    "Give out a new session id at every login.",
  ],
  [
    1464,
    "session expiration logout timeout 613",
    "Sessions or tokens stay valid too long, also after logout or a new password.",
    "Limit their life, and end them on the server at logout and when the password changes.",
  ],
  [
    862,
    "missing authorization access control",
    "Nobody checks whether this user may do that.",
    "Check the right on the server for every request, and refuse by default.",
  ],
  [
    863,
    "incorrect authorization privilege",
    "There is a check for rights, but it can be got around or asks the wrong question.",
    "Put the check in one place, base it on the user of the session, and test it with every role.",
  ],
  [
    639,
    "idor insecure direct object reference bola",
    "Changing an id in a request shows or changes data of somebody else.",
    "Check for every record whether it belongs to the user. Ids that are hard to guess help, but do not replace that.",
  ],
  [
    269,
    "privilege escalation management",
    "Users can get more rights than they should have.",
    "Give the least rights that work, and check changes of roles separately.",
  ],
  [
    732,
    "file permissions world writable",
    "Files or resources can be read or changed by more people than needed.",
    "Set tight permissions when creating them, and check defaults of cloud storage.",
  ],
  [
    200,
    "information disclosure exposure leak",
    "The program shows data to people who should not see it.",
    "Send only the fields that are needed, and check answers for leftovers such as internal ids and debug data.",
  ],
  [
    209,
    "error message stack trace",
    "Error messages give away paths, queries or versions.",
    "Show a general message with a number, and keep the details in the log.",
  ],
  [
    532,
    "log secrets logging",
    "Passwords, tokens or personal data end up in log files.",
    "Mask such fields before writing, and limit who can read logs.",
  ],
  [
    117,
    "log injection forging",
    "Line breaks in input create false entries in a log.",
    "Remove line breaks, or write logs in a structured format such as JSON.",
  ],
  [
    778,
    "insufficient logging monitoring",
    "Attacks leave no trace, so nobody notices them.",
    "Log logins, refused access and changes of rights, and raise an alarm for unusual patterns.",
  ],
  [
    312,
    "cleartext storage unencrypted",
    "Sensitive data is stored without encryption.",
    "Encrypt it with a key that is kept elsewhere, and store only what is needed.",
  ],
  [
    319,
    "cleartext transmission http",
    "Sensitive data travels without encryption and can be read on the way.",
    "Use TLS everywhere, redirect from HTTP, and send HSTS.",
  ],
  [
    295,
    "certificate validation tls mitm",
    "The program does not check the certificate of the other side, so an attacker in the middle can pose as it.",
    "Leave the checks of the library switched on, also in tests, and add own authorities to its trust list instead.",
  ],
  [
    327,
    "weak crypto broken algorithm md5 des",
    "An outdated or home-made cipher protects the data.",
    "Use current standards through a proven library: AES-GCM or ChaCha20-Poly1305, SHA-256, TLS 1.2 or newer.",
  ],
  [
    916,
    "weak password hash",
    "Passwords are stored with a fast hash, so stolen ones can be guessed quickly.",
    "Use Argon2id, scrypt or bcrypt with a salt for each password.",
  ],
  [
    330,
    "weak random predictable token",
    "Tokens or keys come from random numbers that can be predicted.",
    "Use the system's secure generator, such as crypto.randomBytes or secrets, with at least 128 bits.",
  ],
  [
    347,
    "jwt signature verification",
    "Signatures are not checked, or not properly, so data can be forged.",
    'Fix the expected algorithm and key in the code, reject "none", and use a maintained library.',
  ],
  [
    345,
    "origin authenticity webhook",
    "The program trusts data without checking where it comes from.",
    "Verify a signature or a secret of the sender before using it.",
  ],
  [
    494,
    "download without integrity check update supply chain",
    "Code is downloaded and run without checking that it is the right one.",
    "Pin versions and checksums, use signed releases, and add integrity attributes to scripts from other sites.",
  ],
  [
    829,
    "untrusted third party script inclusion cdn",
    "A page or program loads code from a place it does not control.",
    "Host it yourself or pin it with a checksum, and drop what is not needed.",
  ],
  [
    1104,
    "outdated vulnerable component dependency",
    "The program relies on parts that nobody maintains any more.",
    "Replace them, watch dependencies automatically, and update in small steps.",
  ],
  [
    444,
    "http request smuggling desync",
    "Two servers in a row disagree where a request ends, so an attacker can slip in a hidden one.",
    "Use HTTP/2 to the last server, refuse unclear requests, and keep all proxies up to date.",
  ],
  [
    942,
    "cors misconfiguration",
    "The server lets foreign websites read answers that are meant for a logged-in user.",
    "Allow only listed origins, and never copy the origin of the request together with credentials.",
  ],
  [
    1021,
    "clickjacking frame",
    "The site can be shown invisibly inside another one, so clicks go somewhere else.",
    "Send frame-ancestors in the Content-Security-Policy, or X-Frame-Options.",
  ],
  [
    614,
    "cookie secure flag",
    "A session cookie is also sent over unencrypted connections.",
    "Set Secure, HttpOnly and SameSite on it.",
  ],
  [
    362,
    "race condition concurrency",
    "Two requests at the same moment get past a check that would stop them one after the other.",
    "Do the check and the change in one step: a transaction with a lock, or a condition in the update itself.",
  ],
  [
    367,
    "toctou time of check",
    "Something changes between the check and the use.",
    "Work on what was checked, such as an open file handle, instead of looking it up again.",
  ],
  [
    400,
    "dos resource exhaustion denial of service",
    "A small request makes the server do a lot of work or use a lot of memory.",
    "Limit size, time and number of everything a user can trigger.",
  ],
  [
    1333,
    "redos regular expression",
    "A pattern takes extremely long on certain input and blocks the program.",
    "Avoid nested repeats, limit the length of the input, or use an engine that cannot backtrack.",
  ],
  [
    20,
    "input validation",
    "Input is used without checking that it has the expected form.",
    "Describe what is allowed (type, length, range) and refuse the rest at the edge of the program.",
  ],
  [
    787,
    "out of bounds write buffer overflow heap stack",
    "The program writes past the end of its memory, which can crash it or run an attacker's code.",
    "Check lengths before writing, compile with protections, test with fuzzing, or use a memory-safe language.",
  ],
  [
    125,
    "out of bounds read",
    "The program reads past the end of its memory and may give away secrets.",
    "Check every length and offset against the real size.",
  ],
  [
    416,
    "use after free",
    "Memory is used after it was given back, which can run an attacker's code.",
    "Make ownership clear, clear pointers after freeing, and test with an address sanitizer.",
  ],
  [
    190,
    "integer overflow wraparound",
    "A number grows past its limit and starts again at a small value, so a check or a size is wrong.",
    "Check before calculating, or use functions that report an overflow.",
  ],
  [
    476,
    "null pointer dereference",
    "The program uses something that is not there and crashes.",
    "Handle missing values where they can occur.",
  ],
  [
    755,
    "exception handling error unhandled",
    "An error is not handled, or handled so that the program goes on in an unsafe state.",
    "Catch errors where something sensible can be done, and refuse instead of allowing when a check fails.",
  ],
];

const officialName = (number) => {
  try {
    return simple(readWeakness(`${number}`).weakness);
  } catch {
    return ""; // the name list may no longer have it
  }
};

/**
 * Finds a CWE entry by number or by words.
 * -> { number, entry, others, retired: the number that was asked for }
 */
function findWeakness(given) {
  const text = String(given).trim();
  const number = /^(?:CWE[- ]?)?(\d{1,5})$/i.exec(text)?.[1];
  if (number) {
    const entry = EXPLAINED.find(([cwe, names]) => `${cwe}` === number || names.split(" ").includes(number));
    return { number: `${entry?.[0] ?? number}`, entry, retired: entry && `${entry[0]}` !== number && number };
  }
  const wanted = words(simple(text)).filter((word) => !["the", "of", "and", "in", "a"].includes(word));
  const fits = EXPLAINED.map((entry) => ({
    entry,
    points: wanted.filter((word) => ` ${entry[1]} ${officialName(entry[0])} `.includes(` ${word} `)).length,
  }))
    .filter(({ points }) => points)
    .sort((a, b) => b.points - a.points);
  if (!fits.length)
    throw new No(
      `Nothing here is called "${tidy(text, 60)}". Give a number such as CWE-89, or a usual name such as XSS, SSRF, IDOR or path traversal.`,
    );
  const [{ entry, points }] = fits;
  return {
    number: `${entry[0]}`,
    entry,
    others: fits
      .slice(1)
      .filter((other) => other.points === points)
      .slice(0, 4)
      .map((other) => `CWE-${other.entry[0]}`),
  };
}

// ---------------------------------------------------------------- tools

export default {
  id: "intel",
  name: "Known vulnerabilities",
  icon: "search",
  about:
    "Looks up security holes that are already public: by number, by package or by product, and what attackers use right now.",
  when: () => "needed",
  tools: [
    {
      id: "lookup_cve",
      name: "Look up a CVE",
      about:
        "Explains one known security hole: what it is, which versions have it, what fixes it, and whether attackers use it.",
      description:
        "Look up one vulnerability by number (CVE-2021-44228, GHSA-… or another OSV id): summary, affected and fixed versions, CVSS, CWE, chance of attacks (EPSS), whether it is exploited right now (CISA KEV), and links to advisories and fixes. Use it instead of your memory, which may be old or wrong.",
      input: { id: { type: "string", description: "For example CVE-2021-44228" } },
      required: ["id"],
      reach: "lookup",
      asks: ["cveawg.mitre.org", "api.osv.dev", "api.first.org", "www.cisa.gov", "raw.githubusercontent.com"],
      sends: "The number of the vulnerability",
      sample: { id: "CVE-2021-44228" },
      expect: /Log4j/,
      async run({ id: given }, ctx) {
        const context = careful(ctx);
        const { lookUp, signal } = context;
        const id = readId(given);
        const missed = [];
        // If one service is down, still show what the others know.
        const quietly = async (job) => {
          try {
            return await job;
          } catch (error) {
            signal?.throwIfAborted();
            missed.push(tidy(error.message, 150));
          }
        };
        const ask = async (url, key) => {
          const answer = await lookUp(url);
          partOf(answer, key);
          return answer;
        };
        const osv = (name) => quietly(ask(`${OSV}/vulns/${encodeURIComponent(name)}`, "id"));
        const named = id.startsWith("CVE-") ? undefined : await osv(id);
        const cve = id.startsWith("CVE-") ? id : named && cveOf(named);
        const [record, own, likely, attacks] = await Promise.all([
          cve && quietly(ask(`https://cveawg.mitre.org/api/cve/${cve}`, "cveMetadata")),
          cve && !named ? osv(cve) : undefined,
          cve && quietly(chances(lookUp, [cve])),
          cve && quietly(exploited(context)),
        ]);
        const cna = record?.containers?.cna;
        // The GitHub advisory has the best package data.
        const github = named
          ? undefined
          : [...list(own?.aliases), ...objects(cna?.references).map(({ url }) => url)]
              .map((text) => GHSA.exec(String(text))?.[0])
              .find(Boolean);
        const advisory = named ?? (github && (await osv(github)));
        const used = attacks?.list.find((entry) => entry.cve === cve);
        if (!record?.cveMetadata && !advisory?.id && !own?.id && !used) {
          if (missed.length)
            throw new Error(
              `Nothing found about ${id}, but not everybody answered: ${missed.join(" ")} Try again later.`,
            );
          throw new No(
            `Nobody has published anything about ${id}. Check the number; it may also be reserved or invented.`,
          );
        }
        const adp = list(record?.containers?.adp);
        const english = (texts) => objects(texts).find(({ lang }) => /^en/i.test(lang))?.value;
        const scores = [
          ...scoresIn([...list(cna?.metrics), ...adp.flatMap((entry) => list(entry?.metrics))]),
          ...[advisory, own]
            .flatMap((entry) => objects(entry?.severity))
            .map(({ score }) => readVector(score))
            .filter(Boolean),
        ];
        const base = ({ vector }) => vector.split("/").slice(0, 9).join(); // without the metrics that a single database added
        const different = scores.filter(
          (score, n) => scores.findIndex((other) => base(other) === base(score)) === n,
        );
        const problems = [cna, ...adp]
          .flatMap((entry) => objects(entry?.problemTypes))
          .flatMap((problem) => objects(problem.descriptions));
        const numbers = problems.map(
          ({ cweId, description }) => cweId ?? /CWE-\d{1,5}/.exec(description ?? "")?.[0],
        );
        const weaknesses = [...new Set([...numbers, ...list(advisory?.database_specific?.cwe_ids)])].filter(
          (cwe) => /^CWE-\d{1,5}$/.test(cwe),
        );
        const title = tidy(cna?.title || advisory?.summary || used?.name, 200);
        const about = tidy(
          english(cna?.descriptions) ?? (plain(advisory?.details ?? own?.details) || used?.about),
          1200,
        );
        const others = [...new Set([id, cve, advisory?.id, ...list(advisory?.aliases)])]
          .filter((name) => name && name !== id)
          .map((name) => tidy(name, 60));
        const dates = record?.cveMetadata ?? {
          datePublished: advisory?.published,
          dateUpdated: advisory?.modified,
        };
        const day = (text) => tidy(text, 60).slice(0, 10);
        const packages = packagesIn(advisory);
        return [
          `${id}${title ? `: ${title}` : ""}`,
          ...(others.length ? [`Also called ${some(others, 6)}`] : []),
          ...(record?.cveMetadata?.state === "REJECTED"
            ? [`WITHDRAWN: this number was rejected. ${tidy(english(cna?.rejectedReasons), 300)}`]
            : []),
          ...(advisory?.withdrawn
            ? [`WITHDRAWN: ${tidy(advisory.id, 60)} was taken back on ${day(advisory.withdrawn)}.`]
            : []),
          ...(advisory && isMalware(advisory)
            ? [
                "MALICIOUS PACKAGE: do not install it. Where it was installed, treat every password and key on that computer as stolen.",
              ]
            : []),
          ...(used
            ? [sayAttacks(used)]
            : attacks
              ? ["Not on CISA's list of holes that are exploited right now."]
              : []),
          ...different
            .slice(0, 2)
            .map(({ score, severity, vector }) => `CVSS ${score} ${severity} (${vector})`),
          ...(likely?.get(cve) ? [`Chance of attacks: ${sayChance(likely.get(cve))}`] : []),
          ...[ssvcOf(record)].filter(Boolean),
          ...weaknesses.slice(0, 3).map((cwe) => `Weakness: ${weaknessOf(cwe)}`),
          `Published ${day(dates.datePublished) || "on an unknown day"}, last changed ${day(dates.dateUpdated) || "on an unknown day"}`,
          about && about !== title ? `\n${about}` : "",
          block(
            "Affected packages:",
            packages.length > 8
              ? [...packages.slice(0, 8), `and ${packages.length - 8} more packages`]
              : packages,
          ),
          block("Affected products:", productsIn(record).slice(0, 8)),
          block(
            "Links:",
            linksOf(
              [
                ...list(cna?.references),
                ...adp.flatMap((entry) => list(entry?.references)),
                ...list(advisory?.references),
              ].filter((link) => typeof link?.url === "string"),
            ),
          ),
          ...(missed.length
            ? [`\nNo answer from everybody, so something may be missing: ${missed.join(" ")}`]
            : []),
        ]
          .filter(Boolean)
          .join("\n");
      },
    },
    {
      id: "search_vulnerabilities",
      name: "Search known holes",
      about:
        "Finds the known security holes of a package or program in a certain version, the most urgent first.",
      description:
        "Find known vulnerabilities of a package (name + ecosystem, exact, through OSV) or of a product such as a server (name + version without ecosystem, through NVD). Sorted by exploited now, chance of attacks and severity, with the version that fixes each. Matches by version are leads: distributions fix old versions without a new number.",
      input: {
        name: {
          type: "string",
          description: "Package or product, for example lodash, org.apache.logging.log4j:log4j-core or nginx",
        },
        version: {
          type: "string",
          description: "The version in use. Without it, holes of all versions are listed",
        },
        ecosystem: {
          type: "string",
          description:
            "For packages: npm, PyPI, crates.io, Go, Maven, RubyGems, Packagist, NuGet, Debian:12, Ubuntu:22.04, Alpine:3.19 …",
        },
      },
      required: ["name"],
      reach: "lookup",
      asks: [
        "api.osv.dev",
        "services.nvd.nist.gov",
        "api.first.org",
        "www.cisa.gov",
        "raw.githubusercontent.com",
      ],
      sends: "The name and version of the package or product",
      sample: { name: "lodash", version: "4.17.15", ecosystem: "npm" },
      expect: /CVE-2021-23337/,
      async run({ name: given, version: at, ecosystem: where }, ctx) {
        const context = careful(ctx);
        const [name, inName] = splitName(String(given).trim().slice(0, 300), Boolean(where));
        const version = readVersion(at || inName);
        if (!/^[\w@][\w .,+#!()'/:@-]{0,200}$/.test(name))
          throw new No(`"${tidy(given, 80)}" is not the name of a package or product.`);
        const what = `${name}${version ? ` ${version}` : ""}`;
        const note = (missed) => (missed.length ? `\n${missed.join(" ")}` : "");
        if (where) {
          const ecosystem = readEcosystem(where);
          const known = await inOsv(context, { ecosystem, name, version });
          const { entries, missed } = await byUrgency(context, known.entries);
          if (known.more)
            missed.push(
              "OSV has even more entries than these. Give the version, or an exact release such as Debian:12.",
            );
          if (!entries.length)
            return `OSV knows no vulnerability of ${what} (${ecosystem}). That means nobody reported one, not that there is none. It says the same about a misspelled name.`;
          const fixes = entries.map(({ fixed }) => fixed);
          const enough =
            version && fixes.every(Boolean)
              ? `Version ${tidy(fixes.toSorted(compareVersions).at(-1), 40)} or later fixes all of them.`
              : version && fixes.some((fixed) => !fixed)
                ? `${count(fixes.filter((fixed) => !fixed).length, "of them has", "of them have")} no fixed version yet.`
                : "";
          return [
            `${what} (${ecosystem}): ${count(entries.length, "known vulnerability", "known vulnerabilities")}. ${enough}\n`,
            ...listEntries(entries),
            note(missed),
          ]
            .filter(Boolean)
            .join("\n");
        }
        const found = await inNvd(context, { name, version });
        const all = await byUrgency(context, [...found.hits, ...found.others]);
        const hits = all.entries.filter((entry) => found.hits.some(({ id }) => id === entry.id));
        const others = all.entries.filter((entry) => !hits.includes(entry));
        const total = hits.length + others.length + found.unclear.length;
        if (!total)
          return `NVD lists nothing about ${what}. That proves little: it knows products by their maker's name, and at times it gives empty answers by mistake (it was asked more than once). Try another name for it, or the ecosystem if it is a package.`;
        return [
          `${what}: ${count(hits.length, "known vulnerability", "known vulnerabilities")} in NVD${version ? " for this version" : ""}.`,
          version
            ? "These are leads: the version was compared with NVD's lists. Linux distributions fix old versions without changing the number; for their packages, ask with an ecosystem such as Debian:12."
            : "Give the version to see only what applies to it.",
          hits.length ? `\n${listEntries(hits, true).join("\n")}` : "",
          others.length
            ? `\nProducts with a similar name, probably not what you mean:\n${listEntries(others, true).slice(0, 6).join("\n")}`
            : "",
          found.unclear.length
            ? `\n${count(found.unclear.length, "more entry mentions", "more entries mention")} the name without a version that can be compared, and may be about something else. Newest: ${some(
                found.unclear.map(({ id }) => id).sort((a, b) => compareVersions(b, a)),
                12,
              )}`
            : "",
          note([...found.notes, ...all.missed]),
        ]
          .filter(Boolean)
          .join("\n");
      },
    },
    {
      id: "exploited_now",
      name: "What attackers use now",
      about:
        "Shows security holes that are used in real attacks, from the list of the US agency CISA, newest first.",
      description:
        "List vulnerabilities that are being exploited in the wild (CISA KEV), newest first, filtered by vendor, product or other words, or by the last days. Good for deciding what to patch or test first.",
      input: {
        query: {
          type: "string",
          description: "Vendor, product or kind of hole, for example Fortinet or WordPress",
        },
        days: {
          type: "integer",
          description: "Only what was added in the last days; 30 by default without a query",
        },
      },
      reach: "lookup",
      asks: ["www.cisa.gov", "raw.githubusercontent.com"],
      sends: "Nothing but the request for the whole list",
      sample: { query: "Log4j" },
      expect: /CVE-2021-44228/,
      async run({ query, days }, ctx) {
        const wanted = words(simple(query ?? ""));
        const span = Number(days) > 0 ? Number(days) : wanted.length ? undefined : 30;
        const { at, list: all } = await exploited(careful(ctx));
        const since = span && new Date(Date.now() - span * DAY).toISOString().slice(0, 10);
        const found = all
          .filter(
            (entry) =>
              (!since || entry.added >= since) &&
              wanted.every((word) =>
                simple(`${entry.cve} ${entry.vendor} ${entry.product} ${entry.name} ${entry.about}`).includes(
                  word,
                ),
              ),
          )
          .sort((a, b) => (a.added < b.added ? 1 : a.added > b.added ? -1 : 0));
        const about = `${wanted.length ? ` with "${tidy(query, 60)}"` : ""}${span ? ` from the last ${count(span, "day")}` : ""}`;
        const old =
          Date.now() - at > DAY
            ? `\nCISA cannot be reached, so this list is from ${new Date(at).toISOString().slice(0, 10)}.`
            : "";
        if (!found.length)
          return `Nothing${about} is on CISA's list of ${all.length} exploited vulnerabilities. The list only has what CISA confirmed.${old}`;
        return [
          `${count(found.length, "vulnerability", "vulnerabilities")}${about} on CISA's list of what attackers use, newest first. The date after "by" is when US agencies had to act.${old}\n`,
          ...found
            .slice(0, 25)
            .map(
              ({ cve, name, added, due, ransomware }) =>
                `- ${added} ${cve} ${name.replace(/ Vulnerability$/, "")}, by ${due}${ransomware ? ", used for ransomware" : ""}`,
            ),
          ...(found.length > 25
            ? [`- and ${found.length - 25} older ones. Use more words to narrow it down.`]
            : []),
        ].join("\n");
      },
    },
    {
      id: "check_package",
      name: "Check a package first",
      about:
        "Looks at a package before you install it: its age, its makers, scripts that run at once, known holes, and names that look like another one.",
      description:
        "Check a package before you install or add it: latest version, age, licence, deprecated or withdrawn, install scripts, maintainers, source, downloads, known vulnerabilities, and whether the name imitates a popular one. Also shows that a package you remember does not exist. Use it for every new dependency.",
      input: {
        ecosystem: {
          type: "string",
          description: `${Object.keys(REGISTRIES).slice(0, -1).join(", ")} or Maven`,
        },
        name: {
          type: "string",
          description: "For Maven group:artifact, for Packagist vendor/name, for Go the module path",
        },
        version: { type: "string", description: "The latest by default" },
      },
      required: ["ecosystem", "name"],
      reach: "lookup",
      asks: [
        "registry.npmjs.org",
        "api.npmjs.org",
        "pypi.org",
        "crates.io",
        "rubygems.org",
        "proxy.golang.org",
        "repo.packagist.org",
        "api.nuget.org",
        "search.maven.org",
        "api.osv.dev",
        "api.first.org",
        "www.cisa.gov",
        "raw.githubusercontent.com",
      ],
      sends: "The name and version of the package, to its registry and to OSV",
      sample: { ecosystem: "npm", name: "lodash" },
      expect: /github\.com\/lodash\/lodash/,
      async run({ ecosystem: where, name: given, version: at }, ctx) {
        const context = careful(ctx);
        const ecosystem = readEcosystem(where);
        const registry = REGISTRIES[ecosystem];
        if (!registry)
          throw new No(
            `Packages of ${ecosystem} cannot be checked here, only ${Object.keys(REGISTRIES).join(", ")}. search_vulnerabilities knows more ecosystems.`,
          );
        const name = String(given).trim();
        if (!registry.name.test(name) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(name))
          throw new No(
            `"${tidy(name, 80)}" is not a name of a package in ${ecosystem}.${ecosystem === "Maven" ? " Write group:artifact." : ecosystem === "Packagist" ? " Write vendor/name." : ""}`,
          );
        const version = readVersion(at);
        const found = await registry.read(context, name, version);
        const twin = lookalike(ecosystem, name);
        if (!found)
          return `There is no package "${name}" in ${ecosystem}. ${twin ? `Did you mean "${twin}"? ` : ""}If a model or a web page told you to install it, the name may be invented, and somebody could register it for an attack. Do not install it from elsewhere.`;
        const missed = [];
        let holes = { entries: [], missed };
        try {
          if (found.found)
            holes = await byUrgency(
              context,
              (await inOsv(context, { ecosystem, name, version: found.version })).entries,
            );
        } catch (error) {
          context.signal?.throwIfAborted();
          missed.push(`Known holes could not be looked up (${tidy(error.message, 100)}).`);
        }
        const days = (date) => (Date.now() - Date.parse(date)) / DAY;
        const isBig = found.weekly > 100_000;
        const reason = found.gone && tidy(found.gone, 400).replace(/[.\s]+$/, "");
        const known = count(holes.entries.length, "known vulnerability", "known vulnerabilities");
        const notes = [
          version && !found.found && `Version ${version} does not exist.`,
          reason && `Do not use it: ${reason}.`,
          holes.entries.some((entry) => entry.isMalware)
            ? "It is known to contain malicious code."
            : holes.entries.length > 0 && `It has ${known}, see above.`,
          twin &&
            !isBig &&
            `Lead: its name looks like "${twin}", which is far better known. Make sure you mean this one.`,
          days(found.published) < 7 &&
            "Lead: this version is less than a week old. Malicious releases are mostly found within days, so an older version is safer.",
          days(found.created) < 60 && "Lead: the package itself is very new.",
          found.runs?.length &&
            `It runs code when it is installed: ${found.runs.join("; ")}. Read that code first, or install without scripts.`,
          found.people === 1 && "Only one person maintains it.",
          days(found.published) > 1095 &&
            found.version === found.latest &&
            "Nothing new was released for more than three years.",
          !found.licence && !["Go", "Maven"].includes(ecosystem) && "It names no licence.",
        ].filter(Boolean);
        return [
          `${name} ${tidy(found.version, 60)} (${ecosystem})${found.version === found.latest ? ", the latest version" : `. The latest version is ${tidy(found.latest, 60) || "not named"}`}`,
          ...(found.found ? [`Published ${ago(found.published)}, first release ${ago(found.created)}`] : []),
          [
            found.licence && `Licence: ${tidy(found.licence, 80)}`,
            found.people && count(found.people, "maintainer"),
            found.downloads,
          ]
            .filter(Boolean)
            .join(". "),
          `Source: ${found.source ? tidy(found.source, 200).replace(/^git\+|\.git$/g, "") : "not named"}`,
          ...(registry === REGISTRIES.npm && found.found && !found.runs.length
            ? ["Install scripts: none"]
            : []),
          ...(holes.entries.length
            ? [
                `\n${known} in this version:`,
                ...listEntries(holes.entries).slice(0, 6),
                holes.entries.length > 6 && "- more with search_vulnerabilities",
              ]
            : []),
          found.found &&
            !missed.length &&
            !holes.entries.length &&
            "Known vulnerabilities in this version: none reported. The packages it needs were not checked.",
          block("Look twice:", notes),
          notes.length ? "" : "\nNothing stands out. That is no proof that the code is harmless.",
          holes.missed.join(" "),
        ]
          .filter(Boolean)
          .join("\n");
      },
    },
    {
      id: "explain_weakness",
      name: "Explain a weakness",
      about:
        "Says in simple words what a kind of security hole is, such as SQL injection, and how it is usually fixed. Works offline.",
      description:
        "Explain a kind of weakness by CWE number or usual name (XSS, SSRF, IDOR …): official name, OWASP 2025 category, what goes wrong and the typical fix. Use it to pick the right CWE for a finding.",
      input: { weakness: { type: "string", description: "For example CWE-89, or path traversal" } },
      required: ["weakness"],
      reach: "none",
      rare: true,
      sample: { weakness: "SQL injection" },
      expect: /CWE-89[^]*prepared statements/,
      run({ weakness: given }) {
        const { number, entry, others = [], retired } = findWeakness(given);
        const { cwe, weakness, owasp } = readWeakness(number);
        return [
          `${cwe}: ${weakness}`,
          ...(retired
            ? [`CWE-${retired} is no longer in the list of weaknesses. This is the closest one there.`]
            : []),
          `OWASP 2025 category: ${owasp ?? "none listed"}`,
          ...(entry
            ? [`\nWhat goes wrong: ${entry[2]}`, `Typical fix: ${entry[3]}`]
            : ["There is no explanation for this one here."]),
          ...(others.length ? [`\nAlso close: ${others.join(", ")}`] : []),
          `More: https://cwe.mitre.org/data/definitions/${number}.html`,
        ].join("\n");
      },
    },
  ],
};
