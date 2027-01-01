import { Dialog, Icon, IconButton, customTip, html, tip, useRef, useState } from "./ui.mjs";
import { LIMITS, KINDS } from "./flow-rules.mjs";
import { chainOf, usesModel } from "./flow-compose.mjs";
import { hostName, modelName, modelOf } from "./transcript.mjs";
import { keepFlow, saveFlows, set, state } from "./store.mjs";
import { newId } from "./work.mjs";
import { Planet } from "./reasoning.mjs";
import { StepIcon } from "./flow-view.mjs";

const row = (name, prompt, model, files = "read") => ({id:newId(),name,prompt,model,files,talk:"main"});
const label = slug => slug ? modelName(slug) + " · " + hostName(slug.split("/")[0]) : "Choose model";
const pick = (title, current, onPick) => set({picking:{title,current,onPick}});

/** Build a complete chain in one place, without overwriting the open graph. */
export function Builder({options, change, close}) {
  const [name, setName] = useState(()=>{
    const taken=new Set(state.flows.map(flow=>flow.name));
    let name="New workflow";
    for(let i=2;taken.has(name);i++) name="New workflow "+i;
    return name;
  });
  const main = options.models.main;
  const [rows, setRows] = useState(()=>[
    row("Plan","Read the request and propose a short plan.",options.models.planner ?? main),
    row("Build","Carry out the plan and report what changed.",main,"change"),
    row("Review","Check the result against the request. Explain what passed and what remains.",options.models.checker ?? main),
  ]);
  const [id] = useState(()=>newId()+newId());
  const [busy,setBusy] = useState(false);
  const list = useRef();
  const patch = (id, values) => setRows(old=>old.map(item=>item.id===id ? {...item,...values} : item));
  const shift = (n, by) => {
    setRows(old => old.toSpliced(n, 1).toSpliced(n + by, 0, old[n]));
    requestAnimationFrame(() => {
      const moved = list.current?.children[n + by];
      moved?.scrollIntoView({ block: "nearest" });
      const buttons = moved?.querySelectorAll(".icon-button");
      const button = buttons?.[by === 1 ? 1 : 0];
      (button?.disabled ? buttons[by === 1 ? 0 : 1] : button)?.focus({ preventScroll: true });
    });
  };
  const add = () => {
    let n=rows.length+1;
    while(rows.some(item=>item.name==="Step "+n)) n++;
    setRows([...rows,row("Step "+n,"",main)]);
    requestAnimationFrame(()=>list.current?.lastElementChild?.querySelector("input")?.select());
  };
  const names = rows.map(item=>item.name.trim().toLowerCase());
  const problem = !name.trim() ? "Name this workflow." :
    names.includes("") || new Set(names).size !== names.length ? "Give each step a unique name." :
    rows.some(item=>!item.model) ? "Choose a model for every step." : "";
  const create = async () => {
    if (problem || busy) return;
    setBusy(true);
    const flow=chainOf(id,name.trim(),rows);
    keepFlow(flow);
    if(await saveFlows()) {
      change({mode:"flow:"+flow.id, models:{...options.models,main:rows[0].model}});
      close();
    } else setBusy(false);
  };
  return html`
    <${Dialog} title="Build a workflow" wide keeps onClose=${close}>
      <div class="builder stack">
        <div class="row wrap">
          <label class="field grow"><span>Workflow name</span><input maxlength="60" autofocus onFocus=${event=>event.target.select()} value=${name} onInput=${e=>setName(e.target.value)} /></label>
          <button class="button" type="button" ...${tip("allModels")} onClick=${()=>pick("Model for all steps",main,model=>setRows(old=>old.map(item=>({...item,model}))))}>
            <${Icon} name="layers" />Set all models
          </button>
        </div>
        <div class="builder-guide row">
          <b class="num">${rows.length} ${rows.length === 1 ? "step" : "steps"}</b>
          <p class="muted">Each step receives the request and prior work. Add branches and checks in the graph.</p>
        </div>
        <div class="builder-rows stack" ref=${list}>
          ${rows.map((item,n)=>html`
            <section key=${item.id} class="builder-row" aria-label=${"Step " + (n + 1)}>
              <span class="ordinal">${n+1}</span>
              <div class="stack">
                <div class="row wrap">
                  <input class="grow" aria-label=${"Step "+(n+1)+" name"} maxlength="60" value=${item.name} onInput=${e=>patch(item.id,{name:e.target.value})} />
                  <button type="button" class="button row-model" ...${tip("flow_model")} onClick=${()=>pick(item.name,item.model,model=>patch(item.id,{model}))}>
                    ${item.model ? html`<${Planet} slug=${item.model} size=${23} effort=${options.effort} />` : html`<${Icon} name="layers" />`}
                    <span class="clip">${label(item.model)}</span><${Icon} name="down" size=${13}/>
                  </button>
                  <select aria-label=${"Access for "+item.name} value=${item.files} onChange=${e=>patch(item.id,{files:e.target.value})}>
                    <option value="read">Read only</option>
                    <option value="change">Can edit</option>
                  </select>
                </div>
                <textarea rows="2" maxlength=${LIMITS.text} aria-label=${"Instructions for "+item.name} placeholder="Instructions for this model" value=${item.prompt}
                  onInput=${e=>patch(item.id,{prompt:e.target.value})}></textarea>
                ${modelOf(item.model)?.tools===false && html`<small class="muted">Text only · uses supplied context without tools.</small>`}
              </div>
              <div class="row">
                <${IconButton} icon="send" tipKey="moveUp" disabled=${n===0} onClick=${()=>shift(n,-1)} />
                <${IconButton} icon="send" class="move-down" tipKey="moveDown" disabled=${n===rows.length-1} onClick=${()=>shift(n,1)} />
                <${IconButton} icon="trash" tipKey="removeStep" disabled=${rows.length===1} onClick=${()=>setRows(rows.toSpliced(n,1))} />
              </div>
            </section>
          `)}
        </div>
        <div class="row wrap builder-actions">
          <button class="button" type="button" disabled=${rows.length>=LIMITS.nodes-1} onClick=${add} ...${tip("addStep")}><${Icon} name="plus" />Add step</button>
          <small class="muted" role="status">${problem || "Saves as a new workflow"}</small>
          <button type="button" class="button push" onClick=${close}>Cancel</button>
          <button type="button" class="button primary" disabled=${busy||Boolean(problem)} onClick=${create}>Create workflow</button>
        </div>
      </div>
    </${Dialog}>
  `;
}

