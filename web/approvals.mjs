// Questions that wait for the user, docked above the composer: whether a command may run or
// a program may be used, which option to take, and whether to raise the budget.
import { plainCommand as unwrapped, visible } from "./command.mjs";
import { Diff, Prose } from "./markdown.mjs";
import { attempt, state, useDraft } from "./store.mjs";
import { Icon, customTip, html, money, quietTip, tip, useEffect, useRef, useState } from "./ui.mjs";

const plainCommand = (command) => visible(unwrapped(command));
export const diffLines = ({ kind, diff }) =>
  (kind.type === "add" ? diff.replace(/\n$/, "").replace(/^/gm, "+") : diff).split("\n");

export function Approvals({ task }) {
  const [first, ...rest] = state.requests.filter((request) => request.taskId === task.id);
  const Question =
    { "app/budget": Budget, "app/leave": Leave, "app/question": Asked }[first?.method] ?? Approval;
  return first && html`<${Question} key=${first.key} request=${first} task=${task} more=${rest.length} />`;
}

/**
 * Ignores the second click of a double-click. It would answer the next question before
 * anyone has read it.
 */
const once = (event) => event.detail > 1 && event.stopPropagation();
const More = ({ more }) => more > 0 && html`<span class="muted small push">${more} more waiting</span>`;

/** The next step may exceed the budget. The model waits, so nothing is lost. */
function Budget({ request, task }) {
  const more = Math.max(task.cap * 2, 0.5);
  return html`
    <section class="approval" role="alertdialog" aria-label="Budget question">
      <div class="row"><${Icon} name="coin" /><h3>The budget may not cover the next step. Go on?</h3></div>
      <p>
        ${money(task.spent)} of ${money(task.cap)} is spent, and the next answer could go over. The work is paused, not lost.
      </p>
      <div class="row wrap">
        <button
          type="button"
          class="button primary"
          onClick=${() => attempt("updateTask", { taskId: task.id, patch: { cap: more } })}
          ...${tip("raiseCap")}
        >Raise the cap to ${money(more)}</button>
        <button
          type="button"
          class="button"
          onClick=${() => attempt("answer", { key: request.key, decision: "decline" })}
          ...${tip("stopAtCap")}
        >Stop here</button>
        <span class="muted small">Or pick another amount below.</span>
      </div>
    </section>
  `;
}

/** Access outside the sandbox: a website, a program, or a command without the sandbox. */
function Leave({ request, more }) {
  const { title, detail, once: always } = request.params;
  const answer = (decision) => attempt("answer", { key: request.key, decision });
  return html`
    <section class="approval" role="alertdialog" aria-label="Permission needed" onClickCapture=${once}>
      <div class="row"><${Icon} name="hand" /><h3>${visible(title)}</h3><${More} more=${more} /></div>
      <div class="approval-body">
        ${detail && (detail.includes("\n") || detail.length > 160 ? html`<pre class="output">${visible(detail)}</pre>` : html`<p class="wrap-text">${visible(detail)}</p>`)}
        ${always && html`<p class="muted small">This is asked every time.</p>`}
      </div>
      <div class="row wrap">
        <button
          type="button"
          class=${`button ${always ? "" : "primary"}`}
          onClick=${() => answer("accept")}
          ...${tip("leaveOnce")}
        >Allow once</button>
        ${!always && html`
          <button
            type="button"
            class="button"
            onClick=${() => answer("acceptForSession")}
            ...${tip("leaveTask")}
          >Allow for this task</button>
        `}
        <button type="button" class="button danger" onClick=${() => answer("decline")} ...${tip("leaveNo")}>
          Do not allow
        </button>
      </div>
    </section>
  `;
}

/** A question from a model or a flow step that only the user can answer. */
function Asked({ request, more }) {
  const { question, options = [], about, choose } = request.params;
  const [text, setText] = useDraft(`answer to ${request.key}`);
  const box = useRef();
  // Only take the focus if nothing else has it. Otherwise the next key press could answer a
  // question that nobody has read.
  useEffect(() => {
    if (!document.activeElement || document.activeElement === document.body)
      box.current?.querySelector("form button")?.focus({ preventScroll: true });
  }, []);
  const send = (words) => attempt("answer", { key: request.key, decision: "accept", text: words });
  // A flow reads the choice from the first line. The user's own text comes after it.
  const pick = (option) =>
    send(
      choose && text.trim()
        ? `${option}\n${text.trim()}`
        : choose
          ? option
          : [option, text.trim()].filter(Boolean).join("\n"),
    );
  const own = (event) => {
    event.preventDefault();
    if (text.trim() && !choose) send(text.trim());
  };
  return html`
    <section
      class="approval asked"
      role="alertdialog"
      aria-label="A question for you"
      ref=${box}
      onClickCapture=${once}
    >
      <div class="row"><${Icon} name="help" /><h3>A question for you</h3><${More} more=${more} /></div>
      <div class="approval-body">
        <${Prose} text=${question} />
        ${about && html`
          <details class="step" open=${about.length < 1200}>
            <summary ...${customTip("What led to this", "What the steps before this question said.")}>
              <${Icon} name="file" />
              What led to this
            </summary>
            <div class="step-body wanted"><${Prose} text=${about} /></div>
          </details>
        `}
      </div>
      <form class="stack" style=${{ gap: "9px" }} onSubmit=${own}>
        ${options.length > 0 && html`
          <div class="row wrap">
            ${options.map((option, n) => html`
              <button
                type="button"
                key=${option}
                class=${`button ${n ? "" : "primary"}`}
                onClick=${() => pick(option)}
                ...${tip("answerOption")}
              >${option}</button>
            `)}
          </div>
        `}
        <div class="row">
          <input
            value=${text}
            onInput=${(event) => setText(event.target.value)}
            aria-label=${choose ? "Something to add" : "Your own answer"}
            placeholder=${choose ? "Anything to add? Write it here, then choose above" : options.length ? "Or answer in your own words" : "Your answer"}
            ...${quietTip("answerOwn")}
          />
          ${!choose && html`<button class="button" disabled=${!text.trim()} ...${tip("answerOwn")}>Answer</button>`}
          <button
            type="button"
            class="button"
            onClick=${() => attempt("answer", { key: request.key, decision: "decline" })}
            ...${tip("answerSkip")}
          >${choose ? "Stop here" : "Skip"}</button>
        </div>
      </form>
    </section>
  `;
}

