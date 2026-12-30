// The Tools page: what models can use here, whether it really works, and a form to try each
// tool yourself. Also the Linux machines and extra tool servers.
import { ExtraTools } from "./extra.mjs";
import { Arguments } from "./forms.mjs";
import { LinuxMachines } from "./machines.mjs";
import { visible } from "./command.mjs";
import { desktop, isMac } from "./native.mjs";
import { Segments, without } from "./segments.mjs";
import { api, attempt, set, state, toast } from "./store.mjs";
import {
  Dialog,
  Icon,
  ago,
  customTip,
  duration,
  html,
  memo,
  tip,
  useEffect,
  useRef,
  useState,
} from "./ui.mjs";

const REACH = {
  folder: ["Your folder", "Reads the project folder, and nothing else on this computer."],
  lookup: ["Public services", "Asks the named public services, and nobody else."],
  web: ["Internet", "Goes to public websites. Never to this computer or your network."],
  target: ["Targets in scope", "Works only in a security engagement, and only on what its scope lists."],
  browser: ["App's browser", "Uses the browser of this app, apart from your own."],
  computer: ["Your computer", "Uses your screen, mouse, keyboard or programs. You are asked first."],
  linux: ["Linux machine", "Runs in a machine of its own that sees only the project folder."],
};

const canCheck = (tool) =>
  tool.checks &&
  !tool.costs &&
  tool.reach !== "computer" &&
  (!tool.needs || state.hosts.find((host) => host.id === tool.needs)?.usable) &&
  (tool.reach !== "linux" || state.linux?.machines?.some((machine) => machine.ready));

