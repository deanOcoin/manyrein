import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { parseJson } from "../server/modes.mjs";
import { ENGINE, call, mockHost, say, testApp } from "./helpers.mjs";

const live = { skip: ENGINE ? false : "the Codex engine is not installed; run npm start once" };
const MODELS = ["mock-1", "mock-2", "mock-3", "mock-4"];
const model = (n) => `one/mock-${n}`;
const add = (file, text) => call("apply_patch", { input: `*** Begin Patch\n*** Add File: ${file}\n+${text}\n*** End Patch` });
/** The prompt that started the current turn, as the host sees it. */
const asked = (body) => body.messages.filter((m) => m.role === "user" && !String(m.content).startsWith("<system_note>")).at(-1).content;
const isNew = (body) => body.messages.at(-1).role === "user";

const ENGAGEMENT = {
  name: "Lab",
  kind: "lab",
  authorization: "My own lab machine",
  scope: ["127.0.0.1", "example.com"],
  exclude: [],
  confirmed: true,
};
const FINDING = {
  title: "Debug page is public",
  target: "http://127.0.0.1/debug",
  description: "The debug page needs no login.",
  steps: "1. Open /debug",
  evidence: "200 OK",
  impact: "Reveals settings",
  remediation: "Require login",
  cvss_vector: "CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:L/VI:N/VA:N/SC:N/SI:N/SA:N",
  cwe: "CWE-489",
};

test("JSON is found inside prose and code fences", () => {
  assert.deepEqual(parseJson('Sure!\n```json\n{"ok": true}\n```\nDone.'), { ok: true });
  assert.deepEqual(parseJson('I think {"best": "B", "notes": {"A": "x"}} fits.'), { best: "B", notes: { A: "x" } });
  assert.equal(parseJson("no json here"), undefined);
});

test("plan, build, check: problems go back to the builder once", live, async (t) => {
  let checks = 0;
  const host = await mockHost((body) => {
    if (body.model === "mock-2") return say("1. Create a.txt");
    if (body.model === "mock-3") return say(++checks === 1 ? '{"ok": false, "problems": ["a.txt: wrong word"]}' : '{"ok": true, "problems": []}');
    if (!isNew(body)) return say("Built.");
    return add(asked(body).includes("A reviewer checked") ? "b.txt" : "a.txt", "hi");
  }, { models: MODELS });
  const { start, events, cwd } = await testApp(t, { one: host });
  const task = await start({ prompt: "Make a file", mode: "relay", models: { main: model(1), planner: model(2), checker: model(3) } });
  const { steps } = events(task.id, "run/step").at(-1);
  assert.deepEqual(steps.map((step) => [step.name, step.status]), [["Plan", "done"], ["Build", "done"], ["Check", "done"], ["Fix", "done"], ["Check", "done"]]);
  assert.ok(fs.existsSync(path.join(cwd, "b.txt")));
  assert.match(events(task.id, "run/finished")[0].message.text, /found no problems/);
  const checker = host.requests.find(({ body }) => body.model === "mock-3").body;
  assert.match(asked(checker), /\+hi/, "the checker sees the real changes");
});

test("until it passes: the app runs the check and a stronger model steps in", live, async (t) => {
  const host = await mockHost((body) => {
    if (!isNew(body)) return say("All tests pass.");
    return body.model === "mock-2" ? add("done.txt", "ok") : say("I think it works.");
  }, { models: MODELS });
  const { start, events } = await testApp(t, { one: host });
  const task = await start({ prompt: "Create done.txt", mode: "loop", check: "test -f done.txt", models: { main: model(1), stronger: model(2) } });
  assert.match(events(task.id, "run/finished")[0].message.text, /passed after 3 attempts/);
  const { steps } = events(task.id, "run/step").at(-1);
  assert.deepEqual(steps.filter((step) => step.model).map((step) => step.model), [model(1), model(1), model(2)]);
});

test("race: nothing touches the project until a result is chosen", live, async (t) => {
  const host = await mockHost((body) => {
    if (body.model === "mock-3") return say('{"best": "B", "why": "It passed the check.", "notes": {"A": "failed", "B": "good"}}');
    if (!isNew(body)) return say("Done.");
    return add(body.model === "mock-1" ? "wrong.txt" : "right.txt", "x");
  }, { models: MODELS });
  const { start, events, api, cwd } = await testApp(t, { one: host });
  const task = await start({ prompt: "Create right.txt", mode: "race", check: "test -f right.txt", models: { main: model(1), second: model(2), judge: model(3) } });
  const finished = events(task.id, "run/finished")[0];
  assert.equal(finished.status, "choosing");
  assert.deepEqual(finished.candidates.map((c) => [c.letter, c.check]), [["A", false], ["B", true]]);
  assert.equal(finished.advice.best, "B");
  assert.deepEqual(fs.readdirSync(cwd), ["readme.md"]);

  await api.choose({ taskId: task.id, runId: finished.runId, letter: "B" });
  assert.deepEqual(fs.readdirSync(cwd).sort(), ["readme.md", "right.txt"]);
  assert.equal(fs.existsSync(finished.candidates[0].dir), false, "copies are cleaned up");
  await api.undo({ taskId: task.id, before: events(task.id, "run/finished").at(-1).before });
  assert.deepEqual(fs.readdirSync(cwd), ["readme.md"]);
});

