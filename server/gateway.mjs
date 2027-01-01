// All model traffic leaves this machine through here. The engine talks to this gateway; the
// gateway holds the API keys, checks the request, picks a host, translates if needed, meters
// the cost, and streams the answer back.
import http from "node:http";
import https from "node:https";
import { setTimeout as sleep } from "node:timers/promises";
import {
  LOOP_NUDGE,
  LOOP_STOP,
  countMasked,
  flagInjections,
  loopNudge,
  repeatCount,
  roughTokens,
  startsStep,
  xray,
} from "./guards.mjs";
import { compactHistory, handoff, JoinedAnswer, limited, textHistory } from "./continuation.mjs";
import { answersAt, hostHeaders } from "./hosts.mjs";
import { fromMessages, toMessages } from "./messages.mjs";
import { foldOld } from "./recall.mjs";
import { ChatStream, SILENCE_MS, readEvents, toChat, toUsage, toolNames } from "./translate.mjs";
import {
  askForSummary,
  compactionSink,
  isCompaction,
  pickEffort,
  shortenResults,
  spellOutCompaction,
  tune,
  withoutPictures,
} from "./tuning.mjs";

const KEEP_ALIVE_MS = 15_000;
const USAGE_WAIT_MS = 3000;
// Each request gets up to this many tokens. One answer can span multiple requests.
const DEFAULT_MAX_OUTPUT = 64_000;
const MIN_USEFUL_OUTPUT = 4000; // a shorter answer is mostly thinking, and a waste of money

/** Ends the turn at once and shows `message` to the user. The engine does not retry it. */
export class Stop extends Error {
  code = "inference_hook_denied";
}

/** Used instead of fetch(), which gives up after five minutes of silence; reasoning models need longer. */
export function post(url, headers, body, signal) {
  return new Promise((resolve, reject) => {
    const { request } = url.startsWith("https:") ? https : http;
    const outgoing = request(
      url,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        signal,
      },
      resolve,
    );
    outgoing.on("error", reject);
    outgoing.setSocketKeepAlive(true, 60_000); // detects a connection that was lost while a laptop slept
    outgoing.setTimeout(SILENCE_MS, () => outgoing.destroy(new Error("nothing came for half an hour.")));
    outgoing.end(JSON.stringify(body));
  });
}

async function readText(stream, limit = Infinity) {
  let text = "";
  for await (const chunk of stream.setEncoding("utf8")) {
    text += chunk;
    if (text.length > limit) break;
  }
  return text;
}

/** With tiered pricing, a long prompt moves the whole request to a higher price. */
const rate = (price, input) => price?.tiers?.findLast((tier) => input > tier.above) ?? price;

/** Cost of a request in US dollars. Prices are per million tokens. */
export function costOf(price, { input, cached, output }) {
  const p = rate(price, input);
  if (!p) return undefined;
  return ((input - cached) * p.in + cached * (p.cached ?? p.in) + output * p.out) / 1e6;
}

/** Turns a host's error into a message that tells the user what to do. */
export function explainFailure(status, text, host, retryAfter) {
  let detail = text;
  try {
    const json = JSON.parse(text);
    detail = json.error?.message ?? json.message ?? json.msg ?? json.error ?? text;
  } catch {
    // Some hosts answer with HTML or plain text.
  }
  detail = String(typeof detail === "string" ? detail : JSON.stringify(detail))
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .slice(0, 300);
  const stop = (message, retry = false) => ({
    code: "inference_hook_denied",
    message,
    retry,
  });
  if (
    [400, 413, 422].includes(status) &&
    /context.{0,20}(length|window|limit|size)|(prompt|input).{0,40}(too long|exceed|length should)|maximum prompt length|`inputs` tokens|model token limit/i.test(
      text,
    )
  ) {
    return { code: "context_length_exceeded", message: detail, retry: false };
  }
  if (status === 401) {
    return stop(`${host.name} did not accept your API key. Change it under Models and keys. (${detail})`);
  }
  if (status === 402 && !(retryAfter > 0)) {
    return stop(
      `Your ${host.name} balance does not cover this request. Top it up or pick another host. (${detail})`,
      true,
    );
  }
  if (status === 404) {
    return stop(`${host.name} does not offer this model right now. (${detail})`, true);
  }
  if ([402, 408, 409, 425, 429].includes(status) || status >= 500) {
    return {
      code: "rate_limit_exceeded", // the only code for which the engine respects the wait time
      message:
        `${host.name} is busy or having trouble (${status}). ${detail}` +
        ` Please try again in ${retryAfter > 0 ? retryAfter : 5}s.`,
      retry: true,
    };
  }
  return stop(`${host.name} refused the request (${status}). ${detail}`);
}

