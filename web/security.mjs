// Authorized security work: engagements, findings, evidence and reports.
import { visible } from "./command.mjs";
import { markdown } from "./markdown.mjs";
import { fileName, saveFile } from "./native.mjs";
import { api, attempt, set, state, toast } from "./store.mjs";
import { Checklist, KnowHow } from "./knowhow.mjs";
import { LocalReports } from "./local-reports.mjs";
import { SiteMap, Traffic } from "./traffic.mjs";
import { modelName } from "./transcript.mjs";
import { Dialog, Icon, ago, customTip, html, tip, useEffect, useState } from "./ui.mjs";

const KINDS = {
  own: "My own systems or code",
  client: "A client who hired me",
  bounty: "A bug bounty programme",
  lab: "A lab, CTF or practice target",
};
const STATUS = {
  unverified: ["Not verified", "warn", "statusUnverified"],
  confirmed: ["Confirmed", "bad", "statusConfirmed"],
  rejected: ["Not confirmed", "", "statusRejected"],
  fixed: ["Fixed", "ok", "statusFixed"],
};

/** Findings by severity, the worst first. Fixed and rejected ones come last. */
export const findingsOf = (engagementId) => {
  const isSettled = ({ status }) => ["rejected", "fixed"].includes(status);
  return state.findings
    .filter((finding) => finding.engagementId === engagementId)
    .sort((a, b) => isSettled(a) - isSettled(b) || b.score - a.score);
};

const CHECKS = {
  auto: [
    "Check for me",
    "A model that sees only the command reads it first. Harmless ones run, risky ones wait for you.",
  ],
  all: ["Ask me", "You approve every command that does more than read files."],
  off: [
    "Hands-off",
    "Nothing waits, and sweeps start without showing you the plan. Only for your own systems and labs.",
  ],
};
const OUTCOMES = {
  found: ["Issue found", "bad"],
  clean: ["Nothing found", "ok"],
  unfinished: ["Not finished", "warn"],
  untouched: ["Not tested", "warn"],
  skipped: ["Left out by you", ""],
};
const VERDICTS = {
  proven: ["Proven 3 of 3", "ok"],
  flaky: ["Works sometimes", "warn"],
  failed: ["No longer works", ""],
  inconclusive: ["Not proven", "warn"],
};
const by = (name) => (name?.includes("/") ? modelName(name) : name);

export function SecurityPage() {
  const [own, setOwn] = useState(false); // your own findings instead of the engagements
  const [editing, setEditing] = useState();
  const [chosen, setChosen] = useState(state.engagementId); // can be preselected by the palette
  const engagement = state.engagements.find((entry) => entry.id === chosen) ?? state.engagements[0];
  const practice = async () => {
    const started = await attempt("practice", {});
    if (started)
      (setChosen(started.engagementId),
        toast(`The practice target runs at ${started.url}. Only this computer can reach it.`));
  };
  return html`
    <div class="page">
      <div class="page-body">
        <header>
          <h1>Security work</h1>
          <p>
            An engagement says who allowed the work and what may be touched. Tasks tied to it can reach only those targets. That limit is enforced by the sandbox, not by asking the model nicely.
          </p>
        </header>
        <div class="tabs" role="tablist" aria-label="Security work" style=${{ padding: 0 }}>
          <button type="button" role="tab" aria-selected=${!own} onClick=${() => setOwn(false)} ...${tip("engagement")}>Engagements</button>
          <button type="button" role="tab" aria-selected=${own} onClick=${() => setOwn(true)} ...${tip("localFindings")}>Your own findings</button>
        </div>
        ${own ? html`<${LocalReports} />` : html`
        <div class="row wrap">
          ${state.engagements.map((entry) => html`
            <button
              type="button"
              key=${entry.id}
              class=${`button ${entry === engagement ? "primary" : ""}`}
              onClick=${() => setChosen(entry.id)}
              ...${tip("engagement")}
            >${entry.name}</button>
          `)}
          <button type="button" class="button" onClick=${() => setEditing({})} ...${tip("engagement")}>
            <${Icon} name="plus" />
            New engagement
          </button>
          <button type="button" class="button push" onClick=${practice} ...${tip("practice")}>
            <${Icon} name="target" />
            ${state.practice ? "Practice target is on" : "Practice target"}
          </button>
        </div>
        ${engagement
          ? html`
            <${EngagementView}
              key=${engagement.id}
              engagement=${engagement}
              edit=${() => setEditing(engagement)}
            />
          `
          : html`
            <div class="empty">
              <${Icon} name="target" size=${28} />
              <p>
                No engagement yet. Create one to unlock the security modes, the findings board and reports.
              </p>
              <p class="small">
                Want to look around first? The practice target is a small website with deliberate mistakes that runs only on this computer.
              </p>
              <button type="button" class="button primary" onClick=${practice} ...${tip("practice")}>
                Start the practice target
              </button>
            </div>
          `}
        `}
      </div>
    </div>
    ${editing && html`
      <${EngagementForm} engagement=${editing} close=${(id) => (setEditing(undefined), id && setChosen(id))} />
    `}
  `;
}

