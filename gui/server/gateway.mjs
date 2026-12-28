// The one place model traffic leaves this machine. The engine talks to this
// gateway; the gateway holds the API keys, checks the request, picks a host,
// translates if needed, meters the cost, and streams the answer back.
import http from "node:http";
import https from "node:https";
import {
  LOOP_NUDGE,
  LOOP_STOP,
  countMasked,
  flagInjections,
  loopNudge,
  repeatCount,
  startsStep,
  xray,
} from "./guards.mjs";
import { ChatStream, readEvents, toChat, toUsage } from "./translate.mjs";
import { compactionSink, isCompaction, pickEffort, spellOutCompaction, tune } from "./tuning.mjs";

const KEEP_ALIVE_MS = 15_000;
const USAGE_WAIT_MS = 3000;
// A cut-off answer ends the turn with an error, so leave plenty of room.
const DEFAULT_MAX_OUTPUT = 64_000;
const MIN_USEFUL_OUTPUT = 400;

/** Ends the turn at once and shows `message` to the user; never retried. */
export class Stop extends Error {
  code = "inference_hook_denied";
}

/** fetch() gives up after five silent minutes; reasoning models need longer. */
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
    outgoing.end(JSON.stringify(body));
  });
}

async function readText(stream, limit = Infinity) {
  let text = "";
  for await (const chunk of stream) {
    text += chunk;
    if (text.length > limit) break;
  }
  return text;
}

/** Long prompts can move the whole request to a higher price. */
const rate = (price, input) => (price?.tier && input > price.tier.above ? price.tier : price);

/** Prices are US dollars per million tokens. */
export function costOf(price, { input, cached, output }) {
  const p = rate(price, input);
  if (!p) return undefined;
  return ((input - cached) * p.in + cached * (p.cached ?? p.in) + output * p.out) / 1e6;
}

/** Turns a host's error into something a person can act on. */
export function explainFailure(status, text, host, retryAfter) {
  let detail = text;
  try {
    const json = JSON.parse(text);
    detail = json.error?.message ?? json.message ?? json.error ?? text;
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
    /context.{0,20}(length|window|limit)|too (long|many tokens)|maximum.{0,30}tokens/i.test(
      detail,
    )
  ) {
    return { code: "context_length_exceeded", message: detail, retry: false };
  }
  if (status === 401) {
    return stop(
      `${host.name} did not accept your API key. Check it under Models → Hosts. (${detail})`,
    );
  }
  if (status === 402) {
    return stop(
      `Your ${host.name} balance does not cover this request. Top it up or pick another host. (${detail})`,
      true,
    );
  }
  if (status === 404) {
    return stop(`${host.name} does not offer this model right now. (${detail})`, true);
  }
  if ([408, 409, 425, 429].includes(status) || status >= 500) {
    return {
      code: status === 429 ? "rate_limit_exceeded" : "server_error",
      message:
        `${host.name} is busy or having trouble (${status}). ${detail}` +
        (retryAfter > 0 ? ` Please try again in ${retryAfter}s.` : ""),
      retry: true,
    };
  }
  return stop(`${host.name} refused the request (${status}). ${detail}`);
}

/** What the remaining budget can still pay for, as a max output size. */
export function affordableOutput({ left, price, inputTokens, limit }) {
  if (left == null || !price) return limit;
  const p = rate(price, inputTokens);
  const forOutput = left - (inputTokens * p.in) / 1e6;
  if (forOutput <= 0) return 0;
  return p.out ? Math.min(limit, Math.floor((forOutput * 1e6) / p.out)) : limit;
}

function buildRequest(route, body, maxOutput, isPrivate) {
  const { host, model } = route;
  // A spare host, or the other model of a pair, may offer different steps.
  const effort = body.reasoning?.effort && pickEffort(body.reasoning.effort, model.efforts);
  const extra = { ...host.always, ...(isPrivate && host.private) };
  if (host.wire === "responses") {
    // Codex adds install, session and turn ids; third parties don't need them.
    const { client_metadata, ...rest } = body;
    return {
      url: `${host.base}/responses`,
      payload: { ...rest, ...extra, ...(effort && { reasoning: { ...rest.reasoning, effort } }), model: model.id, max_output_tokens: maxOutput },
    };
  }
  const { request, tools } = toChat(body);
  const payload = {
    ...tune(request, { host, model, maxOutput, effort, session: body.prompt_cache_key }),
    ...extra,
  };
  return { url: host.chat ?? `${host.base}/chat/completions`, payload, tools };
}