/** The maximum output size that the remaining budget can pay for. */
export function affordableOutput({ left, price, inputTokens, limit }) {
  if (left == null || !price) return limit;
  const p = rate(price, inputTokens);
  const forOutput = left - (inputTokens * p.in) / 1e6;
  if (forOutput <= 0) return 0;
  return p.out ? Math.min(limit, Math.floor((forOutput * 1e6) / p.out)) : limit;
}

const dear = new Set(); // models that turned out to have no cheaper route at a host

function buildRequest(route, body, maxOutput, { isPrivate, economy }) {
  const { host, model } = route;
  // A spare host, or the other model of a pair, may offer different effort levels.
  const effort = body.reasoning?.effort && pickEffort(body.reasoning.effort, model.efforts);
  const extra = {
    ...host.always,
    ...(isPrivate ? host.private : economy && !dear.has(model.slug) && host.economy),
  };
  if (host.wire === "responses") {
    // Codex adds install, session and turn ids; third parties don't need them.
    const { client_metadata, reasoning, ...rest } = body;
    if (!rest.tools?.length) {
      delete rest.tools;
      delete rest.tool_choice;
      delete rest.parallel_tool_calls;
    }
    rest.input = rest.input.filter((item) => !item.encrypted_content?.startsWith("gw1:")); // OpenAI rejects reasoning it did not write
    return {
      url: answersAt(host),
      payload: {
        ...rest,
        ...extra,
        ...(effort && { reasoning: { ...reasoning, effort } }),
        model: model.id,
        max_output_tokens: maxOutput,
      },
    };
  }
  const { request, tools } = toChat({ ...body, model: model.slug });
  const payload = {
    ...tune(request, { host, model, maxOutput, effort, session: body.prompt_cache_key }),
    ...extra,
  };
  return { url: answersAt(host), payload: host.wire === "messages" ? toMessages(payload) : payload, tools };
}

/**
 * ctx.routes(slug, task) -> [{ host, model, key }], best first
 * ctx.taskFor(threadId) -> { id, cap, spent, kept, rest, left, private, mix }; `kept` is
 * reserved for a later step, `left` is the fair share of this one
 * ctx.askForBudget(threadId, signal) -> whether the cap was raised
 * ctx.slot(host, signal) -> release(), for hosts that limit parallel requests
 * ctx.hold(taskId, dollars) -> release(), reserves budget while an answer is being written
 * ctx.moneyBack(taskId, signal) -> whether another answer just released its reserved budget
 * ctx.pickTools(threadId, specs) -> the tools this conversation may use now
 * ctx.folded(threadId, Map) receives the full text of old results that were shortened
 * ctx.answered({ … }) receives every finished step, for training.mjs
 * ctx.record(entry), ctx.sawCall(item), ctx.emit(type, data), ctx.shield, ctx.settings
 */
export function createGateway(ctx) {
  return async function gateway(req, res) {
    const body = JSON.parse(await readText(req));
    const threadId = req.headers["thread-id"];
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    // Slow models can think for minutes, and the engine closes a silent connection.
    const keepAlive = setInterval(() => send({ type: "response.in_progress" }), KEEP_ALIVE_MS);
    try {
      await answer(ctx, { body, threadId, send, signal: abort.signal });
    } catch (error) {
      if (abort.signal.aborted) return;
      const { code = "server_error", message } = error;
      send({ type: "response.failed", response: { error: { code, message } } });
    } finally {
      clearInterval(keepAlive);
      res.end();
    }
  };
}

