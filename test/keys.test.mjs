import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { ENGINE, call, freePort, mockHost, say, testApp } from "./helpers.mjs";

const live = { skip: ENGINE ? false : "the Codex engine is not installed; start the app once" };
const WRONG = "sk-mistyped-000000000000";
const used = (host) => host.requests.at(-1).headers.authorization;

test("a new key is checked before it takes over, and a refused one changes nothing", live, async (t) => {
  const host = await mockHost(() => say("Hi."), { wrongKey: WRONG });
  const { api, start, dataDir } = await testApp(t, { one: host });
  const saved = () => JSON.parse(fs.readFileSync(path.join(dataDir, "keys.json"), "utf8")).one;
  const shown = async () => (await api.state()).hosts.find(({ id }) => id === "one");

  await assert.rejects(
    api.saveKey({ host: "one", key: WRONG }),
    /one did not accept this key, so it was not saved\. The one from before is still in use\./,
  );
  assert.equal(saved(), "key-for-one-0123456789");
  assert.deepEqual([(await shown()).keyEnd, (await shown()).usable], ["6789", true]);
  await start({ prompt: "Hi" });
  assert.equal(used(host), "Bearer key-for-one-0123456789");

  const view = await api.saveKey({ host: "one", key: " \u200bsk-new-key-00000000abcd\ufeff\n" }); // with invisible characters, as if copied from a web page
  assert.deepEqual([view.keyEnd, view.error, view.count], ["abcd", undefined, 1]);
  assert.equal(saved(), "sk-new-key-00000000abcd");
  await start({ prompt: "Hi" });
  assert.equal(used(host), "Bearer sk-new-key-00000000abcd");
  await assert.rejects(api.saveKey({ host: "one", key: "sk-new…abcd" }), /not a key/);
  assert.ok(
    !JSON.stringify(await api.state()).includes("sk-new-key-00000000abcd"),
    "the page only gets the end of a key",
  );
});

test("a changed key also reaches a task that is running", live, async (t) => {
  let go;
  const changed = new Promise((resolve) => (go = resolve));
  const host = await mockHost(async (_body, n) =>
    n === 1 ? (await changed, call("exec_command", { cmd: "echo one" })) : say("Done."),
  );
  const { api, app, cwd, idle } = await testApp(t, { one: host });
  const task = await api.newTask({ cwd, mode: "solo", models: { main: "one/mock-1" }, prompt: "Go" });
  while (!host.requests.length) await new Promise((resolve) => setTimeout(resolve, 20));
  await api.saveKey({ host: "one", key: "sk-second-key-0000wxyz" });
  go();
  await idle(task.id);
  assert.deepEqual(
    host.requests.map(({ headers }) => headers.authorization),
    ["Bearer key-for-one-0123456789", "Bearer sk-second-key-0000wxyz"],
  );
  assert.equal(app.tasks.get(task.id).status, "idle");
});

test("a saved key wins over the shell's, and removing it brings that one back", live, async (t) => {
  const host = await mockHost(() => say("Hi."));
  const { api, app } = await testApp(t, { one: host });
  const other = app.settings.customHosts[0];
  other.env = "MOCK_API_KEY";
  process.env.MOCK_API_KEY = "sk-from-the-shell-0000env1";
  t.after(() => delete process.env.MOCK_API_KEY);
  const shown = async () =>
    (({ keyFrom, keyEnd }) => [keyFrom, keyEnd])((await api.state()).hosts.find(({ id }) => id === "one"));
  assert.deepEqual(await shown(), ["app", "6789"]);
  await api.saveKey({ host: "one" });
  assert.deepEqual(await shown(), ["environment", "env1"]);
  await api.saveKey({ host: "one", key: "sk-typed-into-the-app-app1" });
  assert.deepEqual(await shown(), ["app", "app1"]);
  process.env.MOCK_API_KEY = "sk-broken\u0001-0000env2";
  await api.saveKey({ host: "one" });
  assert.ok(!JSON.stringify(await api.state()).includes("sk-broken"), "no error text shows a key");
});