export function ToolsPage() {
  const [query, setQuery] = useState(state.toolQuery ?? "");
  const [open, setOpen] = useState(() => new Set());
  const [trying, setTrying] = useState();
  const [progress, setProgress] = useState();
  useEffect(() => {
    api("linux")
      .then((linux) => set({ linux }))
      .catch((error) => set({ linux: { engine: { problem: error.message }, machines: [] } }));
    set({ toolQuery: undefined }); // the search from the palette is in the field now
  }, []);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (pack, tool) =>
    words.every((word) => `${tool.name} ${tool.id} ${tool.about} ${pack.name}`.toLowerCase().includes(word));
  const packs = state.packs
    .map((pack) => ({
      ...pack,
      shown: words.length ? pack.tools.filter((tool) => fits(pack, tool)) : pack.tools,
    }))
    .filter((pack) => pack.shown.length);
  const showLinux = words.every((word) =>
    ["linux", "machines", "alpine", "qemu", "ubuntu", "debian", "fedora", "docker", "podman"].some((name) => name.includes(word)),
  );
  const all = state.packs.flatMap((pack) => pack.tools);
  const [good, bad] = [true, false].map(
    (ok) => all.filter((tool) => state.toolStatus[tool.id]?.ok === ok).length,
  );
  const checkAll = async () => {
    const list = all.filter(canCheck);
    let next = 0;
    let failed = 0;
    setProgress({ done: 0, total: list.length });
    // Four at a time. The browser and the machines only take one at a time anyway.
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (next < list.length) {
          const { id } = list[next++];
          const result = await api("checkTool", { id }).catch((error) => ({ ok: false, why: error.message }));
          if (!result.ok) failed++;
          setProgress((now) => now && { ...now, done: now.done + 1 });
        }
      }),
    );
    setProgress();
    toast(
      failed
        ? `${failed} of ${list.length} tools did not pass. Each says why.`
        : `All ${list.length} tools passed their check.`,
      failed ? "warn" : "ok",
    );
  };
  return html`
    <div class="page">
      <div class="page-body">
        <header>
          <h1>Tools</h1>
          <p>
            What models can do here besides running commands. Each tool is one small step with a short, exact answer, which saves money and helps smaller models. You can use every one of them yourself, too.
          </p>
        </header>
        <div class="row wrap">
          <input
            type="search"
            style=${{ flex: "1 1 240px", width: "auto" }}
            placeholder=${`Search ${all.length} tools`}
            aria-label="Search tools"
            value=${query}
            onInput=${(event) => setQuery(event.target.value)}
            ...${tip("searchTools")}
          />
          ${good > 0 && html`
            <span class="chip ok" ...${tip("toolsWork")}>
              <${Icon} name="check" size=${12} />
              ${good} shown to work
            </span>
          `}
          ${bad > 0 && html`<span class="chip bad" ...${tip("toolsFail")}>${bad} did not</span>`}
          <button
            type="button"
            class="button"
            disabled=${Boolean(progress)}
            onClick=${checkAll}
            ...${tip("checkAll")}
          >
            <${Icon} name="refresh" />
            ${progress ? `Checking ${progress.done} of ${progress.total}` : "Check all"}
          </button>
        </div>
        ${progress && html`
          <div
            class="meter"
            role="progressbar"
            aria-valuenow=${progress.done}
            aria-valuemax=${progress.total}
          >
            <i style=${{ width: `${(progress.done / progress.total) * 100}%`, transition: "width .3s" }}></i>
          </div>
        `}
        <div class="stack" style=${{ gap: "8px" }}>
          ${packs.map((pack) => {
            const isOpen = words.length > 0 || open.has(pack.id);
            const flip = () =>
              setOpen((before) => {
                const next = new Set(before);
                next.has(pack.id) ? next.delete(pack.id) : next.add(pack.id);
                return next;
              });
            return html`
              <section key=${pack.id} class="card pack">
                <div class="row wrap">
                  <button
                    type="button"
                    class="pack-head"
                    aria-expanded=${isOpen}
                    onClick=${flip}
                    ...${customTip(pack.name, pack.about)}
                  >
                    <span class="ficon"><${Icon} name=${pack.icon} /></span>
                    <span>
                      <b>${pack.name}</b> <span class="muted small">
                        ${pack.tools.length} ${pack.tools.length === 1 ? "tool" : "tools"}
                        ${!state.windows && pack.usual.engagement === "always" && pack.usual.edit !== "always" ? ", always there in security engagements" : ""}
                      </span>
                      <br />
                      <span class="muted small">${pack.about}</span>
                    </span>
                  </button>
                  <${Segments}
                    label=${`When models get ${pack.name}`}
                    value=${state.settings.packs?.[pack.id]}
                    usual=${pack.usual.edit}
                    onPick=${(value) => attempt("saveSettings", { packs: without(state.settings.packs, pack.id, value) })}
                  />
                </div>
                ${isOpen && pack.id === "computer" && html`<${MacPermissions} />`}
                ${isOpen && html`
                  <ul class="tool-list">
                    ${pack.shown.map((tool) => html`
                      <${ToolRow}
                        key=${tool.id}
                        tool=${tool}
                        status=${state.toolStatus[tool.id]}
                        own=${state.settings.tools?.[tool.id]}
                        onTry=${() => setTrying({ ...tool, pack })}
                      />
                    `)}
                  </ul>
                `}
              </section>
            `;
          })}
          ${!packs.length && !showLinux && html`<div class="empty">No tool fits these words.</div>`}
        </div>
        ${showLinux && html`<${LinuxMachines} />`}
        ${!words.length && html`<${ExtraTools} servers=${state.settings.servers} />`}
      </div>
    </div>
    ${trying && html`<${TryTool} tool=${trying} close=${() => setTrying()} />`}
  `;
}

