// Runs well-known scanners through one simple tool: the right options, a time limit, and a
// short list instead of pages of output. They run on this computer if they are installed,
// otherwise in the Kali machine.
import fs from "node:fs";
import path from "node:path";
import { No, rateOf } from "../reach.mjs";

const MOST = 60; // max. findings in one answer
const quote = (text) => `'${String(text).replaceAll("'", `'\\''`)}'`;
const clean = (text, limit = 300) =>
  String(text ?? "")
    .replace(/\x1b\[[0-9;]{0,12}m/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
const json = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
/** Parses one JSON value per line, the format of many scanners. Other lines are skipped. */
const lines = (text) =>
  text
    .split("\n")
    .map((line) => (line.startsWith("{") ? json(line) : undefined))
    .filter(Boolean);
/** Parses the first JSON value in a text that also has other lines. */
const within = (text) => json(text.slice(Math.max(0, text.search(/[[{]/)))) ?? {};
const RANK = ["critical", "high", "error", "medium", "warning", "moderate", "low", "info", "note", "unknown"];
const byRank = (list) =>
  list.sort((a, b) => (RANK.indexOf(a.rank) + 1 || 99) - (RANK.indexOf(b.rank) + 1 || 99));

/**
 * on      "path": a place in the project; "url" or "host": something in scope
 * bin     the program; package: what brings it in Kali, if it is not there yet
 * line    (target, extra, rate) -> the command. `target` is quoted already; `rate`
 *         is how many requests per second the engagement allows
 * read    (output) -> [{ rank, text }], or a text
 */
const SCANNERS = {
  semgrep: {
    on: "path",
    bin: "semgrep",
    about: "code patterns in many languages (needs internet for its rules)",
    online: true,
    line: (at) => `semgrep scan --config auto --json --quiet --timeout 20 --max-target-bytes 2000000 ${at}`,
    read: (out) =>
      (within(out).results ?? []).map(({ check_id: id, path: file, start, extra }) => ({
        rank: clean(extra?.severity).toLowerCase(),
        text: `${file}:${start?.line} ${id?.split(".").at(-1)}: ${clean(extra?.message, 220)}`,
      })),
  },
  bandit: {
    on: "path",
    bin: "bandit",
    package: "bandit",
    about: "security problems in Python code",
    line: (at) => `bandit -r -q -f json ${at}`,
    read: (out) =>
      (within(out).results ?? []).map((hit) => ({
        rank: clean(hit.issue_severity).toLowerCase(),
        text: `${hit.filename}:${hit.line_number} ${hit.test_id} ${clean(hit.issue_text, 220)} (sure: ${clean(hit.issue_confidence).toLowerCase()})`,
      })),
  },
  gitleaks: {
    on: "path",
    bin: "gitleaks",
    package: "gitleaks",
    about: "keys and passwords in files and git history",
    // A program for Windows knows no /dev/stdout, so there the report goes through a file.
    line: (at, _extra, _rate, isNative) =>
      isNative
        ? `f="$(mktemp)"; gitleaks dir ${at} --no-banner --redact --report-format json --report-path "$(cygpath -w "$f")" 2>/dev/null; cat "$f"; rm -f "$f"`
        : `gitleaks dir ${at} --no-banner --redact --report-format json --report-path /dev/stdout 2>/dev/null`,
    read: (out) =>
      (Array.isArray(within(out)) ? within(out) : []).map((hit) => ({
        rank: "high",
        text: `${hit.File}:${hit.StartLine} ${hit.RuleID}: ${clean(hit.Description, 160)}`,
      })),
  },
  trivy: {
    on: "path",
    bin: "trivy",
    package: "trivy",
    about: "known vulnerabilities, secrets and settings of a project or image (needs internet)",
    online: true,
    line: (at) => `trivy fs --quiet --format json --scanners vuln,secret,misconfig ${at}`,
    read: (out) =>
      (within(out).Results ?? []).flatMap((part) => [
        ...(part.Vulnerabilities ?? []).map((hit) => ({
          rank: clean(hit.Severity).toLowerCase(),
          text: `${part.Target}: ${hit.PkgName} ${hit.InstalledVersion} ${hit.VulnerabilityID}${hit.FixedVersion ? `, fixed in ${hit.FixedVersion}` : ", no fix yet"}: ${clean(hit.Title, 140)}`,
        })),
        ...(part.Misconfigurations ?? []).map((hit) => ({
          rank: clean(hit.Severity).toLowerCase(),
          text: `${part.Target}: ${hit.ID} ${clean(hit.Title, 160)}`,
        })),
        ...(part.Secrets ?? []).map((hit) => ({
          rank: "high",
          text: `${part.Target}:${hit.StartLine} secret: ${clean(hit.Title, 120)}`,
        })),
      ]),
  },
  hadolint: {
    on: "path",
    bin: "hadolint",
    about: "mistakes in a Dockerfile",
    line: (at) => `hadolint --format json ${at}`,
    read: (out) =>
      (Array.isArray(within(out)) ? within(out) : []).map((hit) => ({
        rank: hit.level,
        text: `${hit.file}:${hit.line} ${hit.code} ${clean(hit.message)}`,
      })),
  },
  shellcheck: {
    on: "path",
    bin: "shellcheck",
    package: "shellcheck",
    about: "mistakes in a shell script",
    line: (at) => `shellcheck --format=json ${at}`,
    read: (out) =>
      (Array.isArray(within(out)) ? within(out) : []).map((hit) => ({
        rank: hit.level,
        text: `${hit.file}:${hit.line} SC${hit.code} ${clean(hit.message)}`,
      })),
  },
  "osv-scanner": {
    on: "path",
    bin: "osv-scanner",
    about: "known vulnerabilities of packages (needs internet)",
    online: true,
    line: (at) => `osv-scanner scan source --recursive --format json ${at}`,
    read: (out) =>
      (within(out).results ?? []).flatMap(({ source, packages }) =>
        packages.flatMap(({ package: item, groups }) =>
          groups.map((group) => ({
            rank:
              Number(group.max_severity) >= 9
                ? "critical"
                : Number(group.max_severity) >= 7
                  ? "high"
                  : "medium",
            text: `${path.basename(source.path)}: ${item.name} ${item.version} ${group.ids.join(", ")}`,
          })),
        ),
      ),
  },
  yara: {
    on: "path",
    bin: "yara",
    package: "yara",
    about: "malware patterns; extra is the rules file in the project",
    needsExtra: "the path of a rules file",
    line: (at, extra) => `yara -r -w ${extra} ${at}`,
    read: (out) =>
      out
        .split("\n")
        .filter(Boolean)
        .map((text) => ({ rank: "medium", text: clean(text) })),
  },
  binwalk: {
    on: "path",
    bin: "binwalk",
    package: "binwalk",
    about: "files inside a firmware or other binary",
    line: (at) => `binwalk ${at}`,
    read: (out) => out.trim(),
  },
  checksec: {
    on: "path",
    bin: "checksec",
    package: "checksec",
    about: "protections of a program",
    line: (at) => `checksec --file=${at} --output=json || checksec file ${at}`,
    read: (out) => clean(out, 1500),
  },
  nmap: {
    on: "host",
    bin: "nmap",
    about: "open ports, services and versions; extra: ports such as 1-1000",
    line: (at, extra) =>
      `nmap -n -sT -Pn -sV --version-light -T3 ${extra ? `-p ${extra}` : "--top-ports 200"} -oX - ${at}`,
    extra: /^[\d,TUtu:-]{1,300}$/,
    read: (out) =>
      [
        ...out.matchAll(
          /<port protocol="(\w+)" portid="(\d+)"><state state="open"[^>]{0,200}\/>(?:<service ([^>]{0,800}))?/g,
        ),
      ].map(([, protocol, port, service = ""]) => ({
        rank: "info",
        text: `${port}/${protocol} open ${["name", "product", "version", "extrainfo"]
          .map((key) => service.match(new RegExp(`\\b${key}="([^"]{0,200})"`))?.[1])
          .filter(Boolean)
          .join(" ")}`,
      })),
  },
  sslscan: {
    on: "host",
    withPort: true,
    bin: "sslscan",
    about: "encryption of a server: versions, ciphers, certificate",
    line: (at) => `sslscan --no-colour --no-failed ${at}`,
    read: (out) =>
      out
        .split("\n")
        .map((line) => line.trimEnd())
        .filter((line) =>
          /enabled|Accepted|Preferred|Subject|Issuer|Not valid|vulnerable|RSA|Signature|heartbleed/i.test(
            line,
          ),
        )
        .slice(0, 60)
        .join("\n"),
  },
  nikto: {
    on: "url",
    bin: "nikto",
    about: "known files and mistakes of a web server",
    line: (at) => `nikto -ask no -nointeractive -maxtime 240s -Tuning 1234567890abcde -h ${at}`,
    read: (out) =>
      out
        .split("\n")
        .flatMap((line) => line.match(/^\+ \[\d+\] (.*?)(?:\. See: .*)?$/)?.[1] ?? [])
        .map((text) => ({ rank: "info", text: clean(text) })),
  },
  whatweb: {
    on: "url",
    bin: "whatweb",
    about: "what a website is made with",
    line: (at) => `whatweb --color=never --log-json=/dev/stdout -q ${at}`,
    read: (out) =>
      (Array.isArray(within(out)) ? within(out) : []).map((hit) => ({
        rank: "info",
        text: `${hit.target} ${hit.http_status}: ${Object.entries(hit.plugins ?? {})
          .map(
            ([name, found]) =>
              `${name}${found.version ? ` ${found.version}` : found.string ? ` (${clean([found.string].flat().join(", "), 80)})` : ""}`,
          )
          .join("; ")}`,
      })),
  },
  wafw00f: {
    on: "url",
    bin: "wafw00f",
    about: "whether a firewall stands in front of a website",
    line: (at) => `wafw00f --no-colors -a ${at} | tail -5`,
    read: (out) => clean(out, 800),
  },
  nuclei: {
    on: "url",
    bin: "nuclei",
    about: "known vulnerabilities by templates; extra: tags such as cve,exposure",
    line: (at, extra, rate) =>
      `nuclei -u ${at} -silent -jsonl -no-color -disable-update-check -rate-limit ${rate} -concurrency 5 -bulk-size 5 -timeout 6 -exclude-tags dos,fuzz,intrusive,bruteforce,brute-force ${extra ? `-tags ${extra}` : "-severity medium,high,critical"}`,
    extra: /^[a-z0-9,_-]{1,200}$/i,
    read: (out) =>
      lines(out).map((hit) => ({
        rank: hit.info?.severity,
        text: `${hit["template-id"]}: ${clean(hit.info?.name, 140)} at ${hit["matched-at"]}`,
      })),
  },
  ffuf: {
    on: "url",
    bin: "ffuf",
    about:
      "hidden files and folders; the address has FUZZ where words go (4,600 words, or 960 where the pace is slow)",
    line: (at, _extra, rate) =>
      `ffuf -u ${at} -w /usr/share/dirb/wordlists/${rate < 20 ? "small" : "common"}.txt -rate ${rate} -t 10 -maxtime 240 -ac -s -json`,
    needs: /FUZZ/,
    read: (out) =>
      lines(out).map((hit) => ({
        rank: "info",
        text: `${hit.status} ${hit.url} (${hit.length} bytes${hit.redirectlocation ? `, to ${hit.redirectlocation}` : ""})`,
      })),
  },
  sqlmap: {
    on: "url",
    bin: "sqlmap",
    about: "SQL injection in the parameters of an address; only finds it, never copies data",
    line: (at, _extra, rate) =>
      `sqlmap -u ${at} --batch --level 2 --risk 1 --threads 1 --delay ${(1 / rate).toFixed(2)} --timeout 8 --retries 1 --technique=BEU --flush-session --output-dir=/tmp/sqlmap | grep -E '^Parameter:|^ +(Type|Title|Payload):|^back-end DBMS|injectable$|CRITICAL' | tail -40`,
    needs: /[?*]/,
    read: (out) => out.trim(),
  },
  subfinder: {
    on: "host",
    bin: "subfinder",
    about: "subdomains from public sources (needs internet; the app's find_subdomains needs nothing)",
    online: true,
    line: (at) => `subfinder -silent -d ${at}`,
    read: (out) => out.trim(),
  },
};

const windows = process.platform === "win32";
/** Whether a program is on this computer. */
const isHere = (name) =>
  (process.env.PATH ?? "")
    .split(path.delimiter)
    .some(
      (dir) =>
        dir && (windows ? [".exe", ".cmd"] : [""]).some((end) => fs.existsSync(path.join(dir, name + end))),
    );

/**
 * Do not destructure `context` in the parameters: outside of an engagement, just reading its
 * `target` throws.
 */
function targetFor({ on, needs, withPort }, target, context) {
  if (on === "path") {
    const { folder } = context;
    const inside = folder.relative(path.resolve(folder.root, target || "."));
    if (inside.startsWith("..")) throw new No(`"${target}" is outside the project folder.`);
    if (inside && !folder.has(inside) && !folder.isFolder(inside))
      throw new No(`There is no "${target}" in the project.`);
    return `./${inside}`;
  }
  if (!context.engagement)
    throw new No("This scanner needs a security engagement, which says what may be tested.");
  const url = /^https?:\/\//.test(target) ? URL.parse(target) : undefined;
  if (on === "url" && !url) throw new No("Give the complete address, with http:// or https://.");
  const [, name, port] = url
    ? [0, url.hostname, url.port]
    : /^(.*?)(?::(\d{1,5}))?$/.exec(String(target ?? "").trim());
  const host = name;
  if (!context.target.includes(host)) throw new No(`${host} is not in scope.`);
  const isHere = /^(?:127\.|localhost$|\[?::1)/.test(host);
  if (isHere && !url)
    throw new No(
      "Kali reaches this computer only by complete addresses with a port, such as http://127.0.0.1:3000/. Use check_ports for its ports.",
    );
  if (needs && !needs.test(target))
    throw new No(
      needs.source.includes("FUZZ")
        ? "Put FUZZ in the address where words should go, for example https://example.com/FUZZ."
        : "The address needs a parameter, for example ?id=1.",
    );
  return on === "url"
    ? target.replace(/^(https?:\/\/)(?:localhost|\[::1\])/i, "$1127.0.0.1")
    : withPort && port
      ? `${isHere ? "127.0.0.1" : host}:${port}`
      : host;
}

/** Builds the whole command. The user is asked about exactly the command that runs. */
function commandFor(found, { target, extra }, context) {
  const at = quote(targetFor(found, target, context));
  const more = extra && found.needsExtra ? quote(targetFor({ on: "path" }, extra, context)) : extra;
  const isNative = windows && found.on === "path" && isHere(found.bin);
  return found.line(at, more, context.engagement ? rateOf(context.engagement) : 10, isNative);
}

export default {
  id: "programs",
  name: "Known scanners",
  icon: "terminal",
  about:
    "Runs scanners such as Semgrep, Trivy, nmap or nuclei with sensible options and shows a short list. What is not installed here runs in Kali.",
  when: ({ engagement }) => (engagement ? "always" : "needed"),
  tools: [
    {
      id: "run_scanner",
      name: "Run a scanner",
      about:
        "Starts one of the well-known scanners on the project or on a target in scope, and sums up what it says.",
      description: `Run a known scanner and get a short, ranked list. On the project (target: a path): ${Object.entries(
        SCANNERS,
      )
        .filter(([, { on }]) => on === "path")
        .map(([name]) => name)
        .join(", ")}. On a target in scope (host or address): ${Object.entries(SCANNERS)
        .filter(([, { on }]) => on !== "path")
        .map(([name]) => name)
        .join(", ")}. Results are leads: verify them. list_scanners explains each.`,
      input: {
        scanner: { type: "string", enum: Object.keys(SCANNERS) },
        target: {
          type: "string",
          description: "A path in the project (all of it by default), a host, or an address",
        },
        extra: {
          type: "string",
          description: "Only for some: ports for nmap, tags for nuclei, rules for yara",
        },
        seconds: {
          type: "integer",
          description: "Time limit, 300 by default, at most 1800. nuclei needs more at a slow pace",
        },
      },
      required: ["scanner"],
      reach: "linux",
      shown: ({ scanner, target, extra }) => `${scanner} ${target ?? "."}${extra ? ` ${extra}` : ""}`,
      risky(args, context) {
        const found = SCANNERS[args.scanner];
        if (!found || found.on === "path") return undefined;
        try {
          return commandFor(found, args, context);
        } catch {
          return undefined; // `run` reports the error, and nothing is started
        }
      },
      async run({ scanner, target, extra, seconds = 300 }, context) {
        const { app, task, lane, signal, leave, run } = context;
        const found = Object.hasOwn(SCANNERS, scanner) && SCANNERS[scanner];
        if (!found)
          throw new No(`There is no scanner "${scanner}". There are: ${Object.keys(SCANNERS).join(", ")}.`);
        if (found.needsExtra && !extra) throw new No(`"extra" is missing: ${found.needsExtra}.`);
        if (extra && found.extra && !found.extra.test(extra))
          throw new No('"extra" has characters that do not belong there.');
        if (found.online && !["internet", "full", "bypass"].includes(task.access))
          throw new No(
            `${scanner} needs internet access, which this task does not have. The app's own scan_code, scan_secrets and check_dependencies work without it.`,
          );
        const command = commandFor(found, { target, extra }, context);
        const limit = Math.min(1800, Math.max(10, Number(seconds) || 300));
        let output;
        let code;
        let place = "on this computer";
        if (found.on === "path" && isHere(found.bin)) {
          const { stdout, stderr, exitCode } = await run(command, { timeoutMs: limit * 1000 });
          output = stdout || stderr;
          code = exitCode;
          if (exitCode === 127) throw new Error(`${scanner} did not start: ${clean(stderr)}`);
        } else {
          place = "in Kali";
          await app.linux.assertReady("kali", leave);
          if ((await app.linux.exec(task, lane, "kali", `command -v ${found.bin}`, { signal })).code) {
            if (!found.package)
              throw new No(`${scanner} is not installed here, and Kali has no package for it.`);
            await app.linux.add(task, lane, "kali", [found.package], signal);
          }
          ({ output, code } = await app.linux.exec(task, lane, "kali", command, {
            timeout: limit * 1000,
            signal,
          }));
        }
        const result = found.read(output);
        // A scan that was cut off or never started must not look like a clean result.
        const isCut = code === 124 || code === 137;
        const cut = isCut
          ? `Stopped after ${limit} seconds, so this is NOT complete. Give it more seconds, or less to do${scanner === "nuclei" ? ", for example with extra: cve,exposure" : ""}.\n`
          : "";
        if (typeof result === "string")
          return `${scanner} ${place}\n${cut}${result || clean(output, 800) || "It printed nothing."}`;
        if (!result.length && code && !isCut)
          throw new Error(
            `${scanner} failed (exit code ${code}): ${clean(output.split("\n").filter(Boolean).slice(-6).join(" "), 600) || "it printed nothing"}`,
          );
        if (!result.length)
          return `${cut}${scanner} ${place}: ${isCut ? "nothing found until then" : "nothing found"}.${
            /error|fatal|unable|failed/i.test(output)
              ? ` It also said: ${clean(
                  output
                    .split("\n")
                    .filter((line) => /error|fatal|unable|failed/i.test(line))
                    .slice(0, 3)
                    .join(" "),
                  500,
                )}`
              : ""
          }`;
        const list = byRank(result);
        return `${cut}${scanner} ${place}: ${list.length} ${list.length === 1 ? "result" : "results"}\n${list
          .slice(0, MOST)
          .map(({ rank, text }) => `- ${rank && rank !== "info" ? `[${rank}] ` : ""}${text}`)
          .join("\n")}${list.length > MOST ? `\n(${list.length - MOST} more; scan a smaller part)` : ""}`;
      },
    },
    {
      id: "list_scanners",
      name: "List the scanners",
      about:
        "Shows which scanners there are, what each is good for, and which are installed on this computer.",
      description: "List the scanners that run_scanner knows, what each does, and where it would run.",
      reach: "none",
      rare: true,
      sample: {},
      expect: /nmap/,
      run: () =>
        Object.entries(SCANNERS)
          .map(
            ([name, { on, bin, about }]) =>
              `- ${name} (${on === "path" ? "project" : "target"}, ${isHere(bin) && on === "path" ? "installed here" : "in Kali"}): ${about}`,
          )
          .join("\n"),
    },
  ],
};