test(
  "your own host with a refused key is not half added, and one that is offline can still be saved",
  live,
  async (t) => {
    const host = await mockHost(() => say("Hi."), { wrongKey: WRONG });
    const { api } = await testApp(t, { one: host });
    const mine = async () => (await api.state()).hosts.filter(({ custom }) => custom).map(({ name }) => name);
    await assert.rejects(
      api.saveHost({ name: "Mine", base: host.base, wire: "chat", key: WRONG }),
      /Mine did not accept this key/,
    );
    assert.deepEqual(await mine(), ["one"]);
    await api.saveHost({ name: "Mine", base: host.base, wire: "chat", key: "sk-right-key-000000001111" });
    await api.saveHost({
      name: "Sleeping",
      base: `http://127.0.0.1:${await freePort()}`,
      wire: "chat",
      key: "sk-other-key-000000002222",
    });
    assert.deepEqual(await mine(), ["one", "Mine", "Sleeping"]);
    const sleeping = (await api.state()).hosts.find(({ name }) => name === "Sleeping");
    assert.deepEqual([sleeping.keyEnd, /Sleeping ECONNREFUSED/.test(sleeping.error)], ["2222", true]);
  },
);

test("a wrong key is also noticed where anyone may read the model list", live, async (t) => {
  const host = await mockHost(() => say("Hi."), { wrongKey: WRONG, openList: true });
  const { api } = await testApp(t, { one: host });
  await assert.rejects(api.saveKey({ host: "one", key: WRONG }), /did not accept this key/);
  assert.equal(host.requests.length, 0, "and no model had to answer for that");
});

test("what a host says about a key that was changed meanwhile does not count", live, async (t) => {
  const { api, app } = await testApp(t, { one: await mockHost(() => say("Hi.")) });
  const [one] = app.settings.customHosts;
  let answers = {}; // key -> [status, delay]
  const slow = http.createServer(async (req, res) => {
    const [status, delay] = answers[req.headers.authorization?.slice(7)] ?? [200, 0];
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (status !== 200) return res.writeHead(status).end('{"error": {"message": "Invalid API key"}}');
    res
      .writeHead(req.method === "POST" ? 400 : 200)
      .end('{"data": [{"id": "mock-1"}], "error": "Send a model. API keys are fine."}');
  });
  await new Promise((resolve) => slow.listen(0, "127.0.0.1", resolve));
  t.after(() => slow.close());
  one.base = `http://127.0.0.1:${slow.address().port}`;
  const shown = async () =>
    (({ keyEnd, count, error }) => [keyEnd, count, error])(
      (await api.state()).hosts.find(({ id }) => id === "one"),
    );

  answers = { "sk-slow-key-000000000001": [200, 500] };
  const first = api.saveKey({ host: "one", key: "sk-slow-key-000000000001" });
  await api.saveKey({ host: "one", key: "sk-fast-key-000000000002" });
  await assert.rejects(first, /changed this key again meanwhile/);
  assert.deepEqual(await shown(), ["0002", 1, undefined]);

  answers = { "sk-fast-key-000000000002": [401, 500] }; // revoked, but the request for the model list only finds out after the next key was saved
  const reading = api.refreshModels();
  await api.saveKey({ host: "one", key: "sk-next-key-000000000003" });
  await reading;
  assert.deepEqual(await shown(), ["0003", 1, undefined]);

  answers = { "sk-poor-key-000000000004": [403, 0] };
  await assert.rejects(
    api.saveKey({ host: "one", key: "sk-poor-key-000000000004" }),
    /did not accept/,
    "a refusal in words counts, whatever its number",
  );
  await assert.rejects(api.saveKey({ host: "one", key: "\u200b" }), /not a key/);
  assert.equal((await shown())[0], "0003");
});

test("a refused key for one new host leaves another one alone that was added meanwhile", live, async (t) => {
  const { api } = await testApp(t, { one: await mockHost(() => say("Hi.")) });
  const slow = http.createServer((req, res) => setTimeout(() => res.writeHead(401).end("{}"), 500));
  await new Promise((resolve) => slow.listen(0, "127.0.0.1", resolve));
  t.after(() => slow.close());
  const refused = assert.rejects(
    api.saveHost({ name: "A", base: `http://127.0.0.1:${slow.address().port}`, wire: "chat", key: WRONG }),
    /A did not accept/,
  );
  await api.saveHost({ name: "B", base: `http://127.0.0.1:${await freePort()}`, wire: "chat" });
  await refused;
  assert.deepEqual(
    (await api.state()).hosts.filter(({ custom }) => custom).map(({ name }) => name),
    ["one", "B"],
  );
});