function EngagementView({ engagement, edit }) {
  const [tab, setTab] = useState("findings");
  const findings = findingsOf(engagement.id);
  const start = (mode, extra) =>
    set({ page: "task", taskId: null, draft: { engagementId: engagement.id, mode, ...extra } });
  return html`
    <section class="card">
      <div class="row wrap">
        <h2>${engagement.name}</h2>
        <span class="chip">${KINDS[engagement.kind]}</span>
        ${engagement.passive && html`<span class="chip accent" ...${tip("passive")}>Look only</span>`}
        <span class="push row">
          <button type="button" class="button" onClick=${edit} ...${tip("engagement")}>Edit</button>
          <button type="button" class="button primary" onClick=${() => start("sweep")} ...${tip("sweep")}>
            <${Icon} name="target" />
            Start a sweep
          </button>
        </span>
      </div>
      ${state.practice?.engagementId === engagement.id && html`
        <p class="row wrap">
          <span class="chip ok"><span class="dot running"></span>Running</span>
          <a href=${state.practice.url} target="_blank" rel="noopener noreferrer">${state.practice.url}</a>
          <button
            type="button"
            class="quiet"
            onClick=${() => attempt("practice", { stop: true })}
            ...${tip("practiceStop")}
          >Stop it</button>
        </p>
      `}
      <p class="muted small" ...${tip("authorization")}>Authorized by: ${engagement.authorization}</p>
      <p ...${tip("scope")}>
        <span class="muted">In scope:</span> ${engagement.scope.map((host) => html`<code key=${host} style=${{ marginRight: "8px" }}>${host}</code>`)}
      </p>
      ${engagement.exclude.length > 0 && html`
        <p ...${tip("exclude")}>
          <span class="muted">Never touch:</span> ${engagement.exclude.map((host) => html`<code key=${host} style=${{ marginRight: "8px" }}>${host}</code>`)}
        </p>
      `}
      ${(engagement.starts || engagement.ends) && html`
        <p class="muted small" ...${tip("dates")}>
          ${engagement.starts ?? "Open start"} to ${engagement.ends ?? "open end"}
        </p>
      `}
      <p class="row wrap">
        <span class="chip" ...${tip("checkMode", CHECKS[engagement.check ?? "auto"][1])}>
          <${Icon} name="shield" size=${12} />
          ${CHECKS[engagement.check ?? "auto"][0]}
        </span>
        ${engagement.passive && html`<span class="chip" ...${tip("passive")}>Look only</span>`}
        ${engagement.private && html`<span class="chip" ...${tip("engagementPrivate")}>Private hosts only</span>`}
      </p>
    </section>
    <div class="tabs" role="tablist" style=${{ padding: 0 }}>
      ${[
        ["findings", `Findings (${findings.length})`, "finding"],
        ["traffic", "Requests", "traffic"],
        ["map", "Site map", "siteMap"],
        ["coverage", "Coverage", "coverage"],
        ["checklist", "Checklist", "checklist"],
        ["evidence", "Evidence log", "evidence"],
        ["report", "Report", "report"],
        ["knowhow", "Know-how", "knowHow"],
      ].map(
        ([id, name, words]) =>
          html`
            <button
              type="button"
              key=${id}
              role="tab"
              aria-selected=${tab === id}
              onClick=${() => setTab(id)}
              ...${tip(words)}
            >${name}</button>
          `,
      )}
    </div>
    ${tab === "findings" && (findings.length ? html`
      <div class="stack">
        ${findings.map((finding) => html`<${FindingCard} key=${finding.id} finding=${finding} start=${start} />`)}
      </div>
    ` : html`
      <div class="empty">
        Nothing recorded yet. Start a sweep, or give any task this engagement and ask for a review.
      </div>
    `)}
    ${tab === "traffic" && html`<${Traffic} engagement=${engagement} />`}
    ${tab === "map" && html`<${SiteMap} engagement=${engagement} />`}
    ${tab === "coverage" && html`<${Coverage} id=${engagement.id} />`}
    ${tab === "checklist" && html`<${Checklist} engagement=${engagement} />`}
    ${tab === "knowhow" && html`<${KnowHow} engagement=${engagement} />`}
    ${tab === "evidence" && html`<${Evidence} id=${engagement.id} />`}
    ${tab === "report" && html`<${Report} engagement=${engagement} />`}
  `;
}