/**
 * Asks one short question outside any conversation, with the same keys, limits and metering.
 * -> { text, call }. `exact` keeps it on the chosen host.
 */
export async function askOnce(
  ctx,
  { model, effort, threadId, instructions, text, images = [], tools = [], signal, exact },
) {
  const message = (role, content) => ({
    type: "message",
    role,
    content: [{ type: "input_text", text: content }],
  });
  const input = [...(instructions ? [message("developer", instructions)] : []), message("user", text)];
  input.at(-1).content.push(...images.map((image_url) => ({ type: "input_image", image_url })));
  const body = { model, tools, input, stream: true, store: false, ...(effort && { reasoning: { effort } }) };
  const result = { text: "" };
  const send = (event) => {
    // There is no engine watching for a terminal error on a one-off question.
    // A partial reply from a failed or filtered request is not an answer.
    if (["response.failed", "response.incomplete", "error"].includes(event.type)) {
      const failure = event.response?.error ?? event.error ?? event;
      throw new Stop(
        failure.message ?? event.response?.incomplete_details?.reason ?? "The host did not finish its reply.",
      );
    }
    if (event.type === "response.output_text.delta") result.text += event.delta;
    if (event.type === "response.output_item.done" && event.item.type === "function_call")
      result.call = event.item;
  };
  const routes = (...args) => ctx.routes(...args).slice(0, exact ? 1 : undefined);
  // The engine retries its own requests; these have to be retried here.
  for (let left = 3; ; left--) {
    try {
      await answer(
        { ...ctx, routes, emit() {}, folded() {}, answered() {} },
        { body, threadId, send, signal },
      );
      break;
    } catch (error) {
      if (!left || error.code === "inference_hook_denied") throw error;
      Object.assign(result, { text: "", call: undefined });
      await sleep(5000, undefined, { signal });
    }
  }
  signal.throwIfAborted();
  return result;
}

/** Which of the two models is next in take-turns mode. A retry goes to the same one. */
export const whoseTurn = (models, input) => models[input.filter(startsStep).length % models.length];

async function answer(ctx, { body, threadId, send, signal }) {
  let task = ctx.taskFor(threadId);
  if (body.model === "mix") body = { ...body, model: whoseTurn(task.mix, body.input) };
  const original = body;
  const compacting = isCompaction(original.input);
  const sink = compacting ? compactionSink(send) : send;
  const joined = new JoinedAnswer();
  const compatible = new Map(); // learned wire options, shared by every part of this answer
  for (;;) {
    signal.throwIfAborted();
    const window = await answerPart(ctx, {
      body,
      threadId,
      send: sink,
      signal,
      joined,
      compatible,
      compacting,
    });
    if (!joined.interrupted || signal.aborted) return;
    if (joined.stalled)
      throw new Stop(
        "The provider repeatedly returned no new text. Try a model with a larger output limit or lower reasoning effort.",
      );
    ctx.emit("continuing", { threadId, count: joined.count, model: body.model, compacting });
    body = {
      ...original,
      input: handoff(spellOutCompaction(original.input), joined.text, window, joined.empty),
      ...(joined.empty && original.reasoning && { reasoning: { ...original.reasoning, effort: "low" } }),
    };
  }
}