const RISKS = [
  [/\bsudo\b|\bdoas\b/, "bad", "Runs as administrator."],
  [/\brm\b|\bunlink\b|\bshred\b|-delete\b/, "bad", "Deletes files."],
  [
    /\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b|\beval\b|\bbase64\s+(?:-d|--decode|-D)/,
    "bad",
    "Runs downloaded or hidden text as code, so the command alone does not show what will happen.",
  ],
  [/\bgit\s+push\b/, "warn", "Publishes commits to a remote."],
  [
    /\bgit\s+(?:reset\s+--hard|clean|restore|rebase|checkout\s+--|branch\s+-D)/,
    "warn",
    "Can throw away work in git.",
  ],
  [
    /\b(?:npm|pnpm|yarn|bun|pip3?|uv|cargo|gem|brew|apt|apt-get|go)\s+(?:i|install|add|get|ci|update|upgrade|sync)\b/,
    "warn",
    "Installs packages, which can run their own scripts.",
  ],
  [/\b(?:curl|wget|nc|ssh|scp|sftp|rsync|telnet|ftp)\b/, "warn", "Talks to another computer."],
  [/\b(?:chmod|chown)\b/, "warn", "Changes who may use a file."],
  [/\b(?:kill|pkill|killall|launchctl|systemctl|osascript)\b/, "warn", "Stops or controls other programs."],
  [/\b(?:docker|podman|kubectl)\b/, "warn", "Controls containers, which can reach outside the sandbox."],
];

export const risksOf = (command) =>
  RISKS.filter(([pattern]) => pattern.test(command)).map(([, tone, text]) => ({ tone, text }));

function Approval({ request, task, more }) {
  const { params, escalated, check, changes, key } = request;
  const tool = params._meta?.tool_name;
  const command = tool ? JSON.stringify(params._meta.tool_params, null, 2) : plainCommand(params.command);
  const risks = tool ? [{ tone: "warn", text: "Extra tools run outside the sandbox." }] : risksOf(command);
  const folder = task.lanes.find((lane) => lane.threadId === params.threadId)?.cwd ?? task.cwd;
  if (params.cwd && params.cwd !== folder)
    risks.push({ tone: "warn", text: `Runs in another folder: ${visible(params.cwd)}` });
  const careful = check || changes || risks.some((risk) => risk.tone === "bad"); // then no answer is highlighted
  const answer = (decision) => attempt("answer", { key, decision });
  return html`
    <section class="approval" role="alertdialog" aria-label="Permission needed" onClickCapture=${once}>
      <div class="row">
        <${Icon} name="shield" />
        <h3>
          May I ${tool ? `use ${params.serverName}: ${tool}` : params.command ? "run this" : "make this change"}
          ?
        </h3>
        <${More} more=${more} />
      </div>
      <div class="approval-body">
        ${command && html`<pre class="output">${command}</pre>`}
        ${changes && html`
          <div class="wanted">
            ${changes.map((change) => html`
              <div key=${change.path}>
                <code>${visible(change.path)}</code>
                <${Diff} lines=${diffLines(change)} />
              </div>
            `)}
          </div>
        `}
        ${check && html`<p ...${quietTip("safetyCheck")}><b>Why you are asked:</b> ${check.reason}</p>`}
        ${params.reason && html`<p>The model says: ${params.reason}</p>`}
        <div class="stack" style=${{ gap: "5px" }} ...${quietTip("risk")}>
          ${changes && task.access !== "full" && html`
            <span class="row">
              <span class="chip warn">Wider access</span>
              This writes outside the project folder, or into a protected part of it.
            </span>
          `}
          ${escalated && !changes && task.access !== "full" && html`
            <span class="row">
              <span class="chip warn">Wider access</span>
              Could change files outside this folder. Blocked folders stay blocked.
            </span>
          `}
          ${risks.map((risk) => html`
            <span key=${risk.text} class="row">
              <span class=${`chip ${risk.tone}`}>${risk.tone === "bad" ? "Careful" : "Note"}</span>
              ${risk.text}
            </span>
          `)}
          ${!escalated && !check && !changes && !risks.length && html`<span class="muted">Nothing unusual stands out. Read it before you allow it.</span>`}
        </div>
      </div>
      <div class="row wrap">
        <button
          type="button"
          class=${`button ${careful ? "" : "primary"}`}
          onClick=${() => answer("accept")}
          ...${tip("approve")}
        >Allow once</button>
        ${!escalated && !changes && html`
          <button
            type="button"
            class="button"
            onClick=${() => answer("acceptForSession")}
            ...${tip("approveTask")}
          >Allow for this task</button>
        `}
        <button type="button" class="button danger" onClick=${() => answer("decline")} ...${tip("decline")}>
          Do not allow
        </button>
      </div>
    </section>
  `;
}