export function FindingCard({ finding, start }) {
  const [label, tone, words] = STATUS[finding.status];
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const setStatus = (status) => attempt("setFinding", { id: finding.id, status, note: "Set by hand" });
  const { proof } = finding;
  const verdict = proof?.result && VERDICTS[proof.result.verdict];
  const replay = async () => {
    if (
      !confirm(
        `Run this on the target now?\n\n${proof.control.command}\n\nthen three times:\n\n${proof.command}`,
      )
    )
      return;
    setBusy(true);
    const result = await attempt("replay", { id: finding.id });
    setBusy(false);
    if (result) toast(result.why, result.verdict === "proven" ? "ok" : "warn");
  };
  return html`
    <article class="card finding">
      <button
        type="button"
        class="row finding-head"
        aria-expanded=${open}
        onClick=${() => setOpen(!open)}
        ...${tip("finding")}
      >
        <span class=${`severity ${finding.severity}`} ...${tip("severity")}>
          ${finding.severity} ${finding.score}
        </span>
        <b>${finding.title}</b>
        ${verdict && html`
          <span class=${`chip ${verdict[1]}`} ...${tip("proof", proof.result.why)}>${verdict[0]}</span>
        `}
        <span class=${`chip ${tone}`} ...${tip(words)}>${label}</span>
      </button>
      ${open &&
      html`
        <div class="prose">
          <p class="row wrap">
            <code>${finding.target}</code> ${finding.cwe && html`
              <span class="chip" ...${tip("weakness", finding.weakness)}>
                ${finding.cwe}
                ${finding.owasp ? ` · ${finding.owasp}` : ""}
              </span>
            `}
          </p>
          ${markdown(finding.description)}
          <h4>Impact</h4>
          ${markdown(finding.impact)}
          <h4>Steps</h4>
          ${markdown(finding.steps)}
          <h4>Evidence</h4>
          <pre class="output">${finding.evidence}</pre>
          ${finding.receipt && html`
            <p class="muted small" ...${tip("receiptCheck")}>
              <${Icon} name="check" size=${13} /> "
              ${finding.receipt.quote.slice(0, 80)}
              " was printed by <code>${finding.receipt.command.slice(0, 100)}</code>
            </p>
          `}
          ${proof && html`
            <h4 ...${tip("proof")}>Proof</h4>
            <pre class="output">
              $ ${proof.command}
              ${"\n"}
              prints: ${proof.shows}
              ${"\n\n"}
              Normal use:
              ${"\n"}
              $ ${proof.control.command}
              ${"\n"}
              prints: ${proof.control.shows}
            </pre>
            ${proof.result && html`<p class="muted small">${ago(proof.result.at)}: ${proof.result.why}</p>`}
          `}
          <h4>Fix</h4>
          ${markdown(finding.remediation)}
          <h4>History</h4>
          <ul>
            ${finding.history.map((entry) => html`
              <li key=${entry.at}>
                ${STATUS[entry.status][0]} by ${by(entry.by)}
                , ${ago(entry.at)}
                . ${entry.note}
              </li>
            `)}
          </ul>
          <p class="mono muted">${finding.vector}</p>
        </div>
      `}
      ${(open || start) &&
      html`
        <div class="row wrap">
          ${start && finding.status === "unverified" && html`
            <button
              type="button"
              class="button"
              onClick=${() => start("verify", { findingId: finding.id })}
              ...${tip("verifyFinding")}
            >Verify</button>
          `}
          ${proof && html`
            <button type="button" class="button" disabled=${busy} onClick=${replay} ...${tip("replay")}>
              <${Icon} name="refresh" />
              ${busy ? "Replaying…" : "Replay proof"}
            </button>
          `}
          ${start && finding.status === "confirmed" && html`
            <button
              type="button"
              class="button"
              onClick=${() => start("fix", { findingId: finding.id })}
              ...${tip("fixFinding")}
            >Fix and retest</button>
          `}
          <label class="row push" ...${tip("setStatus")}>
            <span class="muted small">Status</span>
            <select
              style=${{ width: "auto", minHeight: "28px" }}
              value=${finding.status}
              onChange=${(event) => setStatus(event.target.value)}
            >
              ${Object.entries(STATUS).map(([id, [name]]) => html`<option key=${id} value=${id}>${name}</option>`)}
            </select>
          </label>
        </div>
      `}
    </article>
  `;
}

