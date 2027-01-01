// Examples for training your own model: whole conversations with every tool call and its
// result, exactly as the model saw them, in the common chat format (one JSON object with
// "messages" and "tools" per line).
//
// Off by default. Only answers of models whose terms allow it are kept, and nothing from
// security engagements or private tasks.
import { createHash } from "node:crypto";
import { toChat } from "./translate.mjs";
import { withoutPictures } from "./tuning.mjs";

const WEEK = 7 * 24 * 60 * 60_000;
const DIR = "training";
const TERMS = `${DIR}/terms.json`;

export class Training {
  #app;
  #asking = new Map(); // slug -> promise of a lookup in progress

  constructor(app) {
    this.#app = app;
  }

  /** Whether the answers of this model may be used to train another one. -> { allowed, why, source } */
  terms(slug) {
    const known = this.#app.store.read(TERMS, {})[slug];
    if (known && Date.now() - known.at < WEEK) return known;
    if (!this.#asking.has(slug))
      this.#asking.set(
        slug,
        this.#look(slug).finally(() => this.#asking.delete(slug)),
      );
    return this.#asking.get(slug);
  }

  async #look(slug) {
    const { hosts, store } = this.#app;
    const model = hosts.model(slug);
    const host = hosts.host(model?.host);
    const found = await this.#ask(model, host).catch(() => ({
      allowed: false,
      why: `${host?.name ?? "The host"} could not be asked about its terms.`,
      isPassing: true,
    }));
    const { isPassing, ...terms } = { ...found, at: Date.now() };
    if (!isPassing) store.write(TERMS, { ...store.read(TERMS, {}), [slug]: terms });
    return terms;
  }

  async #ask(model, host) {
    if (host?.id !== "nanogpt")
      return {
        allowed: false,
        why: `${host?.name ?? "This host"} does not publish whether its answers may train other models.`,
      };
    const response = await fetch(
      `https://api.nano-gpt.com/api/models/${encodeURIComponent(model.id)}/providers`,
      { signal: AbortSignal.timeout(15_000) },
    );
    if (!response.ok) throw new Error(`answered ${response.status}`);
    const { providers = [] } = await response.json();
    // The next request can go to any of these providers, so all of them have to allow it.
    const policies = providers.map((provider) => provider.distillationPolicy ?? {});
    const against = policies.find(({ status }) => status !== "allowed");
    if (!policies.length) return { allowed: false, why: "NanoGPT has no terms on record for this model." };
    const { label = "Not known to be allowed", note = "", sourceUrl } = against ?? policies[0];
    return { allowed: !against, why: `${label}. ${note}`.trim(), source: sourceUrl };
  }

  /**
   * Called after every answer, which is in `items`. The newest state of a conversation
   * replaces the previous one.
   */
  async keep({ threadId, model, input, tools, items }) {
    const { settings, tasks, shield, store } = this.#app;
    const task = settings.training && tasks.taskFor(threadId);
    if (!task || task.exact || task.engagementId || task.private) return;
    if (!(await this.terms(model)).allowed || tasks.taskFor(threadId) !== task) return;
    const seen = shield.maskInput([...input, ...items]);
    // The conversation starts over after a summary, so store that part as a separate example.
    const summary = input.find((item) => item.type === "compaction")?.encrypted_content;
    const part = summary ? createHash("sha256").update(summary).digest("hex").slice(0, 8) : "start";
    const { request } = toChat({ ...withoutPictures({ input: seen, tools }), model });
    store.write(`${DIR}/${task.id}-${tasks.laneFor(threadId).key}-${part}.json`, {
      at: Date.now(),
      task: task.id,
      model,
      messages: request.messages,
      tools: request.tools ?? [],
    });
  }

  #examples() {
    return this.#app.store
      .names(DIR)
      .filter((name) => name.endsWith(".json") && name !== "terms.json")
      .map((name) => this.#app.store.read(`${DIR}/${name}`));
  }

  /** Filters out tasks that failed or were stopped or undone, and answers that the user rated as bad. */
  #isGood() {
    const bad = new Set(
      this.#app.store
        .lines("ratings.jsonl")
        .filter(({ good }) => !good)
        .map(({ taskId, model }) => `${taskId} ${model}`),
    );
    const runs = Map.groupBy(this.#app.modes.history(true), (run) => run.taskId);
    return ({ task, model }) =>
      !bad.has(`${task} ${model}`) &&
      !(runs.get(task) ?? []).some((run) => run.undone || ["failed", "stopped"].includes(run.status));
  }

  view() {
    const isGood = this.#isGood();
    const all = this.#examples();
    return {
      total: all.length,
      good: all.filter(isGood).length,
      models: [...new Set(all.map(({ model }) => model))],
      terms: this.#app.store.read(TERMS, {}),
    };
  }

  /**
   * -> one example per line. `thinking` includes the model's thinking, which some training
   * tools want and others reject.
   */
  text({ thinking = false, all = false } = {}) {
    const isGood = this.#isGood();
    const plain = ({ reasoning_content: thought, reasoning_details: _signed, ...message }) => ({
      ...message,
      ...(thinking && thought && { reasoning_content: thought }),
    });
    const lines = this.#examples()
      .filter((example) => all || isGood(example))
      .map(({ messages, tools }) => JSON.stringify({ messages: messages.map(plain), tools }));
    return lines.length ? `${lines.join("\n")}\n` : "";
  }

  clear() {
    const terms = this.#app.store.read(TERMS, {});
    this.#app.store.remove(DIR);
    this.#app.store.write(TERMS, terms);
  }
}