async function answerPart(ctx, { body, threadId, send, signal, joined, compatible, compacting }) {
  let task = ctx.taskFor(threadId);
  const routes = ctx.routes(body.model, task);
  if (!routes.length) {
    throw new Stop(
      task.private
        ? `Private routing is on, and the host of "${body.model}" does not promise to keep nothing. Choose a model from another host, or turn private routing off.`
        : `No key for the host of "${body.model}". Add one under Models and keys.`,
    );
  }

  const visible = (model, request) => (model.vision ? request : withoutPictures(request));
  const primary = routes[0].model;
  body = visible(primary, {
    ...body,
    tools: primary.tools === false && !task.exact ? [] : ctx.pickTools(threadId, body.tools),
  });
  let input = ctx.settings.maskSecrets ? ctx.shield.maskInput(body.input) : body.input;
  input = spellOutCompaction(input);
  const checked = flagInjections(input);
  input = checked.input;
  const repeats = repeatCount(input);
  const fold =
    threadId && ctx.settings.foldResults !== false
      ? foldOld(input, { window: routes[0].model.context })
      : { input, saved: 0 };
  input = fold.input;
  if (fold.folded) ctx.folded(threadId, fold.folded);
  const size = xray({ ...body, input });
  const tellContext = (tools) =>
    ctx.emit("context", {
      threadId,
      ...size,
      model: routes[0].model.slug,
      tools: toolNames(tools), // only those that are sent with this step
      window: routes[0].model.context,
      masked: ctx.settings.maskSecrets ? countMasked(input) : 0,
      ...(fold.saved > 0 && { folded: { count: fold.folded.size, saved: fold.saved } }),
      flagged: checked.flagged,
      repeats,
    });
  tellContext(body.tools);
  if (repeats >= LOOP_STOP) {
    throw new Stop(
      `Stopped a loop: the model made the same call ${repeats} times and got the same result every time. Tell it what to try instead, or switch model.`,
    );
  }
  if (repeats >= LOOP_NUDGE) input = [...input, loopNudge(repeats)];

  const inputTokens = Object.values(size.parts).reduce((a, b) => a + b, 0);
  // Audn raises a smaller limit to its own minimum, and charges for it.
  const pays = (left, { price, minOutput }) =>
    affordableOutput({ left, price, inputTokens, limit: Infinity }) >=
    Math.max(MIN_USEFUL_OUTPUT, minOutput ?? 0);
  while (!pays(task.rest, routes[0].model)) {
    const freed = await ctx.moneyBack(task.id, signal);
    if (!freed && task.kept)
      throw new Stop(
        "This step has used up its share of the budget. The rest is kept for checking the findings.",
      );
    const more = freed || (await ctx.askForBudget(threadId, signal));
    if (signal.aborted) return;
    if (!more) break;
    task = ctx.taskFor(threadId);
  }
  // A spare host must be able to take over this conversation as it is.
  const fits = ({ context, vision }) =>
    inputTokens * 1.2 < (context || 128_000) && (vision || !size.parts.images);
  let most = Infinity; // max output, lowered once a host has complained
  let longest = 40_000; // max characters of one result; the engine already cuts them at this length
  let tools = body.tools;
  let historyRoom = Infinity;
  let failure;
  // Keep the most useful error: the engine only retries if that can help, so a temporary
  // failure wins over a permanent one.
  const remember = (refused) => {
    if (!failure || (failure.code === "inference_hook_denied" && refused.code !== "inference_hook_denied"))
      failure = refused;
  };
  for (let i = 0; i < routes.length; i++) {
    const route = routes[i];
    const { host, model, key } = route;
    if (i && !fits(model)) continue;
    if (task.cap != null && !model.price) {
      failure ??= new Stop(
        `${host.name} lists no price for ${model.name}, so the budget cap cannot be kept. Remove the cap or choose another model.`,
      );
      continue;
    }
    const maxOutput = affordableOutput({
      left: pays(task.left, model) ? task.left : task.rest, // too little to share, so first come, first served
      price: model.price,
      inputTokens,
      limit: Math.min(
        model.maxOutput || Infinity,
        host.maxOutput ?? DEFAULT_MAX_OUTPUT,
        most,
        model.context
          ? Math.max(model.minOutput || 256, Math.floor(model.context - inputTokens - 256))
          : Infinity,
      ),
    });
    if (!pays(task.rest, model)) {
      failure ??= new Stop(
        `Budget cap reached: $${task.spent.toFixed(2)} of $${task.cap.toFixed(2)} is spent, and the next step would go over. Raise the cap to continue.`,
      );
      continue;
    }
    const cut = longest < 40_000 || Number.isFinite(historyRoom);
    const flags = compatible.get(model.slug) ?? new Set();
    compatible.set(model.slug, flags);
    const asText = !task.exact && (model.tools === false || flags.has("text"));
    const reduced = cut ? shortenResults(input, longest) : input;
    const outgoing = Number.isFinite(historyRoom) ? compactHistory(reduced, historyRoom) : reduced;
    const request = buildRequest(
      route,
      visible(model, {
        ...body,
        tools: asText ? [] : tools,
        input: asText ? textHistory(outgoing) : outgoing,
      }),
      maxOutput,
      { isPrivate: task.private, economy: ctx.settings.economy },
    );
    if (flags.has("stream_options")) delete request.payload.stream_options;
    if (flags.has("reasoning_effort")) delete request.payload.reasoning_effort;
    if (flags.has("output_config")) delete request.payload.output_config;
    if (flags.has("max_completion_tokens")) {
      request.payload.max_completion_tokens = request.payload.max_tokens;
      delete request.payload.max_tokens;
    }
    if (flags.has("stream")) {
      request.payload.stream = false;
      delete request.payload.stream_options;
    }
    const letGo = ctx.hold(
      task.id,
      costOf(model.price, { input: inputTokens, cached: 0, output: maxOutput }) ?? 0,
    );
    let release = () => {};
    try {
      release = await ctx.slot(host, signal);
      const started = Date.now();
      let upstream;
      try {
        upstream = await post(request.url, hostHeaders(host, key), request.payload, signal);
      } catch (error) {
        if (signal.aborted) {
          // The host was already processing the request, and charges for it.
          return ctx.record({
            at: started,
            taskId: task.id,
            threadId,
            host: host.id,
            model: model.slug,
            input: inputTokens,
            cached: 0,
            output: 0,
            cost: costOf(model.price, { input: inputTokens, cached: 0, output: 0 }),
            ms: Date.now() - started,
            estimated: true,
          });
        }
        remember({
          code: "server_error",
          message: `Could not reach ${host.name}: ${error.message}`,
        });
        continue;
      }
      if (upstream.statusCode !== 200) {
        const said = await readText(upstream, 4000);
        if (/encrypted.content/i.test(said) && input.some((item) => item.type === "reasoning")) {
          // Encrypted reasoning can only be read by the account that wrote it, so retry without it.
          input = input.filter((item) => item.type !== "reasoning");
          i--;
          continue;
        }
        if (
          upstream.statusCode === 400 &&
          ctx.settings.economy &&
          host.economy &&
          !task.private &&
          !dear.has(model.slug)
        ) {
          dear.add(model.slug); // no provider of this model has a cheaper route
          i--;
          continue;
        }
        if (
          host.wire === "responses" &&
          /\b(?:custom|namespace)\b/.test(said) &&
          tools?.some((tool) => tool.type !== "function")
        ) {
          // Some hosts only accept function tools. Edits then go through exec_command.
          tools = tools.filter((tool) => tool.type === "function");
          tellContext(tools);
          i--;
          continue;
        }
        // Retry only explicit incompatibilities, once per optional parameter on each host.
        if (
          [400, 422].includes(upstream.statusCode) &&
          /unsupported|not supported|does not support|unknown (?:field|parameter)|unrecognized|not permitted|not available|use .{0,5}max_completion_tokens/i.test(
            said,
          )
        ) {
          const payload = request.payload;
          const adjust = [
            [payload.output_config?.effort && /output_config|\beffort\b/i.test(said), "output_config"],
            [payload.stream_options && /stream_options/i.test(said), "stream_options"],
            [payload.reasoning_effort && /reasoning_effort/i.test(said), "reasoning_effort"],
            [
              host.wire === "chat" && payload.max_tokens && /max_completion_tokens/i.test(said),
              "max_completion_tokens",
            ],
            [payload.stream && /\bstream(?:ing)?\b/i.test(said), "stream"],
            [
              !task.exact &&
                payload.tools?.length &&
                /(?:tools?|function calling) (?:is |are )?(?:unsupported|not (?:available|supported))|does not support (?:tools|function calling)/i.test(
                  said,
                ),
              "text",
            ],
          ].find(([match, flag]) => match && !flags.has(flag));
          if (adjust) {
            flags.add(adjust[1]);
            if (adjust[1] === "text") tellContext([]);
            i--;
            continue;
          }
        }
        const refused = explainFailure(
          upstream.statusCode,
          said,
          host,
          Number(upstream.headers["retry-after"]),
        );
        // Many hosts count max_tokens against the context window, or have an undocumented limit.
        if (
          [400, 413, 422].includes(upstream.statusCode) &&
          (refused.code === "context_length_exceeded" || /max_\w*tokens/.test(said)) &&
          maxOutput > (refused.code === "context_length_exceeded" ? 2000 : 128)
        ) {
          most = Math.floor(maxOutput / 2);
          i--;
          continue;
        }
        if (refused.code === "context_length_exceeded" && longest > 1000) {
          longest /= 4;
          i--;
          continue;
        }
        if (refused.code === "context_length_exceeded" && historyRoom > 1024) {
          const length = JSON.stringify(input).length;
          const previous = JSON.stringify(outgoing).length;
          while (historyRoom > 1024) {
            historyRoom = Math.max(1024, Math.floor(Math.min(historyRoom, length) / 2));
            if (JSON.stringify(compactHistory(reduced, historyRoom)).length < previous) break;
          }
          if (JSON.stringify(compactHistory(reduced, historyRoom)).length < previous) {
            i--;
            continue;
          }
        }
        remember(refused);
        if (refused.retry) continue;
        break;
      }
      if (route !== routes[0]) {
        ctx.emit("rerouted", {
          threadId,
          from: routes[0].host.name,
          to: host.name,
          reason: failure?.message,
        });
      }
      const items = [];
      const refused = await relay(ctx, {
        items,
        route,
        request,
        model: body.model,
        upstream,
        started,
        inputTokens,
        threadId,
        task,
        joined,
        send: (event) => {
          // The engine sees the entire joined answer, whereas the last host sees only
          // its tail. Ask for an engine summary before the next step if it is now full.
          if (
            !compacting &&
            event.type === "response.completed" &&
            (cut ||
              (joined.count && inputTokens + roughTokens(joined.text) > 0.8 * (model.context || 128000)))
          )
            return askForSummary(send)(event);
          send(event);
        },
      });
      if (joined.interrupted) return model.context;
      if (!refused) {
        return ctx.answered({
          threadId,
          model: model.slug,
          input: outgoing,
          tools: asText ? [] : tools,
          items,
        });
      }
      remember(refused);
      if (!refused.retry) break;
    } finally {
      release();
      letGo();
    }
  }
  throw Object.assign(new Error(failure.message), { code: failure.code });
}

