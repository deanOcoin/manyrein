// The model list, used both to pick a model and to manage hosts and prices.
import { isUsable, load, suggestions, worth } from "./choices.mjs";
import { Planet, skyMotion } from "./reasoning.mjs";
import { skyFor } from "./sky.mjs";
import { api, attempt, set, state, toast } from "./store.mjs";
import { ToolChip, checkTools } from "./tools.mjs";
import { hostName } from "./transcript.mjs";
import {
  Dialog,
  Icon,
  IconButton,
  ago,
  count,
  customTip,
  html,
  money,
  memo,
  tip,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "./ui.mjs";

const SHOWN = 120;
const EMPTY = [];
const quote = model => model.plan ? "In your plan" : !model.price ? "Price not listed"
  : perMillion(model.price.in) + " in · " + perMillion(model.price.out) + " out";
const perMillion = (value) =>
  value == null ? "" : value === 0 ? "free" : `$${value < 0.1 ? value.toFixed(3) : value.toFixed(2)}`;
const SORTS = {
  best: ["Suggested", (a, b, on) => worth(b, on) - worth(a, on) || (b.created ?? 0) - (a.created ?? 0)],
  price: ["Cheapest", (a, b) => load(a) - load(b)],
  newest: ["Newest", (a, b) => (b.created ?? 0) - (a.created ?? 0)],
  context: ["Most context", (a, b) => (b.context ?? 0) - (a.context ?? 0)],
  coding: ["Coding score", (a, b) => (b.scores?.coding ?? -1) - (a.scores?.coding ?? -1)],
  cyber: ["Cyber score", (a, b) => (b.scores?.cyber ?? -1) - (a.scores?.cyber ?? -1)],
};
const FILTERS = [
  ["ready", "Ready to use", "filterReady", isUsable],
  ["security", "Security", "filterSecurity", (model) => model.security],
  ["private", "Private", "filterPrivate", (model) => model.privacy],
  ["vision", "Sees images", "filterVision", (model) => model.vision],
];

export function ModelTable({ onPick, current, startReady, security, browse }) {
  const [query, setQuery] = useState("");
  const [on, setOn] = useState({ ready: startReady, security });
  const [provider, setProvider] = useState("");
  const [limit,setLimit] = useState(SHOWN);
  const results = useRef();
  const searchField = useRef();
  // A directory shortcut is an explicit request for this provider’s whole catalog.
  // Remove any previous query or readiness filters before scrolling to the results.
  useLayoutEffect(() => {
    if (!browse) return;
    setQuery("");
    setOn({});
    setProvider(browse.id);
    const frame = requestAnimationFrame(() => {
      const input = searchField.current;
      input?.closest(".model-library")?.scrollIntoView({ block: "start" });
      input?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [browse]);
  const records = useMemo(() => trackRecords(state.runs), [state.runs]);
  const providers = useMemo(() => [...new Set(state.models.map(model=>model.host))].sort((a,b)=>hostName(a).localeCompare(hostName(b))), [state.hosts,state.models]);
  const [sort, setSort] = useState("best");
  useLayoutEffect(() => {
    setLimit(SHOWN);
    results.current.scrollTo(0, 0);
  }, [query,provider,on,sort]);
  // A provider can disappear on refresh while the catalog is open.
  useEffect(() => { if (provider && !providers.includes(provider)) setProvider(""); }, [provider, providers]);
  const favorites = state.settings.favorites ?? EMPTY;
  const list = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return state.models
      .filter((model) => !provider || model.host === provider)
      .filter((model) => FILTERS.every(([id, , , test]) => !on[id] || test(model)))
      .filter((model) =>
        words.every((word) =>
          `${model.name} ${model.id} ${hostName(model.host)} ${model.basis ?? ""}`
            .toLowerCase()
            .includes(word),
        ),
      )
      .sort(
        (a, b) =>
          favorites.includes(b.slug) - favorites.includes(a.slug) ||
          SORTS[sort][1](a, b, on) ||
          a.name.localeCompare(b.name),
      );
  }, [query, provider, on, sort, state.models, state.hosts, state.toolbox, favorites]);
  const star = (slug) =>
    attempt("saveSettings", {
      favorites: favorites.includes(slug)
        ? favorites.filter((other) => other !== slug)
        : [...favorites, slug],
    });

  return html`
    <div class="stack catalog">
      <div class="row wrap catalog-filters">
        <input
          type="search"
          ref=${searchField}
          autofocus=${Boolean(onPick)}
          style=${{ flex: "1 1 220px", width: "auto" }}
          placeholder=${provider ? "Search " + hostName(provider) + " models" : "Search models and providers"}
          aria-label="Search models"
          value=${query}
          onInput=${(event) => setQuery(event.target.value)}
          ...${tip("search")}
        />
        <select class="provider-filter" aria-label="Provider" value=${provider} onChange=${event=>setProvider(event.target.value)}>
          <option value="">All providers</option>
          ${providers.map(id=>html`<option key=${id} value=${id}>${hostName(id)}</option>`)}
        </select>
        <select
          style=${{ width: "auto" }}
          aria-label="Order"
          value=${sort}
          onChange=${(event) => setSort(event.target.value)}
          ...${tip("sort")}
        >
          ${Object.entries(SORTS).map(([id, [name]]) => html`<option key=${id} value=${id}>${name}</option>`)}
        </select>
      </div>
      <div class="row wrap">
        ${FILTERS.map(([id, name, words]) => html`
          <label key=${id} class="chip" style=${{ height: "26px", cursor: "pointer" }} ...${tip(words)}>
            <input type="checkbox" checked=${Boolean(on[id])} onChange=${() => setOn({ ...on, [id]: !on[id] })} />
            ${name}
          </label>
        `)}
        <span class="muted small push" role="status">${list.length} ${list.length === 1 ? "model" : "models"}</span>
      </div>
      <div class="table-scroll" ref=${results} style=${{ maxHeight: onPick ? "52vh" : "none", overflowY: "auto" }}>
        <table class="models">
          <thead>
            <tr>
              <th><span class="sr">Favourite</span></th>
              <th>Model</th>
              <th class="num" ...${tip("priceIn")}>In</th>
              <th class="num" ...${tip("priceOut")}>Out</th>
              <th class="num" ...${tip("windowSize")}>Context</th>
              <th class="num" ...${tip("codingScore")}>Coding</th>
              <th class="num" ...${tip("cyberScore")}>Cyber</th>
              <th><span class="sr">Action</span></th>
            </tr>
          </thead>
          <tbody>
            ${list.slice(0, limit).map((model) => html`
              <${CatalogRow}
                key=${model.slug}
                hosts=${state.hosts}
                tools=${state.toolbox[model.slug]}
                testing=${state.checking.includes(model.slug)}
                favorites=${favorites}
                model=${model}
                record=${records.get(model.slug)}
                starred=${favorites.includes(model.slug)}
                star=${star}
                onPick=${onPick}
                current=${current === model.slug}
              />
            `)}
          </tbody>
        </table>
        ${list.length > limit && html`<button type="button" class="button load-models" onClick=${()=>setLimit(limit+SHOWN)}>Show ${Math.min(SHOWN,list.length-limit)} more models</button>`}
      </div>
      ${!list.length && html`
        <div class="empty">
          ${on.ready && !state.account && !state.hosts.some((host) => host.usable) ? "Add a key for a provider to use its models." : "No models match these filters."}
          ${(query || provider || Object.values(on).some(Boolean)) && html`
            <button type="button" class="link" onClick=${()=>{setQuery(""); setProvider(""); setOn({});}}>Clear filters</button>`}
        </div>
      `}
    </div>
  `;
}

const TESTED = [
  ["json", "Clean JSON", "Messy JSON"],
  ["security", "Does security work", "Declines security work"],
];
/** How this model has done on your own requests. */
function trackRecords(runs) {
  const records = new Map();
  for (const run of runs) {
    if (!records.has(run.model)) records.set(run.model, { total: 0, paid: 0, kept: 0 });
    const record = records.get(run.model);
    record.total++;
    record.paid += run.cost ?? 0;
    if (run.kept) record.kept++;
  }
  return records;
}

const PRIVACY_NAMES = {
  sealed: "Sealed",
  private: "Private",
  "no training": "No training",
  "on this computer": "On this computer",
};

// Keep unrelated streaming updates from repainting hundreds of model rows.
// Favorites are an input too, because the star action writes the entire list.
const CatalogRow = memo(ModelRow, (a,b) =>
  a.model === b.model && a.record === b.record && a.current === b.current &&
  a.hosts === b.hosts && a.tools === b.tools && a.testing === b.testing &&
  a.favorites === b.favorites && a.onPick === b.onPick
);

function ModelRow({ model, record, starred, star, onPick, current, testing }) {
  const usable = isUsable(model);
  return html`
    <tr class=${current ? "current-model" : undefined}>
      <td>
        <button
          type="button"
          class="icon-button"
          aria-pressed=${starred}
          aria-label=${starred ? "Remove from favourites" : "Add to favourites"}
          onClick=${() => star(model.slug)}
          ...${tip("star")}
        ><${Icon} name="star" /></button>
      </td>
      <td>
        <div
          ...${customTip(model.name, [model.id, model.basis && `Runs ${model.basis}.`, model.efforts?.length && `Thinking steps: ${model.efforts.join(", ")}.`, model.maxOutput && `Longest answer: ${count(model.maxOutput)} tokens.`].filter(Boolean).join(" "))}
        ><b>${model.name}</b> <span class="muted small">${hostName(model.host)}</span></div>
        <div class="row wrap" style=${{ gap: "4px" }}>
          ${model.plan && html`<span class="chip accent" ...${tip("chatgpt")}>In your plan</span>`}
          ${model.security && html`<span class="chip accent" ...${tip("tagSecurity")}>Security</span>`}
          ${model.privacy && html`<span class="chip" ...${tip("tagPrivacy")}>${PRIVACY_NAMES[model.privacy]}</span>`}
          ${model.vision && html`<span class="chip" ...${tip("tagVision")}>Images</span>`}
          ${model.tools === false && html`<span class="chip warn" ...${customTip("Text only","This step can write an answer using its input. It cannot run tools.")}>Text only</span>`}
          ${model.tools === undefined && !state.toolbox[model.slug]?.exec_command?.ok && html`<span class="chip warn" ...${tip("tagUnknownTools")}>Tools not confirmed</span>`}
          <${ToolChip} slug=${model.slug} />
          ${record?.total >= 3 && html`
            <span class="chip" ...${tip("trackRecord", `About ${money(record.paid / record.total)} each.`)}>
              You kept ${record.kept} of ${record.total}
            </span>
          `}
          ${TESTED.filter(([key]) => model.tested?.[key] !== undefined).map(([key, yes, no]) => html`
            <span
              key=${key}
              class=${`chip ${model.tested[key] ? "ok" : "warn"}`}
              ...${tip("tested", `Tested ${ago(model.tested.at)}.`)}
            >${model.tested[key] ? yes : no}</span>
          `)}
          ${model.retires && html`
            <span class="chip warn" ...${tip("tagRetires")}>Ends ${String(model.retires).slice(0, 10)}</span>
          `}
        </div>
      </td>
      <td class="num">
        ${model.price?.from ? html`<span class="muted small" ...${tip("priceFrom")}>from </span>` : ""}
        ${perMillion(model.price?.in)}
      </td>
      <td class="num">
        ${perMillion(model.price?.out)}
        ${!model.price && !model.plan ? html`<span class="muted small">not listed</span>` : ""}
      </td>
      <td class="num">${model.context ? count(model.context) : ""}</td>
      <td class="num">${model.scores?.coding ?? ""}</td>
      <td class="num">${model.scores?.cyber ?? ""}</td>
      <td class="num">
        ${!usable
          ? html`
            <button
              type="button"
              class="button"
              onClick=${() => set({ keyFor: model.host })}
              ...${tip("hostKey")}
            >Add key</button>
          `
          : onPick
            ? html`
              <button
                type="button"
                class=${`button ${current ? "" : "primary"}`}
                onClick=${() => onPick(model.slug)}
                ...${tip("chooseModel")}
              >${current ? "Chosen" : "Choose"}</button>
            `
            : !model.plan &&
              html`
                <button
                  type="button"
                  class="button"
                  disabled=${testing}
                  onClick=${() => checkTools(model.slug)}
                  ...${tip("testModel")}
                >${testing ? "Checking…" : "Check tools"}</button>
              `}
      </td>
    </tr>
  `;
}

export function ModelPicker() {
  const { title, current, onPick, optional, security } = state.picking;
  const close = () => set({ picking: undefined });
  const picks = useMemo(() => {
    // A small catalog can produce the same recommendation in every category.
    const byModel = Map.groupBy(suggestions(), pick => pick.model.slug);
    return [...byModel.values()].map(group => ({
      ...group[0],
      name: group.map(pick => pick.name).join(" · "),
      about: group.map(pick => pick.about).join(" "),
    }));
  }, [state.hosts, state.models, state.toolbox]);
  return html`
    <${Dialog} title=${title} wide onClose=${close}>
      ${optional && current && html`
        <div class="row">
          <button
            type="button"
            class="button"
            onClick=${() => (onPick(undefined), close())}
            ...${tip("leaveEmpty")}
          >Leave this role empty</button>
        </div>
      `}
      ${picks.length > 0 && html`
        <div class="suggested">
          ${picks.map(({ id, name, about, model }) => html`
            <button
              type="button"
              key=${id}
              class="choice"
              aria-pressed=${model.slug === current}
              ...${skyMotion}
              onClick=${() => (onPick(model.slug), close())}
              ...${customTip(name, `${about} Worked out from today's prices and scores.`)}
            >
              <img class="pick-sky" src=${skyFor(model.slug, "high").src} alt="" draggable="false" />
              <span class="row"><${Planet} slug=${model.slug} size=${26} /><span class="clip">${name}</span></span>
              <b class="clip">${model.name}</b>
              <span class="muted small clip">${hostName(model.host)} · ${quote(model)}</span>
            </button>
          `)}
        </div>
      `}
      <${ModelTable}
        security=${security}
        startReady=${state.hosts.some((host) => host.usable) || Boolean(state.account)}
        current=${current}
        onPick=${(slug) => (onPick(slug), close())}
      />
      <p class="muted small">
        Missing a model? <button
          type="button"
          class="link"
          onClick=${() => (close(), set({ page: "models" }))}
          ...${tip("navModels")}
        >Add or change keys</button>
      </p>
    </ />
  `;
}

export function KeyDialog() {
  const host = state.hosts.find((entry) => entry.id === state.keyFor);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState();
  const active = useRef(true);
  useLayoutEffect(() => () => { active.current = false; }, []);
  const close = () => { active.current = false; set({ keyFor: undefined }); };
  const isOpen = () => active.current && state.keyFor === host.id; // the user may have closed the dialog while the host was being asked
  if (!host) return null;
  const save = async (event) => {
    event.preventDefault();
    if (busy || !key.trim()) return;
    setBusy(true);
    try {
      const saved = await api("saveKey", { host: host.id, key });
      // Some hosts accept any key without checking it, so the message only says "accepted" for the
      // known hosts.
      toast(
        saved.error
          ? `The key is saved, but could not be checked: ${saved.error}.`
          : `${host.custom ? `The key for ${host.name} is saved` : `${host.name} accepted the key`}. ${saved.count} models are ready.`,
        saved.error ? "warn" : "ok",
      );
      if (isOpen()) close();
    } catch (error) {
      if (!isOpen()) return toast(error.message, "bad");
      setProblem(error.message);
      setBusy(false);
    }
  };
  return html`
    <${Dialog} title=${`${host.keyFrom ? "Change" : "Add"} the key for ${host.name}`} keeps onClose=${close}>
      <form class="stack provider-form" onSubmit=${save}>
        ${host.note && html`<p class="muted">${host.note}</p>`}
        ${host.keyFrom && html`
          <p>In use now: ${keyInUse(host)}. A new one takes over at once, also in tasks that are running.</p>
        `}
        <p>
          ${host.site ? html`
            Create a key at <a
              href=${host.site}
              target="_blank"
              rel="noopener noreferrer"
              ...${customTip(host.name, `Opens ${host.site} in a new tab.`)}
            >${host.site.replace("https://", "")}</a>, then paste it here.
          ` : "Paste the new key here."}
        </p>
        <label class="field" ...${tip("hostKey")}>
          <span>API key</span>
          <input
            type="password"
            autofocus
            autocomplete="off"
            spellcheck=${false}
            disabled=${busy}
            aria-invalid=${Boolean(problem)}
            value=${key}
            onInput=${(event) => (setKey(event.target.value), setProblem())}
          />
        </label>
        ${problem && html`<p role="alert" class="small" style=${{ color: "var(--bad)" }}>${problem}</p>`}
        <div class="row">
          <button class="button primary" disabled=${busy || !key.trim()} ...${tip("saveKey")}>
            ${busy ? "Checking…" : "Check and save"}
          </button>
          ${host.keyFrom === "app" && html`
            <button
              type="button"
              class="button danger"
              disabled=${busy}
              onClick=${() => (attempt("saveKey", { host: host.id }), close())}
              ...${tip("removeKey")}
            >Remove saved key</button>
          `}
        </div>
      </form>
    </ />
  `;
}

const keyInUse = ({ keyEnd, keyFrom, env }) =>
  `the key ${keyEnd ? `ending in ${keyEnd}` : "you entered"}${keyFrom === "app" ? "" : `, from ${env} in your shell`}`;

export function ModelsPage() {
  const [custom, setCustom] = useState(false);
  const [browse, setBrowse] = useState();
  const listed = useMemo(() => new Set(state.models.map(model => model.host)), [state.models]);
  const [query,search] = useState("");
  const [all, setAll] = useState(false);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const ready = state.hosts.filter((host) => host.usable);
  const rest = state.hosts
    .filter((host) => !host.usable && (!host.local || host.custom))
    .sort((a, b) => Boolean(b.custom) - Boolean(a.custom)); // custom hosts first, then the server's order, which starts with NanoGPT
  const term=query.trim().toLowerCase();
  const available=connected ? ready : [...ready,...rest];
  const shown=available.filter(host=>[host.name,host.id,host.base,formatName(host)].join(" ").toLowerCase().includes(term));
  const count=Math.max(6,ready.length);
  const visible=term || all ? shown : shown.slice(0,count);
  const refresh = async () => (setBusy(true), await attempt("refreshModels"), setBusy(false));
  useEffect(() => void api("balances").catch(() => {}), []);
  return html`
    <div class="page">
      <div class="page-body provider-page">
        <header>
          <h1>Models and keys</h1>
          <p>Connect providers here, then choose a model for each workflow step. Providers bill you directly.</p>
        </header>
        <section class="stack">
          <div class="row wrap">
            <h2>Providers</h2>
            <button class="quiet" type="button" onClick=${()=>setBrowse({id:""})}>Browse ${state.models.length} models <${Icon} name="down" size=${13}/></button>
            <button
              type="button"
              class="button push"
              disabled=${busy}
              onClick=${refresh}
              ...${tip("refreshModels")}
            ><${Icon} name="refresh" />${busy ? "Refreshing…" : "Refresh"}</button>
            <button type="button" class="button primary" onClick=${() => setCustom(true)} ...${tip("customHost")}>
              <${Icon} name="plus" />
              Add provider
            </button>
          </div>
          <div class="row wrap filter-bar">
            <input type="search" class="provider-search" placeholder="Search by provider, address or API type" aria-label="Search providers" value=${query} onInput=${e=>search(e.target.value)} />
            <div class="collection-tabs" aria-label="Provider connection">
              <button type="button" aria-pressed=${!connected} onClick=${()=>setConnected(false)}>All ${ready.length+rest.length}</button>
              <button type="button" aria-pressed=${connected} onClick=${()=>setConnected(true)}>Connected ${ready.length}</button>
            </div>
          </div>
          <div class="grid-2">
            ${visible.map(host=>html`<${HostCard} key=${host.id} host=${host} edit=${setCustom}
              browse=${listed.has(host.id) ? () => setBrowse({id: host.id}) : undefined} />`)}
          </div>
          ${!visible.length && html`<div class="empty">No matching providers. <button class="link" type="button" onClick=${()=>{setConnected(false);search("");}}>Clear filters</button></div>`}
          ${!term && shown.length>count && html`
            <button type="button" class="quiet" onClick=${()=>setAll(!all)} ...${tip("moreHosts")}>
              ${all ? "Show fewer providers" : "Show "+(shown.length-count)+" more providers"}
            </button>
          `}
        </section>
        <section class="stack model-library">
          <div class="row wrap">
            <h2>All models</h2>
            <span class="muted small push">Prices per million tokens</span>
          </div>
          <${ModelTable} browse=${browse} startReady=${ready.length > 0 || Boolean(state.account)} />
        </section>
      </div>
    </div>
    ${custom && html`<${CustomHost} host=${custom===true?undefined:custom} close=${() => setCustom(false)} />`}
  `;
}

const formatName = host=>({messages:"Messages",responses:"Responses",chat:"Chat Completions"}[host.wire] ?? "Chat Completions");
function HostCard({ host, edit, browse }) {
  const key = () => set({ keyFor: host.id });
  const label = browse ? "Browse " + host.name + " models" : host.custom ? "Edit " + host.name :
    (host.keyFrom ? "Change key for " : "Add key for ") + host.name;
  return html`
  <article class="card host-card" data-connected=${!!host.usable}>
    <header class="row">
      <button type="button" class="provider-planet" aria-label=${label}
        ...${customTip(label, browse ? "Show this provider’s full model list and clear catalog filters." :
          host.custom ? "Review the provider’s settings and model IDs." : "Manage the connection for this provider.")}
        onClick=${browse ?? (host.custom ? () => edit(host) : key)}>
        <${Planet} slug=${host.id + "/" + host.name} size=${34} />
      </button>
      <div><h3>${host.name}</h3><div class="muted small">${formatName(host)}</div></div>
      ${host.id === "nanogpt" && !host.usable && html`<span class="chip accent" ...${tip("nanogpt")}>Recommended</span>`}
      ${host.usable && html`
        <span class="chip ok push" ...${tip(host.keyFrom === "environment" ? "hostEnvironment" : "hostKey")}>
          <${Icon} name="check" size=${12} />
          ${host.local ? "Running" : host.keyFrom === "environment" ? "Key from your shell" : "Ready"}
        </span>
      `}
    </header>
    ${(host.custom || host.note) && html`<p class="muted small">${host.custom ? host.base : host.note}</p>`}
    ${host.error && (host.usable || host.custom) && html`<p class="small" style=${{ color: "var(--bad)" }}>${host.error}</p>`}
    <div class="row wrap">
      <div class="host-facts muted small">
        ${host.count > 0 && html`<span>${host.count} ${host.count === 1 ? "model" : "models"}</span>`}
        ${host.balance != null && html`<span ...${tip("hostBalance")}>${money(host.balance)} left</span>`}
        ${host.keyEnd && html`
          <span ...${customTip("Key in use", `This host gets ${keyInUse(host)}.`)}>Key …${host.keyEnd}</span>
        `}
      </div>
      ${(!host.local || host.custom) && html`
        <button
          type="button"
          class=${`button push ${host.usable ? "" : "primary"}`}
          onClick=${key}
          ...${tip("hostKey")}
        >${host.keyFrom ? "Change key" : "Add key"}</button>
      `}
      ${host.custom && html`
        <button type="button" class="quiet" onClick=${()=>edit(host)} ...${tip("manualModels")}>Edit</button>
        <${IconButton}
          icon="trash"
          tipKey="customHost"
          aria-label=${`Remove ${host.name}`}
          onClick=${() => confirm(`Remove ${host.name} and its key?`) && attempt("removeHost", { id: host.id })}
        />
      `}
    </div>
  </article>
`;
}

function CustomHost({ host,close }) {
  const [form, setForm] = useState(host ? {id:host.id,name:host.name,base:host.base,wire:host.wire,manual:host.manual?.join("\n") ?? ""} : { name: "", base: "", key: "", wire: "chat",manual:"" });
  const [saving,setSaving]=useState(false);
  const field = (key) => ({
    value: form[key],
    onInput: (event) => setForm({ ...form, [key]: event.target.value }),
  });
  const save = async (event) => {
    event.preventDefault();
    if (saving || !form.name.trim() || !form.base.trim()) return;
    setSaving(true);
    if (await attempt("saveHost", form)) close();
    else setSaving(false);
  };
  return html`
    <${Dialog} title=${host?"Edit provider":"Add a provider"} keeps onClose=${close}>
      <form class="stack provider-form" onSubmit=${save}>
        <p class="muted">
          ${host ? "The provider keeps its key and address. Add a separate provider to use another address." : "Connect a local model, a company gateway or another provider. Use the base URL without the operation name."}
        </p>
        <label class="field" ...${tip("hostName")}>
          <span>Name</span>
          <input required autofocus ...${field("name")} />
        </label>
        <label class="field" ...${tip("customHost")}>
          <span>Address</span>
          <input type="url" readonly=${!!host} required placeholder="https://models.example.com/v1" ...${field("base")} />
        </label>
        ${!host && html`<label class="field" ...${tip("hostKey")}>
          <span>API key, if it needs one</span>
          <input type="password" autocomplete="off" spellcheck=${false} ...${field("key")} />
        </label>`}
        <label class="field" ...${tip("wire")}>
          <span>API type</span>
          <select value=${form.wire} onChange=${(event) => setForm({ ...form, wire: event.target.value })}>
            <option value="chat">Chat Completions</option>
            <option value="responses">OpenAI Responses</option>
            <option value="messages">Anthropic Messages</option>
          </select>
        </label>
        <label class="field" ...${tip("manualModels")}>
          <span>Model IDs <span class="muted">· optional</span></span>
          <textarea rows="2" spellcheck=${false} placeholder="One per line, or leave blank for automatic discovery" ...${field("manual")}></textarea>
        </label>
        <div class="row"><button class="button primary" disabled=${saving || !form.name.trim() || !form.base.trim()} ...${tip("customHost")}>${saving?"Saving…":host?"Save changes":"Add provider"}</button></div>
      </form>
    </ />
  `;
}
