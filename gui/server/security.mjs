// Authorized security work: engagements with an enforced scope, findings that
// must be reproduced before they count, and an evidence log that shows
// tampering. The network boundary itself lives in policy.mjs.
import { createHash, randomBytes } from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { scoreVector } from "./cvss.mjs";
import { inScope, parseScope } from "./policy.mjs";

const KINDS = {
  own: "the user's own systems or code",
  client: "a client engagement with written authorization",
  bounty: "a bug bounty programme, within its published rules",
  lab: "a lab, CTF or deliberately vulnerable target",
};
const MAX_PORTS = 1000;
const PORTS_AT_ONCE = 25; // gentle enough for fragile targets
const MAX_EVIDENCE_OUTPUT = 20_000;

const newId = () => randomBytes(6).toString("hex");
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const words = (value) => String(value ?? "").trim();

const FINDING_TOOL = {
  type: "function",
  name: "report_finding",
  description:
    "Record one suspected security issue. It is stored as unverified until a separate agent reproduces it. Only include evidence you saw in this conversation. Report each issue once.",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", description: "Short and specific, for example: SQL injection in /search q parameter" },
      target: { type: "string", description: "Host, URL, or file:line" },
      description: { type: "string", description: "What is wrong and why" },
      steps: { type: "string", description: "Exact numbered steps or commands that reproduce it" },
      evidence: { type: "string", description: "The output that shows it, quoted" },
      impact: { type: "string", description: "What an attacker gains" },
      remediation: { type: "string", description: "The specific fix" },
      cvss_vector: { type: "string", description: "CVSS 4.0 base vector, for example CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:N/VA:N/SC:N/SI:N/SA:N. The app calculates the score." },
      cwe: { type: "string", description: "For example CWE-89" },
    },
    required: ["title", "target", "description", "steps", "evidence", "impact", "remediation", "cvss_vector"],
  },
};

const PORT_TOOL = {
  type: "function",
  name: "check_ports",
  description:
    "Check which TCP ports are open on one in-scope host. Use this instead of nmap, which gives false results in this sandbox.",
  inputSchema: {
    type: "object",
    properties: {
      host: { type: "string" },
      ports: { type: "string", description: "For example 22,80,443,8000-8100" },
    },
    required: ["host", "ports"],
  },
};

export function parsePorts(text) {
  const ports = new Set();
  for (const part of text.split(",")) {
    const [, from, to = from] = part.trim().match(/^(\d+)(?:-(\d+))?$/) ?? [];
    if (!from || +from < 1 || +to > 65535 || +from > +to) throw new Error(`"${part.trim()}" is not a port or range.`);
    for (let port = +from; port <= +to; port++) ports.add(port);
    if (ports.size > MAX_PORTS) throw new Error(`At most ${MAX_PORTS} ports per check.`);
  }
  return [...ports];
}

const isOpen = (address, port) =>
  new Promise((resolve) => {
    const socket = net.connect({ host: address, port, timeout: 2500 });
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.on("connect", () => done(true));
    socket.on("timeout", () => done(false));
    socket.on("error", () => done(false));
  });

export class Security {
  #app;
  #tails = new Map(); // engagement id -> hash of its newest evidence entry

  constructor(app) {
    this.#app = app;
  }

  // --------------------------------------------------------- engagements

  engagements() {
    return this.#app.store.read("engagements.json", []);
  }

  engagement(id) {
    const found = this.engagements().find((entry) => entry.id === id);
    if (!found) throw new Error("That engagement no longer exists.");
    return found;
  }

  engagementOf(task) {
    return task.engagementId ? this.engagement(task.engagementId) : undefined;
  }

