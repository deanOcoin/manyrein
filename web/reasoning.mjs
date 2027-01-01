import { EFFORTS, pickEffort } from "./levels.mjs";
import { attachPreview } from "./sky-camera.mjs";
import { Observatory } from "./observatory.mjs";
import { sceneName, skyFor } from "./sky.mjs";
import { state, toast } from "./store.mjs";
import { Icon, Menu, calm, customTip, html, memo, tip, useLayoutEffect, useRef, useState } from "./ui.mjs";

// Only the surface under the pointer needs an animation frame. A CSS transition
// eases it back to rest on exit. Nothing runs in the background.
const motions = new WeakMap();
function resetSky({currentTarget: el}) {
  const move = motions.get(el);
  if (!move) return;
  cancelAnimationFrame(move.frame);
  motions.delete(el);
  el.style.removeProperty("--sky-x");
  el.style.removeProperty("--sky-y");
}
function moveSky(event) {
  if (calm.matches || event.pointerType === "touch" || event.buttons) return resetSky(event);
  const el = event.currentTarget;
  const move = motions.get(el) ?? {};
  move.x = event.clientX;
  move.y = event.clientY;
  if (move.frame) return;
  motions.set(el, move);
  move.frame = requestAnimationFrame(() => {
    move.frame = null;
    if (!el.isConnected || calm.matches) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const delta = p => Math.min(5, Math.max(-5, (p - 0.5) * 10)).toFixed(2) + "px";
    el.style.setProperty("--sky-x", delta((move.x - rect.left) / rect.width));
    el.style.setProperty("--sky-y", delta((move.y - rect.top) / rect.height));
  });
}
export const skyMotion = {onPointerMove:moveSky, onPointerLeave:resetSky, onPointerCancel:resetSky};

// Small markers are pure CSS. Even a long list of models needs no network or canvas work.
export const Planet = memo(({slug, size = 22, effort = "high"}) => {
  const {family, tint, tilt, level} = skyFor(slug, effort);
  return html`<span aria-hidden="true" class="planet" data-level=${level} style=${{
    "--size": size + "px", "--planet-hue": ([236,172,24][family] + tint) + "deg",
    "--tilt": (tilt + (family === 2 ? 19 : -21)) + "deg"
  }}></span>`;
}, (a,b) => a.slug === b.slug && a.size === b.size && a.effort === b.effort);

function Sky({slug, effort, preview = false, paused = false}) {
  const {src} = skyFor(slug, effort);
  const surface = useRef();
  useLayoutEffect(() => attachPreview(surface.current, slug, effort, preview, paused),
    [slug, effort, preview, paused]);
  return html`<span class="sky-frame" aria-hidden="true">
    <img class="sky" src=${src} alt="" draggable="false" />
    <span class="sky-render" ref=${surface}></span>
  </span>`;
}

// Resolve metadata only while the card is open, even in a long conversation.
function ModelCard({slug, effort}) {
  const model = state.models.find(item => item.slug === slug);
  const hostId = model?.host ?? slug.split("/")[0];
  const provider = state.hosts.find(h=>h.id === hostId)?.name ?? (hostId === "chatgpt" ? "ChatGPT" : hostId);
  const id = model?.id ?? slug.slice(slug.indexOf("/") + 1);
  const [copied, mark] = useState(false);
  const timer = useRef();
  useLayoutEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(id);
      mark(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => mark(false),1600);
    } catch { toast("Select the model ID to copy it manually.", "warn"); }
  };
  const stats = [
    ["Context", model?.context],
    ["Max output", model?.maxOutput],
  ].filter(([, n]) => n > 0);
  return html`
    <div class="model-card">
      <header>
        <${Sky} slug=${slug} effort=${effort} />
        <span>${provider}</span>
        <strong>${model?.name ?? id}</strong>
      </header>
      ${stats.length>0 && html`<dl>${stats.map(([label,n])=>html`<div key=${label}>
        <dt>${label}</dt><dd>${n.toLocaleString()} tokens</dd></div>`)}</dl>`}
      ${model?.efforts?.length>0 && html`<div class="supported-levels"><span>Supported reasoning</span>
        <div>${model.efforts.map(level=>html`<b key=${level}>${level==="xhigh"?"extra high":level}</b>`)}</div>
      </div>`}
      <div class="model-id">
        <code>${id}</code>
        <button type="button" class="copy-id" onClick=${copy} aria-label="Copy model ID"
          ...${customTip("Copy model ID","Copy the exact ID used by this provider.")}>
          <${Icon} name=${copied?"check":"copy"} size=${14}/><span aria-live="polite">${copied?"Copied":"Copy"}</span>
        </button>
      </div>
    </div>`;
}