/** The macOS permissions of this app. Only the user can change them, in System Settings. */
function MacPermissions() {
  const [now, setNow] = useState();
  useEffect(() => {
    if (!desktop || !isMac) return;
    const look = () => desktop.permissions().then(setNow);
    look();
    const timer = setInterval(look, 2500); // they change in another window
    return () => clearInterval(timer);
  }, []);
  if (state.windows)
    return html`
      <p class="muted small" style=${{ marginTop: "10px" }}>
        ${desktop
          ? "To stop a model using the computer, click Stop on the floating panel or press Ctrl+Shift+F12."
          : "Use the desktop app for the floating Stop button and the Ctrl+Shift+F12 shortcut."}
      </p>
    `;
  if (!isMac)
    return html`
      <p class="muted small" style=${{ marginTop: "10px" }}>Using your computer needs Windows or macOS.</p>
    `;
  if (!desktop)
    return html`
      <p class="muted small" style=${{ marginTop: "10px" }}>
        In a browser window, macOS asks for permission for the terminal that this app was started from. The Mac app has its own permission.
      </p>
    `;
  if (!now) return null;
  const line = (id, name, text) =>
    html`
      <li class="row">
        <span class=${`chip ${now[id] ? "ok" : "warn"}`}>${now[id] ? "Allowed" : "Not yet"}</span>
        <span style=${{ flex: 1 }}><b>${name}</b> <span class="muted small">${text}</span></span>
        ${!now[id] && html`
          <button
            type="button"
            class="button"
            onClick=${() => desktop.permissions(id)}
            ...${tip("macPermission")}
          >Allow in macOS</button>
        `}
      </li>
    `;
  return html`
    <ul class="plain-list" style=${{ margin: "10px 0 2px 42px" }}>
      ${line("control", "Use other programs", "Reading windows, clicking and typing. macOS calls it Accessibility.")}
      ${line("screen", "See the screen", "Only for pictures of windows. macOS calls it Screen Recording, and wants the app restarted afterwards.")}
    </ul>
  `;
}

const ToolRow = memo(
  ({ tool, status, own, onTry }) => {
    const [busy, setBusy] = useState(false);
    const check = async () => {
      setBusy(true);
      const result = await attempt("checkTool", { id: tool.id });
      setBusy(false);
      if (result)
        toast(result.ok ? `${tool.name} works.` : `${tool.name}: ${result.why}`, result.ok ? "ok" : "warn");
    };
    const [reach, text] = REACH[tool.reach] ?? [];
    return html`
      <li class=${own === "off" ? "off" : ""}>
        <span
          class=${`dot ${status ? (status.ok ? "good" : "bad") : ""}`}
          ...${status ? customTip(status.ok ? "Works" : "Did not work", `${status.ok ? `Last used ${ago(status.at)}${status.by === "check" ? ", in a check" : status.by === "you" ? ", by you" : ", by a model"}. It took ${duration(status.ms)}.` : `${status.why} (${ago(status.at)})`}`) : customTip("Not used yet", "Nobody has used it so far, so nothing is known about it here.")}
        ></span>
        <div>
          <b>${tool.name}</b>
          ${tool.rare && html` <span class="muted small" ...${tip("rareTool")}>looked up when needed</span>`}
          <p class="muted small">${tool.about}</p>
          <div class="row wrap" style=${{ gap: "4px" }}>
            ${reach && html`
              <span
                class="chip"
                ...${customTip(reach, `${text}${tool.asks ? ` It asks ${tool.asks.join(", ")}.` : ""}${tool.sends ? ` It sends: ${tool.sends}` : ""}`)}
              >${reach}</span>
            `}
            ${tool.writes && html`<span class="chip" ...${tip("writesFiles")}>Changes files</span>`}
            ${tool.costs && html`<span class="chip" ...${tip("toolCosts")}>${tool.costs}</span>`}
            ${status && !status.ok && html`<span class="chip bad clip" style=${{ maxWidth: "100%" }}>${status.why}</span>`}
          </div>
        </div>
        <span class="row">
          ${canCheck(tool) && html`
            <button type="button" class="quiet" disabled=${busy} onClick=${check} ...${tip("checkTool")}>
              ${busy ? "Checking…" : "Check"}
            </button>
          `}
          ${!tool.talk && html`
            <button type="button" class="button" onClick=${onTry} ...${tip("tryTool")}>Try it</button>
          `}
          <label class="switch" ...${tip("toolSwitch")}>
            <input
              type="checkbox"
              role="switch"
              aria-label=${`Models may use ${tool.name}`}
              checked=${own !== "off"}
              onChange=${(event) => attempt("saveSettings", { tools: without(state.settings.tools, tool.id, event.target.checked ? undefined : "off") })}
            />
            <i></i>
          </label>
        </span>
      </li>
    `;
  },
  (a, b) => a.tool === b.tool && a.status === b.status && a.own === b.own,
);

