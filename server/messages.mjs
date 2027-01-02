// Anthropic Messages uses content blocks. Map them through the same call names, schema,
// argument repair, finish handling and receipt pipeline as a Chat Completions host.
import { parse } from "./tuning.mjs";

export function toMessages({ model, messages, tools, max_tokens, reasoning_effort }) {
  const turns = [];
  const system = [];
  const ids = new Map();
  const add = (role, block) => {
    if (turns.at(-1)?.role !== role) turns.push({ role, content: [] });
    turns.at(-1).content.push(block);
  };
  for (const entry of messages) {
    const { role, content } = entry;
    if (role === "system") {
      system.push(content);
      continue;
    }
    if (role === "tool") {
      add("user", { type: "tool_result", tool_use_id: ids.get(entry.tool_call_id), content });
      continue;
    }
    for (const part of Array.isArray(content) ? content : [{ type: "text", text: content }]) {
      if (part.type === "image_url") {
        const url = part.image_url.url;
        const found = /^data:(image\/[\w.+-]+);base64,(.*)$/.exec(url);
        if (found)
          add(role, { type: "image", source: { type: "base64", media_type: found[1], data: found[2] } });
      } else if (part.text?.trim()) add(role, { type: "text", text: part.text });
    }
    for (const call of entry.tool_calls ?? []) {
      const id = "tool_" + turns.length + "_" + ids.size + "_" + (turns.at(-1)?.content.length ?? 0);
      ids.set(call.id, id);
      add("assistant", {
        type: "tool_use",
        id,
        name: call.function.name,
        input: parse(call.function.arguments) ?? {},
      });
    }
  }
  return {
    model,
    messages: turns,
    stream: true,
    max_tokens,
    ...(reasoning_effort &&
      reasoning_effort !== "minimal" && { output_config: { effort: reasoning_effort } }),
    ...(system.length && { system: system.join("\n\n") }),
    ...(tools?.length && {
      tools: tools.map(({ function: fn }) => ({
        name: fn.name,
        description: fn.description,
        input_schema: fn.parameters,
      })),
    }),
  };
}

const choice = (delta, finish_reason) => ({ choices: [{ delta, finish_reason }] });
const block = (entry, index) =>
  entry.type === "tool_use"
    ? choice({
        tool_calls: [
          {
            index,
            id: entry.id,
            function: {
              name: entry.name,
              arguments: Object.keys(entry.input ?? {}).length ? JSON.stringify(entry.input) : "",
            },
          },
        ],
      })
    : choice({ content: entry.text ?? "" });

export async function* fromMessages(events) {
  let usage = {};
  const finish = (reason) => {
    const {
      input_tokens,
      cache_read_input_tokens = 0,
      cache_creation_input_tokens = 0,
      output_tokens,
    } = usage;
    return {
      ...choice({}, reason === "refusal" ? "content_filter" : reason),
      usage: {
        prompt_tokens:
          input_tokens == null
            ? undefined
            : input_tokens + cache_read_input_tokens + cache_creation_input_tokens,
        prompt_tokens_details: { cached_tokens: cache_read_input_tokens },
        completion_tokens: output_tokens,
      },
    };
  };
  for await (const event of events) {
    const { type, index, delta } = event;
    if (event.error) yield event;
    else if (type === "message_start") usage = event.message.usage ?? {};
    else if (type === "content_block_start") yield block(event.content_block, index);
    else if (type === "content_block_delta") {
      if (delta.type === "text_delta") yield choice({ content: delta.text });
      if (delta.type === "input_json_delta")
        yield choice({ tool_calls: [{ index, function: { arguments: delta.partial_json } }] });
    } else if (type === "message_delta") {
      Object.assign(usage, event.usage);
      if (delta.stop_reason) yield finish(delta.stop_reason);
    } else if (type === "message") {
      usage = event.usage ?? {};
      for (const [n, entry] of event.content.entries()) yield block(entry, n);
      yield finish(event.stop_reason);
    }
  }
}