function Coverage({ id }) {
  const [data, setData] = useState();
  useEffect(() => void attempt("coverage", { id }).then(setData), [id, state.tasks]);
  if (!data) return html`<p class="muted">Loading…</p>`;
  const { areas, untouched } = data;
  return html`
    ${areas.length
      ? html`
        <div class="stack" style=${{ gap: "6px" }}>
          ${areas.map((area) => {
              const [name, tone] = OUTCOMES[area.outcome];
              return html`
                <details key=${area.id} class="step">
                  <summary ...${tip("coverage")}>
                    <${Icon} name="target" />
                    <b>${area.name}</b>
                    <code class="clip muted" style=${{ flex: 1 }}>${area.where}</code>
                    <span class="muted small num">
                      ${area.commands} ${area.commands === 1 ? "command" : "commands"}
                    </span>
                    <span class=${`chip ${tone}`}>${name}</span>
                  </summary>
                  <div class="step-body prose">
                    ${area.summary ? markdown(area.summary) : html`<p class="muted">No report from this step.</p>`}
                  </div>
                </details>
              `;
            })}
        </div>
      `
      : html`
        <div class="empty">
          A sweep or a "Web app test" fills this in: what was tested, what was found clean, and what nobody looked at.
        </div>
      `}
    ${untouched.length > 0 && html`
      <p ...${tip("untouched")}>
        <span class="chip warn">Not looked at</span> No command has named ${untouched.map((host, n) => html`${n > 0 && ", "}<code key=${host}>${host}</code>`)} yet.
      </p>
    `}
    ${areas.length > 0 && html`
      <p class="muted small">
        "Nothing found" is about what was tested. It does not mean there is nothing there.
      </p>
    `}
  `;
}

const CHECKED = { allow: "Allowed", deny: "Refused" };

function Evidence({ id }) {
  const [log, setLog] = useState();
  useEffect(() => void attempt("evidence", { id }).then(setLog), [id, state.findings]);
  if (!log) return html`<p class="muted">Loading…</p>`;
  if (!log.total) return html`<div class="empty">No commands have run in this engagement yet.</div>`;
  return html`
    <p class="row">
      <span class=${`chip ${log.broken < 0 ? "ok" : "bad"}`} ...${tip("evidence")}>
        ${log.broken < 0 ? "Unchanged since it was written" : `Changed at entry ${log.broken + 1}`}
      </span>
      <span class="muted small">${log.total} commands</span>
    </p>
    <div class="stack" style=${{ gap: "6px" }}>
      ${log.entries.toReversed().map(
        (entry) => html`
          <details key=${entry.hash} class="step">
            <summary>
              <${Icon} name="terminal" />
              <code class="clip" style=${{ flex: 1 }}>${visible(entry.command)}</code>
              ${entry.check && html`
                <span
                  class=${`chip ${entry.check.decision === "deny" ? "bad" : ""}`}
                  ...${customTip(`${CHECKED[entry.check.decision] ?? "Checked"} by ${entry.check.by === "rule" ? "a fixed rule" : by(entry.check.by)}`, entry.check.reason)}
                >${CHECKED[entry.check.decision] ?? "Checked"}</span>
              `}
              <span class="muted small num">${new Date(entry.at).toLocaleString()}</span>
            </summary>
            <div class="step-body">
              <pre class="output">${entry.output || "(no output)"}</pre>
              <p class="mono muted" style=${{ overflowWrap: "anywhere" }}>Entry hash ${entry.hash}</p>
            </div>
          </details>
        `,
      )}
    </div>
  `;
}