/** Lets the user run a tool, with the same limits as a model. */
export function TryTool({ tool, close }) {
  const [args, setArgs] = useState(
    tool.sample && !JSON.stringify(tool.sample).includes("PRACTICE") ? tool.sample : {},
  );
  const [folder, setFolder] = useState(state.suggestedFolder);
  const [engagementId, setEngagement] = useState(state.engagements[0]?.id);
  const [result, setResult] = useState();
  const [busy, setBusy] = useState(false);
  const started = useRef(0);
  const needsTarget = tool.engagement;
  const needsFolder = tool.reach === "folder" || (tool.reach === "linux" && tool.id !== "linux_machines") || tool.writes;
  const run = async (event) => {
    event?.preventDefault();
    setBusy(true);
    started.current = performance.now();
    try {
      const answer = await api("tryTool", {
        id: tool.id,
        args,
        cwd: folder || undefined,
        engagementId: needsTarget ? engagementId : undefined,
      });
      setResult({ ...answer, ms: performance.now() - started.current });
    } catch (error) {
      setResult({ error: error.message, ms: performance.now() - started.current });
    }
    setBusy(false);
  };
  const practice = async () => {
    const started = await attempt("practice", {});
    if (!started) return;
    setEngagement(started.engagementId);
    if (tool.sample) setArgs(JSON.parse(JSON.stringify(tool.sample).replaceAll("PRACTICE", started.url)));
  };
  return html`
    <${Dialog} title=${tool.name} wide keeps onClose=${close}>
      <p class="muted">${tool.about}</p>
      <form class="try" onSubmit=${run}>
        <div class="stack">
          ${needsTarget &&
          html`
            <label class="field" ...${tip("engagementPick")}>
              <span>Engagement</span>
              <select value=${engagementId ?? ""} onChange=${(event) => setEngagement(event.target.value)}>
                ${!state.engagements.length && html`<option value="">None yet</option>`}
                ${state.engagements.map((entry) => html`<option key=${entry.id} value=${entry.id}>${entry.name}</option>`)}
              </select>
            </label>
            <button
              type="button"
              class="button"
              style=${{ justifySelf: "start" }}
              onClick=${practice}
              ...${tip("practice")}
            ><${Icon} name="target" />Use the practice target</button>
          `}
          ${needsFolder && html`
            <label class="field" ...${tip("folder")}>
              <span>Folder</span>
              <input class="mono" value=${folder} onInput=${(event) => setFolder(event.target.value)} />
            </label>
          `}
          <${Arguments}
            key=${JSON.stringify(needsTarget && engagementId)}
            tool=${tool}
            args=${args}
            onChange=${setArgs}
          />
          <div class="row">
            <button
              class="button primary"
              disabled=${busy || (needsTarget && !engagementId)}
              ...${tip("tryTool")}
            >${busy ? "Working…" : "Run"}</button>
            ${busy && tool.reach === "linux" && state.linux?.work && html`<span class="shine small" role="status">${state.linux.work.text}</span>`}
            ${tool.costs && html`<span class="muted small">Costs ${tool.costs}.</span>`}
            ${tool.sends && html`<span class="muted small">Sends: ${tool.sends}</span>`}
          </div>
        </div>
        <div class="stack">
          ${result
            ? html`
              <p class="row">
                <span class=${`chip ${result.error ? "warn" : "ok"}`}>
                  ${result.error ? "Did not work" : "Done"}
                </span>
                <span class="muted small">${duration(result.ms)}, exactly what a model gets</span>
              </p>
              ${result.images?.map((url) => html`<img class="result-picture" src=${url} alt="Result" />`)}
              <pre class="output" style=${{ maxHeight: "52vh" }}>${visible(result.error ?? result.text)}</pre>
            `
            : html`<div class="empty">The result appears here, exactly as a model would get it.</div>`}
        </div>
      </form>
    </ />
  `;
}
