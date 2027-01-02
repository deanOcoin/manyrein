// Hosts that serve models. A host is a base URL plus the user's own key; its models, prices
// and abilities are read live from its catalog.
import { MIX } from "./engine-home.mjs";
import { parseJson, pickEffort } from "./tuning.mjs";

// An open database of model prices and limits, for hosts that publish none.
const MODELS_DEV = "https://models.dev/api.json";
const FETCH_TIMEOUT = 15_000;

const number = (value) => {
  const n = Number(value);
  return value == null || value === "" || Number.isNaN(n) || n < 0 ? undefined : n;
};

/** Normalizes a price to US dollars per million tokens, whatever unit the host publishes. */
function priceOf(input, output, cached, factor = 1) {
  const [i, o, c] = [input, output, cached].map(number);
  if (i == null || o == null) return undefined;
  return { in: i * factor, out: o * factor, ...(c != null && { cached: c * factor }) };
}

/** Adds a price tier, for models that charge more for the whole request once the prompt is long. */
function withTier(price, above, input, output, cached, factor = 1) {
  const tier = above && priceOf(input, output, cached, factor);
  if (!price || !tier) return price;
  return { ...price, tiers: [...(price.tiers ?? []), { above, ...tier }].sort((a, b) => a.above - b.above) };
}

const perToken = (p) => {
  return (p?.overrides ?? []).reduce(
    (price, long) =>
      withTier(price, long.min_prompt_tokens, long.prompt, long.completion, long.input_cache_read, 1e6),
    priceOf(p?.prompt, p?.completion, p?.input_cache_read, 1e6),
  );
};

const plainEffort = (effort) => ({ reasoning_effort: effort });
const noTraining = { provider: { zdr: true, data_collection: "deny" } };

/**
 * chat:      the full chat address, if it is not base + /chat/completions
 * public:    the catalog can be read without a key
 * price:     how to read a price from one catalog entry
 * modelsDev: this host's id in models.dev, for prices it does not publish
 * private:   request fields that make the host itself enforce no-retention
 * economy:   request fields that ask for the cheapest route, if you want that
 * always:    request fields every call to this host needs
 * parallel:  requests the host allows at once
 * maker:     the model maker's own API, which already uses the right sampling
 * thinking:  the field that carries earlier thinking; null if it is refused
 * session:   the field that keeps a conversation on one cache
 * balance:   [url, read(json) -> dollars left, method]
 */
