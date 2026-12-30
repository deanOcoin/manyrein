// Findings you enter by hand on Windows. The file and line are labels for the report.
// Nothing opens the file, runs a command or sends the notes to a model.
import { randomUUID } from "node:crypto";
import { scoreVector } from "./cvss.mjs";
import { readWeakness } from "./cwe.mjs";

const FILE = "local-reports.json";

function location(file, line) {
  file = file.replaceAll("\\", "/");
  const device = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
  if (file && file.split("/").some((part) => !part || /[<>:"|?*]|[. ]$/.test(part) || device.test(part)))
    throw new Error("Give a file name relative to the project, for example src/main.js.");
  if (line == null || line === "") return { file };
  if (!file) throw new Error("Give the file name as well as the line number.");
  if (
    !["string", "number"].includes(typeof line) ||
    !/^\d+$/.test(String(line)) ||
    Number(line) < 1 ||
    Number(line) > 2_147_483_647
  )
    throw new Error("Give a whole line number starting at 1.");
  return { file, line: Number(line) };
}

function classification(cwe, vector) {
  if (cwe && !/^(?:CWE-)?\d+$/i.test(cwe)) throw new Error("Give a CWE number, for example CWE-532.");
  const { cwe: number, weakness = "" } = readWeakness(cwe);
  const metrics = vector
    .split("/")
    .slice(1)
    .map((part) => part.split(":")[0]);
  if (
    new Set(metrics).size !== metrics.length ||
    (vector && !/^CVSS:4\.0(?:\/[A-Z]+:[A-Za-z]+)+$/.test(vector))
  )
    throw new Error("Give a CVSS 4.0 vector with each metric only once.");
  return { cwe: number, weakness, vector, ...(vector && scoreVector(vector)) };
}

export class LocalReports {
  constructor(store, mask = (text) => text) {
    this.store = store;
    this.mask = mask;
  }

  list() {
    return this.store.read(FILE, []);
  }

  save(change) {
    const all = this.list();
    const old = all.find((entry) => entry.id === change.id);
    if (change.id && !old) throw new Error("That finding no longer exists.");
    const data = { ...old, ...change };
    const text = (key, limit, multiline = false) => {
      const value = data[key] ?? "";
      if (typeof value !== "string" || !value.isWellFormed() || /[\0-\x08\x0b\x0c\x0e-\x1f]/.test(value))
        throw new Error(`Give plain text for ${key}.`);
      if (!multiline && /[\r\n\t]/.test(value)) throw new Error(`Keep ${key} on one line.`);
      const message = `Keep ${key} to ${limit} characters or less.`;
      if (value.length > limit) throw new Error(message);
      const clean = this.mask(value.trim().replace(/\r\n?/g, "\n"));
      if (clean.length > limit) throw new Error(message);
      return clean;
    };
    const project = text("project", 120);
    const title = text("title", 240);
    if (!project || !title) throw new Error("Give the project a name and the finding a title.");
    const status = data.status ?? "open";
    if (!["open", "fixed"].includes(status)) throw new Error("Choose open or fixed.");
    const entry = {
      id: old?.id ?? randomUUID(),
      project,
      title,
      detail: text("detail", 12000, true),
      fix: text("fix", 12000, true),
      ...location(text("file", 512), data.line),
      ...classification(text("cwe", 32), text("vector", 512)),
      status,
      updatedAt: Date.now(),
    };
    this.store.write(FILE, [entry, ...all.filter((item) => item !== old)]);
    return entry;
  }

  remove(id) {
    const all = this.list();
    const keep = all.filter((entry) => entry.id !== id);
    if (keep.length === all.length) throw new Error("That finding no longer exists.");
    this.store.write(FILE, keep);
  }

  export(project, format) {
    const entries = this.list().filter((entry) => entry.project === project);
    if (!entries.length) throw new Error("There are no findings for this project.");
    if (format === "markdown") return markdown(project, entries);
    if (format === "sarif")
      return JSON.stringify(sarif(entries.filter((entry) => entry.status === "open")), null, 2);
    throw new Error("Choose Markdown or SARIF.");
  }
}

function markdown(project, entries) {
  // Keep headings on one line. Indented notes show exactly what was typed, even HTML and image links.
  const plain = (text) => text.replace(/[\\`*_\[\]<>!&|~]/g, "\\$&");
  const lines = [`# ${plain(project)}`, "These findings and their status were entered by hand."];
  for (const entry of entries) {
    const { title, status, file, line, cwe, weakness, vector, score, severity, detail, fix } = entry;
    lines.push(`## ${plain(title)}`, status === "fixed" ? "**Fixed**" : "**Open**");
    if (file) lines.push(`File · ${plain(file)}` + (line ? `:${line}` : ""));
    if (cwe) lines.push(`${cwe} · ${plain(weakness)}`);
    if (vector) lines.push(`CVSS 4.0 · ${score} (${severity}) · \`${vector}\``);
    if (detail) lines.push(detail.replace(/^/gm, "    "));
    if (fix) lines.push("**Fix**", fix.replace(/^/gm, "    "));
  }
  return lines.join("\n\n") + "\n";
}

function sarif(entries) {
  const rule = (entry) => entry.cwe || "finding";
  const rules = [...Map.groupBy(entries, rule)].map(([id, same]) => {
    const worst = Math.max(...same.map((entry) => entry.score ?? 0));
    return {
      id,
      shortDescription: { text: same[0].weakness || "Security finding" },
      properties: { tags: ["security"], ...(worst > 0 && { "security-severity": String(worst) }) },
    };
  });
  const level = { critical: "error", high: "error", medium: "warning" };
  const results = entries.map((entry) => {
    const { file, line, title, detail, fix, severity, score, vector } = entry;
    const text = [title, detail, fix && `Fix\n${fix}`].filter(Boolean).join("\n\n");
    const result = {
      ruleId: rule(entry),
      level: level[severity] ?? "note",
      message: { text: text.replace(/[{}]/g, "$&$&") },
      properties: { status: entry.status, cvss: vector || undefined, score },
    };
    if (file) {
      const uri = file.split("/").map(encodeURIComponent).join("/");
      const physicalLocation = { artifactLocation: { uri }, ...(line && { region: { startLine: line } }) };
      result.locations = [{ physicalLocation }];
    }
    return result;
  });
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [{ tool: { driver: { name: "Manyrein", rules } }, results }],
  };
}
