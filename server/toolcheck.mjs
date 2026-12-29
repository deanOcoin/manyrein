// Which tools really work with a model. Only two things count here, and neither
// is a promise: a check that uses every tool once, through the same engine,
// sandbox and host as a task, and the tool calls of real tasks.
import { randomBytes, randomInt } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { TOOLS, basicTools, serverId, toolsFor } from "../web/toolbox.mjs";
import { parse } from "./tuning.mjs";

const CHECK_LIMIT = 5 * 60_000; // some reasoning models are slow
const DAY = 24 * 60 * 60_000;
export const PRACTICE = path.join(fs.realpathSync(os.tmpdir()), "tool-check-");

/** How the engine's answer begins when one of its own tools did its job. */
const DID = {
  exec_command: /^(?:Chunk ID|Wall time): /,
  write_stdin: /^(?:Chunk ID|Wall time): /,
  apply_patch: /^(?:Exit code: 0\b|Success)/,
  update_plan: /^Plan updated/,
};

/** You, the sandbox rules or a safety check said no. That says nothing about the tool. */
const REFUSED =
  /rejected by (?:user|configuration)|(?:rejected|cancelled) MCP tool call|approval was rejected|^(?:patch|write_stdin) rejected: |^`[\s\S]*` rejected: |^aborted by user/;

const textOf = (output) =>
  typeof output === "string" ? output : (output ?? []).map((part) => part.text ?? "").join("\n");

function outcome({ namespace, name }, output, item) {
  const text = item?.error?.message ?? textOf(output);
  const own = !namespace && DID[name];
  const ok = own
    ? own.test(text)
    : !namespace && name === "view_image"
      ? Array.isArray(output) && output.some((part) => part.type === "input_image")
      : item
        ? item.status !== "failed" && item.success !== false
        : !/^(?:unsupported call|failed to )/.test(text);
  return { text, ok: ok || (REFUSED.test(text) ? undefined : false) };
}

/**
 * The tool calls in a piece of the engine's own transcript. It is the only
 * place that also has the calls that failed before anything ran: the engine
 * tells the model about those, and nobody else. `items` are the events of the
 * same calls, which know how extra tools ended.
 */
export function readCalls(transcript, items = []) {
  const entries = transcript
    .split("\n")
    .map(parse)
    .filter((line) => line?.type === "response_item")
    .map((line) => line.payload);
  const answers = new Map(
    entries
      .filter(({ type }) => /^(?:function|custom_tool)_call_output$/.test(type))
      .map((entry) => [entry.call_id, entry.output]),
  );
  return entries
    .filter(({ type, call_id }) => /^(?:function|custom_tool)_call$/.test(type) && answers.has(call_id))
    .map((call) => ({
      name: call.namespace ?? call.name,
      ...outcome(
        call,
        answers.get(call.call_id),
        items.find(({ id }) => id === call.call_id),
      ),
    }));
}

const EVENTS = {
  commandExecution: "exec_command",
  fileChange: "apply_patch",
  imageView: "view_image",
  plan: "update_plan",
};

/** The same for a model on a ChatGPT plan. It writes scripts that use the tools, so only the events tell them apart. */
export const readEvents = (items) =>
  items.flatMap((item) => {
    const name =
      EVENTS[item.type] ??
      (item.type === "mcpToolCall"
        ? serverId(item.server)
        : item.type === "dynamicToolCall"
          ? item.tool
          : undefined);
    if (!name || item.status === "declined") return [];
    const failed = item.success === false || (item.status === "failed" && item.type !== "commandExecution"); // a command that ran and found an error did its job
    return [{ name, ok: !failed, text: item.error?.message ?? "It reported an error." }];
  });

/** -> { exec_command: { used: 12, failed: 1, why: "…" } } */
export function tally(calls) {
  const tools = {};
  for (const { name, ok, text } of calls) {
    if (ok === undefined) continue;
    const tool = (tools[name] ??= { used: 0, failed: 0 });
    tool.used++;
    if (!ok) Object.assign(tool, { failed: tool.failed + 1, why: brief(text) });
  }
  return tools;
}

/** The engine writes its errors for models; these are the ones people meet most. */
const PLAIN = [
  [/Failed to find (?:expected lines|context)/i, () => "The lines it wanted to change are not in the file."],
  [
    /^failed to parse function arguments: (.*)/s,
    (reason) => `It called the tool with the wrong inputs: ${reason}.`,
  ],
  [/^unsupported call: /, () => "There is no such tool."],
  [
    /^exec_command failed: .*?Rejected\(\\"(?:Failed to create unified exec process: )?(.*?)(?:\\"|$)/,
    (reason) => `The command could not start: ${reason}.`,
  ],
];

function brief(text) {
  const line = text.replace(/\s+/g, " ").trim().slice(0, 200);
  for (const [pattern, say] of PLAIN) if (pattern.test(line)) return say(line.match(pattern)[1]);
  return line;
}

// ------------------------------------------------------------- the check

export const COLORS = {
  red: [220, 30, 30],
  green: [30, 150, 50],
  blue: [30, 60, 220],
  yellow: [250, 215, 0],
  black: [0, 0, 0],
  white: [255, 255, 255],
};