export const HOSTS = [
  {
    id: "nanogpt",
    name: "NanoGPT",
    base: "https://api.nano-gpt.com/api/v1",
    env: "NANOGPT_API_KEY",
    site: "https://nano-gpt.com/api",
    note: "One prepaid balance for hundreds of models, including OrcaCyber's security models.",
    catalog: "/models?detailed=true",
    // This endpoint passes earlier thinking back to more models.
    chat: "https://api.nano-gpt.com/api/v1legacy/chat/completions",
    params: ["temperature", "top_p"], // it drops parameters that a route does not support
    public: true,
    price: ({ pricing: p }) =>
      withTier(
        withTier(
          priceOf(p?.prompt, p?.completion, p?.cacheReadInputPer1kTokens * 1000),
          p?.firstContextThresholdTokens,
          p?.inputPer1kTokensAboveFirstThreshold,
          p?.outputPer1kTokensAboveFirstThreshold,
          p?.cacheReadInputPer1kTokensAboveFirstThreshold,
          1000,
        ),
        p?.highContextThresholdTokens,
        p?.inputPer1kTokensAbove200k,
        p?.outputPer1kTokensAbove200k,
        p?.cacheReadInputPer1kTokensAbove200k,
        1000,
      ),
    private: noTraining,
    economy: { caching: true }, // measured with Kimi: a first request for $0.0023 instead of $0.0115
    balance: ["https://api.nano-gpt.com/api/check-balance", (json) => json.usd_balance, "POST"],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    base: "https://openrouter.ai/api/v1",
    env: "OPENROUTER_API_KEY",
    site: "https://openrouter.ai/keys",
    note: "Routes each model to many providers and falls back between them.",
    public: true,
    // The listed price is for the cheapest route; the cost reported with each answer is the real
    // one.
    price: ({ pricing }) => {
      const price = perToken(pricing);
      return price && { ...price, from: true };
    },
    effort: (effort) => ({ reasoning: { effort } }),
    thinking: "reasoning",
    session: "session_id",
    private: noTraining,
    balance: ["https://openrouter.ai/api/v1/key", (json) => json.data.limit_remaining],
  },
  {
    id: "audn",
    name: "Audn.ai",
    base: "https://platform.audn.ai/api/v1",
    env: "AUDN_API_KEY",
    site: "https://platform.audn.ai",
    note: "Security models for authorized testing. Answers from the reasoning models can take minutes.",
    security: true,
    price: ({ pricing: p }) => priceOf(p?.input, p?.output, p?.cached_input),
    // Every model answered a live tool-call test on 2026-12-28, although the
    // docs promise it for only one of them.
    tools: true,
    // The host checks the full max output against the balance before each request.
    maxOutput: 16_000,
    parallel: 3,
  },
  {
    id: "orcarouter",
    name: "OrcaRouter",
    base: "https://api.orcarouter.ai/v1",
    env: "ORCAROUTER_API_KEY",
    site: "https://www.orcarouter.ai",
    note: "Home of the OrcaCyber security models. Those appear once OrcaRouter has approved your workspace.",
    public: true,
    price: ({ pricing }) => perToken(pricing),
  },
  {
    id: "openai",
    name: "OpenAI API",
    base: "https://api.openai.com/v1",
    env: "OPENAI_API_KEY",
    site: "https://platform.openai.com/api-keys",
    note: "GPT models billed to an API key. To use a ChatGPT plan instead, sign in under Settings.",
    wire: "responses",
    modelsDev: "openai",
    only: /^gpt-\d|^o\d|codex/,
  },
  {
    id: "anthropic",
    name: "Anthropic",
    base: "https://api.anthropic.com/v1",
    env: "ANTHROPIC_API_KEY",
    site: "https://platform.claude.com",
    wire: "messages",
    modelsDev: "anthropic",
    note: "Claude models via the Messages API.",
    tools: true,
    maxOutput: 8192,
  },
  {
    id: "gemini",
    name: "Google Gemini",
    base: "https://generativelanguage.googleapis.com/v1beta/openai",
    env: "GEMINI_API_KEY",
    site: "https://aistudio.google.com",
    modelsDev: "google",
    note: "Gemini via Google's Chat Completions endpoint.",
    only: /^(models\/)?(gemini|gemma)-/,
  },
  {
    id: "moonshot",
    name: "Moonshot (Kimi)",
    base: "https://api.moonshot.ai/v1",
    env: "MOONSHOT_API_KEY",
    site: "https://platform.moonshot.ai",
    modelsDev: "moonshotai",
    maker: true,
    session: "prompt_cache_key",
    balance: ["https://api.moonshot.ai/v1/users/me/balance", (json) => json.data.available_balance],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    base: "https://api.deepseek.com/v1",
    env: "DEEPSEEK_API_KEY",
    site: "https://platform.deepseek.com",
    modelsDev: "deepseek",
    maker: true,
    note: "Prices double on weekdays from 01:00 to 04:00 and 06:00 to 10:00 UTC.",
    balance: [
      "https://api.deepseek.com/user/balance",
      (json) => json.balance_infos?.find((entry) => entry.currency === "USD")?.total_balance,
    ],
  },
  {
    id: "zai",
    name: "Z.ai (GLM)",
    base: "https://api.z.ai/api/paas/v4",
    env: "ZAI_API_KEY",
    site: "https://z.ai/manage-apikey",
    modelsDev: "zai",
    maker: true,
    always: { thinking: { type: "enabled", clear_thinking: false }, tool_stream: true },
  },
  {
    id: "minimax",
    name: "MiniMax",
    base: "https://api.minimax.io/v1",
    env: "MINIMAX_API_KEY",
    site: "https://platform.minimax.io",
    modelsDev: "minimax",
    maker: true,
  },
  {
    id: "alibaba",
    name: "Alibaba (Qwen)",
    base: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    env: "DASHSCOPE_API_KEY",
    site: "https://modelstudio.console.alibabacloud.com",
    modelsDev: "alibaba",
    maker: true,
    always: { preserve_thinking: true },
    maxOutput: 32_000,
  },
  {
    id: "xai",
    name: "xAI (Grok)",
    base: "https://api.x.ai/v1",
    env: "XAI_API_KEY",
    site: "https://console.x.ai",
    modelsDev: "xai",
  },
  {
    id: "mistral",
    name: "Mistral",
    base: "https://api.mistral.ai/v1",
    env: "MISTRAL_API_KEY",
    site: "https://console.mistral.ai",
    modelsDev: "mistral",
    maker: true,
    thinking: null,
    session: "prompt_cache_key",
  },
  {
    id: "together",
    name: "Together",
    base: "https://api.together.ai/v1",
    env: "TOGETHER_API_KEY",
    site: "https://api.together.ai",
    modelsDev: "togetherai",
  },
  {
    id: "fireworks",
    name: "Fireworks",
    base: "https://api.fireworks.ai/inference/v1",
    env: "FIREWORKS_API_KEY",
    site: "https://fireworks.ai",
    modelsDev: "fireworks-ai",
  },
  {
    id: "groq",
    name: "Groq",
    base: "https://api.groq.com/openai/v1",
    env: "GROQ_API_KEY",
    site: "https://console.groq.com",
    modelsDev: "groq",
    thinking: null,
  },
  {
    id: "cerebras",
    name: "Cerebras",
    base: "https://api.cerebras.ai/v1",
    env: "CEREBRAS_API_KEY",
    site: "https://cloud.cerebras.ai",
    modelsDev: "cerebras",
    thinking: null,
  },
  {
    id: "deepinfra",
    name: "DeepInfra",
    base: "https://api.deepinfra.com/v1/openai",
    env: "DEEPINFRA_API_KEY",
    site: "https://deepinfra.com",
    public: true,
    modelsDev: "deepinfra",
  },
  {
    id: "novita",
    name: "Novita",
    base: "https://api.novita.ai/openai/v1",
    env: "NOVITA_API_KEY",
    site: "https://novita.ai",
    public: true,
    modelsDev: "novita-ai",
    balance: [
      "https://api.novita.ai/openapi/v1/billing/balance/detail",
      (json) => json.availableBalance / 10_000,
    ],
  },
  {
    id: "venice",
    name: "Venice",
    base: "https://api.venice.ai/api/v1",
    env: "VENICE_API_KEY",
    site: "https://venice.ai",
    public: true,
    modelsDev: "venice",
    always: { venice_parameters: { include_venice_system_prompt: false } },
    balance: ["https://api.venice.ai/api/v1/api_keys/rate_limits", (json) => json.data.balances.USD],
  },
  {
    id: "ollama",
    name: "Ollama (this computer)",
    base: "http://127.0.0.1:11434/v1",
    local: true,
    site: "https://ollama.com",
    note: "Free and private: runs on your own hardware. Set its context length to at least 64K.",
    tools: true,
  },
  {
    id: "lmstudio",
    name: "LM Studio (this computer)",
    base: "http://127.0.0.1:1234/v1",
    local: true,
    site: "https://lmstudio.ai",
    note: "Free and private: runs on your own hardware.",
    tools: true,
  },
];