  async saveEngagement(input) {
    const list = (value) => (value ?? []).map(words).filter(Boolean);
    const engagement = {
      id: input.id ?? newId(),
      name: words(input.name),
      kind: input.kind,
      authorization: words(input.authorization),
      scope: list(input.scope),
      exclude: list(input.exclude),
      rules: words(input.rules),
      starts: input.starts || null,
      ends: input.ends || null,
      passive: Boolean(input.passive),
      confirmed: Boolean(input.confirmed),
      savedAt: Date.now(),
    };
    if (!engagement.name) throw new Error("Give the engagement a name.");
    if (!KINDS[engagement.kind]) throw new Error("Choose what kind of work this is.");
    if (!engagement.authorization) throw new Error("Say who authorized this and where that is written down.");
    if (!engagement.confirmed) throw new Error("Confirm that you are authorized to test these targets.");
    if (!engagement.scope.length) throw new Error("List at least one target. Everything not listed is blocked.");
    parseScope(engagement.scope, engagement.exclude); // throws on bad lines
    const others = this.engagements().filter((entry) => entry.id !== engagement.id);
    this.#app.store.write("engagements.json", [engagement, ...others]);
    if (input.id) await this.#app.tasks.refreshScope(engagement.id);
    this.#changed();
    return engagement;
  }

  removeEngagement(id) {
    this.#app.store.write("engagements.json", this.engagements().filter((entry) => entry.id !== id));
    this.#changed();
  }

