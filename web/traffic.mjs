// What went to the targets of an engagement: every request with its answer, a
// way to change one and send it again, and the map that comes out of it.
import { visible } from "./command.mjs";
import { api, attempt, state, toast } from "./store.mjs";
import { Icon, count, customTip, duration, html, memo, tip, useEffect, useRef, useState } from "./ui.mjs";

const toneOf = (status) =>
  !status ? "" : status >= 500 ? "bad" : status >= 400 ? "warn" : status >= 300 ? "" : "ok";
const placeOf = (address) => {
  const url = URL.parse(address);
  return url ? [url.host, `${url.pathname}${url.search}`] : ["", address];
};

const Row = memo(
  ({ entry, chosen, onPick }) => {
    const [host, path] = placeOf(entry.url);
    return html`
      <tr aria-selected=${chosen} onClick=${() => onPick(entry.n)}>
        <td class="num muted">${entry.n}</td>
        <td><b>${entry.method}</b></td>
        <td class="traffic-place"><span class="muted">${host}</span>${visible(path)}</td>
        <td><span class=${`chip ${toneOf(entry.status)}`}>${entry.status || "none"}</span></td>
        <td class="num">${count(entry.length)}</td>
        <td class="num">${duration(entry.ms ?? 0)}</td>
        <td class="muted small">${entry.session ?? ""}</td>
      </tr>
    `;
  },
  (a, b) => a.entry === b.entry && a.chosen === b.chosen,
);

const headerText = (headers = {}) =>
  Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join("\n");
/** What was changed in the headers, by name. One that was taken out gets an empty value, which removes it. */
function changedHeaders(before, text) {
  const linesOf = (value) => value.split("\n").filter((line) => line.trim());
  const nameOf = (line) => line.slice(0, line.indexOf(":")).trim().toLowerCase();
  const [old, now] = [linesOf(headerText(before)), linesOf(text)];
  const odd = now.find((line) => line.indexOf(":") < 1);
  if (odd) throw new Error(`"${odd.trim().slice(0, 60)}" is not a header. Write it as name: value.`);
  const names = now.map(nameOf);
  const gone = old.map(nameOf).filter((name) => !names.includes(name));
  return Object.fromEntries([
    ...gone.map((name) => [name, ""]),
    ...now
      .filter((line) => !old.includes(line))
      .map((line) => [nameOf(line), line.slice(line.indexOf(":") + 1).trim()]),
  ]);
}
const bodyText = (text) => {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
};

export function Traffic({ engagement }) {
  const [data, setData] = useState();
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState();
  const [entry, setEntry] = useState();
  const load = async () => {
    const answer = await attempt("traffic", { id: engagement.id, query });
    if (answer) setData(answer);
  };
  useEffect(() => {
    const timer = setTimeout(load, query ? 180 : 0);
    return () => clearTimeout(timer);
  }, [query, engagement.id, state.toolStatus]);
  useEffect(() => {
    if (chosen === undefined) return setEntry();
    let current = true;
    api("trafficEntry", { id: engagement.id, n: chosen }).then(
      (found) => current && setEntry(found),
      (error) => toast(error.message, "bad"),
    );
    return () => (current = false);
  }, [chosen]);
  if (!data) return html`<p class="muted">Loading…</p>`;
  if (!data.total)
    return html`
      <div class="empty">
        Nothing was sent yet. As soon as a model or you send a request to a target, it is listed here with its answer.
      </div>
    `;
  return html`
    <div class="row wrap">
      <input
        type="search"
        style=${{ flex: "1 1 220px", width: "auto" }}
        placeholder="Search addresses, methods and status codes"
        aria-label="Search requests"
        value=${query}
        onInput=${(event) => setQuery(event.target.value)}
        ...${tip("trafficSearch")}
      />
      <span class="muted small num">${data.found} of ${data.total}</span>
    </div>
    <div class=${`traffic ${entry ? "with-entry" : ""}`}>
      <div class="table-scroll traffic-list">
        <table class="models">
          <thead>
            <tr>
              <th class="num">#</th>
              <th></th>
              <th>Address</th>
              <th>Status</th>
              <th class="num">Size</th>
              <th class="num">Time</th>
              <th>Account</th>
            </tr>
          </thead>
          <tbody>
            ${data.entries.map((row) => html`
              <${Row}
                key=${row.n}
                entry=${row}
                chosen=${row.n === chosen}
                onPick=${(n) => setChosen(n === chosen ? undefined : n)}
              />
            `)}
          </tbody>
        </table>
      </div>
      ${entry && html`
        <${Exchange}
          key=${entry.n}
          entry=${entry}
          engagement=${engagement}
          sent=${(n) => (load(), n && setChosen(n))}
        />
      `}
    </div>
  `;
}

