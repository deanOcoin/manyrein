// Log files of any size: what happened when, who stands out, and what looks like an attack.
// Anything that is only a guess is called a lead.
import { No } from "../reach.mjs";
import { count, decodeText, isText, line, many, piecesOf, sizeText, some } from "./files-bytes.mjs";
import { kindOf } from "./files-kinds.mjs";
import { decodeEntities } from "./files-xml.mjs";
import { gunzipping } from "./files-zip.mjs";

const MOST_BYTES = 2 * 2 ** 30;
const MOST_TIME = 45_000;
const LONGEST = 16_384; // max. characters read per line
const WHOLE = 48 << 20; // max. bytes of a file with a single JSON value, which has to be read at once
const KEPT = 100_000; // max. different values that are counted
const MOST_RECORDS = 500_000; // max. records in a single JSON value
const MOST_LISTS = 2_000_000; // max. lists and objects in it, because JSON.parse blocks the event loop

// ---------------------------------------------------------------- lines

/**
 * Yields batches of lines as [number, text], also from a GZIP file. Each text is a copy,
 * because a slice would keep the whole string in memory. `state` records how far it got.
 */
async function* linesOf(source, pause, state) {
  const until = Date.now() + MOST_TIME;
  const isPacked = kindOf(source).name === "GZIP";
  const isWide = source.slice(0, 2).toString("hex") === "fffe"; // UTF-16 as exported by Windows
  const pieces = isPacked
    ? gunzipping(source, {})
    : piecesOf(source, { start: isWide ? 2 : 0 }).map(([, bytes]) => bytes);
  let [rest, number, seen, isSkipping] = [Buffer.alloc(0), 0, 0, false];
  const text = (bytes, from, to) => bytes.toString("latin1", from, Math.min(to, from + LONGEST)); // latin1 is fast; decoded properly when a line is shown
  for await (const piece of pieces) {
    seen += piece.length;
    const bytes = Buffer.concat([rest, isWide ? Buffer.from(piece.toString("utf16le")) : piece]);
    const found = [];
    let at = 0;
    for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, at)) {
      if (!isSkipping)
        found.push([++number, text(bytes, at, bytes[end - 1] === 13 ? Math.max(at, end - 1) : end)]);
      isSkipping = false;
      at = end + 1;
    }
    rest = bytes.subarray(at);
    if (rest.length > LONGEST) {
      if (!isSkipping) found.push([++number, text(rest, 0, LONGEST)]); // drop the rest of an overlong line
      [rest, isSkipping] = [Buffer.alloc(0), true];
    }
    yield found;
    await pause();
    if (seen > MOST_BYTES || Date.now() > until) {
      state.stopped = `Only the first ${sizeText(seen)}${isPacked ? " (unpacked)" : ` of ${sizeText(source.size)}`} were read, up to line ${count(number)}. Split the file in the sandbox to read the rest.`;
      return;
    }
  }
  if (rest.length && !isSkipping) yield [[++number, text(rest, 0, rest.length)]];
}

/** Log lines are kept as latin1, one character per byte, and only decoded when shown. */
const readable = (text, most = 220) => line(decodeText(Buffer.from(String(text), "latin1")), most);
const asBytes = (text) => Buffer.from(text).toString("latin1");
/** A short copy for values that are kept, because a slice would keep the whole line in memory. */
const own = (text) => Buffer.from(text.slice(0, 300), "latin1").toString("latin1");
/**
 * A value of a JSON record as text. Objects are skipped, because a record can contain a
 * "toString" that throws.
 */
const said = (value) =>
  value === undefined || value === null || typeof value === "object" ? "" : String(value);

// ------------------------------------------------------------- counting

/** Counts values, with a limit on the number of different ones. */
class Tally {
  #seen = new Map();
  more = 0;