export function PlanetInfo({slug, size=28, effort}) {
  if (!slug || slug === "mix") return html`<${Icon} name="layers"/>`;
  return html`<${Menu} class="planet-info" width=${330} panelClass="model-details"
    aria-label=${"Model details for " + slug}
    ...${customTip("Model details", "Check the provider and supported settings, or copy the model ID.")}
    label=${html`<${Planet} slug=${slug} size=${size} effort=${effort} />`}>
    ${()=>html`<${ModelCard} key=${slug} slug=${slug} effort=${effort}/>`}
  <//>`;
}

// Preview only the artwork. Hovering must never mutate an unsent draft or a saved workflow.
const preview = (effort, slug, animate = false) => document.dispatchEvent(new CustomEvent("sky-preview", {detail: {effort, slug, animate}}));
export function Horizon({slug, effort}) {
  const [peek, show] = useState();
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const listen = event => show(event.detail);
    document.addEventListener("sky-preview", listen);
    return () => document.removeEventListener("sky-preview", listen);
  }, []);
  return html`
    <span class="horizon" aria-hidden="true">
      <${Sky} slug=${peek?.slug ?? slug} effort=${peek?.effort ?? effort} preview=${peek?.animate} paused=${open} />
    </span>
    <button type="button" class="orbit-target" aria-haspopup="dialog"
      aria-label=${"Explore " + sceneName(slug,effort) + " in 3D. Drag to orbit."}
      onClick=${()=>setOpen(true)}>
      <span><${Icon} name="fit" size=${13}/>Explore 3D</span>
    </button>
    ${open && html`<${Observatory} slug=${slug} effort=${effort} onClose=${()=>setOpen(false)} />`}
  `;
}

const about = {
  low: "Small edits and quick answers",
  medium: "Everyday tasks and reviews",
  high: "Complex changes and planning",
  max: "Hardest problems · higher cost",
};