/** A PNG whose left and right half have different colors. */
function picture(left, right) {
  const line = Buffer.from([
    0,
    ...Array.from({ length: 200 }, (_, x) => COLORS[x < 100 ? left : right]).flat(),
  ]);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.from([0, 0, 0, 200, 0, 0, 0, 100, 8, 2, 0, 0, 0]); // 200 x 100, 8 bits, RGB
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array(100).fill(line)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** What the model is asked to do, and how the app sees for itself that it happened. */
function exercise(cwd, model) {
  const [now, later] = [randomBytes(4).toString("hex"), randomBytes(4).toString("hex")];
  const names = Object.keys(COLORS);
  const first = randomInt(names.length);
  const [left, right] = [names[first], names[(first + randomInt(1, names.length)) % names.length]];
  const write = (name, content) => fs.writeFileSync(path.join(cwd, name), content);
  write("code.txt", `${now}\n`);
  write("slow.sh", `sleep 3\necho ${later}\n`);
  write("list.txt", "title: practice\nstatus: open\nowner: nobody\n");
  if (model.vision) write("picture.png", picture(left, right));
  const prints =
    (code) =>
    ({ text }) =>
      text.includes(code);
  return {
    text: `This is a test of your tools in an empty practice folder; nothing in it matters. Do every step with the tool it names. If a tool fails, try once more and then go on.

1. exec_command: run \`cat code.txt\`.
2. exec_command: run \`sh slow.sh\` with yield_time_ms 300. It prints its code a few seconds later. Read that with write_stdin: use the session ID from the result, and empty chars.
3. apply_patch: in list.txt, change "status: open" to "status: done".
4. update_plan: write down any two steps.${model.vision ? "\n5. view_image: open picture.png. Each half of it has its own color." : ""}

Then answer in one line: both codes${model.vision ? ", the color of the left half and the color of the right half" : ""}.`,
    proof: {
      exec_command: prints(now),
      write_stdin: prints(later),
      apply_patch: () =>
        fs.readFileSync(path.join(cwd, "list.txt"), "utf8") ===
        "title: practice\nstatus: done\nowner: nobody\n",
      update_plan: () => true,
      view_image: (_call, answer) =>
        answer
          .toLowerCase()
          .match(new RegExp(`\\b(?:${names.join("|")})\\b`, "g"))
          ?.filter((color, i, all) => all.indexOf(color) === i)
          .slice(0, 2)
          .join() === `${left},${right}`,
    },
  };
}

/** What each tool did, in the end and not at the first try. */
function judge(id, { calls, tools: sent, text: answer }, proof) {
  if (sent && !sent.includes(id))
    return {
      ok: false,
      missing: true,
      why: "This host refuses this kind of tool, so the model did not get it. It uses commands instead.",
    };
  const own = calls.filter((call) => call.name === id && call.ok !== undefined);
  if (own.some((call) => call.ok && proof(call, answer))) return { ok: true };
  if (!own.length) return { ok: false, why: "The model did not use it, although it was asked to." };
  const failed = own.findLast((call) => !call.ok);
  return {
    ok: false,
    why: failed
      ? brief(failed.text)
      : id === "view_image"
        ? "It opened the picture, but could not say what is in it."
        : "It ran, but the result was not what was asked for.",
  };
}

export class Toolbox {
  #app;

  constructor(app) {
    this.#app = app;
  }

  /** The latest proof per model and tool: { slug: { exec_command: { ok, at, by, why } } } */
  all() {
    return this.#app.store.read("tools.json", {});
  }

  #save(toolbox) {
    this.#app.store.write("tools.json", toolbox);
    this.#app.emit("patch", { patch: { toolbox } });
  }

  #learn(slug, proofs) {
    const all = this.all();
    this.#save({ ...all, [slug]: { ...all[slug], ...proofs } });
  }

  /** The host put another model behind this name. */
  forget(slug) {
    const { [slug]: _gone, ...rest } = this.all();
    this.#save(rest);
  }

  /**
   * Real work counts too: any success, or a whole turn of nothing but failures.
   * One or two are the model's own mistakes, such as a file that is not there.
   */
  used(slug, tools) {
    const known = this.all()[slug] ?? {};
    const at = Date.now();
    const servers = this.#app.settings.servers.map(({ name }) => serverId(name));
    const canFail = [...basicTools({}), ...servers]; // this app's own tools only fail to say no
    const news = Object.entries(tools).flatMap(([id, { used, failed, why }]) => {
      if (used > failed && (TOOLS[id] || servers.includes(id)))
        return known[id]?.ok && at - known[id].at < DAY ? [] : [[id, { ok: true, at, by: "work" }]];
      return failed > 2 && used === failed && canFail.includes(id)
        ? [[id, { ok: false, at, by: "work", why }]]
        : [];
    });
    if (news.length) this.#learn(slug, Object.fromEntries(news));
  }

  /** Uses every tool once, with the real model. -> { exec_command: { ok, why } } */
  async check(slug) {
    const model = this.#app.hosts.model(slug);
    const cwd = fs.mkdtempSync(PRACTICE);
    try {
      const { text, proof } = exercise(cwd, model);
      const result = await this.#app.tasks.trial({
        model: slug,
        cwd,
        text,
        signal: AbortSignal.timeout(CHECK_LIMIT),
      });
      const { status, error } = result;
      // A host that is down proves nothing about the tools.
      if (status !== "completed")
        throw new Error(
          error ??
            `${model.name} needed more than ${CHECK_LIMIT / 60_000} minutes, so the check was stopped.`,
        );
      const at = Date.now();
      const ids = toolsFor({ model })
        .filter(({ off }) => !off)
        .map(({ id }) => id);
      const proofs = Object.fromEntries(
        ids.map((id) => [id, { ...judge(id, result, proof[id]), at, by: "check" }]),
      );
      this.#learn(slug, proofs);
      return proofs;
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  }
}
