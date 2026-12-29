// The Flows page: the user's own flows and the built-in ones.
import { FlowEditor, openFlow } from "./flow-editor.mjs";
import { Miniature } from "./flow-view.mjs";
import { importSetup, saveSetup } from "./setups.mjs";
import { attempt, set, state, toast } from "./store.mjs";
import { Icon, IconButton, html, tip } from "./ui.mjs";

const steps = (flow) => flow.nodes.filter((node) => !["start", "note"].includes(node.kind)).length;

export function FlowsPage() {
  if (state.flowId)
    return html`
      <${FlowEditor}
        key=${state.flowKey ?? state.flowId}
        saved=${state.flows.find((flow) => flow.id === state.flowId)}
      />
    `;
  const groups = [...Map.groupBy(state.flows, (flow) => flow.group)];
  const use = (flow) => {
    // The basic flows also exist as modes, which do a little more than their graph can show.
    // Prefer the mode.
    const mode = state.modes.some((entry) => entry.id === flow.id) ? flow.id : `flow:${flow.id}`;
    set({ page: "task", taskId: null, draft: { mode } });
    if (state.modes.find((entry) => entry.id === mode)?.security && !state.engagements.length)
      toast("This flow needs a security engagement. Create one under Security work.", "warn");
  };
  const remove = (flow) =>
    confirm(`Delete the flow "${flow.name}"? Tasks that used it keep their results.`) &&
    attempt("removeFlow", { id: flow.id });
  return html`
    <div class="page">
      <div class="page-body">
        <header>
          <h1>Flows</h1>
          <p>
            A flow says who does what, in which order, and what happens when something fails. Start with one that is there, change it, or draw your own. While it runs, you see every step light up.
          </p>
        </header>
        <div class="row wrap">
          <button type="button" class="button primary" onClick=${() => openFlow()} ...${tip("newFlow")}>
            <${Icon} name="plus" />
            New flow
          </button>
          <button type="button" class="button" onClick=${() => importSetup()} ...${tip("importSetup")}>
            <${Icon} name="import" size=${15} />
            Import
          </button>
        </div>
        ${groups.map(
          ([group, flows]) => html`
            <section key=${group} class="stack">
              <h2>${group}</h2>
              <div class="flow-cards">
                ${flows.map(
                  (flow) => html`
                    <article key=${flow.id} class="card flow-card">
                      <button
                        type="button"
                        class="flow-open"
                        onClick=${() => openFlow(flow.id)}
                        ...${tip("openFlow")}
                      >
                        <${Miniature} flow=${flow} />
                        <b>${flow.name}</b>
                        <span class="muted small">${flow.about || "Your own flow."}</span>
                      </button>
                      <div class="row">
                        <span class="muted small">
                          ${steps(flow)} ${steps(flow) === 1 ? "step" : "steps"}
                        </span>
                        <span class="push row">
                          ${flow.own && html`
                            <${IconButton} icon="trash" tipKey="removeFlow" onClick=${() => remove(flow)} />
                          `}
                          <${IconButton}
                            icon="export"
                            tipKey="saveSetup"
                            onClick=${() => saveSetup({ mode: `flow:${flow.id}` }, flow)}
                          />
                          <button
                            type="button"
                            class="button"
                            onClick=${() => use(flow)}
                            ...${tip("useFlow")}
                          >Use it</button>
                        </span>
                      </div>
                    </article>
                  `,
                )}
              </div>
            </section>
          `,
        )}
      </div>
    </div>
  `;
}
