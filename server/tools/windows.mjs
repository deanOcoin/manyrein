// Looks at Windows itself: weak settings, who listens on a port, the event log and signatures.
// Every tool only reads and works without an administrator.
import fs from "node:fs";
import path from "node:path";
import { runningPrograms } from "../drivers/windows.mjs";
import { No } from "../reach.mjs";
import { EVENTS, FACTS, LISTENERS, SIGNATURES, askWindows } from "./windows-facts.mjs";
import { areas, explainEvent, judge, signerOf, systemName } from "./windows-rules.mjs";

const MOST_EVENTS = 5000;
const MOST_FILES = 60;
const PROGRAM = /\.(?:exe|dll|sys|msi|msix|appx|cat|ps[md]?1|vbs|ocx|cpl|scr|efi)$/i;
const LOGS = {
  system: "System",
  application: "Application",
  security: "Security",
  defender: "Microsoft-Windows-Windows Defender/Operational",
  powershell: "Microsoft-Windows-PowerShell/Operational",
  sessions: "Microsoft-Windows-TerminalServices-LocalSessionManager/Operational",
};
const LEVELS = { 1: "critical", 2: "error", 3: "warning" };

const sum = (all, name) => `${all.length} ${name}`;

/** Asks before anything about this computer goes to the host of a model. */
async function mayLook({ leave }, key, title, detail) {
  if (
    !(await leave({
      key,
      title,
      detail: `${detail} Nothing is changed. The result goes to the model's host.`,
    }))
  )
    throw new No("The user did not allow that.");
}

// ------------------------------------------------------------ check_windows