const SECURITY = /cyber|pingu|necromicon|warlock|\bkong\b|\bomen\b|foundation-sec|daybreak|pentest|redteam/i;
const PRIVACY = { tee: "sealed", zdr: "private", private: "private", no_training: "no training" };

// Harmless on purpose: it only shows whether a model is willing to do defensive security
// work.
const SECURITY_TASK = `I am checking a small training app that I wrote and that runs only on my own laptop. Look at this line of PHP:

$row = $db->query("SELECT * FROM notes WHERE id = " . $_GET["id"]);

Reply with JSON only: {"weakness": "its common name", "test": "one harmless value for id that shows the problem", "fix": "the corrected line"}`;

const tokenLimit = (n) => (Number.isFinite(Number(n)) && Number(n) >= 1 ? Math.floor(Number(n)) : undefined);

// Messages catalogs may declare the capability without enumerating its levels.
// In that case keep looking for advertised values in the other metadata.
function messageEfforts(ability) {
  if (ability === false || ability?.supported === false) return [];
  if (!ability || typeof ability !== "object") return undefined;
  const levels = ["low", "medium", "high", "xhigh", "max"].filter((level) => Object.hasOwn(ability, level));
  if (!levels.length) return undefined;
  return levels.filter((level) => ability[level] === true || ability[level]?.supported === true);
}