  add(key, by = 1) {
    if (!key) return;
    const times = this.#seen.get(key);
    if (times !== undefined) this.#seen.set(key, times + by);
    else if (this.#seen.size < KEPT) this.#seen.set(own(key), by);
    else this.more += by;
  }

  get size() {
    return this.#seen.size;
  }

  get = (key) => this.#seen.get(key) ?? 0;
  top = (most) => [...this.#seen].sort((a, b) => b[1] - a[1]).slice(0, most);
  text = (most, show = (key) => readable(key, 160)) => [
    ...this.top(most).map(([key, n]) => `${show(key)} (${count(n)})`),
    ...(this.size > most ? [`… ${count(this.size - most)} more`] : []),
  ];
}

/** A repeated event: how often, from whom, and the first few lines. */
class Signs {
  #found = new Map();
  #unit;

  constructor(unit = "line") {
    this.#unit = unit;
  }

  add(name, number, text, { who, note } = {}) {
    if (!this.#found.has(name))
      this.#found.set(name, { times: 0, who: new Set(), notes: new Tally(), lines: [] });
    const sign = this.#found.get(name);
    sign.times++;
    if (who && sign.who.size < 5000 && !sign.who.has(who)) sign.who.add(own(who));
    sign.notes.add(note);
    if (sign.lines.length < 3) sign.lines.push(`  ${this.#unit} ${count(number)}: ${readable(text)}`);
  }

  lines() {
    return [...this.#found]
      .sort((a, b) => b[1].times - a[1].times)
      .map(
        ([name, { times, who, notes, lines }]) =>
          `- ${name}: ${many(times, this.#unit)}${
            who.size
              ? `, from ${some(
                  [...who].slice(0, 50).map((one) => readable(one, 60)),
                  4,
                ).join(", ")}`
              : ""
          }${notes.size ? `, ${notes.text(4).join(", ")}` : ""}\n${lines.join("\n")}`,
      );
  }
}

/** Minutes with far more lines than usual. */
function peaks(minutes) {
  const all = minutes.top(KEPT);
  if (all.length < 5) return [];
  const usual = all.map(([, n]) => n).sort((a, b) => a - b)[Math.floor(all.length / 2)];
  const high = all.filter(([, n]) => n >= 50 && n > usual * 5).slice(0, 3);
  return high.length
    ? [
        `- Peaks (usual are ${count(usual)} lines a minute): ${high.map(([minute, n]) => `${minute} with ${count(n)}`).join(", ")}`,
      ]
    : [];
}

// --------------------------------------------------------------- attacks

const ATTACKS = [
  [
    "Path traversal",
    /(?:\.\.[\\/]){2,20}|\/etc\/(?:passwd|shadow|hosts)\b|\b(?:boot|win)\.ini\b|\/proc\/self\//i,
  ],
  [
    "SQL injection",
    /\bunion\b[\s\S]{1,40}?\bselect\b|['")]\s{0,5}(?:or|and)\s{1,5}['"(\d]{1,5}[\w'"]{0,20}\s{0,3}(?:=|like|<|>)|\b(?:sleep|benchmark|pg_sleep|extractvalue|updatexml)\s{0,3}\(|information_schema|\bwaitfor\s{1,5}delay\b|xp_cmdshell|\border\s{1,5}by\s{1,5}\d{1,3}\s{0,5}(?:--|#)/i,
  ],
  ["Log4Shell (JNDI lookups)", /\$\{[\s\S]{0,60}?(?:jndi|lower|upper|env|::-)/i],
  [
    "Template or expression injection",
    /\{\{[\s\S]{1,80}?\}\}|\$\{[\s\S]{1,80}?\}|<%=|#\{[\s\S]{1,80}?\}|%\{\s{0,3}\(?#/,
  ],
  [
    "Cross-site scripting",
    /<\s{0,3}(?:script|svg|img|iframe|body)[\s>/]|\bjavascript:|\bon(?:error|load|mouseover|focus|toggle)\s{0,3}=|\balert\s{0,3}[(`]/i,
  ],
  [
    "Command injection",
    /(?:[;|&`\n]|\$\()\s{0,3}(?:id|whoami|cat|ls|uname|wget|curl|nc|ncat|bash|sh|ping|powershell|cmd|python\d?|perl)(?:[\s;|&`)]|$)|\/bin\/(?:ba)?sh\b/i,
  ],
  [
    "Addresses as parameters (SSRF or file inclusion)",
    /[?&][\w.[\]-]{1,60}=(?:https?|ftp|php|data|expect|file|gopher|dict|ldap):\/{0,3}[\w.[/]/i,
  ],
  [
    "Web shells",
    /\/(?:c99|r57|b374k|wso|webshell|shell|cmd|backdoor)\d{0,3}\.(?:php\d?|jspx?|aspx?|phtml)|[?&](?:cmd|exec|command)=/i,
  ],
  [
    "Requests for secret files",
    /\/\.(?:env|git|svn|hg|aws|ssh|htpasswd|htaccess|npmrc|docker|vscode)\b|\/wp-config\.php|\.(?:bak|old|sql|swp|pem|key|p12|kdbx|tfstate)(?:$|[?\s])|\/(?:actuator|server-status|phpinfo|heapdump|debug\/pprof)\b/i,
  ],
  [
    "Requests for admin pages",
    /\/(?:phpmyadmin|pma|wp-login\.php|xmlrpc\.php|administrator|manager\/html|solr\/admin|boaform|cgi-bin|HNAP1|owa\/auth|autodiscover)\b/i,
  ],
  ["Serialized objects", /\brO0AB|\bO:\d{1,3}:%?"|AAEAAAD\/{3}|\baced0005/],
];
const SCANNERS =
  /sqlmap|nikto|nmap|masscan|zgrab|gobuster|dirbuster|feroxbuster|ffuf|wpscan|nuclei|acunetix|nessus|openvas|burp|hydra|zaproxy|\bzap\b|arachni|whatweb|wfuzz|dirsearch|netsparker|invicti|qualys|metasploit|commix|jaeles|l9explore|l9tcpid|censys|shodan|expanse|internet-measurement|leakix/i;
const HAS_SIGN =
  /[%'"<>{}$;|`(\\]|\.\.|\/\.|=|\/(?:wp-|etc|proc|php|cgi|admin|owa|solr|man|boa|HNAP|act|server|heap|debug|c99|r57|shell|cmd)|\.(?:bak|old|sql|swp|pem|key|p12|tf|ph|jsp|asp)/i;

/** Decodes a request up to two times, because attackers encode their input once or twice. */
function plainRequest(text) {
  if (!text.includes("%") && !text.includes("+")) return text;
  let out = text.replaceAll("+", " ");
  for (let i = 0; i < 2 && /%[0-9a-f]{2}/i.test(out); i++)
    out = out.replace(/%([0-9a-f]{2})/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
  return out;
}

function attackIn(text) {
  if (!HAS_SIGN.test(text)) return [];
  const plain = plainRequest(text);
  return ATTACKS.filter(([, pattern]) => pattern.test(plain)).map(([name]) => name);
}

// ------------------------------------------------------- web access logs

const LOGIN_PAGE =
  /\/(?:[\w-]{0,30}(?:login|signin|sign-in|logon|session|auth|token|password|xmlrpc)[\w-]{0,30})(?:\.\w{2,5})?\/?$/i;

function studyWeb() {
  const [addresses, statuses, paths, agents, minutes] = [
    new Tally(),
    new Tally(),
    new Tally(),
    new Tally(),
    new Tally(),
  ];
  const signs = new Signs();
  const visitors = new Map(); // address -> its activity
  let sent = 0;
  return {
    name: "web access log",
    add(
      { address = "?", status, method, path = "", agent = "", referrer = "", size = 0, minute },
      number,
      text,
    ) {
      addresses.add(address);
      statuses.add(String(status));
      const place = own(path.slice(0, 200).split("?", 1)[0]);
      paths.add(place);
      agents.add(agent.slice(0, 200));
      minutes.add(minute);
      sent += size;
      if (!visitors.has(address) && visitors.size < KEPT)
        visitors.set(own(address), { lines: 0, missing: 0, size: 0, logins: new Map() });
      const visitor = visitors.get(address) ?? { lines: 0, missing: 0, size: 0, logins: new Map() };
      visitor.lines++;
      visitor.size += size;
      if (status === 404) visitor.missing++;
      if (
        method === "POST" &&
        LOGIN_PAGE.test(place) &&
        (visitor.logins.has(place) || visitor.logins.size < 50)
      ) {
        const login = visitor.logins.get(place) ?? { times: 0, refused: 0, first: number };
        const isRefused = status === 401 || status === 403 || status === 429;
        login.times++;
        if (isRefused) login.refused++;
        else if (login.refused >= 5 && status < 400) login.worked ??= { number, status };
        login.last = number;
        visitor.logins.set(place, login);
      }
      const who = { who: address, note: `status ${status}` };
      for (const name of attackIn(`${path} ${referrer.length > 5 ? referrer : ""}`))
        signs.add(name, number, text, who);
      if (agent && SCANNERS.test(agent))
        signs.add(`Scanner ${line(agent.match(SCANNERS)[0], 40)} by its own name`, number, text, who);
      if (/\$\{|<script|\(\)\s{0,3}\{/i.test(agent)) signs.add("Attack in the user agent", number, text, who);
    },
    lines() {
      const leads = [];
      for (const [address, { logins, missing, lines }] of visitors) {
        for (const [place, { times, refused, first, last, worked }] of logins) {
          if (times >= 20 || refused >= 10)
            leads.push([
              times,
              `- Possible password guessing: ${readable(address, 60)} sent ${count(times)} logins to ${readable(place, 100)}, ${count(refused)} refused (lines ${count(first)} to ${count(last)})${worked ? `. Then the answer was ${worked.status} in line ${count(worked.number)}, so one may have WORKED` : ""}`,
            ]);
        }
        if (missing >= 100 && missing > lines / 3)
          leads.push([
            missing,
            `- Possible search for hidden pages: ${readable(address, 60)} got ${count(missing)} times "not found" in ${count(lines)} requests`,
          ]);
      }
      const most = [...visitors].sort((a, b) => b[1].size - a[1].size)[0];
      if (most && most[1].size > 100 << 20 && most[1].size > sent / 2 && visitors.size > 5)
        leads.push([
          1,
          `- ${readable(most[0], 60)} received ${sizeText(most[1].size)}, more than half of everything`,
        ]);
      return {
        leads: [
          ...leads
            .sort((a, b) => b[0] - a[0])
            .slice(0, 15)
            .map(([, text]) => text),
          ...signs.lines(),
          ...peaks(minutes),
        ],
        facts: [
          `Answers: ${statuses.text(12).join(", ")}`,
          `Addresses (${count(addresses.size)}): ${addresses.text(12, (address) => `${readable(address, 60)}${visitors.get(address)?.missing > 20 ? ` [${count(visitors.get(address).missing)} not found]` : ""}`).join(", ")}`,
          `Pages (${count(paths.size)}): ${paths.text(12, readable).join(", ")}`,
          `Programs (${count(agents.size)}): ${agents.text(8, readable).join("; ")}`,
          ...(sent ? [`Sent: ${sizeText(sent)}`] : []),
        ],
      };
    },
  };
}

const ACCESS =
  /^(?:(\S{1,250}):\d{1,5} )?(\S{1,100}) \S{1,100} (?:\S{1,100}|[^[]{1,100}) ?\[([^\]]{10,40})\] "([A-Z]{3,10}) ((?:[^"\\]|\\.){0,8000}?)(?: HTTP\/[\d.]{1,4})?" (\d{3}) (\d{1,15}|-)(?: "((?:[^"\\]|\\.){0,8000})" "((?:[^"\\]|\\.){0,8000})")?/;

function readAccess(text) {
  const match = ACCESS.exec(text);
  if (!match) {
    const broken =
      /^(\S{1,100}) \S{1,100} \S{1,100} \[([^\]]{10,40})\] "((?:[^"\\]|\\.){0,8000})" (\d{3}) /.exec(text); // not even an HTTP request
    return (
      broken && {
        address: broken[1],
        time: broken[2],
        minute: broken[2].slice(0, 17),
        method: "",
        path: broken[3],
        status: +broken[4],
      }
    );
  }
  const [, , address, time, method, path, status, size, referrer, agent] = match;
  return {
    address,
    time,
    minute: time.slice(0, 17),
    method,
    path,
    status: +status,
    size: +size || 0,
    referrer,
    agent,
  };
}

/** IIS logs name their columns in a header line. */
function readerOfW3c(first) {
  let columns = first.slice(9).trim().split(/\s+/);
  const at = (parts, name) => parts[columns.indexOf(name)]?.replace(/^-$/, "");
  return (text) => {
    if (text.startsWith("#Fields:")) columns = text.slice(9).trim().split(/\s+/);
    if (text.startsWith("#")) return undefined;
    const parts = text.split(" ", 60);
    const time = `${at(parts, "date") ?? ""} ${at(parts, "time") ?? ""}`.trim();
    const query = at(parts, "cs-uri-query");
    return parts.length < 4
      ? undefined
      : {
          address: at(parts, "c-ip"),
          time,
          minute: time.slice(0, 16),
          method: at(parts, "cs-method"),
          path: `${at(parts, "cs-uri-stem") ?? ""}${query ? `?${query}` : ""}`,
          status: Number(at(parts, "sc-status")),
          size: Number(at(parts, "sc-bytes")) || 0,
          agent: at(parts, "cs(User-Agent)")?.replaceAll("+", " "),
          referrer: at(parts, "cs(Referer)"),
        };
  };
}

// ----------------------------------------------------- logins and syslog

const SYSLOG =
  /^(?:<\d{1,3}>)?([A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d|\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d\S{0,14}) (\S{1,255}) ([^:[\s]{1,100})(?:\[\d{1,10}\])?: ([\s\S]*)$/;
const SYSLOG_NEW =
  /^<\d{1,3}>1 (\S{1,40}) (\S{1,255}) (\S{1,100}) (?:\S{1,128} \S{1,100} )(?:-|\[[^\]]{0,2000}\]) ?([\s\S]*)$/;

function readSyslog(text) {
  const match = SYSLOG.exec(text) ?? SYSLOG_NEW.exec(text);
  return (
    match && {
      time: match[1],
      minute: match[1][4] === "-" ? match[1].slice(0, 16) : match[1].slice(0, 12),
      host: match[2],
      program: match[3],
      message: match[4],
    }
  );
}

function studySyslog() {
  const [programs, hosts, minutes, failedBy, failedUsers, commands] = [
    new Tally(),
    new Tally(),
    new Tally(),
    new Tally(),
    new Tally(),
    new Tally(),
  ];
  const signs = new Signs();
  const tries = new Map(); // address -> { failed, users }
  const [accepted, after] = [[], []];
  let names = 0; // user names remembered for all addresses together
  const failed = (address, user) => {
    failedBy.add(address);
    failedUsers.add(user);
    if (!tries.has(address) && tries.size < KEPT) tries.set(own(address), { failed: 0, users: new Set() });
    const one = tries.get(address);
    if (!one) return;
    one.failed++;
    if (one.users.size < 1000 && names < KEPT && !one.users.has(user)) {
      one.users.add(own(user));
      names++;
    }
  };
  return {
    name: "system log",
    add({ host, program, message, minute }, number, text) {
      programs.add(program);
      hosts.add(host);
      minutes.add(minute);
      const refused =
        /^(?:message repeated (\d{1,5}) times: \[ ?)?Failed (?:password|publickey|keyboard-interactive\/pam|none) for (?:invalid user )?(\S{0,100}) from (\S{1,60})/.exec(
          message,
        );
      if (refused)
        for (let i = 0; i < Math.min(1000, Number(refused[1]) || 1); i++) failed(refused[3], refused[2]);
      const other =
        !refused &&
        /authentication failure;[^\n]{0,300}?rhost=(\S{1,100})(?:\s{1,4}user=(\S{1,100}))?/.exec(message);
      if (other && !/^sshd/.test(program)) failed(other[1], other[2] ?? "?");
      const login = /^Accepted (\S{1,40}) for (\S{1,100}) from (\S{1,60})/.exec(message);
      if (login) {
        const [, how, user, address] = login;
        const before = tries.get(address)?.failed ?? 0;
        if (accepted.length < 5000)
          accepted.push(
            `${readable(user, 60)} from ${readable(address, 60)} with ${how}, line ${count(number)}`,
          );
        if (before >= 5 && after.length < 50)
          after.push(
            `- ${readable(address, 60)} logged in as ${readable(user, 60)} after ${count(before)} failed tries (line ${count(number)}, ${how})`,
          );
      }
      const sudo =
        /^\s{0,10}(\S{1,100}) : (?:([^;]{1,100}) ; )?TTY=[^;]{0,100} ; PWD=[^;]{0,500} ; USER=(\S{1,100}) ; COMMAND=([\s\S]{1,2000})$/.exec(
          message,
        );
      if (sudo) {
        commands.add(`${sudo[1]} as ${sudo[3]}: ${sudo[4].slice(0, 100)}`);
        if (/NOT in sudoers|incorrect password/.test(sudo[2] ?? ""))
          signs.add("Refused use of sudo", number, text, { who: sudo[1] });
      }
      if (
        /^(?:useradd|adduser|usermod|groupadd|passwd|chpasswd|net|gpasswd)$/.test(program) ||
        /new user: name=|to group '?(?:sudo|wheel|root|adm|docker)\b/.test(message)
      )
        signs.add("Changed users, groups or passwords", number, text);
      if (
        /session opened for user root|Successful su for root|\(to root\)/.test(message) &&
        !/^(?:cron|CRON|systemd)/.test(program)
      )
        signs.add("Sessions as root", number, text);
      if (
        /(?:curl|wget)\s[\s\S]{0,300}\|\s{0,3}(?:ba)?sh|\/dev\/tcp\/|base64 -d|\/(?:tmp|dev\/shm)\/\.?[\w.-]{1,60}/.test(
          message,
        ) &&
        /cron|CMD|sudo|bash|audit/i.test(`${program} ${message.slice(0, 40)}`)
      )
        signs.add("Commands that download and run something, or run from a temporary folder", number, text);
      if (
        /promiscuous mode|segfault at|Out of memory: Kill|audit.{0,20}(?:cleared|disabled)|(?:rsyslogd|syslogd|auditd)[\s\S]{0,40}(?:exiting|stopped|stopping)|apparmor="DENIED"|avc:\s{1,3}denied/i.test(
          message,
        )
      )
        signs.add("Unusual events of the system", number, text);
      if (
        /nginx|apache|httpd|php|node|java|tomcat|haproxy/i.test(program) ||
        /\b(?:GET|POST) \//.test(message)
      )
        for (const name of attackIn(message.slice(0, 4000))) signs.add(name, number, text);
    },
    lines() {
      const guessing = [...tries]
        .filter(([, { failed: times }]) => times >= 10)
        .sort((a, b) => b[1].failed - a[1].failed)
        .slice(0, 12)
        .map(
          ([address, { failed: times, users }]) =>
            `- Possible password guessing: ${readable(address, 60)} failed ${count(times)} times with ${many(users.size, "user name")} (${some(
              [...users].map((user) => readable(user || "(empty)", 30)),
              6,
            ).join(", ")})`,
        );
      return {
        leads: [...after, ...guessing, ...signs.lines(), ...peaks(minutes)],
        facts: [
          `Programs (${count(programs.size)}): ${programs.text(12).join(", ")}`,
          `Computers: ${hosts.text(6).join(", ")}`,
          ...(failedBy.size
            ? [
                `Failed logins by address (${count(failedBy.size)}): ${failedBy.text(10).join(", ")}`,
                `Failed logins by user (${count(failedUsers.size)}): ${failedUsers.text(10).join(", ")}`,
              ]
            : []),
          ...(accepted.length
            ? [`Successful logins (${count(accepted.length)}): ${some(accepted, 12).join("; ")}`]
            : []),
          ...(commands.size
            ? [`Commands with sudo (${count(commands.size)}): ${commands.text(12).join("; ")}`]
            : []),
        ],
      };
    },
  };
}

// --------------------------------------------------------------- Windows

const EVENTS = {
  1102: "the audit log was cleared",
  104: "a log was cleared",
  4624: "login",
  4625: "failed login",
  4634: "logoff",
  4648: "login with other credentials",
  4672: "login with admin rights",
  4688: "program started",
  4689: "program ended",
  4697: "service installed",
  7045: "service installed",
  4698: "scheduled task created",
  4702: "scheduled task changed",
  4699: "scheduled task deleted",
  4719: "audit policy changed",
  4720: "user created",
  4722: "user enabled",
  4723: "password change tried",
  4724: "password reset",
  4726: "user deleted",
  4728: "added to a global group",
  4732: "added to a local group",
  4738: "user changed",
  4740: "user locked out",
  4756: "added to a universal group",
  4768: "Kerberos ticket asked for",
  4769: "Kerberos service ticket asked for",
  4771: "Kerberos login failed",
  4776: "NTLM login checked",
  4103: "PowerShell pipeline",
  4104: "PowerShell script",
  5140: "share used",
  5145: "file on a share used",
  5156: "connection allowed",
  1: "program started (Sysmon)",
  3: "connection (Sysmon)",
  8: "thread in another program (Sysmon)",
  10: "program opened (Sysmon)",
  11: "file created (Sysmon)",
  13: "registry changed (Sysmon)",
  22: "DNS question (Sysmon)",
  1116: "malware found (Defender)",
  5001: "Defender protection switched off",
};
const TELLING = [1102, 104, 4697, 7045, 4698, 4702, 4719, 4720, 4724, 4728, 4732, 4756, 1116, 5001, 4740, 8];
const ODD_COMMAND =
  /-e(?:nc(?:odedcommand)?)?\s{1,5}[A-Za-z0-9+/=]{20}|downloadstring|downloadfile|invoke-(?:expression|webrequest|mimikatz)|\biex\b|frombase64string|certutil[\s\S]{0,60}-(?:urlcache|decode)|bitsadmin[\s\S]{0,60}\/transfer|vssadmin[\s\S]{0,40}delete|wevtutil[\s\S]{0,20}\bcl\b|mshta\s|rundll32[\s\S]{0,80}(?:javascript|http|comsvcs)|regsvr32[\s\S]{0,60}\/i:|sekurlsa|procdump[\s\S]{0,60}lsass|net\s{1,3}(?:user|localgroup)[\s\S]{0,80}\/add|bcdedit[\s\S]{0,60}recoveryenabled|-w(?:indowstyle)?\s{1,3}hid/i;

function studyWindows() {
  const [ids, computers, minutes, failedBy] = [new Tally(), new Tally(), new Tally(), new Tally()];
  const signs = new Signs();
  const tries = new Map();
  const [after, logins] = [[], new Tally()];
  return {
    name: "Windows event log",
    add({ id, computer, minute, data }, number, text) {
      ids.add(String(id));
      computers.add(computer);
      minutes.add(minute);
      const user = [data.TargetDomainName, data.TargetUserName].filter(Boolean).join("\\").slice(0, 80);
      const address = (
        (data.IpAddress ?? "").replace(/^(?:-|::ffff:)/, "") ||
        (data.WorkstationName ?? "")
      ).slice(0, 60);
      const by = data.SubjectUserName?.slice(0, 60) || undefined;
      const from = address || "this computer";
      if (id === 4625 || id === 4771) {
        failedBy.add(`${user} from ${from}`);
        const one = tries.get(from) ?? { failed: 0, users: new Set() };
        one.failed++;
        if (one.users.size < 200) one.users.add(own(user));
        if (tries.size < KEPT) tries.set(own(from), one);
      }
      if (
        id === 4624 &&
        !/^(?:0|4|5)$/.test(data.LogonType ?? "") &&
        !/\$$|^(?:SYSTEM|DWM-\d|UMFD-\d)$/i.test(data.TargetUserName ?? "")
      ) {
        const how =
          {
            2: "at the keyboard",
            3: "over the network",
            7: "unlocked",
            8: "with a readable password",
            9: "with other credentials",
            10: "over Remote Desktop",
          }[data.LogonType] ?? `type ${data.LogonType}`;
        logins.add(`${user} from ${from} ${how}`);
        const before = tries.get(from)?.failed ?? 0;
        if (before >= 5 && after.length < 50)
          after.push(
            `- ${readable(from)} logged in as ${readable(user)} after ${count(before)} failed tries (line ${count(number)}, ${how})`,
          );
      }
      const about =
        Object.entries(data)
          .filter(
            ([key, value]) =>
              value &&
              value !== "-" &&
              /name|user|member|path|command|image|service|task|group|script|threat/i.test(key),
          )
          .map(([key, value]) => `${key}=${value}`)
          .join(", ")
          .slice(0, 400) || text;
      if (TELLING.includes(id)) signs.add(`Event ${id}, ${EVENTS[id]}`, number, about, { who: by });
      if (
        id === 4769 &&
        /^0x17$/i.test(data.TicketEncryptionType ?? "") &&
        !/\$$/.test(data.ServiceName ?? "")
      )
        signs.add("Service tickets with weak encryption (RC4), as in Kerberoasting", number, about, {
          who: user,
        });
      if (id === 4768 && data.PreAuthType === "0")
        signs.add("Tickets without a first check (AS-REP roasting)", number, about, { who: user });
      const command = [data.CommandLine, data.ScriptBlockText, data.ParentCommandLine, data.ImagePath]
        .filter(Boolean)
        .join(" ");
      if (command && ODD_COMMAND.test(command))
        signs.add("Commands that attackers like to use", number, command, {
          who: by ?? data.User?.slice(0, 60),
        });
    },
    lines() {
      const guessing = [...tries]
        .filter(([, { failed }]) => failed >= 10)
        .sort((a, b) => b[1].failed - a[1].failed)
        .slice(0, 12)
        .map(
          ([address, { failed, users }]) =>
            `- Possible password guessing: ${readable(address, 60)} failed ${count(failed)} times with ${many(users.size, "user name")} (${some(
              [...users].map((user) => readable(user, 40)),
              6,
            ).join(", ")})`,
        );
      return {
        leads: [...after, ...guessing, ...signs.lines(), ...peaks(minutes)],
        facts: [
          `Events (${count(ids.size)} kinds): ${ids.text(20, (id) => `${id}${EVENTS[id] ? ` ${EVENTS[id]}` : ""}`).join(", ")}`,
          `Computers: ${computers.text(6).join(", ")}`,
          ...(logins.size ? [`Logins of people: ${logins.text(12).join("; ")}`] : []),
          ...(failedBy.size ? [`Failed logins: ${failedBy.text(10).join("; ")}`] : []),
        ],
      };
    },
  };
}

const inTag = (xml, tag) => xml.match(new RegExp(`<${tag}[^>]{0,200}>([^<]{0,500})</${tag}>`))?.[1] ?? "";

function readEventXml(xml) {
  const id = Number(inTag(xml, "EventID"));
  if (!id) return undefined;
  const time = xml.match(/SystemTime=["']([^"']{10,40})["']/)?.[1] ?? "";
  const data = {};
  for (const [, name, value = ""] of xml.matchAll(
    /<Data Name=["']([^"']{1,100})["'](?:\/>|>([^<]{0,8000})<\/Data>)/g,
  ))
    data[name] = decodeEntities(value);
  for (const name of ["SubjectUserName", "Param1"]) data[name] ??= decodeEntities(inTag(xml, name));
  return { id, time, minute: time.slice(0, 16), computer: inTag(xml, "Computer").slice(0, 100), data };
}

/** The same fields in the readable message of an exported event. */
const MESSAGE = {
  TargetUserName:
    /(?:New Logon|Account For Which Logon Failed|Target Account|New Account|Member|Account That Was Locked Out):[\s\S]{0,400}?Account Name:\s{1,10}([^\r\n]{1,100})/,
  SubjectUserName: /Subject:[\s\S]{0,300}?Account Name:\s{1,10}([^\r\n]{1,100})/,
  IpAddress: /(?:Source Network|Client) Address:\s{1,10}(\S{1,60})/,
  LogonType: /Logon Type:\s{1,10}(\d{1,2})/,
  CommandLine: /(?:Process Command Line|CommandLine|Service File Name):\s{1,10}([^\r\n]{1,4000})/,
  ServiceName: /Service Name:\s{1,10}([^\r\n]{1,200})/,
  TaskName: /Task Name:\s{1,10}([^\r\n]{1,200})/,
  TicketEncryptionType: /Ticket Encryption Type:\s{1,10}(\S{1,20})/,
};

function csvCells(text, separator) {
  const cells = [];
  let [cell, isQuoted] = ["", false];
  for (let i = 0; i < text.length && cells.length < 200; i++) {
    const c = text[i];
    if (isQuoted) {
      if (c === '"' && text[i + 1] === '"') cell += text[i++];
      else if (c === '"') isQuoted = false;
      else cell += c;
    } else if (c === '"') isQuoted = true;
    else if (c === separator) [cell] = ["", cells.push(cell)];
    else cell += c;
  }
  return [...cells, cell];
}

function readerOfEventCsv(first) {
  const separator = first.includes(";") && !first.includes(",") ? ";" : ",";
  const columns = csvCells(first, separator).map((name) => name.trim().toLowerCase());
  const find = (pattern) => columns.findIndex((name) => pattern.test(name));
  const [id, time, computer, message] = [
    find(/^(?:event ?id|id|ereignis-id)$/),
    find(/time|date|datum/),
    find(/computer|machine/),
    find(/message|description|task category|aufgabenkategorie/),
  ];
  if (id < 0 || time < 0) return undefined;
  return (text) => {
    const cells = csvCells(text, separator);
    const number = Number(cells[id]);
    if (!number) return undefined;
    const said = [cells[message], ...cells.slice(columns.length)].join(" ");
    const data = Object.fromEntries(
      Object.entries(MESSAGE)
        .map(([key, pattern]) => [key, said.match(pattern)?.[1].trim()])
        .filter(([, value]) => value),
    );
    return {
      id: number,
      time: cells[time],
      minute: cells[time]?.slice(0, 16),
      computer: (cells[computer] ?? "").slice(0, 100),
      data,
    };
  };
}

// ------------------------------------------------------------ CloudTrail

const CLOUD = [
  [
    "Logging was stopped or changed",
    /^(?:StopLogging|DeleteTrail|UpdateTrail|PutEventSelectors|DeleteFlowLogs|DeleteDetector|DisassociateFromMasterAccount|DeleteConfigurationRecorder|StopConfigurationRecorder)$/,
  ],
  [
    "New users, keys or rights",
    /^(?:CreateUser|CreateAccessKey|CreateLoginProfile|UpdateLoginProfile|AttachUserPolicy|AttachRolePolicy|PutUserPolicy|PutRolePolicy|AddUserToGroup|CreateRole|UpdateAssumeRolePolicy|CreatePolicyVersion|DeactivateMFADevice|DeleteVirtualMFADevice)$/,
  ],
  [
    "Something may have been opened to the world",
    /^(?:AuthorizeSecurityGroupIngress|PutBucketPolicy|PutBucketAcl|DeletePublicAccessBlock|PutBucketPublicAccessBlock|ModifySnapshotAttribute|ModifyImageAttribute|ModifyDBSnapshotAttribute)$/,
  ],
  [
    "Secrets were read",
    /^(?:GetSecretValue|GetParameters?(?:ByPath)?|GetPasswordData|Decrypt|GetSessionToken|GetFederationToken)$/,
  ],
  [
    "Things were deleted",
    /^(?:DeleteBucket|DeleteDBInstance|TerminateInstances|ScheduleKeyDeletion|DisableKey|DeleteSnapshot|DeleteBackupVault|DeleteRecoveryPoint)$/,
  ],
];

function studyCloud() {
  const [names, addresses, people, regions, errors, minutes] = [
    new Tally(),
    new Tally(),
    new Tally(),
    new Tally(),
    new Tally(),
    new Tally(),
  ];
  const signs = new Signs("record");
  const denied = new Map();
  return {
    name: "CloudTrail log",
    add(record, number) {
      const [eventName, sourceIPAddress, awsRegion, errorCode, eventTime] = [
        "eventName",
        "sourceIPAddress",
        "awsRegion",
        "errorCode",
        "eventTime",
      ].map((key) => said(record[key]));
      const { additionalEventData, responseElements } = record;
      const userIdentity = record.userIdentity ?? {};
      const who =
        userIdentity.type === "Root"
          ? "the root user"
          : (
              [userIdentity.arn, userIdentity.userName, userIdentity.invokedBy, userIdentity.type]
                .map(said)
                .find(Boolean) ?? "?"
            ).slice(0, 120);
      names.add(eventName);
      addresses.add(sourceIPAddress);
      people.add(who);
      regions.add(awsRegion);
      errors.add(errorCode);
      minutes.add(eventTime.slice(0, 16));
      const text = `${eventTime} ${who} ${eventName} from ${sourceIPAddress} in ${awsRegion}${errorCode ? ` refused: ${errorCode}` : ""} ${written(record.requestParameters ?? {}).slice(0, 300)}`;
      const by = { who: sourceIPAddress };
      for (const [name, pattern] of CLOUD)
        if (pattern.test(eventName)) signs.add(name, number, text, { ...by, note: eventName });
      if (userIdentity.type === "Root" && !userIdentity.invokedBy)
        signs.add("The root user was used", number, text, by);
      if (eventName === "ConsoleLogin") {
        const isIn = responseElements?.ConsoleLogin === "Success";
        if (isIn && additionalEventData?.MFAUsed === "No")
          signs.add("Console logins without a second factor", number, text, by);
        if (!isIn) signs.add("Failed console logins", number, text, by);
      }
      if (/AccessDenied|Unauthorized/.test(errorCode)) denied.set(who, (denied.get(who) ?? 0) + 1);
    },
    lines: () => ({
      leads: [
        ...[...denied]
          .filter(([, n]) => n >= 20)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(
            ([who, n]) =>
              `- ${readable(who)} was refused ${count(n)} times. Somebody may be trying out what a stolen key can do.`,
          ),
        ...signs.lines(),
        ...peaks(minutes),
      ],
      facts: [
        `Actions (${count(names.size)}): ${names.text(20).join(", ")}`,
        `Who (${count(people.size)}): ${people.text(10).join(", ")}`,
        `Addresses (${count(addresses.size)}): ${addresses.text(10).join(", ")}`,
        `Regions: ${regions.text(8).join(", ")}`,
        ...(errors.size ? [`Errors: ${errors.text(8).join(", ")}`] : []),
      ],
    }),
  };
}

// ------------------------------------------------------------------ JSON

/** Converts a record back to text. JSON.stringify throws if it is nested too deeply. */
const written = (value) => {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
};

const pick = (record, names) => {
  for (const name of names) {
    const value = name.split(".").reduce((inside, key) => inside?.[key], record);
    if (value !== undefined && value !== null && typeof value !== "object") return String(value);
  }
  return undefined;
};

/** Web servers and proxies use many different names for the same fields. */
function webOf(record) {
  const status = Number(
    pick(record, [
      "status",
      "status_code",
      "statusCode",
      "response.status",
      "http.response.status_code",
      "sc-status",
      "EdgeResponseStatus",
      "httpRequest.status",
      "resp.status",
    ]),
  );
  const request = pick(record, ["request"]);
  const [, method, path] = request?.match(/^([A-Z]{3,10}) (\S{1,8000})/) ?? [];
  const url =
    path ??
    pick(record, [
      "path",
      "uri",
      "url",
      "request_uri",
      "requestURI",
      "request.uri",
      "request.url",
      "http.request.path",
      "url.original",
      "ClientRequestURI",
      "httpRequest.requestUrl",
    ]);
  if (!(status >= 100 && status < 600) || !url) return undefined;
  const time =
    pick(record, [
      "time",
      "timestamp",
      "@timestamp",
      "ts",
      "date",
      "time_local",
      "time_iso8601",
      "EdgeStartTimestamp",
    ]) ?? "";
  return {
    address:
      pick(record, [
        "remote_addr",
        "client_ip",
        "clientIp",
        "clientip",
        "ip",
        "remote_ip",
        "request.remote_ip",
        "source.ip",
        "ClientIP",
        "httpRequest.remoteIp",
        "x_forwarded_for",
        "remoteAddress",
      ]) ?? "?",
    status,
    method:
      method ??
      pick(record, [
        "method",
        "request_method",
        "request.method",
        "http.request.method",
        "ClientRequestMethod",
        "httpRequest.requestMethod",
      ]) ??
      "",
    path: url,
    agent:
      pick(record, [
        "user_agent",
        "userAgent",
        "http_user_agent",
        "agent",
        "user_agent.original",
        "ClientRequestUserAgent",
        "httpRequest.userAgent",
      ]) ?? "",
    referrer: pick(record, ["referer", "referrer", "http_referer"]) ?? "",
    size:
      Number(pick(record, ["bytes", "size", "body_bytes_sent", "bytes_sent", "http.response.body.bytes"])) ||
      0,
    time,
    minute: time.slice(0, 16),
  };
}

const toRecord = (text) => {
  if (!/^\s{0,20}\{/.test(text)) return undefined;
  try {
    return JSON.parse(text.replace(/,\s{0,5}$/, ""));
  } catch {
    return undefined;
  }
};

// ------------------------------------------------------------- other text

const TIME =
  /^\W{0,3}(\d{4}[-/]\d\d[-/]\d\d[T ]\d\d:\d\d(?::\d\d)?\S{0,14}|[A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d|\d\d[-/.]\d\d[-/.]\d{2,4}[T ]\d\d:\d\d:\d\d|\d{10}(?:\.\d{1,9})?(?=\s))/;
const ADDRESS = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.]\d)/g;

function studyText() {
  const [levels, addresses, shapes, minutes] = [new Tally(), new Tally(), new Tally(), new Tally()];
  const signs = new Signs();
  return {
    name: "text log",
    add({ message, minute }, number, text) {
      minutes.add(minute);
      const level = message
        .slice(0, 300)
        .match(/\b(FATAL|CRITICAL|CRIT|ALERT|EMERG|ERROR|ERR|WARN(?:ING)?|INFO|NOTICE|DEBUG|TRACE)\b/i)?.[1]
        .toUpperCase();
      levels.add(level);
      for (const [address] of message.slice(0, 2000).matchAll(ADDRESS)) addresses.add(address);
      shapes.add(
        message
          .slice(0, 300)
          .replace(TIME, "")
          .replace(/0x[0-9a-f]{1,32}|[0-9a-f]{8,64}|\d{1,30}/gi, "#")
          .trim()
          .slice(0, 140),
      );
      for (const name of attackIn(message.slice(0, 4000)).filter(
        (one) => !/^(?:Template|Addresses|Requests for admin)/.test(one),
      ))
        signs.add(name, number, text);
      if (
        /\b(?:login|logon|auth\w{0,14}|password)\b[\s\S]{0,40}\b(?:fail\w{0,4}|denied|invalid|incorrect)\b|\b(?:failed|invalid)\b[\s\S]{0,20}\b(?:login|password|credentials)\b/i.test(
          message.slice(0, 1000),
        )
      )
        signs.add("Failed logins", number, text, { who: message.match(ADDRESS)?.[0] });
      if (SCANNERS.test(message.slice(0, 2000))) signs.add("Names of scanners", number, text);
    },
    lines: () => ({
      leads: [...signs.lines(), ...peaks(minutes)],
      facts: [
        ...(levels.size ? [`Levels: ${levels.text(10).join(", ")}`] : []),
        ...(addresses.size ? [`Addresses (${count(addresses.size)}): ${addresses.text(12).join(", ")}`] : []),
        `Most frequent lines, numbers left out:\n${shapes
          .text(12, readable)
          .map((shape) => `  ${shape}`)
          .join("\n")}`,
      ],
    }),
  };
}

// --------------------------------------------------------------- choosing

/** Detects the format by the first lines and returns a reader for it. */
function choose(first) {
  const texts = first.map(([, text]) => text).filter((text) => text.trim());
  const share = (read) => texts.filter((text) => read(text)).length / (texts.length || 1);
  const fields = texts.find((text) => text.startsWith("#Fields:"));
  if (fields) return { read: readerOfW3c(fields), study: studyWeb() };
  if (
    /<Event(?:s|\s|>)|^\s*<\?xml/.test(texts.slice(0, 3).join("\n")) &&
    texts.some((text) => text.includes("<Event"))
  )
    return { whole: [/<Event[\s>]/, "</Event>"], read: readEventXml, study: studyWindows() };
  if (share(readAccess) > 0.4) return { read: readAccess, study: studyWeb() };
  if (share(toRecord) > 0.4) {
    const records = texts.map(toRecord).filter(Boolean);
    if (records.some((record) => record.eventName && record.eventSource))
      return {
        read: (text) => toRecord(text),
        study: studyCloud(),
        timeOf: (record) => said(record.eventTime),
      };
    if (records.some(webOf)) return { read: (text) => webOf(toRecord(text) ?? {}), study: studyWeb() };
  }
  const csv = texts[0] && readerOfEventCsv(texts[0].replace(/^\u00ef\u00bb\u00bf/, ""));
  if (csv) return { isCsv: true, skip: first[0][0], read: csv, study: studyWindows() };
  if (share(readSyslog) > 0.4) return { read: readSyslog, study: studySyslog() };
  return {
    read: (text) =>
      text.trim()
        ? { message: text, time: text.match(TIME)?.[1], minute: text.match(TIME)?.[1]?.slice(0, 16) }
        : undefined,
    study: studyText(),
  };
}

/** Joins events that span several lines. */
function joiner({ whole, isCsv, skip }) {
  let [start, held, size, isOpen] = [0, [], 0, false];
  const take = () => {
    const text = held.join("\n");
    [held, size] = [[], 0];
    return text;
  };
  return function* (rows) {
    for (const [number, row] of rows) {
      if (number <= skip) continue; // the header with the column names
      if (!held.length) start = number;
      held.push(row);
      size += row.length;
      if (isCsv) {
        if (row.split('"').length % 2 === 0) isOpen = !isOpen; // an open quote means that the cell continues on the next line
        if (isOpen && size < 64_000) continue;
        isOpen = false;
        yield [start, take()];
      } else if (row.includes(whole[1])) {
        // One line can contain many events, and one event can span many lines.
        let rest = take();
        for (let end = rest.indexOf(whole[1]); end >= 0; end = rest.indexOf(whole[1])) {
          yield [start, rest.slice(Math.max(0, rest.search(whole[0])), end + whole[1].length)];
          [rest, start] = [rest.slice(end + whole[1].length).trim(), number];
        }
        if (rest) [held, size] = [[rest], rest.length];
      } else if (size > 200_000) take();
    }
  };
}

const listIn = (value) =>
  Array.isArray(value)
    ? value
    : [value?.Records, value?.records, value?.events, value?.Events].find(Array.isArray);

/** For CloudTrail and others, which write all records as a single JSON value. */
async function readWhole(source, pause) {
  const { name } = kindOf(source);
  const parts = [];
  let size = 0;
  if (name === "GZIP") {
    for await (const piece of gunzipping(source)) {
      parts.push(piece);
      if ((size += piece.length) > WHOLE) return undefined;
      await pause();
    }
  } else if (source.size > WHOLE) return undefined;
  const bytes = name === "GZIP" ? Buffer.concat(parts) : source.slice(0, source.size);
  let lists = 0;
  for (const byte of bytes) if (byte === 91 || byte === 123) lists++; // [ {
  if (lists > MOST_LISTS)
    throw new No(
      `This JSON file holds more than ${count(MOST_LISTS)} lists and objects. Split it in the sandbox first, for example with jq.`,
    );
  const text = bytes.toString("latin1");
  if (!/^\s*[[{]/.test(text)) return undefined;
  try {
    const list = listIn(JSON.parse(text));
    return list?.length && typeof list[0] === "object" ? list : undefined;
  } catch {
    return undefined;
  }
}

function report(source, { study, first, last, lines, unread, stopped, matches, about, unit = "line" }) {
  const { leads, facts } = study.lines();
  const list = matches?.length ? `Lines with "${line(about, 80)}":\n${matches.join("\n")}` : undefined;
  return [
    [
      `${line(source.name, 120)}: ${study.name}, ${sizeText(source.size)}, ${many(lines, unit)}${about ? ` with "${line(about, 80)}"` : ""}`,
      first ? `From ${line(String(first), 40)} to ${line(String(last), 40)}` : undefined,
      unread ? `${many(unread, "line")} could not be understood.` : undefined,
      stopped,
    ]
      .filter(Boolean)
      .join("\n"),
    leads.length
      ? `Leads, to be checked:\n${some(leads, 25).join("\n")}`
      : "No signs of an attack that this tool knows were seen. That is no proof that there was none.",
    facts.filter((fact) => !/: $/.test(fact)).join("\n"),
    list,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export async function describeLogs(source, about, pause) {
  const kind = kindOf(source);
  if (kind.group && !["text", "archive"].includes(kind.group))
    throw new No(
      `This is not a log in text form, but: ${kind.name}.${kind.name === "Windows event log" ? " Export it as XML first, for example with wevtutil or evtx_dump." : " Use inspect_file."}`,
    );
  if (!kind.group && source.size && !isText(source.slice(0, 1 << 16)))
    throw new No("This is a binary file, not a log in text form. Use inspect_file.");
  if (kind.group === "archive" && kind.name !== "GZIP")
    throw new No(`This is an archive (${kind.name}). Use inspect_archive.`);
  const wanted = asBytes(String(about ?? "")).toLowerCase();
  const fits = (text) => !wanted || text.toLowerCase().includes(wanted);
  const matches = [];
  const keep = (number, text) =>
    wanted && matches.length < 60 && matches.push(`${count(number)}: ${readable(text)}`);

  const head = [];
  for await (const rows of linesOf(source, pause, {})) if (head.push(...rows.slice(0, 60)) >= 60) break;
  const isOneValue =
    head.length &&
    /^\s*[[{]/.test(head[0][1]) &&
    (listIn(toRecord(head[0][1])) || !head.slice(0, 10).every(([, text]) => !text.trim() || toRecord(text)));
  const records = isOneValue ? await readWhole(source, pause) : undefined;
  if (records) {
    const sample = records.slice(0, 1000);
    const isCloud = sample.some((record) => record?.eventName && record?.eventSource);
    const study = isCloud
      ? studyCloud()
      : sample.some((record) => record && webOf(record))
        ? studyWeb()
        : studyText();
    let [n, first, last] = [0, undefined, undefined];
    for (const [i, record] of records.slice(0, MOST_RECORDS).entries()) {
      if (i % 50 === 0) await pause();
      const text = written(record);
      if (!record || typeof record !== "object" || !fits(text)) continue;
      const read = isCloud ? record : (webOf(record) ?? { message: text, minute: undefined });
      n++;
      keep(i + 1, text.slice(0, 1000));
      const at = isCloud ? said(record.eventTime) : read.time;
      [first, last] = [first ?? at, at ?? last];
      study.add(read, i + 1, text.slice(0, 1000));
    }
    if (wanted && !n) throw new No(`No record contains "${line(about, 80)}".`);
    const stopped =
      records.length > MOST_RECORDS
        ? `Only the first ${count(MOST_RECORDS)} of ${count(records.length)} records were read. Split the file in the sandbox to read the rest.`
        : undefined;
    return report(source, { study, first, last, lines: n, matches, about, stopped, unit: "record" });
  }

  const way = choose(head);
  const state = {};
  const events = way.whole || way.isCsv ? joiner(way) : (rows) => rows;
  let [lines, unread, first, last, steps] = [0, 0, undefined, undefined, 0];
  for await (const rows of linesOf(source, pause, state)) {
    for (const [number, text] of events(rows)) {
      if (++steps % 50 === 0) await pause();
      if (!fits(text)) continue;
      const record = way.read(text);
      if (!record) {
        if (text.trim() && !text.startsWith("#")) unread++;
        if (!wanted) continue;
      }
      lines++;
      keep(number, text);
      if (!record) continue;
      const at = way.timeOf?.(record) ?? record.time;
      [first, last] = [first ?? at, at ?? last];
      way.study.add(record, number, text);
    }
  }
  if (wanted && !lines)
    throw new No(`No line contains "${line(about, 80)}".${state.stopped ? ` ${state.stopped}` : ""}`);
  return report(source, {
    ...state,
    study: way.study,
    first,
    last,
    lines,
    unread,
    matches,
    about,
    unit: way.whole || way.isCsv ? "event" : "line",
  });
}
