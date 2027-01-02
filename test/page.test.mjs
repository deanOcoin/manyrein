import assert from "node:assert/strict";
import test from "node:test";
import { graphOf } from "../web/flow-presets.mjs";
import { liveApp, mockHost, say, testApp, until } from "./helpers.mjs";
import { CHROME, openPage, pause } from "./page.mjs";

const live = CHROME ? liveApp : { skip: "needs Google Chrome" };
const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

async function start(t, answer = () => say("Done.")) {
  const host = await mockHost(answer, { models: ["mock-1", "mock-2", "mock-3"] });
  const lab = await testApp(t, { one: host });
  const page = await openPage(t, lab);
  /** Runs code with what the page knows: `state`, the options of the new task, and its graph. */
  const look = (code) =>
    page.run(`(async () => {
      const [{ state }, { startOptions }, { flowOf }] = await Promise.all(
        ["/store.mjs", "/composer.mjs", "/work.mjs"].map((file) => import(file)),
      );
      const options = startOptions();
      const flow = flowOf(options.mode, options.models);
      return ${code};
    })()`);
  return { ...lab, page, look };
}

test("explanations go away with the mouse and never cover what they explain", live, async (t) => {
  const { page } = await start(t);
  const card = () =>
    page.run(`(() => {
      const card = document.getElementById("tip-card");
      if (!card.matches(":popover-open")) return null;
      const { left, top, right, bottom } = card.getBoundingClientRect();
      return { title: card.firstChild.textContent, left, top, right, bottom };
    })()`);
  const opens = (title) => until(async () => (await card())?.title === title, 3000);
  const isGone = async () => (await pause(120), !(await card()));

  const preset = await page.point(".choice", "Lead and helper");
  assert.equal(await card(), null, "not at once");
  await opens("Lead and helper");
  const open = await card();
  assert.ok(!overlaps(open, preset), "it is beside the preset");
  // Straight over the card, which used to keep it open.
  await page.move((open.left + open.right) / 2, (open.top + open.bottom) / 2);
  assert.notEqual((await card())?.title, "Lead and helper");
  await page.move(660, 14);
  assert.ok(await isGone(), "nothing stays in the open");

  // In a menu, the entries around it stay readable.
  await page.click(".composer-tools .menu-button", "Deep");
  await until(() => page.run(`document.querySelector(".menu:popover-open") !== null`));
  assert.ok(await isGone(), "a click puts it away");
  await page.key("Escape");

  await page.point(".nav-item", "Settings");
  await opens("Settings");
  await page.click(".nav-item", "Tools");
  await pause(700);
  assert.equal(await card(), null, "nothing pops up when the page changes under the mouse");
  assert.deepEqual(page.errors, []);
});

// One loop exercises every round trip, including all the example workflows.
test(
  "every preset has a graph, and one switch leads there and back",
  { ...live, timeout: 600_000 },
  async (t) => {
    const { page, look } = await start(t);
    const place = await page.box(".switch-view button", "Graph");
    const presets = await look(`state.modes.filter((mode) => !mode.hidden && mode.id !== "verify")
    .map(({ id, name, tagline }) => ({ id, name, tagline }))`);
    assert.ok(presets.length >= 17);
    for (const { id, name, tagline } of presets) {
      await page.click(".choice", name + tagline);
      await until(async () => (await look("options.mode")) === id);
      await page.click(".switch-view button", "Graph");
      await until(() =>
        page.run(
          '!!document.querySelector(".topbar .menu-button") && !!document.querySelector(".fnode .ftitle b")',
        ),
      );
      const { drawn, wanted, label } = await look(`({
      drawn: [...document.querySelectorAll(".fnode .ftitle b")].map((title) => title.textContent),
      wanted: flow.nodes.map((node) => node.name),
      label: document.querySelector(".topbar .menu-button").textContent.trim(),
    })`);
      assert.deepEqual([label, drawn], [name, wanted]);
      assert.ok(await page.box(".send.runs", "Run"), "it can be started from here");
      assert.deepEqual(await page.box(".switch-view button", "Graph"), place, "the switch stays in place");
      await page.click(".switch-view button", "Simple");
      await until(() => page.run('!!document.querySelector(".choice[aria-pressed=true] b")'));
      assert.ok(await page.box(".send.runs", "Run"));
      assert.equal(
        await page.run(`document.querySelector(".choice[aria-pressed=true] b").textContent`),
        name,
      );
      assert.equal(await look("options.mode"), id);
    }
    assert.deepEqual(page.errors, []);
  },
);