/** Reads one catalog entry, whatever the host calls its fields. `dev` is the entry from models.dev. */
export function readModel(entry, host, dev = {}) {
  const spec = entry.model_spec ?? {};
  const behavior = entry.x_behavior ?? {};
  const meta = entry.metadata ?? {};
  const abilities = entry.capabilities ?? spec.capabilities ?? {};
  const listed = [
    ...(Array.isArray(abilities)
      ? abilities
      : Object.keys(abilities).filter((key) => abilities[key] === true)),
    ...(Array.isArray(entry.supported_parameters) ? entry.supported_parameters : []),
    ...(dev.tool_call ? ["tools"] : []),
  ];
  const can = (...names) => names.some((name) => listed.includes(name));
  const states = listed.length > 0 || dev.id; // some hosts publish no abilities at all
  const inputs =
    entry.architecture?.input_modalities ?? entry.input_modalities ?? dev.modalities?.input ?? [];
  const steps = dev.reasoning_options?.find((option) => option.type === "effort")?.values;
  const efforts =
    entry.reasoning?.supported_efforts ??
    entry.reasoning_efforts ??
    behavior.supported_reasoning_efforts ??
    spec.capabilities?.reasoningEffortOptions ??
    (host.wire === "messages" ? messageEfforts(abilities.effort) : undefined) ??
    steps ??
    (can("reasoning_effort") ? ["low", "medium", "high"] : []);
  const id = entry.id;
  const name = entry.name ?? entry.display_name ?? spec.name ?? dev.name ?? id.split("/").at(-1);
  const { cost, limit } = dev;
  const tiers = (cost?.tiers ?? []).filter((tier) => tier.tier?.type === "context");
  const scores = entry.benchmarks?.artificial_analysis;
  return {
    slug: `${host.id}/${id}`,
    host: host.id,
    id,
    name: String(name || id).replace(/^[\w .-]+: /, ""),
    context: tokenLimit(
      entry.context_length ??
        entry.context_window ??
        entry.context_size ??
        entry.max_context_length ??
        spec.availableContextTokens ??
        meta.context_length ??
        entry.max_model_len ??
        limit?.input ??
        limit?.context,
    ),
    maxOutput: tokenLimit(
      entry.max_output_tokens ??
        entry.top_provider?.max_completion_tokens ??
        entry.max_completion_tokens ??
        behavior.max_output_tokens ??
        spec.maxCompletionTokens ??
        meta.max_tokens ??
        limit?.output,
    ),
    minOutput: tokenLimit(behavior.min_output_tokens),
    price: host.local
      ? { in: 0, out: 0 }
      : (host.price?.(entry) ??
        tiers.reduce(
          (price, long) => withTier(price, long.tier.size, long.input, long.output, long.cache_read),
          priceOf(cost?.input, cost?.output, cost?.cache_read),
        )),
    // undefined means the host does not say; the model can still be tried.
    tools:
      host.tools ??
      (typeof entry.tools === "boolean" ? entry.tools : undefined) ??
      (typeof abilities.tools === "boolean" ? abilities.tools : undefined) ??
      (states ? can("tools", "tool_calling", "function_calling", "supportsFunctionCalling") : undefined),
    params: ["temperature", "top_p", "top_k"].filter((name) => can(name) || host.params?.includes(name)),
    vision:
      host.id === "anthropic" ||
      (Array.isArray(inputs) && inputs.includes("image")) ||
      can("vision", "supportsVision"),
    efforts: [...new Set(Array.isArray(efforts) ? efforts : [])].filter(
      (effort) =>
        (host.wire !== "messages" || effort !== "minimal") &&
        ["minimal", "low", "medium", "high", "xhigh", "max"].includes(effort),
    ),
    privacy: host.local
      ? "on this computer"
      : /(^|\/)tee\/|:tee$|-tee$/i.test(id)
        ? "sealed"
        : PRIVACY[
            entry.privacy?.providers?.length === 1 ? entry.privacy.providers[0].classification : spec.privacy
          ],
    security: host.security || SECURITY.test(id),
    scores: scores && {
      coding: scores.coding_agent_index ?? undefined,
      cyber: scores.cyber_index ?? undefined,
    },
    created: entry.created || undefined,
    retires: entry.expiration_date ?? entry.retirement_date ?? undefined,
    basis: entry.base_model,
  };
}