/** One request with its answer, and the same one to change and send again. */
function Exchange({ entry, engagement, sent }) {
  const [tab, setTab] = useState("answer");
  const [request, setRequest] = useState({
    method: entry.method,
    url: entry.url,
    headers: headerText(entry.request.headers),
    body: entry.request.body ?? "",
  });
  const [answer, setAnswer] = useState();
  const [busy, setBusy] = useState(false);
  const field = (name) => ({
    value: request[name],
    onInput: (event) => setRequest({ ...request, [name]: event.target.value }),
  });
  const send = async (event) => {
    event.preventDefault();
    setBusy(true);
    // Values that are hidden here stay hidden: only what you changed is sent along, the rest comes from the original.
    const before = { method: entry.method, url: entry.url, body: entry.request.body ?? "" };
    const changed = Object.fromEntries(
      Object.entries(before)
        .filter(([name, value]) => request[name] !== value)
        .map(([name]) => [name, request[name]]),
    );
    try {
      const headers = changedHeaders(entry.request.headers, request.headers);
      const result = await api("tryTool", {
        id: "http_request",
        args: { from: entry.n, ...changed, ...(Object.keys(headers).length && { headers }) },
        engagementId: engagement.id,
        cwd: state.suggestedFolder || undefined,
      });
      setAnswer(result.text);
      sent(Number(result.text.match(/^#(\d+)/)?.[1]) || undefined);
    } catch (error) {
      setAnswer(error.message);
    }
    setBusy(false);
  };
  return html`
    <section class="card exchange">
      <div class="tabs" role="tablist">
        ${[
          ["answer", "Answer"],
          ["request", "Request"],
          ["again", "Change and send"],
        ].map(
          ([id, name]) =>
            html`
              <button
                type="button"
                key=${id}
                role="tab"
                aria-selected=${tab === id}
                onClick=${() => setTab(id)}
                ...${id === "again" ? tip("sendAgain") : {}}
              >${name}</button>
            `,
        )}
      </div>
      ${tab === "answer" && html`
        <p class="row">
          <span class=${`chip ${toneOf(entry.status)}`}>${entry.status || "No answer"}</span>
          <span class="muted small">${count(entry.length)} bytes in ${duration(entry.ms ?? 0)}</span>
        </p>
        <pre class="output">
          ${visible(headerText(entry.response.headers))}
          ${"\n\n"}
          ${visible(bodyText(entry.response.body ?? ""))}
        </pre>
      `}
      ${tab === "request" && html`
        <pre class="output">
          ${entry.method} ${visible(entry.url)}
          ${"\n"}
          ${visible(headerText(entry.request.headers))}
          ${"\n\n"}
          ${visible(bodyText(entry.request.body ?? ""))}
        </pre>
      `}
      ${tab === "again" &&
      html`
        <form class="stack" onSubmit=${send}>
          <div class="row">
            <input style=${{ width: "92px" }} aria-label="Method" class="mono" ...${field("method")} />
            <input class="mono" aria-label="Address" ...${field("url")} />
          </div>
          <label class="field">
            <span>Headers</span>
            <textarea rows="5" class="mono" ...${field("headers")}></textarea>
          </label>
          <label class="field">
            <span>Body</span>
            <textarea rows="4" class="mono" ...${field("body")}></textarea>
          </label>
          <div class="row">
            <button class="button primary" disabled=${busy} ...${tip("sendAgain")}>
              <${Icon} name="send" />
              ${busy ? "Sending…" : "Send"}
            </button>
            <span class="muted small">Stays in scope and is logged like everything else.</span>
          </div>
          ${answer && html`<pre class="output">${visible(answer)}</pre>`}
        </form>
      `}
    </section>
  `;
}

export function SiteMap({ engagement }) {
  const [hosts, setHosts] = useState();
  const latest = useRef();
  useEffect(() => {
    const mine = (latest.current = {});
    attempt("surface", { id: engagement.id }).then(
      (answer) => mine === latest.current && answer && setHosts(answer.hosts),
    );
  }, [engagement.id, state.toolStatus]);
  if (!hosts) return html`<p class="muted">Loading…</p>`;
  if (!hosts.length)
    return html`
      <div class="empty">
        The map grows with every request: hosts, what they are made with, their pages and parameters.
      </div>
    `;
  return hosts.map(
    ({ host, tech, paths }) => html`
      <section key=${host} class="card">
        <div class="row wrap">
          <h2>${host}</h2>
          <span class="muted small">${paths.length} ${paths.length === 1 ? "place" : "places"}</span>
          ${tech.map((name) => html`<span key=${name} class="chip">${name}</span>`)}
        </div>
        <ul class="site-map">
          ${paths.map(
            ({
              path,
              methods,
              params,
              statuses,
              count: times,
            }) => html`
              <li
                key=${path}
                style=${{ paddingLeft: `${Math.min(6, path.split("/").filter(Boolean).length) * 14}px` }}
                ...${customTip(path, `${times} ${times === 1 ? "request" : "requests"}. ${params.length ? `Parameters: ${params.join(", ")}` : "No parameters seen."}`)}
              >
                <code>${visible(path)}</code> ${methods.map((method) => html`<span key=${method} class="chip">${method}</span>`)} ${statuses.map((status) => html`<span key=${status} class=${`chip ${toneOf(status)}`}>${status}</span>`)} ${params.length > 0 && html`<span class="muted small clip">${params.join(", ")}</span>`}
              </li>
            `,
          )}
        </ul>
      </section>
    `,
  );
}
