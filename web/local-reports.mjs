// A tester's own findings. No task or model is involved.
import { fileName, saveFile } from "./native.mjs";
import { api, attempt, state, toast } from "./store.mjs";
import { Dialog, Icon, html, tip, useEffect, useState } from "./ui.mjs";

export function LocalReportsPage() {
  const [entries, show] = useState();
  const [error, fail] = useState("");
  const [chosen, choose] = useState();
  const [editing, edit] = useState();
  const [filter, filterBy] = useState("all");
  useEffect(() => {
    let here = true;
    api("localFindings").then(
      (list) => here && (show(list), fail("")),
      (error) => here && fail(error.message),
    );
    return () => { here = false; };
  }, [state.world, state.reportChanges]);
  const projects = [...new Set(entries?.map((entry) => entry.project))];
  const project = projects.includes(chosen) ? chosen : projects[0];
  const findings = (entries ?? []).filter((entry) => entry.project === project)
    .sort((a, b) => (a.status === "fixed") - (b.status === "fixed") || (b.score ?? -1) - (a.score ?? -1));
  const open = findings.filter((entry) => entry.status === "open").length;
  const select = (name) => {
    choose(name);
    filterBy("all");
  };
  const download = async (format) => {
    const result = await attempt("localReport", { project, format });
    if (!result) return;
    const file = fileName(project) + "-report";
    try {
      if (format === "sarif") await saveFile(file + ".sarif", result.text);
      else await saveFile(file + ".md", result.text, "text/markdown");
    } catch (error) {
      toast(error.message, "bad");
    }
  };
  return html`
    <div class="page">
      <div class="page-body">
        <header>
          <h1>Security work</h1>
          <p>Keep a record of what you found and what you fixed. Your notes stay on this computer.
            Manyrein looks up the weakness and works out the score offline.</p>
        </header>
        ${error ? html`<p class="notice bad" role="alert">${error}</p>` : !entries ? "Loading…" : html`
          <div class="row wrap">
            ${projects.map((name) => html`
              <button type="button" key=${name} class=${`button ${name === project ? "primary" : ""}`}
                aria-pressed=${name === project} onClick=${() => select(name)}>${name}</button>
            `)}
            <button type="button" class=${project ? "button" : "button primary"}
              onClick=${() => edit({ project })} ...${tip("newLocalFinding")}>
              <${Icon} name="plus" /> New finding
            </button>
          </div>
          ${project ? html`
            <article class="card">
              <div class="row wrap">
                <b>${project}</b>
                <span class="chip warn">${open} open</span>
                <span class="chip ok">${findings.length - open} fixed</span>
                <button type="button" class="button push" onClick=${() => download("markdown")}
                  ...${tip("localMarkdown")}><${Icon} name="export" /> Download report</button>
                <button type="button" class="button" onClick=${() => download("sarif")}
                  ...${tip("localSarif")}>Download SARIF</button>
              </div>
              <p class="muted small">The Markdown report has every finding. SARIF has just the open ones.</p>
            </article>
            <div class="stack">
              <div class="tabs" role="tablist" aria-label="Findings">
                ${[["all", "All findings", findings.length], ["open", "Open", open], ["fixed", "Fixed", findings.length - open]]
                  .map(([id, label, count]) => html`<button type="button" key=${id} role="tab"
                    aria-selected=${filter === id} onClick=${() => filterBy(id)}>${label} (${count})</button>`)}
              </div>
              ${findings.filter((entry) => filter === "all" || filter === entry.status)
                .map((entry) => html`<${Finding} key=${entry.id} entry=${entry} edit=${edit} />`)}
              ${(filter === "open" && !open || filter === "fixed" && open === findings.length) &&
                html`<p class="muted">No ${filter} findings.</p>`}
            </div>
          ` : html`
            <p class="muted">Give your first finding a project name. Use that name again to add to the same report.</p>
          `}
        `}
        ${editing && html`<${FindingForm} entry=${editing} projects=${projects}
          close=${(saved) => { edit(); if (saved) select(saved.project); }} />`}
      </div>
    </div>
  `;
}