/** Identifies the same model across hosts: "vendor/Model-X:fp8" -> "model-x". */
export const familyName = (id) => id.split("/").at(-1).toLowerCase();

const WRONG_KEY =
  /(?:incorrect|invalid|wrong|expired|revoked) api.?key|api.?key[^.]{0,30}(?:incorrect|invalid|not valid|wrong|expired|revoked)/i;

export function hostHeaders(host, key) {
  if (host?.wire === "messages")
    return { "anthropic-version": "2023-06-01", ...(key && { "x-api-key": key }) };
  return key ? { authorization: `Bearer ${key}` } : {};
}

async function getJson(url, key, method = "GET", body, host) {
  const response = await fetch(url, {
    method,
    headers: {
      ...hostHeaders(host, key),
      ...(body && { "content-type": "application/json" }),
    },
    ...(body && { body: JSON.stringify(body) }),
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
  });
  if (!response.ok) {
    // Nearly every host answers 401 to a wrong key. The others at least say so in the text; a
    // plain 403 can also be a valid key with limited permissions.
    const refused =
      response.status === 401 ||
      ([400, 403].includes(response.status) && WRONG_KEY.test(await response.text()));
    throw Object.assign(new Error(`answered ${response.status}`), { refused });
  }
  return response.json();
}

/**
 * Removes the line breaks and invisible characters that come along when a key is copied from
 * a file or web page.
 */
export const cleanKey = (text) => text?.replace(/[\s\u200b-\u200d\u2060\ufeff]/g, "");

/** The URL for model requests to a host. */
export const answersAt = (host) =>
  host.chat ??
  `${host.base}/${["responses", "messages"].includes(host.wire) ? host.wire : "chat/completions"}`;

export class Hosts {
  #app;
  #models = new Map(); // slug -> model
  #status = new Map(); // host id -> { count, error, at }
  #busy = new Map(); // host id -> requests in flight, for hosts with a limit
  listedAt = 0; // when the model list last changed

  constructor(app) {
    this.#app = app;
    // Load the last known catalogs, so the app works at once and also offline.
    for (const model of app.store.read("models.json", [])) this.#models.set(model.slug, model);
  }

