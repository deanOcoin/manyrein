import assert from "node:assert/strict";
import test from "node:test";
import { chainOf, assignModel, appendPoint, copySteps } from "../web/flow-compose.mjs";
import { live as engine, mockHost, say, testApp, until } from "./helpers.mjs";
import { CHROME, openPage, pause } from "./page.mjs";

const live = CHROME ? engine : { skip: "needs Google Chrome" };
const rows = ["Plan", "Work", "Check"].map((name, n) => ({
  id: "n" + n,
  name,
  model: "one/same",
  prompt: n ? "Check {{Plan}} with {{request}}" : "Read.",
}));
test("chains, bulk assignment and copying preserve wiring and internal references", () => {
  const flow = chainOf("test", "Review", rows);
  assert.equal(flow.edges.length, 3);
  assert.deepEqual(appendPoint(flow), { from: "n2", out: "done" });
  assert.equal(appendPoint({ ...flow, edges: flow.edges.slice(0, 2) }), undefined);
  const alternate = assignModel(flow, new Set(["start", "n1", "n2"]), "two/same");
  assert.deepEqual(
    alternate.nodes.map((node) => node.model),
    [undefined, "one/same", "two/same", "two/same"],
  );
  let n = 10;
  const copies = copySteps(alternate, alternate, () => String(n++), 300, 10);
  assert.equal(copies.nodes.length, 3);
  assert.deepEqual(
    copies.edges.map((edge) => [edge.from, edge.to]),
    [
      ["10", "11"],
      ["11", "12"],
    ],
  );
  assert.equal(copies.nodes[2].prompt, "Check {{Plan 2}} with {{request}}");
  assert.equal(flow.nodes[2].model, "one/same");
});
const setup = async (t) => {
  const one = await mockHost(() => say("Greeting from the first service."));
  const two = await mockHost(() => say("Greeting from the second service."));
  two.model = { tools: false };
  const lab = await testApp(t, { one, two });
  const page = await openPage(t, lab);
  const run = page.run;
  await run(
    `import('/store.mjs').then(({set})=>set({draft:{cwd:${JSON.stringify(lab.cwd)},models:{main:"one/mock-1",planner:"one/mock-1",checker:"one/mock-1"}}}))`,
  );
  await page.painted();
  return { ...lab, page, run, one, two };
};
test("build and run across providers, inspect, restore and delete", live, async (t) => {
  const { page, run, api, one, two } = await setup(t);
  const click = page.click;
  await click(".library .button", "New workflow");
  await click(".builder-row:nth-child(2) .row-model");
  await until(() => page.box("dialog .provider-filter"));
  await run(
    `{const filter=document.querySelector("dialog .provider-filter");filter.value="two";filter.dispatchEvent(new Event("change",{bubbles:true}));}`,
  );
  await until(() => run('document.querySelectorAll("dialog .models tbody tr").length === 1'));
  assert.ok(await page.box("dialog .models tr", "Text only"));
  await click("dialog .models tbody .button", "Choose");
  assert.ok(await page.box(".builder-row:nth-child(2) .row-model", "two"));
  await click(".builder-row:nth-child(2) .move-down");
  assert.ok(await page.box(".builder-row:nth-child(3) .row-model", "two"));
  await click(".builder-actions .primary");
  await until(() => run('!!document.querySelector(".flow .fnode")'), 4000);
  const own = (await api.state()).flows.find((f) => f.own);
  assert.deepEqual(
    own.nodes.slice(1).map((node) => node.model),
    ["one/mock-1", "one/mock-1", "two/mock-1"],
  );
  assert.ok(await page.box(".outline-open", "two"));
  await click(".composer textarea");
  await page.type("Greet the reader");
  await click(".send.runs");
  await until(() => run('!!document.querySelector(".last-run .primary")'), 45000);
  assert.ok(await page.box(".last-run", "Read the answer"));
  assert.equal(one.requests.length, 2);
  assert.equal(two.requests.length, 1);
  assert.equal(two.requests[0].body.tools?.length ?? 0, 0);
  assert.match(JSON.stringify(two.requests[0].body), /Greeting from the first service/);
  assert.match(await run('document.querySelector(".live-preview").textContent'), /Greeting from the second/);
  await click(".topbar [aria-label='Delete task']");
  await click(".delete-task button", "Archive instead");
  await until(() => run('!!document.querySelector(".task-library button")'));
  await click(".task-library button", "Archived");
  await click(".task-entry .nav-item", "Greet");
  await until(() => page.box(".topbar [aria-label='Delete task']"), 4000);
  assert.ok(await page.box(".monitor-head"));
  await click(".topbar [aria-label='Delete task']");
  await click(".delete-task .destructive");
  await until(async () => !(await api.state()).tasks.length);
  const state = await api.state();
  assert.deepEqual(state.archived, []);
  assert.ok(state.flows.some((f) => f.id === own.id));
  assert.deepEqual(page.errors, []);
});
test("the page, graph inspector and model list stay reachable in a small window", live, async (t) => {
  const { page, run } = await setup(t);
  await page.send("Emulation.setDeviceMetricsOverride", {
    width: 930,
    height: 610,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const check = async (selector) => {
    const [fits, scrolls] = await run(
      `(()=>{const el=document.querySelector('${selector}');el.scrollTop=el.scrollHeight;return [el.scrollWidth<=el.clientWidth+1,el.scrollTop>0 && Math.abs(el.scrollHeight-el.clientHeight-el.scrollTop)<2]})()`,
    );
    assert.ok(fits, selector + " fits horizontally");
    assert.ok(scrolls, selector + " scrolls to end");
  };
  await check(".page.start");
  await page.click(".choice", "Plan, build, check");
  await page.click(".switch-view button", "Graph");
  await until(() => page.box(".outline-open", "Plan"));
  await page.click(".outline-open", "Plan");
  await check(".flow-side");
  await page.click(".canvas-panel button");
  assert.equal(await page.box(".flow-side"), null);
  await page.click(".nav-item", "Models and keys");
  await check(".page");
  assert.ok(await page.box(".provider-filter"));
  assert.ok(await page.box(".models tr", "Text only"));
  assert.deepEqual(page.errors, []);
});
test("reading position survives switching to the graph and Latest resumes following", live, async (t) => {
  const host = await mockHost(() =>
    say(Array.from({ length: 100 }, (_, i) => "Paragraph " + (i + 1) + " of the report.").join("\n\n")),
  );
  const lab = await testApp(t, { one: host });
  const task = await lab.start({ prompt: "Summarize the work." });
  const page = await openPage(t, lab);
  const { run, click } = page;
  await click(".task-entry .nav-item", "Summarize");
  await until(() =>
    run(
      '(()=>{const e=document.querySelector(".scroll");return e?.scrollTop>500 && e.scrollHeight-e.clientHeight-e.scrollTop<2})()',
    ),
  );
  await pause(200);
  await run(
    '(()=>{const e=document.querySelector(".scroll"); e.dispatchEvent(new WheelEvent("wheel",{deltaY:-300}));e.scrollTop=215})()',
  );
  await until(() => run('!!document.querySelector(".jump")'));
  assert.equal(await run('document.querySelector(".scroll").scrollTop'), 215);
  await click(".switch-view button", "Graph");
  await until(() => page.box(".monitor-head"));
  assert.equal(
    await run('import("/store.mjs").then(({state})=>state.views[state.taskId].lanes.main.reading?.top)'),
    215,
  );
  await click(".switch-view button", "Chat");
  await until(() => run('document.querySelector(".scroll")?.scrollTop === 215'));
  assert.equal(await run('document.querySelector(".scroll").scrollTop'), 215);
  await click(".jump");
  await until(() =>
    run(
      '(()=>{const e=document.querySelector(".scroll");return e.scrollHeight-e.scrollTop-e.clientHeight<2})()',
    ),
  );
  await click(".composer textarea");
  await page.type("An extended draft.\n".repeat(100));
  await page.painted();
  assert.ok(
    await run(
      '(()=>{const e=document.querySelector(".composer textarea");return e.scrollHeight>e.clientHeight && e.scrollTop>0 && e.clientHeight<innerHeight/2})()',
    ),
  );
  assert.ok(task.id);
  assert.deepEqual(page.errors, []);
});
test("settings, provider search, spending and activity work at the minimum window size", live, async (t) => {
  const { page, run } = await setup(t);
  await run(`document.documentElement.dataset.shell = "${process.platform === "win32" ? "windows" : "mac"}"`);
  await page.send("Emulation.setDeviceMetricsOverride", {
    width: 640,
    height: 480,
    deviceScaleFactor: 1,
    mobile: false,
  });
  // The menu slides in and out, and covers the button that opens it until it is gone.
  const menu = (edge) =>
    until(() => run(`document.querySelector(".sidebar").getBoundingClientRect().${edge}`));
  const open = async (name) => {
    await menu("right <= 0");
    await page.click(".sidebar-button button");
    await menu("left === 0");
    await page.click(".nav-links .nav-item", name);
    await until(() => page.box(".page h1", name));
    assert.ok(await run('document.querySelector(".main").scrollWidth<=innerWidth+1'));
    assert.ok(await run('document.querySelector(".page").scrollWidth<=innerWidth+1'));
  };
  await open("Settings");
  await page.click(".settings-page .collection-tabs button", "Models");
  assert.ok(await page.box(".settings-page h2", "Models and cost"));
  await open("Models and keys");
  await page.click('input[aria-label="Search providers"]');
  await page.type("anthropic");
  await pause(120);
  assert.ok(await page.box(".host-card h3", "Anthropic"));
  await open("Spending");
  await page.click(".collection-tabs button", "7 days");
  await open("Activity");
  await open("Tools");
  if (process.platform === "win32") {
    await open("Security work");
    await page.click(".page .tabs button", "Your own findings");
    await page.click(".page .button", "New finding");
    await page.click('dialog input[name="project"]');
    await page.type("Field notes");
    await page.click('dialog input[name="title"]');
    await page.type("Keep account names out of logs");
    await page.click("dialog .button", "Save finding");
    await until(() => page.box(".finding-head", "Keep account names out of logs"));
    await page.click(".finding .button", "Mark fixed");
    await until(() => page.box(".finding .button", "Reopen"));
    assert.ok(await page.box(".page .button", "Download SARIF"));
    assert.ok(await run('document.querySelector(".page").scrollWidth<=innerWidth+1'));
  }
  assert.deepEqual(page.errors, []);
});
