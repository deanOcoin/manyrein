// The command palette. Finds tasks, pages, modes, tools, models and commands.
import { profile, workflowTerms } from "./workflow-library.mjs";
import { suggestions } from "./choices.mjs";
import { folderName, keys } from "./native.mjs";
import { attempt, openTask, set, state, taskNow } from "./store.mjs";
import { Icon, html, isMoved, useEffect, useMemo, useRef, useState } from "./ui.mjs";
import { showView } from "./work.mjs";

/**
 * Scores how well words match a text. Matches at the start of the text or of a word count
 * more. 0 if a word is missing.
 */
export function fit(text, words) {
  const low = text.toLowerCase();
  let sum = 0;
  for (const word of words) {
    const at = low.indexOf(word);
    if (at < 0) return 0;
    sum += at === 0 ? 6 : /[\s/.:_-]/.test(low[at - 1]) ? 4 : 1;
  }
  return sum + 2 / (1 + low.length / 40);
}

function entries(run) {
  const task = taskNow(state.taskId);
  const go = (page, more) => () => set({ page, taskId: null, ...more });
  const start = (draft) => () => set({ page: "task", taskId: null, draft });
  const command = (name, icon, title, shortcut, words = "") => ({
    kind: "Do",
    icon,
    title,
    words,
    shortcut,
    act: () => run(name),
  });
  return [
    command("new-task", "plus", "New task", keys("Mod+N"), "start"),
    ...(task?.status !== "idle" && task ? [command("stop", "stop", "Stop this task", keys("Mod+."))] : []),
    command("save-setup", "export", "Save setup…", keys("Mod+S"), "export"),
    command("import-setup", "import", "Import setup…", keys("Mod+Shift+O"), "open file"),
    command("explain", "help", "Explain what I click", keys("Mod+Shift+H"), "help"),
    ...(!state.windows ? [{
      kind: "Do",
      icon: "target",
      title: "Start the practice target",
      words: "security test vulnerable",
      act: async () => (await attempt("practice", {})) && set({ page: "security", taskId: null }),
    }] : []),
    {
      kind: "Do",
      icon: "graph",
      title: "Draw a graph of your own",
      words: "flow editor orchestration nodes",
      act: () => (showView("graph"), start({ mode: "solo" })()),
    },
    command(
      "graph",
      "graph",
      task ? "Switch between chat and graph" : "Switch between simple and graph",
      keys("Mod+G"),
      "flow view nodes orchestration",
    ),
    ...[
      ["tools", "wrench", "Tools", state.windows ? "linux alpine qemu mcp" : "linux kali mcp scanners"],
      ["activity", "clock", "Activity", "log audit history"],
      ["models", "layers", "Models and keys", "api key host nanogpt"],
      ["security", "shield", "Security work", state.windows ? "findings report markdown sarif cwe cvss" : "engagement findings report"],
      ["insights", "chart", "Spending", "cost money"],
      ["settings", "gear", "Settings", "theme notifications"],
    ].map(([page, icon, title, words]) => ({ kind: "Go to", icon, title, words, act: go(page) })),
    ...state.tasks.map((entry) => ({
      kind: "Tasks",
      icon: "file",
      title: entry.title,
      words: entry.cwd,
      note: folderName(entry.cwd),
      act: () => openTask(entry.id),
    })),
    ...state.modes
      .filter((mode) => !mode.hidden && mode.id !== "verify")
      .map((mode) => ({
        kind: "Work like this",
        icon: mode.flow ? "graph" : "steps",
        title: mode.name,
        workflowIndex: `${profile(mode).index} flow graph`,
        note: mode.tagline || mode.group,
        act: start({ mode: mode.id }),
      })),
    ...suggestions().map(({ name, about, model }) => ({
      kind: "Models",
      icon: "layers",
      title: `${name}: ${model.name}`,
      words: about,
      act: start({ models: { main: model.slug } }),
    })),
    ...state.engagements.map((entry) => ({
      kind: "Engagements",
      icon: "target",
      title: entry.name,
      words: entry.scope.join(" "),
      act: go("security", { engagementId: entry.id }),
    })),
    ...state.packs.flatMap((pack) =>
      pack.tools.map((tool) => ({
        kind: "Tools",
        icon: pack.icon,
        title: tool.name,
        words: `${tool.id} ${tool.about} ${pack.name}`,
        note: pack.name,
        act: go("tools", { toolQuery: tool.name }),
      })),
    ),
  ];
}

const FIRST = ["Do", "Go to", "Tasks"];

export function Palette({ run }) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const dialog = useRef();
  const list = useRef();
  const all = useMemo(() => entries(run), []);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = useMemo(() => {
    if (!words.length) return all.filter((entry) => FIRST.includes(entry.kind)).slice(0, 24);
    const terms = workflowTerms(query);
    return all
      .map((entry) => [
        Math.max(
          fit(entry.title, words) * 2,
          entry.workflowIndex && terms.length
            ? fit(entry.workflowIndex, terms)
            : fit(`${entry.title} ${entry.words ?? ""}`, words),
        ),
        entry,
      ])
      .filter(([points]) => points > 0)
      .sort((a, b) => b[0] - a[0])
      .slice(0, 40)
      .map(([, entry]) => entry);
  }, [query]);
  useEffect(() => dialog.current.showModal(), []);
  useEffect(
    () => list.current.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" }),
    [at, query],
  );
  const act = (entry) => {
    dialog.current.close();
    entry?.act();
  };
  const onKeyDown = (event) => {
    if (event.isComposing) return;
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (move && found.length) setAt((at + move + found.length) % found.length);
    else if (event.key === "Enter" && found[at]) act(found[at]);
    else return;
    event.preventDefault();
  };
  return html`
    <dialog
      ref=${dialog}
      class="palette"
      closedby="any"
      aria-label="Find anything"
      onClose=${() => set({ palette: false })}
      onKeyDown=${onKeyDown}
    >
      <div class="row palette-field">
        <${Icon} name="search" />
        <input
          autofocus
          placeholder="Find a task, a tool, a page, a model…"
          aria-label="Find anything"
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant=${found[at] ? `found-${at}` : undefined}
          value=${query}
          onInput=${(event) => (setQuery(event.target.value), setAt(0))}
        />
        <kbd>esc</kbd>
      </div>
      <div class="palette-list" id="palette-list" role="listbox" ref=${list}>
        ${found.map((entry, n) => html`
          <button
            type="button"
            key=${entry.kind + entry.title + n}
            id=${`found-${n}`}
            role="option"
            aria-selected=${n === at}
            onPointerMove=${(event) => isMoved(event) && setAt(n)}
            onClick=${() => act(entry)}
          >
            <${Icon} name=${entry.icon} />
            <span class="clip">${entry.title}</span>
            <span class="muted small clip">${entry.note ?? ""}</span>
            <span class="muted small">
              ${entry.shortcut ? html`<kbd>${entry.shortcut}</kbd>` : entry.kind}
            </span>
          </button>
        `)}
        ${!found.length && html`<p class="muted" style=${{ padding: "16px" }}>Nothing is called like that.</p>`}
      </div>
    </dialog>
  `;
}
