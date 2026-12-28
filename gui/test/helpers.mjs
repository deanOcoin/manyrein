// Runs the whole app against the real engine and a scripted model host.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { startApp } from "../server/app.mjs";

const installed = path.join(os.homedir(), ".manyrein/engine-0.180.0/bin/codex-app-server");
export const ENGINE = process.env.CODEX_ENGINE ?? (existsSync(installed) ? installed : undefined);

export const say = (content) => [{ choices: [{ delta: { content } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }];
export const think = (reasoning_content) => ({ choices: [{ delta: { reasoning_content } }] });
export const call = (name, args, id = `functions.${name}:0`) => [
  { choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: "" } }] } }] },
  { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] } }] },
  { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
];
const USAGE = { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100, prompt_tokens_details: { cached_tokens: 400 } } };

/** `respond(body, n)` returns chunks, or { status, body, headers } to fail. */
export async function mockHost(respond, { usage = USAGE, models = ["mock-1"], price = { in: 1, out: 10 } } = {}) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    if (req.method === "GET") {
      return res.end(JSON.stringify({ data: models.map((id) => ({ id, name: id, context_length: 200_000, supported_parameters: ["tools", "reasoning_effort"], pricing: price })) }));
    }
    let text = "";
    for await (const chunk of req.setEncoding("utf8")) text += chunk;
    const body = JSON.parse(text);
    requests.push({ body, headers: req.headers });
    const answer = await respond(body, requests.length);
    if (answer.status) {
      res.writeHead(answer.status, answer.headers);
      return res.end(JSON.stringify(answer.body ?? {}));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const chunk of [...answer, ...(usage ? [usage] : [])]) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    if (!answer.hang) res.end("data: [DONE]\n\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, requests, price, models, close: () => server.close() };
}

export const freePort = () =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

/** Starts the app with its own data folder, project folder and mock hosts. */
export async function testApp(t, hosts, settings = {}) {
  const root = mkdtempSync(path.join(realpathSync(os.tmpdir()), "gui-test-"));
  const cwd = path.join(root, "project");
  mkdirSync(cwd);
  writeFileSync(path.join(cwd, "readme.md"), "hello\n");
  const dataDir = path.join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  const write = (name, value) => writeFileSync(path.join(dataDir, name), JSON.stringify(value));
  const customHosts = Object.entries(hosts).map(([id, host]) => ({ id, name: id, base: host.base, custom: true, wire: host.wire }));
  write("settings.json", { customHosts, ...settings });
  write("keys.json", Object.fromEntries(Object.keys(hosts).map((id) => [id, `key-for-${id}-0123456789`])));
  // Already listed, so the test does not depend on public catalogs.
  write("models.json", Object.entries(hosts).flatMap(([id, host]) => (host.models ?? ["mock-1"]).map((model) => ({ slug: `${id}/${model}`, host: id, id: model, name: model, context: 200_000, price: host.price, tools: true, efforts: ["low", "high"], vision: true, ...host.model }))));
  const running = {};
  /** Starts the server, or closes it and starts it again with the same data. */
  const restart = async () => {
    running.close?.();
    await new Promise((resolve) => setTimeout(resolve, 200));
    Object.assign(running, await startApp({ dataDir, bin: ENGINE, port: await freePort() }));
    await running.ready;
    return running;
  };
  await restart();
  t.after(async () => {
    running.close();
    for (const host of Object.values(hosts)) host.close();
    await new Promise((resolve) => setTimeout(resolve, 200));
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const { api, app } = running;
  const idle = async (id) => {
    for (let i = 0; i < 2000; i++) {
      const task = running.app.tasks.get(id);
      if (["idle", "waiting"].includes(task.status)) return task;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("The task never finished.");
  };
  /** Sends a follow-up and waits until its run is over. */
  const send = async (taskId, text) => {
    const runs = () => events(taskId, "run/finished").length;
    const before = runs();
    await running.api.send({ taskId, text });
    for (let i = 0; i < 400 && runs() === before; i++) await new Promise((resolve) => setTimeout(resolve, 25));
    return idle(taskId);
  };
  const start = async (options) => {
    const task = await api.newTask({ cwd, mode: "solo", models: { main: `${Object.keys(hosts)[0]}/mock-1` }, ...options });
    await new Promise((resolve) => setTimeout(resolve, 30));
    return idle(task.id);
  };
  const events = (id, method) => running.app.tasks.log(id).filter((event) => !method || event.method === method).map((event) => event.params);
  return { api, app, cwd, dataDir, root, start, send, idle, events, restart };
}