test("a changed graph becomes your own version, and undoing it the preset again", live, async (t) => {
  const { page, look, api } = await start(t);
  const saved = async () => (await api.state()).flows.filter((flow) => flow.own).map((flow) => flow.name);
  await page.click(".choice", "Plan, build, check");
  await page.click(".switch-view button", "Graph");
  const place = await page.box("[data-node=fix]");
  await pause(400);
  assert.deepEqual(await page.box("[data-node=fix]"), place, "the graph opens where it stays");
  await page.click("[data-node=fix]");
  await until(() => page.box(".flow-side textarea"));
  await page.run(`(() => {
    const field = document.querySelector(".flow-side textarea");
    field.focus();
    field.setSelectionRange(0, 0);
  })()`);
  await page.type("Be brief. ");
  await until(async () => (await look("options.mode")).startsWith("flow:"));
  await until(async () => (await saved()).join() === "Plan, build, check, my version");

  await page.click(".switch-view button", "Simple");
  const text = await page.run(`document.querySelector(".own-version").innerText`);
  assert.match(text, /Plan, build, check, with 1 change\s+"Fix" has other instructions\./);
  assert.equal(
    await page.run(`document.querySelector(".choice[aria-pressed=true] b").textContent`),
    "Plan, build, check, my version",
  );

  await page.click(".switch-view button", "Graph");
  await page.run(`document.querySelector(".flow").focus()`);
  await page.key("z", 4);
  await until(async () => (await look("options.mode")) === "relay");
  await until(async () => (await saved()).length === 0);
  await page.key("z", 12);
  await until(async () => (await look("flow.name")) === "Plan, build, check, my version");
  await until(async () => (await saved()).length === 1);

  // Going back to the preset is a new start: undo cannot reach into the version any more.
  await page.click(".switch-view button", "Simple");
  await page.click(".origin .button", "as it is");
  assert.equal(await look("options.mode"), "relay");
  await page.click(".switch-view button", "Graph");
  await page.run(`document.querySelector(".flow").focus()`);
  for (const modifiers of [4, 4, 12, 12]) await page.key("z", modifiers);
  await pause(900);
  assert.deepEqual(await saved(), ["Plan, build, check, my version"], "it is still there, as it was");
  assert.match(await look(`state.flows.find((flow) => flow.own).nodes.at(-1).prompt`), /^Be brief\./);

  // A version that is deleted elsewhere must not take the start page with it.
  await page.click(".switch-view button", "Simple");
  await page.click(".choice", "my version");
  const { id } = (await api.state()).flows.find((flow) => flow.own);
  await api.removeFlow({ id });
  await until(async () => (await look("options.mode")) === "solo");
  await page.click(".switch-view button", "Graph");
  assert.ok(await page.box("[data-node=work]"));
  assert.deepEqual(page.errors, []);
});

const engagements = process.platform === "win32" ? { skip: "no engagements on Windows" } : live;
test("an engagement that came with a security preset goes away with it", engagements, async (t) => {
  const { page, look, api } = await start(t);
  await api.practice({});
  await until(() => look("state.engagements.length === 1"));
  await page.click(".choice", "Web app test");
  assert.ok(await look("options.engagementId"));
  await page.click(".choice", "Solo");
  assert.equal(await look("options.engagementId ?? null"), null, "ordinary work is not locked to its scope");
  // What the user picks stays.
  await page.run(`import("/store.mjs").then(({ set, state }) =>
    set({ draft: { engagementId: state.engagements[0].id, mode: "fix", findingId: "x" } }))`);
  await until(() => look(`options.mode === "fix"`));
  await page.click(".choice", "Security sweep");
  assert.deepEqual(await look("[Boolean(options.engagementId), options.findingId ?? null]"), [true, null]);
  await page.click(".choice", "Solo");
  assert.ok(await look("options.engagementId"));
  assert.deepEqual(page.errors, []);
});

test("a run started from the graph lights it up step by step", live, async (t) => {
  let isHeld = true;
  const { page, look, cwd } = await start(t, async (body) => {
    const text = JSON.stringify(body.messages.at(-1).content);
    if (text.includes("numbered steps")) while (isHeld) await pause(20);
    return say(text.includes('\\"ok\\"') ? '{"ok": true, "problems": []}' : "Done.");
  });
  const states = () =>
    page.run(`Object.fromEntries([...document.querySelectorAll(".fnode")].map((step) => [
      step.dataset.node,
      ["running", "done", "failed"].find((name) => step.classList.contains(name)) ?? "ahead",
    ]))`);
  await page.click(".choice", "Plan, build, check");
  await page.click(".switch-view button", "Graph");
  await page.click(".send.runs");
  assert.match(
    await page.run(`document.querySelector(".composer-hint").textContent`),
    /Say what should be done/,
  );
  await page.run(`import("/store.mjs").then(({ set }) => set({ draft: { cwd: ${JSON.stringify(cwd)} } }))`);
  await pause(100);
  await page.click(".composer textarea");
  await page.type("Look at the readme");
  await page.click(".send.runs");
  await until(async () => (await states().catch(() => ({}))).plan === "running");
  assert.deepEqual(await states(), {
    start: "done",
    plan: "running",
    build: "ahead",
    check: "ahead",
    fix: "ahead",
  });
  assert.deepEqual(
    Object.keys(await states()),
    graphOf("relay").nodes.map((node) => node.id),
  );
  isHeld = false;
  await until(async () => (await look("state.tasks[0].status")) === "idle");
  await until(async () => (await states()).check === "done");
  assert.equal((await states()).fix, "ahead", "nothing had to be fixed");
  await until(() => page.box(".last-run .button", "Read the answer"));
  await page.click(".last-run .button", "Read the answer");
  await until(() => page.run(`document.querySelector(".run-steps") !== null`));
  assert.deepEqual(page.errors, []);
});