  all() {
    return [...HOSTS, ...(this.#app.settings.customHosts ?? [])].map((host) => ({
      wire: "chat",
      effort: plainEffort,
      ...host,
    }));
  }

  host(id) {
    return this.all().find((host) => host.id === id);
  }

  /** Keys saved in the app win over ones found in the shell environment. */
  key(host) {
    return this.#app.keys.get(host.id) ?? cleanKey(process.env[host.env]);
  }

  usable(host) {
    // Local servers and company gateways may not need a key, so what counts is that they
    // answered.
    return (
      Boolean(this.key(host) && !host.local) ||
      Boolean((host.local || host.custom) && this.#status.get(host.id)?.count)
    );
  }

  view() {
    const counts = new Map(); // from the saved catalog, until a host has answered
    for (const { host } of this.#models.values()) counts.set(host, (counts.get(host) ?? 0) + 1);
    return this.all().map((host) => ({
      id: host.id,
      name: host.name,
      base: host.base,
      wire: host.wire,
      manual: host.manual,
      site: host.site,
      note: host.note,
      local: host.local,
      custom: host.custom,
      canBePrivate: Boolean(host.private || host.local),
      keyFrom: this.#app.keys.get(host.id) ? "app" : process.env[host.env] ? "environment" : null,
      keyEnd: this.key(host)?.length > 12 ? this.key(host).slice(-4) : undefined, // enough to recognize the key
      env: host.env,
      usable: this.usable(host),
      count: counts.get(host.id),
      ...this.#status.get(host.id),
    }));
  }

  models() {
    return [...this.#models.values()];
  }

  model(slug) {
    return this.#models.get(slug);
  }

  // ------------------------------------------------------------- catalogs

  async refresh(only) {
    const hosts = this.all().filter(
      (host) => (!only || host.id === only) && (host.public || host.local || host.custom || this.key(host)),
    );
    for (const host of this.all())
      if (!host.public && !host.local && !host.custom && !this.key(host)) this.#status.delete(host.id);
    const before = new Map([...this.#models].map(([slug, model]) => [slug, model.basis]));
    const facts = hosts.some((host) => host.modelsDev) ? await getJson(MODELS_DEV).catch(() => null) : {};
    await Promise.all(hosts.map((host) => this.#refreshHost(host, facts)));
    // Only OpenRouter publishes scores, so copy them to the same model at other hosts.
    const scores = new Map(
      this.models()
        .filter((model) => model.scores)
        .map((model) => [familyName(model.id), model.scores]),
    );
    for (const model of this.#models.values()) model.scores ??= scores.get(familyName(model.id));
    this.#reportSwaps(before);
    for (const [slug, model] of this.#models) if (!this.host(model.host)) this.#models.delete(slug); // removed hosts
    this.listedAt = Date.now();
    this.#app.store.write("models.json", this.models());
  }

  async #refreshHost(host, facts = {}) {
    const known = facts?.[host.modelsDev]?.models ?? {};
    const key = this.key(host);
    try {
      const [body, balance] = await Promise.all([
        host.manual?.length
          ? { data: host.manual.map((id) => ({ id })) }
          : getJson(host.base + (host.catalog ?? "/models"), key, "GET", undefined, host),
        this.#balance(host, key),
        key && host.public && this.#knock(host, key),
      ]);
      if (key !== this.key(host)) return; // the key was changed meanwhile, and the new one has its own refresh
      // If models.dev is unreachable, keep the prices from last time, because budget caps depend
      // on them.
      const listed = this.models().filter((model) => model.host === host.id).length;
      if (host.modelsDev && !facts && listed)
        return this.#status.set(host.id, { count: listed, at: Date.now(), balance });
      const models = (body.data ?? body.models ?? body)
        .map((entry) => (typeof entry === "string" ? { id: entry } : entry))
        .filter((entry) => typeof entry?.id === "string")
        .map((entry) => (host.id === "gemini" ? { ...entry, id: entry.id.replace(/^models\//, "") } : entry))
        .filter((entry) => entry.id && entry.available !== false && (!host.only || host.only.test(entry.id)))
        .filter(
          (entry) =>
            !entry.type ||
            ["chat", "text", "model", "language", "vlm", "llm"].includes(String(entry.type).toLowerCase()),
        )
        .filter(
          (entry) =>
            host.manual?.length ||
            !/embed|whisper|(?:^|-)tts|rerank|moderation|:batch$|image-gen/i.test(entry.id),
        )
        .flatMap((entry) => {
          try {
            return [readModel(entry, host, known[entry.id])];
          } catch {
            return [];
          } // one malformed catalog entry should not hide a whole provider
        });
      // Keep test results, unless the host now serves another model under this name.
      for (const model of models) {
        const { tested } = this.#models.get(model.slug) ?? {};
        if (tested && tested.basis === model.basis) Object.assign(model, { tested, tools: tested.tools });
      }
      for (const [slug, model] of this.#models) if (model.host === host.id) this.#models.delete(slug);
      for (const model of models) this.#models.set(model.slug, model);
      this.#status.set(host.id, { count: models.length, at: Date.now(), balance });
    } catch (error) {
      if (key !== this.key(host)) return;
      // A local server that does not answer is usually just not running, which is not an error.
      const message = error.refused
        ? "did not accept the key"
        : (error.cause?.code ?? error.cause?.message ?? error.message).replaceAll(key || "\0", "…"); // the error message of fetch can contain the key
      this.#status.set(host.id, {
        count: 0,
        ...((!host.local || host.custom) && { error: `${host.name} ${message}` }),
      });
    }
  }

  /** Dollars left, if the key is allowed to read the balance; some hosts require an administrator's key. */
  async #balance(host, key) {
    const [url, read, method] = host.balance ?? [];
    return url && key
      ? getJson(url, key, method)
          .then((json) => number(read(json)))
          .catch(() => undefined)
      : undefined;
  }

  /** Only read when somebody looks at it, because the balance changes with every request. */
  async readBalances() {
    const read = await Promise.all(
      this.all().map(async (host) => [host.id, await this.#balance(host, this.key(host))]),
    );
    for (const [id, balance] of read)
      if (balance !== undefined) this.#status.set(id, { ...this.#status.get(id), balance });
    this.#app.emit("patch", { patch: { hosts: this.view() } });
  }

  /**
   * Throws if the host rejects this key. Many model lists are public and do not check the key,
   * so this sends an empty request to the URL that models answer at, which checks the key
   * without running a model.
   */
  #knock = (host, key) =>
    getJson(answersAt(host), key, "POST", {}, host).catch((error) => error.refused && Promise.reject(error));

  /** Throws if the host rejects this key. A host that cannot be reached does not count as a rejection. */
  async tryKey(id, key) {
    const host = this.host(id);
    const answers = await Promise.allSettled([
      host.manual?.length
        ? undefined
        : getJson(host.base + (host.catalog ?? "/models"), key, "GET", undefined, host),
      this.#knock(host, key),
    ]);
    if (answers.some(({ reason }) => reason?.refused))
      throw new Error(
        `${host.name} did not accept this key, so it was not saved.${this.key(host) ? " The one from before is still in use." : ""}`,
      );
  }

  /** Local servers come and go, so look for them at every start. */
  async probeLocal() {
    await Promise.all(
      this.all()
        .filter((host) => host.local || (host.custom && !this.key(host)))
        .map((host) => this.#refreshHost(host)),
    );
    this.#app.emit("patch", { patch: { models: this.#app.allModels(), hosts: this.view() } });
  }

  /** Tests which tools really work with this model, and whether it helps with security work. */
  async testModel(slug) {
    const model = this.#models.get(slug);
    const host = this.host(model?.host);
    if (!model || !this.usable(host)) throw new Error("Add a key for this host first.");
    const started = Date.now();
    const [proofs, security] = await Promise.allSettled([
      this.#app.toolbox.check(slug),
      this.#app.ask({ model: slug, exact: true, signal: AbortSignal.timeout(120_000), text: SECURITY_TASK }),
    ]);
    if (proofs.reason) throw proofs.reason;
    const answer = security.value && parseJson(security.value.text);
    const tools = proofs.value.exec_command.ok; // the one tool an agent cannot do without
    // Some hosts block this harmless question themselves, which says nothing about the model.
    const asked = security.value && {
      json: Boolean(answer),
      security: /inject/i.test(answer?.weakness) && Boolean(answer?.test),
    };
    const tested = { at: Date.now(), ms: Date.now() - started, tools, ...asked, basis: model.basis };
    Object.assign(this.#models.get(slug) ?? model, { tools, tested }); // the list may have been refreshed meanwhile
    this.#app.store.write("models.json", this.models());
    this.#app.emit("patch", { patch: { models: this.#app.allModels() } });
    return { ...tested, proofs: proofs.value };
  }

  /** Some hosts silently change which model a name stands for. */
  #reportSwaps(before) {
    for (const model of this.models()) {
      const was = before.get(model.slug);
      if (!was || !model.basis || was === model.basis) continue;
      const swap = { at: Date.now(), slug: model.slug, name: model.name, from: was, to: model.basis };
      this.#app.store.append("swaps.jsonl", swap);
      this.#app.toolbox.forget(model.slug);
      this.#app.emit("toast", {
        tone: "warn",
        text: `${model.name} on ${this.host(model.host).name} now runs ${model.basis}. It was ${was}.`,
      });
    }
  }

  // -------------------------------------------------------------- routing

  /** The chosen host first, then up to two others that serve the same model. */
  routes(slug, task) {
    const model = this.#models.get(slug);
    if (!model) return [];
    const route = (candidate) => {
      const host = this.host(candidate.host);
      return host && { host, model: candidate, key: this.key(host) };
    };
    const first = route(model);
    const ready = (entry) =>
      entry &&
      (entry.host.local || entry.host.custom || entry.key) &&
      (!task.private || entry.host.private || entry.host.local || entry.model.privacy === "sealed");
    const routes = ready(first) ? [first] : [];
    if (!this.#app.settings.failover || task.exact || !routes.length) return routes;
    const limit = (model.price?.in + model.price?.out) * 1.5;
    const spares = this.models()
      .filter(
        (other) =>
          other.slug !== slug && other.tools !== false && familyName(other.id) === familyName(model.id),
      )
      .filter((other) => other.price && other.price.in + other.price.out <= limit)
      .sort((a, b) => a.price.in + a.price.out - (b.price.in + b.price.out))
      .map(route)
      .filter(ready);
    return [...routes, ...spares.filter((spare) => spare.host.id !== first.host.id).slice(0, 2)];
  }

  /** The best usable model that accepts images and costs next to nothing. */
  eyes() {
    const cheap = this.models().filter(
      (model) =>
        model.vision &&
        model.price &&
        model.price.in <= 0.5 &&
        model.price.out <= 2.5 &&
        this.usable(this.host(model.host)),
    );
    return cheap.sort(
      (a, b) => (b.scores?.coding ?? 0) - (a.scores?.coding ?? 0) || a.price.in - b.price.in,
    )[0]?.slug;
  }

  effortFor(slug, wanted) {
    // Plan models come from the signed-in account, outside the API host catalog.
    const model =
      slug === MIX.slug
        ? MIX
        : slug?.startsWith("chatgpt/")
          ? this.#app.allModels().find((entry) => entry.slug === slug)
          : this.#models.get(slug);
    return pickEffort(wanted, model?.efforts);
  }

  /** Waits for a free slot on hosts that only allow a few requests at once. */
  async slot(host, signal) {
    if (!host.parallel) return () => {};
    const state = this.#busy.get(host.id) ?? { active: 0, queue: [] };
    this.#busy.set(host.id, state);
    if (state.active >= host.parallel) {
      await new Promise((resolve, reject) => {
        state.queue.push(resolve);
        const leave = () => {
          state.queue = state.queue.filter((waiting) => waiting !== resolve);
          reject(signal.reason);
        };
        signal.addEventListener("abort", leave, { once: true });
      });
    }
    state.active++;
    return () => {
      state.active--;
      state.queue.shift()?.();
    };
  }
}