function Scenes({slug, value, onPick, inherit, close, model, overrides, stepName, inheritedEffort}) {
  useLayoutEffect(() => () => preview(null), []);
  const choose = id => {close(); onPick(id)};
  const offers = model?.efforts ?? [];
  return html`
    <div class="reason-head">
      <strong class="clip">${stepName ?? "Reasoning"}</strong>
      <span class="clip">${model?.name ?? slug?.split("/").at(-1) ?? "Task model"}</span>
    </div>
    ${inherit && html`
      <button type="button" class="use-task" role="menuitemradio" aria-checked=${!value}
        onPointerEnter=${()=>preview(null)} onFocus=${()=>preview(null)} onClick=${()=>choose(undefined)}>
        <${Icon} name="layers" /> As the task is set
        ${EFFORTS[inheritedEffort] && html`<small class="muted">· ${EFFORTS[inheritedEffort]}</small>`}
        ${!value && html`<${Icon} name="check"/>`}
      </button>`}
    ${Object.entries(EFFORTS).map(([id,name]) => {
      const actual = pickEffort(id, offers);
      return html`
        <button type="button" class="reason-scene" data-effort=${id} key=${id}
          role="menuitemradio" aria-checked=${value === id} onClick=${()=>choose(id)}
          onPointerEnter=${()=>preview(id, slug, true)} onPointerLeave=${()=>preview(null)}
          onFocus=${e=>preview(id, slug, e.currentTarget.matches(":hover"))}>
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

function SkyLabel({value, fixed}) {
  const level = skyFor("",value).level;
  return html`<span class="sky-label">
    <span class="sky-meter" aria-hidden="true">${[0,1,2,3].map(i=>html`<i class=${i<=level?"lit":""} />`)}</span>
    ${fixed ? "By step" : EFFORTS[value] ?? "Deep"} <${Icon} name="down" size=${12}/>
  </span>`;
}

export function ReasoningMenu({slug, value, inherit = false, onPick, overrides = 0, banner = false, inheritedEffort}) {
  const model = state.models.find(entry => entry.slug === slug);
  const label = EFFORTS[value] ?? (inherit ? "As the task is set" : "Deep");
  return html`
    <${Menu} width=${398} class=${banner ? "sky-choice" : "effort-control" + (inherit ? " field" : "")}
      panelClass="reasoning-menu" panelRole="menu" aria-label=${"Reasoning, " + label}
      label=${banner ? html`<${SkyLabel} value=${value}/>` :
        html`<${Planet} slug=${slug} size=${23} effort=${value ?? inheritedEffort} /><span class="clip">${label}</span>`}
      ...${banner ? {"data-tip-quiet":true, ...tip("effort")} : tip("effort")}>
      ${close => html`<${Scenes} slug=${slug} value=${value ?? (inherit ? undefined : "high")} onPick=${onPick}
        inherit=${inherit} inheritedEffort=${inheritedEffort} close=${close} model=${model} overrides=${overrides} />`}
    <//>
  `;
}

// Drill into a fixed step without stacking popovers or switching away from the draft.
function StepLevels({steps, main, onPick, close, inheritedEffort}) {
  const [id, select] = useState();
  const root = useRef();
  const previous = useRef();
  const step = steps.find(item => item.id === id);
  const slug = step?.model ?? main;
  useLayoutEffect(() => {
    const list = root.current;
    const target = step ? list.querySelector('[aria-checked="true"]') :
      [...list.querySelectorAll(".step-level")].find(el => el.dataset.step === previous.current);
    if (target) {
      target.focus({preventScroll:true});
      target.scrollIntoView({block:"nearest",container:"nearest",behavior:"instant"});
    }
    previous.current = id;
    return () => preview(null);
  }, [id]);
  const back = event => {
    if (step && ["ArrowLeft","Escape"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      select(undefined);
    }
  };
  return html`<div ref=${root} onKeyDown=${back}>
    ${step ? html`
      <button type="button" class="quiet back-steps" onClick=${()=>select(undefined)}><${Icon} name="back"/> All steps</button>
      <${Scenes} slug=${slug} stepName=${step.name} value=${step.effort} inherit=${true} inheritedEffort=${inheritedEffort}
        model=${state.models.find(entry=>entry.slug === slug)} close=${close}
        onPick=${effort=>onPick(step,effort)} />
    ` : html`
      <div class="step-efforts">
        <strong>Reasoning by step</strong>
        ${steps.map(item=>html`
          <button type="button" class="step-level row" data-step=${item.id} key=${item.id}
            onPointerEnter=${()=>preview(item.effort,item.model??main,true)} onPointerLeave=${()=>preview(null)}
            onFocus=${()=>preview(item.effort,item.model??main)}
            onClick=${()=>select(item.id)}>
            <${Planet} slug=${item.model ?? main} effort=${item.effort}/>
            <span class="clip">${item.name}</span><b class="push">${EFFORTS[item.effort]}</b><${Icon} name="right" size=${13}/>
          </button>
        `)}
        <p class="reason-foot">Choose a step to change its saved reasoning level.</p>
      </div>`}
  </div>`;
}
export function StepReasoningMenu({slug, effort, main, steps, onPick, banner, inheritedEffort}) {
  return html`<${Menu} width=${398} class=${banner ? "sky-choice" : "effort-control"}
    panelClass="reasoning-menu" aria-label="Reasoning by step"
    ...${customTip("Reasoning by step","Preview a step or choose it to change its saved level.")}
    data-tip-quiet=${banner || undefined}
    label=${banner ? html`<${SkyLabel} fixed=${true} value=${effort}/>` :
      html`<${Planet} slug=${slug} effort=${effort} size=${22}/>By step`}>
    ${close=>html`<${StepLevels} steps=${steps} main=${main} inheritedEffort=${inheritedEffort} onPick=${onPick} close=${close} />`}
  <//>`;
}
