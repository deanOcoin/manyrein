// Extra tool servers that speak MCP: a short list of good ones, and your own.
import { attempt, state } from "./store.mjs";
import { lookAtServers } from "./tools.mjs";
import { customTip, html, tip, useEffect, useRef, useState } from "./ui.mjs";

/** Names and addresses were looked up in the public registries on 2026-12-29. */
const KNOWN = [
  [
    "context7",
    "Library documentation",
    "https://mcp.context7.com/mcp",
    "Current documentation of thousands of libraries. No key, nothing to install.",
  ],
  [
    "deepwiki",
    "Ask about GitHub projects",
    "https://mcp.deepwiki.com/mcp",
    "Answers questions about public repositories. No key, nothing to install.",
  ],
  [
    "playwright",
    "Browser tests",
    "npx -y @playwright/mcp@latest",
    "Steers a browser of its own, made by Microsoft for testing. This app's own browser covers most of it.",
  ],
  [
    "devtools",
    "Chrome DevTools",
    "npx -y chrome-devtools-mcp@latest",
    "Performance traces, network and console of a running Chrome.",
  ],
  [
    "database",
    "Databases",
    "npx -y @bytebase/dbhub --dsn sqlite:///path/to/your.db",
    "Reads PostgreSQL, MySQL, SQLite and SQL Server. Put your own address in place of the example.",
  ],
  ["xcode", "Xcode", "npx -y xcodebuildmcp@latest", "Builds, runs and tests iPhone and Mac apps."],
  [
    "phone",
    "Phones",
    "npx -y @mobilenext/mobile-mcp@latest",
    "Uses apps on iPhone and Android simulators and devices.",
  ],
  [
    "semgrep",
    "Semgrep",
    "uvx semgrep-mcp",
    "The full Semgrep as tools. The app's own scanners need no setup.",
  ],
];

export function ExtraTools({ servers }) {
  const [form, setForm] = useState({ name: "", target: "" });
  const name = useRef();
  useEffect(() => void lookAtServers(), [servers]);
  const field = (key) => ({
    value: form[key],
    onInput: (event) => setForm({ ...form, [key]: event.target.value }),
  });
  const add = async (event) => {
    event.preventDefault();
    if (await attempt("saveServer", form)) setForm({ name: "", target: "" });
  };
  const open = KNOWN.filter(
    ([id]) => !servers.some((server) => server.name === id) && !(id === "xcode" && state.windows),
  );
  return html`
    <section class="card" id="extra">
      <h2 ...${tip("servers")}>Extra tools</h2>
      <p class="muted">
        Connect tool servers that speak MCP. New tasks can use them right away. They run outside the sandbox, so they ask before each use.
      </p>
      ${servers.map(({ name: id, target }) => {
        const now = state.servers?.find((entry) => entry.name === id && !entry.unknown);
        return html`
          <div key=${id} class="row">
            <b>${id}</b>
            <code class="clip" style=${{ flex: 1 }}>${target}</code>
            ${now && html`
              <span
                class=${`chip ${now.error ? "bad" : "ok"}`}
                ...${customTip(id, now.error ?? now.tools.join(", "))}
              >
                ${now.error ? "Not working" : `${now.tools.length} ${now.tools.length === 1 ? "tool" : "tools"}`}
              </span>
            `}
            <button
              type="button"
              class="quiet"
              onClick=${() => attempt("removeServer", { name: id })}
              ...${tip("removeServer")}
            >Remove</button>
          </div>
        `;
      })}
      <form class="row wrap" onSubmit=${add}>
        <input
          required
          ref=${name}
          style=${{ width: "130px" }}
          placeholder="Name"
          aria-label="Name"
          ...${field("name")}
          ...${tip("serverName")}
        />
        <input
          required
          class="mono"
          style=${{ flex: "1 1 260px", width: "auto" }}
          placeholder="npx -y @scope/server, or https://…"
          aria-label="Command or address"
          ...${field("target")}
          ...${tip("serverTarget")}
        />
        <button class="button" ...${tip("servers")}>Add</button>
      </form>
      ${open.length > 0 && html`
        <div class="row wrap">
          <span class="muted small">Good ones:</span>
          ${open.map(([id, title, target, text]) => html`
            <button
              type="button"
              key=${id}
              class="chip pick"
              onClick=${() => (setForm({ name: id, target }), name.current.focus())}
              ...${customTip(title, `${text} Fills in the form, so you can read it before you add it.`)}
            >${title}</button>
          `)}
        </div>
      `}
    </section>
  `;
}