function Finding({ entry, edit }) {
  const [expanded, expand] = useState(false);
  const { title, score, severity, status, file, line, cwe, weakness, detail, fix, vector } = entry;
  const fixed = status === "fixed";
  return html`
    <article class="card finding">
      <button type="button" class="row finding-head" aria-expanded=${expanded} onClick=${() => expand(!expanded)}>
        <span class=${`severity ${severity ?? ""}`}>
          ${score == null ? "Unscored" : `${severity} ${score}`}
        </span>
        <b>${title}</b>
        ${cwe && html`<span class="chip">${cwe}</span>`}
        <span class=${fixed ? "chip ok" : "chip warn"}>${fixed ? "Fixed" : "Open"}</span>
        <${Icon} name=${expanded ? "down" : "right"} size=${14} />
      </button>
      ${expanded && html`
        <div class="prose">
          ${weakness && html`<p>${weakness}</p>`}
          ${detail && html`<p style=${{ whiteSpace: "pre-wrap" }}>${detail}</p>`}
          ${fix && html`<h4>Fix</h4><p style=${{ whiteSpace: "pre-wrap" }}>${fix}</p>`}
          ${vector && html`<code>${vector}</code>`}
        </div>
      `}
      <div class="row wrap">
        ${file && html`<code class="small">${file}${line ? `:${line}` : ""}</code>`}
        <button type="button" class="button push" onClick=${() => edit(entry)}>Edit</button>
        <button type="button" class="button"
          onClick=${() => attempt("saveLocalFinding", { id: entry.id, status: fixed ? "open" : "fixed" })}>
          ${fixed ? "Reopen" : "Mark fixed"}
        </button>
      </div>
    </article>
  `;
}

function FindingForm({ entry, projects, close }) {
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [fields, setFields] = useState(() => {
    const { id, project, title, file, line, detail, fix, cwe, vector } = entry;
    return { id, project, title, file, line, detail, fix, cwe, vector };
  });
  const bind = (name) => ({
    value: fields[name] ?? "",
    onInput: (event) => setFields({ ...fields, [name]: event.target.value }),
  });
  const save = async (event) => {
    event.preventDefault();
    wait(true);
    try {
      close(await api("saveLocalFinding", fields));
    } catch (error) {
      fail(error.message);
      wait(false);
    }
  };
  const remove = async () => {
    if (!confirm(`Remove “${entry.title}” from ${entry.project}?`)) return;
    if (await attempt("removeLocalFinding", { id: entry.id })) close();
  };
  return html`
    <${Dialog} title=${entry.id ? "Edit finding" : "New finding"} keeps onClose=${() => close()}>
      <form class="stack" onSubmit=${save}>
        <label class="field">
          <span>Project</span>
          <input required name="project" list="projects" maxlength="120" ...${bind("project")}
            placeholder="Choose a project or type a new name" />
          <datalist id="projects">
            ${projects.map((name) => html`<option key=${name} value=${name} />`)}
          </datalist>
        </label>
        <label class="field">
          <span>Finding</span>
          <input required name="title" maxlength="240" ...${bind("title")} />
        </label>
        <p class="muted small">Everything below is optional. Leave passwords and keys out of your notes.</p>
        <div class="grid-2">
          <label class="field">
            <span>File in the project</span>
            <input name="file" maxlength="512" ...${bind("file")} placeholder="src/log.js" />
          </label>
          <label class="field">
            <span>Line</span>
            <input name="line" type="number" min="1" ...${bind("line")} />
          </label>
        </div>
        <label class="field">
          <span>What you found</span>
          <textarea name="detail" rows="3" maxlength="12000" ...${bind("detail")}></textarea>
        </label>
        <label class="field">
          <span>How to fix it</span>
          <textarea name="fix" rows="2" maxlength="12000" ...${bind("fix")}></textarea>
        </label>
        <div class="grid-2">
          <label class="field">
            <span>Weakness</span>
            <input name="cwe" ...${bind("cwe")} placeholder="CWE-532" />
          </label>
          <label class="field">
            <span>CVSS 4.0 vector</span>
            <input name="vector" ...${bind("vector")} placeholder="CVSS:4.0/…" />
          </label>
        </div>
        ${error && html`<p role="alert" class="notice bad">${error}</p>`}
        <div class="row dialog-actions">
          <button class="button primary" disabled=${busy}>Save finding</button>
          ${entry.id && html`<button type="button" class="button danger push"
            disabled=${busy} onClick=${remove}>Remove</button>`}
        </div>
      </form>
    </${Dialog}>
  `;
}