test("council: members answer alone, the chair sees all, nobody can write", live, async (t) => {
  const host = await mockHost((body) => {
    if (body.model === "mock-1") return say("Combined. Where they disagreed: nothing.");
    return isNew(body) ? call("exec_command", { cmd: "echo x > hacked.txt" }) : say(`Answer from ${body.model}`);
  }, { models: MODELS });
  const { start, cwd } = await testApp(t, { one: host });
  await start({ prompt: "Which database?", mode: "council", models: { main: model(1), second: model(2), third: model(3) } });
  const chair = host.requests.find(({ body }) => body.model === "mock-1").body;
  assert.match(asked(chair), /Answer from mock-2[\s\S]*Answer from mock-3/);
  assert.deepEqual(fs.readdirSync(cwd), ["readme.md"]);
});

test("security sweep: a finding counts only after another model reproduces it", live, async (t) => {
  const host = await mockHost((body) => {
    const text = asked(body);
    if (body.model === "mock-1") return say(text.startsWith("Map") ? '{"areas": [{"name": "Web", "where": "/", "why": "x", "how": "y"}]}' : "Summary.");
    if (body.model === "mock-3") return say('{"result": "reproduced", "evidence": "200 OK", "note": "Opened without login."}');
    return isNew(body) ? call("report_finding", FINDING) : say("Reported one issue.");
  }, { models: MODELS });
  const { start, api, app, events } = await testApp(t, { one: host });
  const engagement = await api.saveEngagement(ENGAGEMENT);
  const task = await start({ prompt: "Go", mode: "sweep", engagementId: engagement.id, models: { main: model(1), hunter: model(2), verifier: model(3) } });
  const [finding] = app.security.findings();
  assert.equal(finding.status, "confirmed");
  assert.deepEqual([finding.score, finding.severity], [6.9, "medium"]);
  assert.deepEqual(finding.history.map((entry) => entry.by), [model(2), model(3)]);
  assert.equal(events(task.id, "run/finished")[0].status, "done");
  const { text } = await api.report({ id: engagement.id });
  assert.match(text, /Debug page is public \| medium \| 6.9 \| confirmed/);
  const sarif = JSON.parse((await api.report({ id: engagement.id, format: "sarif" })).text);
  assert.equal(sarif.runs[0].results[0].ruleId, "CWE-489");
});

test("fix and retest: only a failed attack marks a finding as fixed", live, async (t) => {
  const host = await mockHost((body) => {
    if (body.model === "mock-3") return say('{"result": "not reproduced", "evidence": "403", "note": "Now needs a login."}');
    return isNew(body) ? add("fix.txt", "x") : say("Fixed.");
  }, { models: MODELS });
  const { start, api, app } = await testApp(t, { one: host });
  const engagement = await api.saveEngagement(ENGAGEMENT);
  app.store.write("findings.json", [{ ...FINDING, id: "f1", engagementId: engagement.id, status: "confirmed", severity: "medium", score: 6.9, history: [{ at: 1, note: "" }] }]);
  await start({ prompt: "", mode: "fix", engagementId: engagement.id, models: { main: model(1), verifier: model(3) } });
  assert.equal(app.security.finding("f1").status, "fixed");
});

test("the engagement's scope is enforced and its evidence log shows tampering", live, async (t) => {
  const open = net.createServer().listen(0, "127.0.0.1");
  t.after(() => open.close());
  await new Promise((resolve) => open.once("listening", resolve));
  const script = [
    call("exec_command", { cmd: "curl -sS -m 5 https://example.org" }),
    call("check_ports", { host: "127.0.0.1", ports: `${open.address().port}` }),
    call("check_ports", { host: "192.0.2.1", ports: "80" }),
    say("Finished."),
  ];
  const host = await mockHost((_body, n) => script[n - 1]);
  const { start, send, api, app, events, dataDir } = await testApp(t, { one: host });
  const engagement = await api.saveEngagement(ENGAGEMENT);
  assert.deepEqual(await api.testScope(ENGAGEMENT), { locked: true, hosts: 2 });
  const task = await start({ prompt: "Try", engagementId: engagement.id });

  assert.equal(events(task.id, "app/blocked")[0].host, "example.org");
  const results = host.requests.at(-1).body.messages.filter((m) => m.role === "tool").map((m) => m.content);
  assert.match(results[1], new RegExp(`open: ${open.address().port}`));
  assert.match(results[2], /192\.0\.2\.1 is not in scope/);

  assert.equal((await api.evidence({ id: engagement.id })).broken, -1);
  const file = path.join(dataDir, `evidence/${engagement.id}.jsonl`);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("example.org", "example.com"));
  assert.equal((await api.evidence({ id: engagement.id })).broken, 0);

  await api.saveEngagement({ ...ENGAGEMENT, id: engagement.id, ends: "2020-01-01" });
  await send(task.id, "More");
  assert.match(events(task.id, "run/finished").at(-1).error, /ended on 2020-01-01/);
  await assert.rejects(api.saveEngagement({ ...ENGAGEMENT, confirmed: false }), /Confirm that you are authorized/);
  await assert.rejects(api.saveEngagement({ ...ENGAGEMENT, scope: ["*"] }), /is not a host/);
  assert.ok(app.tasks.get(task.id).engagementId);
});

test("conversations that run side by side share what is left of a budget", live, async (t) => {
  const host = await mockHost(async (body) => {
    await new Promise((resolve) => setTimeout(resolve, 250));
    return isNew(body) ? add("x.txt", "x") : say("Done.");
  }, { models: MODELS });
  const { start } = await testApp(t, { one: host });
  await start({ prompt: "Go", mode: "race", cap: 0.3, models: { main: model(1), second: model(2), third: model(3), judge: model(4) } });
  const together = host.requests.slice(0, 3).map(({ body }) => body.max_tokens);
  // $0.30 at $10 per million is 30,000 tokens in total, not for each of them.
  assert.ok(Math.max(...together) <= 30_000 / 1.5 && together.reduce((a, b) => a + b, 0) < 45_000, String(together));
});