function responseEvents(response) {
  return [
    { type: "response.created", response: { id: response.id } },
    { type: "response." + (response.status ?? (response.error ? "failed" : "completed")), response },
  ];
}

async function relay(ctx, options) {
  const {
    route,
    request,
    model: slug,
    upstream,
    started,
    inputTokens,
    threadId,
    task,
    send,
    joined,
    items,
  } = options;
  const { host, model } = route;
  let firstToken;
  let written = 0; // rough tokens, for hosts that do not report usage
  let usage;
  let reportedCost;
  let free = false; // failed before any output, so it costs nothing
  const sent = JSON.stringify(request.payload);
  const valid = (tokens) => Number.isSafeInteger(tokens) && tokens >= 0;
  const counts = () => {
    const input = valid(usage?.input_tokens) ? usage.input_tokens : inputTokens;
    const output = valid(usage?.output_tokens) ? usage.output_tokens : Math.ceil(written);
    const cached = usage?.input_tokens_details?.cached_tokens;
    return {
      ...usage,
      input_tokens: input,
      input_tokens_details: {
        ...usage?.input_tokens_details,
        cached_tokens: valid(cached) ? Math.min(input, cached) : 0,
      },
      output_tokens: output,
      output_tokens_details: usage?.output_tokens_details ?? { reasoning_tokens: 0 },
      total_tokens: input + output,
    };
  };
  const commit = joined.begin((event) => {
    // Measure text here, after snapshots and deltas have been reconciled. JSON
    // responses have no deltas on the wire, but still incur output charges.
    if (event.type === "response.output_text.delta") {
      firstToken ??= Date.now() - started;
      written += roughTokens(event.delta);
    }
    if (event.type === "response.completed")
      return send({ ...event, response: { ...event.response, usage: counts() } });
    if (event.type === "response.output_item.done") {
      items.push(event.item);
      // Put the real secrets back only in tool calls, where a command needs them.
      const item = ctx.shield.unmaskCall(event.item, sent);
      ctx.sawCall(item);
      return send({ ...event, item });
    }
    send(event);
  });
  const forward = (event) => {
    if (event.type === "response.output_item.done")
      written += roughTokens(event.item.arguments ?? event.item.input ?? "");
    if (
      typeof event.delta === "string" &&
      event.type !== "response.output_text.delta" &&
      event.type !== "response.refusal.delta"
    ) {
      firstToken ??= Date.now() - started;
      written += roughTokens(event.delta);
    }
    commit(event);
  };
  const brokeOff = (error) =>
    Object.assign(new Error(`${host.name}: ${error?.message ?? "the answer broke off."}`), {
      code: "server_error",
    });
  try {
    if (request.tools) {
      const stream = new ChatStream(forward, {
        tools: request.tools,
        model: model.slug,
        history: sent,
        continuing: Boolean(joined.text),
      });
      const chunks = upstream.headers["content-type"]?.includes("json")
        ? [JSON.parse(await readText(upstream))]
        : readEvents(upstream);
      let hangup;
      for await (const chunk of host.wire === "messages" ? fromMessages(chunks) : chunks) {
        // Z.ai reports failures with status 200 and `success: false`.
        if (chunk.error || chunk.success === false) {
          const refused = explainFailure(
            Number(chunk.error?.code ?? chunk.error?.status) || 500,
            JSON.stringify(chunk),
            host,
          );
          if (firstToken != null) throw Object.assign(new Error(refused.message), refused);
          free = true;
          return refused;
        }
        stream.push(chunk);
        if (stream.usage) {
          usage = toUsage(stream.usage);
          // toUsage fills missing counts with zero. Distinguish missing usage
          // from a real zero so the known side of a partial report survives.
          const { prompt_tokens, completion_tokens, total_tokens } = stream.usage;
          if (!valid(prompt_tokens)) {
            usage.input_tokens =
              valid(total_tokens) && valid(completion_tokens) ? total_tokens - completion_tokens : undefined;
            usage.output_tokens = completion_tokens;
          } else if (!valid(total_tokens)) usage.output_tokens = completion_tokens;
          reportedCost = stream.usage.cost;
        }
        if (!stream.finishReason) continue;
        if (chunk.usage && !chunk.choices?.length) break;
        // Some hosts never close the connection, or never send the usage, so stop waiting after a
        // while.
        hangup ??= setTimeout(() => upstream.destroy(), USAGE_WAIT_MS);
      }
      clearTimeout(hangup);
      if (!stream.finishReason) throw brokeOff();
      stream.end(counts());
    } else {
      let finished = false;
      const events = upstream.headers["content-type"]?.includes("json")
        ? responseEvents(JSON.parse(await readText(upstream)))
        : readEvents(upstream);
      for await (const event of events) {
        if (event.type === "response.completed" || event.type === "response.incomplete" || limited(event)) {
          finished = true;
          usage = event.response?.usage;
          reportedCost = usage?.cost;
        }
        forward(event);
        if (event.type === "response.failed" || event.type === "error") return;
        if (finished) break;
      }
      if (!finished) throw brokeOff();
    }
  } finally {
    // An interrupted answer, or one without usage, is still charged, so estimate it.
    const estimated = !valid(usage?.input_tokens) || !valid(usage?.output_tokens);
    const { input_tokens, input_tokens_details, output_tokens } = counts();
    const cached = input_tokens_details.cached_tokens;
    if (typeof reportedCost === "string" && reportedCost.trim()) reportedCost = Number(reportedCost);
    if (!free)
      ctx.record({
        at: started,
        taskId: task.id,
        threadId,
        host: host.id,
        model: model.slug,
        input: input_tokens,
        cached,
        output: output_tokens,
        // A negative cost would raise the cap for every other host.
        cost:
          Number.isFinite(reportedCost) && reportedCost >= 0
            ? reportedCost
            : costOf(model.price, { input: input_tokens, cached, output: output_tokens }),
        ms: Date.now() - started,
        firstToken,
        ...(estimated && { estimated }),
      });
  }
}
