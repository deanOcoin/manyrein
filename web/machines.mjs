// The Linux machines: setting up the engine, preparing a system, and opening a shell in it.
import { attempt, set, state, toast } from "./store.mjs";
import { Icon, IconButton, html, tip, useState } from "./ui.mjs";

const megabytes = (bytes) => `${Math.round(bytes / 1e6)} MB`;

export function LinuxMachines() {
  const { linux } = state;
  const [all, setAll] = useState(false);
  if (!linux)
    return html`<section class="card"><h2>Linux machines</h2><p class="muted">Looking…</p></section>`;
  const { engine, builtIn, docker, machines, work } = linux;
  const shown = all
    ? machines
    : machines.filter(
        (machine) =>
          machine.ready || ["kali", "ubuntu", "alpine"].includes(machine.id) || machine.id === work?.id,
      );
  return html`
    <section class="card" id="linux">
      <div class="row">
        <h2 ...${tip("linux")}>Linux machines</h2>
        ${engine && !engine.problem && html`<span class="chip ok push">${engine.name}</span>`}
      </div>
      <p class="muted">
        Kali and other systems inside this app, for tools that only run on Linux. A task gets its own copy with only the project folder in it. Nothing is installed on your computer, and no other app is needed.
      </p>
      ${linux.isSlow && html`
        <p class="notice needs" ...${tip("linuxSlow")}>
          <${Icon} name="clock" />
          <span>Linux works here, but slowly, because a part of Windows is switched off. Turn on <b>Windows Hypervisor Platform</b> under <b>Turn Windows features on or off</b> and restart.</span>
        </p>
      `}
      ${engine?.problem && html`<p class="problem bad"><${Icon} name="alert" size=${14} /><span>${engine.problem}</span></p>`}
      ${!engine && (builtIn === "available" ? html`
        <div class="row">
          <button
            type="button"
            class="button primary"
            disabled=${Boolean(work)}
            onClick=${() => attempt("installLinux")}
            ...${tip("linuxEngine")}
          >Set up Linux</button>
          <span class="muted small">
            Downloads ${state.windows ? "QEMU and a small Linux system to start it with" : "Apple's open-source engine"} (
            ${megabytes(linux.size)}
            ) into this app's folder.
          </span>
        </div>
      ` : html`
        <p>
          This computer cannot run the built-in engine: it needs ${state.windows ? "Windows on a 64-bit Intel or AMD processor" : "a Mac with an Apple chip and macOS 26"}. Install Docker or Podman, and the machines appear here.
        </p>
      `)}
      ${work && html`
        <div class="stack" style=${{ gap: "6px" }} role="status">
          <p class="row"><span class="dot running"></span><span class="shine">${work.text}</span></p>
          ${work.share !== undefined && html`
            <div class="meter">
              <i style=${{ width: `${work.share * 100}%`, transition: "width .3s" }}></i>
            </div>
          `}
        </div>
      `}
      ${(engine || builtIn === "available") && html`
        <div class="grid-2">
          ${shown.map((machine) => html`<${Machine} key=${machine.id} machine=${machine} busy=${Boolean(work)} />`)}
        </div>
      `}
      ${!all && machines.length > shown.length && html`
        <button type="button" class="quiet" style=${{ justifySelf: "start" }} onClick=${() => setAll(true)}>
          Show ${machines.length - shown.length} more systems
        </button>
      `}
      ${docker && builtIn !== "unavailable" && html`
        <label class="row" ...${tip("linuxChoice")}>
          <span class="muted small">Engine</span>
          <select
            style=${{ width: "auto" }}
            value=${state.settings.linuxEngine ?? "auto"}
            onChange=${(event) => attempt("saveSettings", { linuxEngine: event.target.value })}
          ><option value="auto">Built in</option><option value="docker">${docker}</option></select>
        </label>
      `}
    </section>
  `;
}

function Machine({ machine, busy }) {
  const [sets, setSets] = useState(
    () => new Set(machine.sets.filter((entry) => entry.start).map((entry) => entry.id)),
  );
  const [open, setOpen] = useState(false);
  const flip = (id) =>
    setSets((before) => {
      const next = new Set(before);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const prepare = async () => {
    const result = await attempt("prepareLinux", { id: machine.id, sets: [...sets] });
    if (result) toast(`${machine.name} is ready.`);
  };
  const shell = async () => {
    const result = await attempt("linuxShell", { id: machine.id, cwd: state.suggestedFolder });
    if (!result) return;
    await navigator.clipboard.writeText(result.command);
    toast(`The command is on your clipboard. Paste it into ${state.windows ? "PowerShell" : "a terminal"} to look around in the machine.`);
  };
  const remove = () =>
    confirm(
      `Remove ${machine.name}? Its programs are deleted, and you can set it up again at any time. Your project files are not touched.`,
    ) &&
    attempt("removeLinux", { id: machine.id })
      .then(() => attempt("linux"))
      .then((linux) => linux && set({ linux }));
  return html`
    <article class="machine">
      <div class="row">
        <span class="ficon"><${Icon} name="linux" /></span>
        <div style=${{ flex: 1, minWidth: 0 }}>
          <b>${machine.name}</b>
          <p class="muted small">${machine.about}</p>
        </div>
        ${machine.ready && html`<span class="chip ok">Ready</span>`}
      </div>
      ${open && machine.sets.length > 0 && html`
        <div class="stack" style=${{ gap: "4px" }}>
          ${machine.sets.map((entry) => html`
            <label key=${entry.id} class="check">
              <input type="checkbox" checked=${sets.has(entry.id)} onChange=${() => flip(entry.id)} />
              <span>${entry.name}<br /><span class="muted small">${entry.packages}</span></span>
            </label>
          `)}
        </div>
      `}
      <div class="row wrap">
        ${!machine.ready || open ? html`
          <button
            type="button"
            class=${`button ${machine.ready ? "" : "primary"}`}
            disabled=${busy}
            onClick=${prepare}
            ...${tip("linuxPrepare")}
          >${machine.ready ? "Add these" : "Set up"}</button>
        ` : ""}
        ${machine.sets.length > 0 && html`
          <button type="button" class="quiet" onClick=${() => setOpen(!open)} ...${tip("linuxSets")}>
            ${open ? "Less" : "Choose programs"}
          </button>
        `}
        ${machine.ready && html`
          <button type="button" class="quiet" onClick=${shell} ...${tip("linuxShell")}>
            Copy shell command
          </button>
          <${IconButton} icon="trash" tipKey="linuxRemove" class="push" onClick=${remove} />
        `}
        ${!machine.ready && html`<span class="muted small push">${machine.size}</span>`}
      </div>
    </article>
  `;
}