/**
 * ctx.routes(slug, task) -> [{ host, model, key }], best first
 * ctx.taskFor(threadId)  -> { id, cap, spent, left, private, mix }
 * ctx.askForBudget(threadId, params, signal) -> whether the cap was raised
 * ctx.slot(host, signal) -> release(), for hosts that limit parallel requests
 * ctx.record(entry), ctx.sawCall(item), ctx.emit(type, data), ctx.shield, ctx.settings
 */
export function createGateway(ctx) {
  return async function gateway(req, res) {
    const body = JSON.parse(await readText(req));
    const threadId = req.headers["thread-id"];
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (event) =>
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    // Slow models can think for minutes; the engine hangs up on silence.
    const keepAlive = setInterval(
      () => send({ type: "response.in_progress" }),
      KEEP_ALIVE_MS,
    );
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
 * One short question outside any conversation, with the same keys, limits and
 * metering. -> { text, call }. `exact` keeps it on the chosen host.
 */
export async function askOnce(ctx, { model, effort, threadId, instructions, text, tools = [], signal, exact }) {
  const message = (role, content) => ({ type: "message", role, content: [{ type: "input_text", text: content }] });
  const input = [...(instructions ? [message("developer", instructions)] : []), message("user", text)];
  const body = { model, tools, input, stream: true, store: false, ...(effort && { reasoning: { effort } }) };
  const result = { text: "" };
  const send = (event) => {
    if (event.type === "response.output_text.delta") result.text += event.delta;
    if (event.type === "response.output_item.done" && event.item.type === "function_call") result.call = event.item;
  };
  const routes = (...args) => ctx.routes(...args).slice(0, exact ? 1 : undefined);
  await answer({ ...ctx, routes, emit() {} }, { body, threadId, send, signal });
  signal.throwIfAborted();
  return result;
}

/** Whose step it is when two models take turns. A retry goes to the same one. */
export const whoseTurn = (models, input) => models[input.filter(startsStep).length % models.length];

async function answer(ctx, { body, threadId, send, signal }) {
  let task = ctx.taskFor(threadId);
  if (body.model === "mix") body = { ...body, model: whoseTurn(task.mix, body.input) };
  const routes = ctx.routes(body.model, task);
  if (!routes.length) {
    throw new Stop(
      task.private
        ? `Private routing is on, and the host of "${body.model}" does not promise to keep nothing. Choose a model from another host, or turn private routing off.`
        : `No key for the host of "${body.model}". Add one under Models → Hosts.`,
    );
  }

  let input = ctx.settings.maskSecrets
    ? ctx.shield.maskInput(body.input)
    : body.input;
  const compacting = isCompaction(input);
  input = spellOutCompaction(input);
  const checked = flagInjections(input);
  input = checked.input;
  const repeats = repeatCount(input);
  const size = xray({ ...body, input });
  ctx.emit("context", {
    threadId,
    ...size,
    window: routes[0].model.context,
    masked: ctx.settings.maskSecrets ? countMasked(input) : 0,
    flagged: checked.flagged,
    repeats,
  });
  if (repeats >= LOOP_STOP) {
    throw new Stop(
      `Stopped a loop: the model made the same call ${repeats} times and got the same result every time. Tell it what to try instead, or switch model.`,
    );
  }
  if (repeats >= LOOP_NUDGE) input = [...input, loopNudge(repeats)];

  const inputTokens = Object.values(size.parts).reduce((a, b) => a + b, 0);
  const isBroke = () => affordableOutput({ left: task.left, price: routes[0].model.price, inputTokens, limit: Infinity }) < MIN_USEFUL_OUTPUT;
  while (isBroke() && (await ctx.askForBudget(threadId, { spent: task.spent, cap: task.cap }, signal))) task = ctx.taskFor(threadId);
  let failure;
  for (const route of routes) {
    const { host, model, key } = route;
    const maxOutput = affordableOutput({
      left: task.left,
      price: model.price,
      inputTokens,
      limit: Math.min(model.maxOutput || Infinity, host.maxOutput ?? DEFAULT_MAX_OUTPUT),
    });
    if (maxOutput < MIN_USEFUL_OUTPUT) {
      failure ??= new Stop(
        `Budget cap reached: $${task.spent.toFixed(2)} of $${task.cap.toFixed(2)} is spent, and the next step would go over. Raise the cap to continue.`,
      );
      continue;
    }
    const request = buildRequest(route, { ...body, input }, maxOutput, task.private);
    const release = await ctx.slot(host, signal);
    try {
      const started = Date.now();
      let upstream;
      try {
        upstream = await post(
          request.url,
          { ...(key && { authorization: `Bearer ${key}` }) },
          request.payload,
          signal,
        );
      } catch (error) {
        if (signal.aborted) return;
        failure = {
          code: "server_error",
          message: `Could not reach ${host.name}: ${error.message}`,
          retry: true,
        };
        continue;
      }
      if (upstream.statusCode !== 200) {
        failure = explainFailure(
          upstream.statusCode,
          await readText(upstream, 4000),
          host,
          Number(upstream.headers["retry-after"]),
        );
        if (failure.retry) continue;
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
      return await relay(ctx, {
        route,
        request,
        model: body.model,
        upstream,
        started,
        inputTokens,
        threadId,
        task,
        send: compacting ? compactionSink(send) : send,
      });
    } finally {
      release();
    }
  }
  throw Object.assign(new Error(failure.message), { code: failure.code });
}

async function relay(ctx, options) {
  const { route, request, model: slug, upstream, started, inputTokens, threadId, task, send } = options;
  const { host, model } = route;
  let firstToken;
  let outputChars = 0;
  let usage;
  let reportedCost;
  const estimate = () => {
    const output = Math.ceil(outputChars / 4);
    return {
      input_tokens: inputTokens,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: output,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: inputTokens + output,
    };
  };
  const forward = (event) => {
    if (event.type === "response.output_item.done") {
      // The real value goes back in only where a command needs it.
      const item = ctx.shield.unmaskCall(event.item);
      ctx.sawCall(item);
      outputChars += (item.arguments ?? item.input ?? "").length;
      return send({ ...event, item });
    }
    if (typeof event.delta === "string") {
      firstToken ??= Date.now() - started;
      outputChars += event.delta.length;
    }
    send(event);
  };
  const brokeOff = (error) =>
    Object.assign(new Error(`${host.name}: ${error?.message ?? "the answer broke off."}`), {
      code: "server_error",
    });
  try {
    if (request.tools) {
      const history = JSON.stringify(request.payload.messages);
      const stream = new ChatStream(forward, { tools: request.tools, model: slug, history });
      const chunks = upstream.headers["content-type"]?.includes("json")
        ? [JSON.parse(await readText(upstream))]
        : readEvents(upstream);
      let hangup;
      for await (const chunk of chunks) {
        if (chunk.error) throw brokeOff(chunk.error);
        // Z.ai reports failures with status 200 and a body like this.
        if (chunk.success === false) throw brokeOff({ message: chunk.msg });
        stream.push(chunk);
        if (chunk.usage) {
          usage = toUsage(chunk.usage);
          reportedCost = chunk.usage.cost;
        }
        if (!stream.finishReason) continue;
        if (usage) break;
        // Some hosts never close the connection, or never send the usage.
        hangup ??= setTimeout(() => upstream.destroy(), USAGE_WAIT_MS);
      }
      clearTimeout(hangup);
      if (!stream.finishReason) throw brokeOff();
      stream.end(estimate());
    } else {
      let finished = false;
      for await (const event of readEvents(upstream)) {
        if (event.type === "response.completed") {
          finished = true;
          usage = event.response.usage;
          reportedCost = usage?.cost;
        }
        forward(event);
        if (event.type === "response.failed") return;
        if (finished) break;
      }
      if (!finished) throw brokeOff();
    }
  } finally {
    // An interrupted or unreported answer is still billed, so estimate it.
    const estimated = !usage;
    const { input_tokens, input_tokens_details, output_tokens } = usage ?? estimate();
    const cached = input_tokens_details?.cached_tokens ?? 0;
    ctx.record({
      at: started,
      taskId: task.id,
      threadId,
      host: host.id,
      model: model.slug,
      input: input_tokens,
      cached,
      output: output_tokens,
      cost: typeof reportedCost === "number" ? reportedCost : costOf(model.price, { input: input_tokens, cached, output: output_tokens }),
      ms: Date.now() - started,
      firstToken,
      ...(estimated && { estimated }),
    });
  }
}