function Report({ engagement }) {
  const [text, setText] = useState();
  useEffect(
    () => void attempt("report", { id: engagement.id }).then((result) => setText(result?.text)),
    [engagement, state.findings],
  );
  const file = fileName(engagement.name);
  const sarif = async () =>
    saveFile(`${file}.sarif`, (await api("report", { id: engagement.id, format: "sarif" })).text);
  if (!text) return html`<p class="muted">Loading…</p>`;
  return html`
    <div class="row">
      <button
        type="button"
        class="button primary"
        onClick=${() => saveFile(`${file}.md`, text, "text/markdown")}
        ...${tip("report")}
      >Download report</button>
      <button type="button" class="button" onClick=${sarif} ...${tip("sarif")}>Download SARIF</button>
    </div>
    <article class="card prose">${markdown(text)}</article>
  `;
}

function EngagementForm({ engagement, close }) {
  const lines = (list) => (list ?? []).join("\n");
  const [form, setForm] = useState({
    kind: "own",
    ...engagement,
    scope: lines(engagement.scope),
    exclude: lines(engagement.exclude),
    confirmed: Boolean(engagement.confirmed),
  });
  const [test, setTest] = useState();
  const bind = (key) => ({
    value: form[key] ?? "",
    onInput: (event) => (setForm({ ...form, [key]: event.target.value }), setTest(undefined)),
  });
  const list = (text) =>
    text
      .split(/[\n,]+/)
      .map((line) => line.trim())
      .filter(Boolean);
  const values = () => ({ ...form, scope: list(form.scope), exclude: list(form.exclude) });
  const check = async () => {
    setTest("running");
    setTest(await attempt("testScope", values()));
  };
  const submit = async (event) => {
    event.preventDefault();
    const { check = "auto", kind } = form;
    const saved = await attempt("saveEngagement", {
      ...values(),
      check: check === "off" && !["own", "lab"].includes(kind) ? "auto" : check,
    });
    if (saved) (toast(`"${saved.name}" is saved.`), close(saved.id));
  };
  const remove = async () => {
    if (
      !confirm(
        `Remove "${engagement.name}"? Its running tasks are stopped. Findings and evidence stay in the data folder.`,
      )
    )
      return;
    await attempt("removeEngagement", { id: engagement.id });
    close();
  };
  return html`
    <${Dialog} title=${engagement.id ? "Edit engagement" : "New engagement"} keeps onClose=${() => close()}>
      <form class="stack" onSubmit=${submit}>
        <label class="field" ...${tip("engagement")}>
          <span>Name</span>
          <input required autofocus placeholder="Shop website, December" ...${bind("name")} />
        </label>
        <label class="field" ...${tip("engagementKind")}>
          <span>What kind of work is this?</span>
          <select ...${bind("kind")}>
            ${Object.entries(KINDS).map(([id, name]) => html`<option key=${id} value=${id}>${name}</option>`)}
          </select>
        </label>
        <label class="field" ...${tip("authorization")}>
          <span>Who authorized it, and where is that written down?</span>
          <input
            required
            placeholder="Signed statement of work, 12 December, Jane Doe"
            ...${bind("authorization")}
          />
        </label>
        <div class="grid-2">
          <label class="field" ...${tip("scope")}>
            <span>In scope, one per line</span>
            <textarea
              required
              rows="4"
              class="mono"
              placeholder=${"shop.example.com\n*.staging.example.com\n10.0.0.0/28"}
              ...${bind("scope")}
            ></textarea>
          </label>
          <label class="field" ...${tip("exclude")}>
            <span>Never touch, one per line</span>
            <textarea rows="4" class="mono" placeholder="login.example.com" ...${bind("exclude")}></textarea>
          </label>
        </div>
        <div class="grid-2" ...${tip("dates")}>
          <label class="field"><span>First day</span><input type="date" ...${bind("starts")} /></label>
          <label class="field"><span>Last day</span><input type="date" ...${bind("ends")} /></label>
        </div>
        <label class="field" ...${tip("rules")}>
          <span>Extra rules for the models</span>
          <textarea
            rows="2"
            placeholder="Only test between 22:00 and 06:00. Use the account test@example.com."
            ...${bind("rules")}
          ></textarea>
        </label>
        <label class="check" ...${tip("passive")}>
          <input
            type="checkbox"
            checked=${form.passive}
            onChange=${(event) => setForm({ ...form, passive: event.target.checked })}
          />
          <span>Look only: allow reading, but nothing that could change a target</span>
        </label>
        <fieldset class="stack" ...${tip("checkMode")}>
          <legend>Before each command</legend>
          ${Object.entries(CHECKS).map(([id, [name, text]]) => html`
            <label key=${id} class="check">
              <input
                type="radio"
                name="check"
                checked=${(form.check ?? "auto") === id}
                disabled=${id === "off" && !["own", "lab"].includes(form.kind)}
                onChange=${() => setForm({ ...form, check: id })}
              />
              <span><b>${name}</b><br /><span class="muted small">${text}</span></span>
            </label>
          `)}
          ${(form.check ?? "auto") === "auto" && html`
            <div class="row" ...${tip("checker")}>
              <span class="muted small">Checked by</span>
              <button
                type="button"
                class="button"
                onClick=${() => set({ picking: { title: "Who should check commands?", current: form.checker, onPick: (checker) => setForm((now) => ({ ...now, checker })) } })}
              >${form.checker ? modelName(form.checker) : "The task's verifier"}</button>
              ${form.checker && html`
                <button type="button" class="quiet" onClick=${() => setForm({ ...form, checker: null })}>
                  Reset
                </button>
              `}
            </div>
          `}
        </fieldset>
        <label class="row" ...${tip("rate")}>
          <span>Requests per second, at most</span>
          <input
            type="number"
            min="1"
            max=${["own", "lab"].includes(form.kind) ? 500 : 50}
            style=${{ width: "90px" }}
            placeholder="10"
            value=${form.rate ?? ""}
            onInput=${(event) => setForm({ ...form, rate: event.target.value })}
          />
        </label>
        <label class="check" ...${tip("engagementPrivate")}>
          <input
            type="checkbox"
            checked=${form.private}
            onChange=${(event) => setForm({ ...form, private: event.target.checked })}
          />
          <span>Only use model hosts that promise to keep nothing</span>
        </label>
        <div class="row wrap">
          <button
            type="button"
            class="button"
            disabled=${test === "running" || !form.scope.trim()}
            onClick=${check}
            ...${tip("testScope")}
          ><${Icon} name="lock" />${test === "running" ? "Testing…" : "Test the lock"}</button>
          ${test?.locked === true && html`
            <span class="chip ok">
              Works: only ${test.hosts} ${test.hosts === 1 ? "target" : "targets"} can be reached
            </span>
          `}
          ${test?.locked === false && html`<span class="chip bad">The lock did not hold. Do not start.</span>`}
        </div>
        <label class="check" ...${tip("confirmAuthorized")}>
          <input
            type="checkbox"
            required
            checked=${form.confirmed}
            onChange=${(event) => setForm({ ...form, confirmed: event.target.checked })}
          />
          <span>I am authorized to test everything listed as in scope.</span>
        </label>
        <div class="row dialog-actions">
          <button class="button primary" ...${tip("saveEngagement")}>Save engagement</button>
          ${engagement.id && html`
            <button type="button" class="button danger push" onClick=${remove} ...${tip("removeEngagement")}>
              Remove
            </button>
          `}
        </div>
      </form>
    </ />
  `;
}