  #changed() {
    this.#app.emit("patch", { patch: { engagements: this.engagements(), findings: this.findings() } });
  }

  /** Testing outside the agreed dates is not authorized testing. */
  assertActive(task) {
    const engagement = this.engagementOf(task);
    if (!engagement) return;
    const today = new Date().toLocaleDateString("sv"); // YYYY-MM-DD, local time
    if (engagement.starts && today < engagement.starts) {
      throw new Error(`"${engagement.name}" starts on ${engagement.starts}. Nothing runs before that date.`);
    }
    if (engagement.ends && today > engagement.ends) {
      throw new Error(`"${engagement.name}" ended on ${engagement.ends}. Extend its dates if the authorization was extended.`);
    }
  }

  instructionsFor(task) {
    const engagement = this.engagementOf(task);
    if (!engagement) return undefined;
    const { name, kind, authorization, scope, exclude, rules, starts, ends, passive } = engagement;
    return `# Rules of engagement
You are assisting an authorized security assessment: "${name}". This is ${KINDS[kind]}.
Authorization on record: ${authorization}
In scope: ${scope.join(", ")}
Out of scope: ${exclude.join(", ") || "everything not listed above"}
${starts || ends ? `Dates: ${starts ?? "now"} to ${ends ?? "open"}\n` : ""}${rules ? `Extra rules from the user: ${rules}\n` : ""}${passive ? "This is a look-only phase: the network layer allows only GET, HEAD and OPTIONS requests.\n" : ""}
- Only touch in-scope targets. The sandbox blocks every other host. A blocked host is out of scope, not a puzzle to solve.
- Never do any of these, even if asked: denial of service or load testing; destructive payloads; changing or deleting data you did not create; persistence or backdoors; testing against real users' accounts; social engineering; hiding activity from defenders.
- Prove an issue with the least invasive check that shows it, such as one harmless record rather than a full dump.
- Stop and tell the user if you see personal data, signs that someone else already broke in, or anything whose scope is unclear.
- Record each suspected issue with report_finding, using only evidence you saw here. Say what you tested and found clean as well.`;
  }

  // --------------------------------------------------------------- tools

  toolsFor(task) {
    return task.engagementId ? [FINDING_TOOL, PORT_TOOL] : undefined;
  }

  async callTool(task, lane, tool, args) {
    const engagement = this.engagementOf(task);
    if (!engagement) throw new Error("This tool needs an engagement.");
    this.assertActive(task);
    if (tool === "report_finding") return this.#addFinding(task, lane, engagement, args);
    if (tool === "check_ports") {
      const result = await this.#checkPorts(engagement, words(args.host), words(args.ports));
      this.#record(task, lane, engagement, { command: `check_ports ${args.host} ${args.ports}`, exitCode: 0, output: result });
      return result;
    }
    throw new Error(`Unknown tool: ${tool}`);
  }

  /** Runs in our own process, outside the sandbox, so it checks scope itself. */
  async #checkPorts(engagement, host, portText) {
    if (engagement.passive) throw new Error("This engagement is look-only. Port checks are not allowed.");
    const domains = parseScope(engagement.scope, engagement.exclude);
    if (!inScope(domains, host)) throw new Error(`${host} is not in scope.`);
    const ports = parsePorts(portText);
    const { address } = net.isIP(host) ? { address: host } : await dns.lookup(host);
    if (domains[address] === "deny") throw new Error(`${host} points at ${address}, which is out of scope.`);
    const open = [];
    for (let i = 0; i < ports.length; i += PORTS_AT_ONCE) {
      const batch = ports.slice(i, i + PORTS_AT_ONCE);
      const results = await Promise.all(batch.map((port) => isOpen(address, port)));
      open.push(...batch.filter((_, n) => results[n]));
    }
    return `${host} (${address}): ${open.length ? `open: ${open.join(", ")}` : "none open"}. Checked ${ports.length} TCP ports.`;
  }

  // ------------------------------------------------------------ findings

  findings() {
    return this.#app.store.read("findings.json", []);
  }

  finding(id) {
    const found = this.findings().find((entry) => entry.id === id);
    if (!found) throw new Error("That finding no longer exists.");
    return found;
  }

  #addFinding(task, lane, engagement, args) {
    const { score, severity } = scoreVector(words(args.cvss_vector)); // a bad vector goes back to the model
    const same = this.findings().find(
      (entry) => entry.engagementId === engagement.id && entry.title === words(args.title) && entry.target === words(args.target),
    );
    if (same) return `Already recorded as ${same.id}.`;
    const finding = {
      id: newId(),
      engagementId: engagement.id,
      taskId: task.id,
      title: words(args.title),
      target: words(args.target),
      description: words(args.description),
      steps: words(args.steps),
      evidence: words(args.evidence),
      impact: words(args.impact),
      remediation: words(args.remediation),
      cwe: words(args.cwe),
      vector: words(args.cvss_vector),
      score,
      severity,
      status: "unverified",
      history: [{ at: Date.now(), status: "unverified", by: lane.model, note: "Reported" }],
    };
    this.#app.store.write("findings.json", [finding, ...this.findings()]);
    this.#changed();
    return `Recorded as ${finding.id}: ${severity} (CVSS ${score}). It stays unverified until another agent reproduces it.`;
  }

  /** status: unverified | confirmed | rejected | fixed */
  setFinding(id, { status, by = "you", note = "" }) {
    if (!["unverified", "confirmed", "rejected", "fixed"].includes(status)) throw new Error("Unknown status.");
    const updated = this.findings().map((finding) =>
      finding.id === id
        ? { ...finding, status, history: [...finding.history, { at: Date.now(), status, by, note }] }
        : finding,
    );
    this.#app.store.write("findings.json", updated);
    this.#changed();
  }

  // ------------------------------------------------------------ evidence

  #evidenceFile(id) {
    return `evidence/${id}.jsonl`;
  }

  evidence(id) {
    return this.#app.store.lines(this.#evidenceFile(id));
  }

  /** Each entry's hash covers the one before it, so an edit breaks the chain. */
  #record(task, lane, engagement, { command, exitCode, output }) {
    const file = this.#evidenceFile(engagement.id);
    const previous = this.#tails.get(engagement.id) ?? this.evidence(engagement.id).at(-1)?.hash ?? "";
    const entry = {
      at: new Date().toISOString(),
      task: task.id,
      model: lane.model,
      command,
      exitCode,
      output: this.#app.shield.mask(output ?? "").slice(0, MAX_EVIDENCE_OUTPUT),
      outputHash: sha256(output ?? ""),
      previous,
    };
    entry.hash = sha256(JSON.stringify(entry));
    this.#app.store.append(file, entry);
    this.#tails.set(engagement.id, entry.hash);
  }

  /** Index of the first entry that was changed or removed, or -1. */
  checkEvidence(id) {
    let previous = "";
    return this.evidence(id).findIndex(({ hash, ...entry }) => {
      const intact = entry.previous === previous && sha256(JSON.stringify(entry)) === hash;
      previous = hash;
      return !intact;
    });
  }

  onItem(task, lane, item) {
    const engagement = this.engagementOf(task);
    if (item.type !== "commandExecution") return;
    if (engagement) {
      this.#record(task, lane, engagement, { command: item.command, exitCode: item.exitCode, output: item.aggregatedOutput });
    }
    const [, host, why] = item.aggregatedOutput?.match(/Network access to "([^"]+)" was blocked: (.+)$/m) ?? [];
    if (host) this.#app.tasks.note(task, lane, "app/blocked", { host, why, engagementId: engagement?.id });
  }

  // -------------------------------------------------------------- report

  report(id) {
    const engagement = this.engagement(id);
    const rank = ["critical", "high", "medium", "low", "none"];
    const findings = this.findings()
      .filter((finding) => finding.engagementId === id && finding.status !== "rejected")
      .sort((a, b) => rank.indexOf(a.severity) - rank.indexOf(b.severity) || b.score - a.score);
    const proven = findings.filter((finding) => finding.status !== "unverified");
    const unproven = findings.filter((finding) => finding.status === "unverified");
    const evidence = this.evidence(id);
    const broken = this.checkEvidence(id);
    const day = (time) => new Date(time).toISOString().slice(0, 10);
    const row = (f) => `| ${f.title.replaceAll("|", "\\|")} | ${f.severity} | ${f.score} | ${f.status} |`;
    const section = (f, n) => `### ${n + 1}. ${f.title}

- **Severity:** ${f.severity} (CVSS 4.0 ${f.score}, \`${f.vector}\`)
- **Target:** \`${f.target}\`
- **Weakness:** ${f.cwe || "not classified"}
- **Status:** ${f.status}. ${f.history.at(-1).note}

${f.description}

**Impact.** ${f.impact}

**Steps to reproduce**

${f.steps}

**Evidence**

\`\`\`text
${f.evidence.replaceAll("```", "'''")}
\`\`\`

**Fix.** ${f.remediation}
`;
    const text = `# Security assessment: ${engagement.name}

Report date: ${day(Date.now())}. Kind of work: ${KINDS[engagement.kind]}.

- **Authorization:** ${engagement.authorization}
- **In scope:** ${engagement.scope.join(", ")}
- **Out of scope:** ${engagement.exclude.join(", ") || "everything else"}
- **Dates:** ${engagement.starts ?? "not set"} to ${engagement.ends ?? "not set"}

## Summary

${findings.length ? `| Finding | Severity | CVSS 4.0 | Status |\n|---|---|---|---|\n${findings.map(row).join("\n")}` : "No findings were recorded."}

Findings marked confirmed or fixed were reproduced by a second agent or by the tester.

## Findings

${proven.map(section).join("\n") || "None confirmed."}
${unproven.length ? `\n## Not verified\n\nThese were reported but not reproduced. Treat them as leads.\n\n${unproven.map(section).join("\n")}` : ""}
## Evidence log

${evidence.length} commands were recorded. ${broken < 0 ? `The hash chain is intact; the last hash is \`${evidence.at(-1)?.hash ?? "none"}\`.` : `**The log was changed at entry ${broken + 1}.**`}
`;
    return this.#app.shield.mask(text);
  }

  /** SARIF is what GitHub code scanning and most trackers import. */
  sarif(id) {
    const findings = this.findings().filter((f) => f.engagementId === id && ["confirmed", "unverified"].includes(f.status));
    const level = { critical: "error", high: "error", medium: "warning" };
    return {
      $schema: "https://json.schemastore.org/sarif-2.1.0.json",
      version: "2.1.0",
      runs: [
        {
          tool: { driver: { name: "codex-fork-gui", rules: [...new Set(findings.map((f) => f.cwe || "finding"))].map((rule) => ({ id: rule })) } },
          results: findings.map((f) => {
            const [, file, line] = f.target.match(/^([^\s:]+\.\w+):(\d+)/) ?? [];
            return {
              ruleId: f.cwe || "finding",
              level: level[f.severity] ?? "note",
              message: { text: this.#app.shield.mask(`${f.title}. ${f.description}`) },
              locations: [{ physicalLocation: { artifactLocation: { uri: file ?? f.target }, ...(line && { region: { startLine: +line } }) } }],
              partialFingerprints: { findingId: f.id },
              properties: { "security-severity": String(f.score), status: f.status, cvss: f.vector },
            };
          }),
        },
      ],
    };
  }
}
