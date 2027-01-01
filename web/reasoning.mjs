import { EFFORTS, pickEffort } from "./levels.mjs";
import { skyFor } from "./sky.mjs";
import { state } from "./store.mjs";
import { Icon, Menu, html, memo, tip, useLayoutEffect, useState } from "./ui.mjs";

// Small markers are pure CSS. Even a long list of models needs no network or canvas work.
export const Planet = memo(({slug, size = 22, effort = "high"}) => {
  const {family, tint, tilt, level} = skyFor(slug, effort);
  return html`<span aria-hidden="true" class="planet" data-level=${level} style=${{
    "--size": size + "px", "--planet-hue": ([236,172,24][family] + tint) + "deg",
    "--tilt": (tilt + (family === 2 ? 19 : -21)) + "deg"
  }}></span>`;
}, (a,b) => a.slug === b.slug && a.size === b.size && a.effort === b.effort);

function Sky({slug, effort}) {
  const {src, tint} = skyFor(slug, effort);
  return html`<img class="sky" src=${src} alt="" draggable="false" style=${{filter: "hue-rotate("+tint+"deg)"}} />`;
}

// Preview only the artwork. Hovering must never mutate an unsent draft or a saved workflow.
const preview = (effort, slug) => document.dispatchEvent(new CustomEvent("sky-preview", {detail: {effort, slug}}));
export function Horizon({slug, effort}) {
  const [peek, show] = useState();
  useLayoutEffect(() => {
    const listen = event => show(event.detail);
    document.addEventListener("sky-preview", listen);
    return () => document.removeEventListener("sky-preview", listen);
  }, []);
  return html`<span class="horizon" aria-hidden="true"><${Sky} slug=${peek?.slug ?? slug} effort=${peek?.effort ?? effort} /></span>`;
}

const about = {
  low: "Small edits and quick answers",
  medium: "Everyday tasks and reviews",
  high: "Complex changes and planning",
  max: "Hardest problems · higher cost",
};

function Scenes({slug, value, onPick, inherit, close, model, overrides}) {
  useLayoutEffect(() => () => preview(null), []);
  const choose = id => {close(); onPick(id)};
  const offers = model?.efforts ?? [];
  return html`
    <div class="reason-head">
      <strong>Reasoning</strong>
      <span class="clip">${model?.name ?? slug?.split("/").at(-1) ?? "Task model"}</span>
    </div>
    ${inherit && html`
      <button type="button" class="use-task" role="menuitemradio" aria-checked=${!value}
        onPointerEnter=${()=>preview(null)} onFocus=${()=>preview(null)} onClick=${()=>choose(undefined)}>
        <${Icon} name="layers" /> As the task is set
        ${!value && html`<${Icon} name="check"/>`}
      </button>`}
    ${Object.entries(EFFORTS).map(([id,name]) => {
      const actual = pickEffort(id, offers);
      return html`
        <button type="button" class="reason-scene" data-effort=${id} key=${id}
          role="menuitemradio" aria-checked=${value === id} onClick=${()=>choose(id)}
          onPointerEnter=${()=>preview(id, slug)} onFocus=${()=>preview(id, slug)}>
          <${Sky} slug=${slug} effort=${id} />
          <span class="reason-copy">
            <strong>${name}${actual && actual !== id && html`<small>Uses ${actual === "xhigh" ? "extra high" : actual}</small>`}</strong>
            <span>${about[id]}</span>
          </span>
          <span class="reason-tick">${value === id && html`<${Icon} name="check" size=${13}/>`}</span>
        </button>`;
    })}
    ${overrides > 0 && html`<p class="reason-foot">${overrides} ${overrides === 1 ? "step has its" : "steps have their"} own reasoning level. This sets the default for the rest.</p>`}
    ${!offers.length && html`<p class="reason-foot">This model controls its own effort. Your preference applies to models that support it.</p>`}
  `;
}

export function ReasoningMenu({slug, value, inherit = false, onPick, overrides = 0}) {
  const model = state.models.find(entry => entry.slug === slug);
  const label = EFFORTS[value] ?? (inherit ? "As the task is set" : "Deep");
  return html`
    <${Menu} width=${398} class=${"effort-control" + (inherit ? " field" : "")}
      panelClass="reasoning-menu" panelRole="menu" aria-label=${"Reasoning, " + label}
      label=${html`<${Planet} slug=${slug} size=${23} effort=${value} /><span class="clip">${label}</span>`}
      ...${tip("effort")}>
      ${close => html`<${Scenes} slug=${slug} value=${value ?? (inherit ? undefined : "high")} onPick=${onPick}
        inherit=${inherit} close=${close} model=${model} overrides=${overrides} />`}
    <//>
  `;
}
