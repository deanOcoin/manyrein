// Checklists that the user and the models share, and a readable view of the guides for
// models.
import { Prose } from "./markdown.mjs";
import { api, attempt, state } from "./store.mjs";
import { ago, customTip, html, tip, useEffect, useState } from "./ui.mjs";

const RESULTS = {
  open: ["Open", ""],
  clean: ["Clean", "ok"],
  found: ["Found", "bad"],
  "not applicable": ["Does not apply", ""],
};

export function Checklist({ engagement }) {
  const [data, setData] = useState();
  const [area, setArea] = useState("web");
  const load = async () => {
    const answer = await attempt("checklists", { id: engagement.id });
    if (answer) setData(answer);
  };
  useEffect(() => void load(), [engagement.id, state.toolStatus]);
  if (!data) return html`<p class="muted">Loading…</p>`;
  const { groups } = data.lists[area];
  const marks = data.marks[area] ?? {};
  const progress = (id) => {
    const items = data.lists[id].groups.flatMap(([, list]) => list);
    return [
      items.filter(([item]) => (data.marks[id]?.[item]?.result ?? "open") !== "open").length,
      items.length,
    ];
  };
  const mark = async (item, result) => {
    await attempt("tryTool", {
      id: "set_checklist",
      args: { area, item, result, ...(marks[item]?.note && { note: marks[item].note }) },
      engagementId: engagement.id,
    });
    load();
  };
  const [done, all] = progress(area);
  return html`
    <div class="row wrap"><select style=${{ width: "auto" }} aria-label="Checklist" value=${area} onChange=${(event) => setArea(event.target.value)} ...${tip("checklistArea")}>${Object.entries(data.lists).map(([id, { name }]) => html`<option key=${id} value=${id}>${name} (${progress(id).join(" of ")})</option>`)}</select>
      <div class="meter" style=${{ flex: "1 1 160px" }}><i style=${{ width: `${(done / all) * 100}%`, transition: "width .3s" }}></i></div><span class="muted small num">${done} of ${all} looked at</span></div>
    ${groups.map(
      ([title, items]) => html`
      <section key=${title} class="card"><h2>${title}</h2>
        <ul class="checks">${items.map(([id, what, how]) => {
          const { result = "open", note, by, at } = marks[id] ?? {};
          return html`<li key=${id}><div><b>${what}</b><p class="muted small">${how}</p>${note && html`<p class="small">${note}${by && html` <span class="muted">${by === "you" ? "You" : by.split("/").at(-1)}, ${ago(at)}</span>`}</p>`}</div>
            <select class=${`chip ${RESULTS[result][1]}`} aria-label=${what} value=${result} onChange=${(event) => mark(id, event.target.value)} ...${tip("checklistMark")}>${Object.entries(RESULTS).map(([value, [name]]) => html`<option key=${value} value=${value}>${name}</option>`)}</select></li>`;
        })}</ul>
      </section>`,
    )}
  `;
}

/**
 * Models get a guide as plain text. For display, this adds a heading, bold labels and code
 * blocks for the examples.
 */
const forPeople = (text) =>
  text
    .replace(/^.+/, "## $&")
    .replace(/^([A-Z][^:\n.]{2,40}):$/gm, "**$1**")
    .replace(/^([A-Z][^:\n.]{2,40}):(?= )/gm, "**$1.**")
    .replace(
      /(?:^ {3}\S.*(?:\n|$))+/gm,
      (lines) => `\n\`\`\`\n${lines.replace(/^ {3}/gm, "").trimEnd()}\n\`\`\`\n`,
    );

export function KnowHow({ engagement }) {
  const [list, setList] = useState([]);
  const [topic, setTopic] = useState();
  const [text, setText] = useState();
  const [query, setQuery] = useState("");
  useEffect(
    () =>
      void api("guides").then(
        ({ guides }) => (setList(guides), setTopic(guides[0]?.guides[0]?.id)),
        () => {},
      ),
    [],
  );
  useEffect(() => {
    if (!topic) return;
    let current = true;
    api("tryTool", { id: "read_guide", args: { topic }, engagementId: engagement.id }).then(
      (answer) => current && setText(answer.text),
      () => {},
    );
    return () => (current = false);
  }, [topic]);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (guide) =>
    words.every((word) =>
      `${guide.id} ${guide.name} ${guide.about} ${guide.also}`.toLowerCase().includes(word),
    );
  return html`
    <div class="knowhow">
      <div class="stack" style=${{ alignContent: "start" }}>
        <input
          type="search"
          placeholder="Search the guides"
          aria-label="Search the guides"
          value=${query}
          onInput=${(event) => setQuery(event.target.value)}
          ...${tip("guideSearch")}
        />
        <div class="guide-list">
          ${list.map(({ title, guides }) => {
            const shown = guides.filter(fits);
            return (
              shown.length > 0 &&
              html`
                <div key=${title}>
                  <div class="nav-heading">${title}</div>
                  ${shown.map((guide) => html`
                    <button
                      type="button"
                      key=${guide.id}
                      class="nav-item"
                      aria-current=${guide.id === topic}
                      onClick=${() => setTopic(guide.id)}
                      ...${customTip(guide.name, guide.about)}
                    ><span class="clip">${guide.name}</span></button>
                  `)}
                </div>
              `
            );
          })}
        </div>
      </div>
      <article class="card">
        ${text ? html`<${Prose} text=${forPeople(text)} />` : html`<p class="muted">Loading…</p>`}
      </article>
    </div>
  `;
}