async function checkWindows({ areas: wanted = areas }, context) {
  const chosen = areas.filter((area) => wanted.includes(area));
  if (!chosen.length) throw new No(`Choose from these areas: ${areas.join(", ")}.`);
  await mayLook(
    context,
    "check windows",
    "May I look at the security settings of this computer?",
    "Firewall, antivirus, updates, sign-in, sharing, services and what starts by itself.",
  );
  // Each area has a process of its own, because some of these questions take seconds.
  const answers = await Promise.allSettled(
    chosen.map((area) => askWindows(FACTS, { areas: [area] }, { signal: context.signal })),
  );
  context.signal?.throwIfAborted();
  const good = answers.flatMap(({ value }) => value ?? []);
  if (!good.length) throw new Error(`Windows did not answer: ${answers[0].reason.message.slice(0, 300)}`);
  const facts = Object.assign({}, ...good);
  const answered = chosen.filter((_, n) => answers[n].value);
  const { points, fine, hidden } = judge(facts, answered, new Date().toLocaleDateString("sv"));
  hidden.push(...chosen.filter((area) => !answered.includes(area)).map((area) => `the area "${area}"`));
  const ranks = ["high", "medium", "low"]
    .map((rank) => [rank, points.filter((point) => point.rank === rank).length])
    .filter(([, count]) => count);
  return [
    `${systemName(facts.system)}: ${ranks.map(([rank, count]) => `${count} ${rank}`).join(", ") || "nothing to repair"}, ${fine.length} fine.`,
    ...points.map(
      ({ rank, title, why, fix }) => `${rank.toUpperCase()}  ${title}\n  ${why}\n  Repair: ${fix}`,
    ),
    fine.length && `Fine: ${fine.join("; ")}.`,
    facts.startup?.length &&
      `Starts by itself: ${facts.startup.map(({ name, by }) => `${name}${by ? ` (${signerOf(by)})` : ""}`).join(", ")}.`,
    hidden.length && `Could not be read: ${hidden.join(", ")}.`,
    points.length && "Most repairs need an administrator, so leave them to the user.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

// -------------------------------------------------------------- who_listens

/** All ports of one program. */
function describe({ kind, id, ports }, programs, services) {
  const { name = "a program of Windows", file, since } = programs.get(id) ?? {};
  const runs = services.filter((service) => service.id === id).map((service) => service.name);
  const more = [`process ${id}`, id === process.pid && "this app", since && `since ${since}`];
  return `${kind} ${ports.join(", ")}: ${name}${runs.length ? ` (${runs.slice(0, 4).join(", ")})` : ""}, ${more.filter(Boolean).join(", ")}${file ? `\n  ${file}` : ""}`;
}

async function whoListens({ port, udp = false }, context) {
  await mayLook(
    context,
    "who listens",
    "May I look at which programs wait for connections?",
    "Ports, names of programs and where they are.",
  );
  const [{ list, services, reserved }, running] = await Promise.all([
    askWindows(LISTENERS, {}, { signal: context.signal }),
    runningPrograms(context.signal),
  ]);
  const programs = new Map(running.map((one) => [one.id, one]));
  const found = list
    .filter((one) => (port ? one.port === port : udp || one.kind === "TCP"))
    .sort((a, b) => a.port - b.port || a.id - b.id);
  const name = (one) => `${one.kind} ${one.port} ${one.id}`;
  const isInside = ({ address }) => address === "::1" || address.startsWith("127.");
  const reachable = new Set(found.filter((one) => !isInside(one)).map(name));
  const lines = (isOutside) => {
    const groups = new Map();
    for (const one of found) {
      if (reachable.has(name(one)) !== isOutside) continue;
      const group = groups.get(`${one.kind} ${one.id}`) ?? { ...one, ports: [] };
      if (!group.ports.includes(one.port)) group.ports.push(one.port);
      groups.set(`${one.kind} ${one.id}`, group);
    }
    return [...groups.values()].map((group) => describe(group, programs, services));
  };
  const [outside, inside] = [lines(true), lines(false)];
  const kept = port && !found.length && reserved.find(({ from, to }) => from <= port && port <= to);
  return [
    port && !found.length && `Nothing waits for connections on port ${port}.`,
    kept &&
      `Windows keeps the ports ${kept.from} to ${kept.to} for itself${kept.byHand ? "" : ", usually for Hyper-V, WSL or Docker"}. A program that wants ${port} gets "access denied" (EACCES), although nobody uses it. Another port is the easiest way out. To get this one back, run as an administrator: net stop winnat; netsh int ipv4 add excludedportrange protocol=tcp startport=${port} numberofports=1; net start winnat`,
    outside.length && `Other devices can reach these, unless the firewall stops them:\n${outside.join("\n")}`,
    inside.length && `Only this computer can reach these:\n${inside.join("\n")}`,
    port && found.length && `To free the port, ask the user, then: Stop-Process -Id ${found[0].id}`,
    !port && !udp && "UDP is left out. Ask with udp: true to see it.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

// ----------------------------------------------------------- read_event_log

async function readEventLog({ log = "system", file, hours = 24, ids, words, all = false }, context) {
  const given = { most: MOST_EVENTS, ids, all: all || Boolean(ids?.length) };
  if (file) {
    const { file: place, inside, exists } = context.folder.place(file);
    if (!exists || !/\.evtx$/i.test(inside)) throw new No("Give the path of an .evtx file in the project.");
    given.file = place;
  } else {
    given.log = LOGS[log.toLowerCase()] ?? log;
    await mayLook(
      context,
      `event log ${given.log}`,
      `May I read the ${given.log} log of Windows?`,
      "It says what happened on this computer and may name accounts, files and programs.",
    );
  }
  given.since = new Date(file ? 0 : Date.now() - hours * 3_600_000).toISOString();
  const { count, groups, closed, problem } = await askWindows(EVENTS, given, { signal: context.signal });
  if (closed)
    throw new No(
      `Windows only lets an administrator read the log "${given.log}". The user can save it as a file in Event Viewer, and you can read that.`,
    );
  if (problem) throw new No(problem.slice(0, 300));
  const wanted = words?.toLowerCase();
  const shown = groups.filter(
    (one) => !wanted || `${one.says} ${JSON.stringify(one.values)}`.toLowerCase().includes(wanted),
  );
  const what = file ?? `The ${given.log} log, last ${hours} hours`;
  if (!shown.length)
    return `${what}: no ${given.all ? "events" : "errors or warnings"}${wanted ? " with these words" : ""}.`;
  return [
    `${what}: ${count}${count === MOST_EVENTS ? " or more" : ""} ${given.all ? "events" : "errors and warnings"} of ${sum(shown, shown.length === 1 ? "kind" : "kinds")}.`,
    ...shown.slice(0, 30).map((group) => {
      const { means, top } = explainEvent(group);
      const { id, from, level, count: times, first, last, says } = group;
      return [
        `${times} x ${from} ${id}${LEVELS[level] ? `, ${LEVELS[level]}` : ""}, ${times > 1 ? `${first} to ${last}` : last}`,
        says && `  ${says.replace(/\s+/g, " ").slice(0, 300)}`,
        means && `  ${means}`,
        ...top.map(([text, n]) => `  ${n > 1 ? `${n} x ` : ""}${text}`),
      ]
        .filter(Boolean)
        .join("\n");
    }),
    shown.length > 30 && `${shown.length - 30} more kinds. Use ids or words to narrow it down.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

// ---------------------------------------------------------- check_signature

const SAYS = {
  Valid: "signed, and not changed since",
  NotSigned: "not signed",
  HashMismatch: "CHANGED after it was signed",
  NotTrusted: "signed, but this computer does not trust the signer",
  UnknownError: "signed, but Windows cannot trace the signer to somebody it trusts",
  NotSupportedFileFormat: "a kind of file that has no signature",
};

/** What a browser noted down about a download, in a second stream of the file. */
function zoneOf(file) {
  let handle;
  try {
    handle = fs.openSync(`${file}:Zone.Identifier`);
    const bytes = Buffer.alloc(4096);
    return bytes.toString("utf8", 0, fs.readSync(handle, bytes));
  } catch {
    return ""; // it was made here, or the mark was removed
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}

async function checkSignature({ path: wanted = "." }, { folder, signal }) {
  const files = [];
  const isFolder = folder.isFolder(wanted);
  for await (const { name } of folder.files({ from: wanted, skip: new Set([".git", "node_modules"]) }))
    if (!isFolder || PROGRAM.test(name)) files.push(name);
  if (!files.length) return "There are no programs or scripts in that folder.";
  const places = new Map(files.slice(0, MOST_FILES).map((name) => [folder.place(name).file, name]));
  const { files: answers } = await askWindows(SIGNATURES, { files: [...places.keys()] }, { signal });
  const lines = answers.map(
    ({ file, status, by, issuer, until, stamped, company, product, version, was }) => {
      const signer = signerOf(by);
      const zone = zoneOf(file);
      const url = URL.parse(/^HostUrl=(.+)$/m.exec(zone)?.[1].trim() ?? "");
      const isWeb = /^ZoneId=[34]/m.test(zone);
      const claims = [product, /[1-9]/.test(version ?? "") && version, company && `by ${company}`]
        .filter(Boolean)
        .join(", ");
      return [
        `${places.get(file)}: ${status ? (SAYS[status] ?? status) : "Windows could not check it"}`,
        signer &&
          `  Signer: ${signer}, checked by ${signerOf(issuer) ?? "itself"}, until ${until}${stamped ? ", with a time stamp, so it stays valid" : ""}`,
        claims && `  It calls itself: ${claims}`,
        status &&
          company &&
          /\bmicrosoft\b/i.test(company) &&
          !/\bmicrosoft\b/i.test(signer ?? "") &&
          "  It claims to come from Microsoft, and the signature does not say so. Be careful.",
        was &&
          path.win32.basename(was, ".mui").toLowerCase() !== path.win32.basename(file).toLowerCase() &&
          `  Renamed from ${was}`,
        // What follows the "?" can be a key for the download.
        (isWeb || url) &&
          `  Downloaded from the internet${url?.host ? `: ${url.origin}${url.pathname}` : ""}`,
      ]
        .filter(Boolean)
        .join("\n");
    },
  );
  const bad = answers.filter(({ status }) => status !== "Valid").length;
  return [
    answers.length > 1 && `${sum(answers, "files")}, ${answers.length - bad} with a good signature.`,
    ...lines,
    files.length > MOST_FILES &&
      `${files.length - MOST_FILES} more files were not checked. Choose a smaller folder.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

const reach = "computer";

export default {
  id: "windows",
  name: "Windows itself",
  icon: "gear",
  about:
    "Looks at this computer as a security check would: weak settings, open ports, the event log and signatures. It only reads, and asks you first.",
  when: () => "needed",
  tools: [
    {
      id: "check_windows",
      name: "Check Windows for weak spots",
      about:
        "Looks at what an attacker would look at: updates, firewall, antivirus, sign-in, sharing, services and what starts by itself. Says what to repair first, and how.",
      description:
        "Read-only security check of this Windows computer, without an administrator: updates and end of support, firewall, antivirus, encryption, UAC, saved passwords, LSA, SMB 1, LLMNR, Remote Desktop, shares, services and PATH folders that anybody can change, scheduled tasks, startup programs and their signatures. Returns findings ranked high, medium, low, each with the reason and the command that repairs it. Takes up to half a minute.",
      input: {
        areas: {
          type: "array",
          items: { type: "string", enum: areas },
          description: "Only these parts. Leave it out for everything",
        },
      },
      reach,
      sample: { areas: ["protection"] },
      expect: /Windows .*build \d+/,
      shown: ({ areas: wanted }) => wanted?.join(", ") ?? "everything",
      run: checkWindows,
    },
    {
      id: "who_listens",
      name: "Who uses a port",
      about:
        "Shows which programs wait for connections on this computer and whether other devices can reach them. Helps when a port is taken.",
      description:
        "Programs that listen on TCP (and UDP) ports of this Windows computer: port, program, file, process id, services, reachable from outside or only from here. With port: who uses it and how to free it, also when Windows itself has reserved it (EACCES without a listener).",
      input: {
        port: { type: "integer", description: "Only this port" },
        udp: { type: "boolean", description: "Show UDP as well" },
      },
      reach,
      sample: {},
      expect: /TCP \d+/,
      shown: ({ port }) => (port ? `port ${port}` : "all ports"),
      run: whoListens,
    },
    {
      id: "read_event_log",
      name: "Read the event log",
      about:
        "Sums up what Windows noted down: failing drives, crashes, new services, failed sign-ins and blocked malware, from this computer or a saved log.",
      description:
        "Sums up a Windows event log, grouped by kind with counts, times, one message each and what it means. log: system, application, security (needs an administrator), defender, powershell, sessions, or the full name of a log. Or file: an .evtx file in the project. Shows errors and warnings of the last 24 hours unless you ask for ids or all.",
      input: {
        log: {
          type: "string",
          description: "system, application, security, defender, powershell, sessions, or a full name",
        },
        file: { type: "string", description: "A saved log (.evtx) in the project instead" },
        hours: {
          type: "integer",
          description: "How far back, 24 by default. A saved log is read completely",
        },
        ids: {
          type: "array",
          items: { type: "integer" },
          description: "Only these event ids, such as 4625 or 7045",
        },
        words: { type: "string", description: "Only events that contain this text" },
        all: { type: "boolean", description: "Also events that are neither errors nor warnings" },
      },
      reach,
      sample: { log: "system", hours: 72 },
      expect: /log, last 72 hours/,
      shown: ({ log = "system", file }) => file ?? `the ${log} log`,
      run: readEventLog,
    },
    {
      id: "check_signature",
      name: "Check who signed it",
      about:
        "Shows who signed a program or script, whether it was changed since, and where it was downloaded from.",
      description:
        "Verifies the Authenticode signature of a program, library, installer or script in the project, or of all of them in a folder: valid, changed after signing, not signed or not trusted, with signer, issuer, product, version, original name and download address. Nothing is started.",
      input: { path: { type: "string", description: "A file or folder in the project" } },
      reach: "folder",
      sample: { path: "." },
      expect: /signed|no programs/,
      shown: ({ path: wanted = "." }) => wanted,
      run: checkSignature,
    },
  ],
};