export function Outline({flow,main,effort,show,assign,problems}) {
  const [query,search] = useState("");
  const steps = flow.nodes.filter(node=>!["note","start"].includes(node.kind)).sort((a,b)=>a.y-b.y||a.x-b.x);
  const models = steps.filter(usesModel);
  const text = query.trim().toLowerCase();
  const shown = !text ? steps : steps.filter(node =>
    [node.name, KINDS[node.kind].name, usesModel(node) && label(node.model ?? main)]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(text)
  );
  return html`
    <section class="outline stack">
      <div class="row">
        <h3>Steps</h3><span class="num muted">${steps.length}</span>
        ${models.length>1 && html`<button class="quiet push" type="button" ...${tip("allModels")} onClick=${()=>assign(models)}>Set all models</button>`}
      </div>
      ${(steps.length>6 || query) && html`<input type="search" aria-label="Find a step" placeholder="Find a step or model" value=${query} onInput=${event=>search(event.target.value)} />`}
      ${shown.map(node=>html`
        <div class="outline-item" key=${node.id}>
          <button class="outline-open" type="button" ...${customTip(node.name,"Select this step on the canvas and edit its instructions.")} onClick=${()=>show(node.id)}>
            <${StepIcon} node=${node} main=${main} effort=${effort} />
            <span class="clip"><b>${node.name}</b><small>${usesModel(node)? label(node.model??main) : KINDS[node.kind].name}</small></span>
            ${problems.some(p=>p.id===node.id&&p.stops) && html`<${Icon} name="alert" />`}
          </button>
          ${usesModel(node) && html`<${IconButton} icon="layers" tipKey="flow_model" aria-label=${"Change model for "+node.name} onClick=${()=>assign([node])} />`}
        </div>
      `)}
      ${!shown.length && html`<p class="muted small">No matching steps.</p>`}
    </section>
  `;
}
