import test from "node:test";
import assert from "node:assert/strict";
import { ENGINE, mockHost, say, testApp, until } from "./helpers.mjs";
import { CHROME, openPage, pause } from "./page.mjs";

const live = { skip: ENGINE && CHROME ? false : "needs Chrome and the engine" };
async function graph(t, answer) {
  const host = await mockHost(answer ?? (() => say("Hello")));
  const lab = await testApp(t, { one: host });
  const page = await openPage(t, lab);
  await page.run(
    `import("/store.mjs").then(({set})=>set({draft:{cwd:${JSON.stringify(lab.cwd)},models:{main:"one/mock-1"}}}))`,
  );
  await page.click(".library .button", "New workflow");
  await page.click(".builder-actions .primary");
  await until(() => page.box(".outline-open"));
  return page;
}

test("the live canvas supports inspection, panning and resuming follow", live, async (t) => {
  let held = true;
  const page = await graph(t, async (_, n) => {
    if (n === 2) while (held) await pause(25);
    return say("Step " + n);
  });
  const { run, click, box, send } = page;
  const following = () => run('document.querySelector(".follow-live")?.getAttribute("aria-pressed")');
  try {
    await click(".composer textarea");
    await page.type("Report the steps.");
    await click(".send.runs");
    await until(() => box(".fnode.running", "Build"), 35000);
    await pause(350);
    assert.equal(await following(), "true");
    assert.equal(await run('document.querySelector(".flow .horizon") === null'), true);
    await click(".fnode.k-model .planet");
    assert.equal(await box(".reasoning-menu:popover-open"), null);
    assert.deepEqual(page.errors, []);
    assert.equal(await following(), "false");
    assert.ok(await box(".fnode.chosen", "Plan"));
    assert.ok(await box(".live-preview", "Step 1"));
    await click(".live-preview .planet-info");
    await until(() => box(".model-details:popover-open .model-id", "mock-1"));
    await page.key("Escape");
    await click(".follow-live");
    assert.equal(await following(), "true");
    assert.equal(await box(".fnode.chosen"), null);
    const point = await page.point(".fnode", "Build");
    const event = (type, delta, buttons) =>
      page.send("Input.dispatchMouseEvent", {
        type,
        button: "left",
        buttons,
        x: point.x + delta,
        y: point.y,
      });
    await event("mousePressed", 0, 1);
    await event("mouseMoved", 70, 1);
    await pause(110);
    await event("mouseReleased", 70, 0);
    assert.equal(await following(), "false");
    assert.ok((await box(".fnode", "Build")).x > point.x + 45);
    await click(".follow-live");
    assert.equal(await following(), "true");
    await send("Emulation.setDeviceMetricsOverride", {
      width: 640,
      height: 480,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await until(async () => {
      const current = await box(".fnode.running", "Build");
      const bar = await box(".flow-bar");
      return current && current.bottom < bar.top;
    }, 5000);
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1260,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
  } finally {
    held = false;
  }
  await until(() => box(".last-run .primary"), 30000);
  await pause(450);
  await click(".fnode", "Review");
  assert.ok(await box(".live-preview", "Step 3"));
  await click(".back-all");
  assert.equal(await box(".fnode.chosen"), null);
  assert.deepEqual(page.errors, []);
});

test(
  "node planets open reasoning by pointer or keyboard without changing the step or blocking drags",
  live,
  async (t) => {
    const page = await graph(t);
    const { run, click, box, key, send } = page;
    const open = () => box(".step-thinking .reasoning-menu:popover-open .use-task[aria-checked=true]");
    const planet = ".fnode.k-model .planet";
    assert.equal(await run(`document.querySelectorAll(".flow .horizon, .flow .sky").length`), 0);
    assert.ok(
      await run(
        `["::before","::after"].every(pseudo => getComputedStyle(document.querySelector(".flow"), pseudo).content === "none")`,
      ),
    );
    assert.equal(await run(`document.querySelectorAll("${planet}").length`), 3);
    await click(".canvas-panel button");
    await pause(350);
    await click(planet);
    await until(open, 3000);
    assert.ok(await box(".fnode.chosen", "Plan"));
    await key("Escape");
    assert.ok(await run(`document.activeElement.matches(".step-thinking .effort-control")`));
    await run(`document.querySelectorAll(".fnode.k-model")[1].focus({preventScroll:true})`);
    await key("r");
    await until(open, 3000);
    assert.ok(await box(".fnode.chosen", "Build"));
    await key("Escape");
    assert.equal(await run(`document.querySelectorAll(".fnode .planet[data-level='2']").length`), 3);
    const before = await page.point(".fnode.chosen .planet");
    const drag = (type, delta, buttons) =>
      send("Input.dispatchMouseEvent", {
        type,
        button: "left",
        buttons,
        x: before.x + delta,
        y: before.y,
      });
    await drag("mousePressed", 0, 1);
    await drag("mouseMoved", 70, 1);
    await drag("mouseReleased", 70, 0);
    await pause(350);
    assert.ok((await box(".fnode.chosen .planet")).x > before.x + 40);
    assert.equal(await box(".reasoning-menu:popover-open"), null);
    assert.deepEqual(page.errors, []);
  },
);

test(
  "reasoning is scoped to a step, zoom resets mid-animation and add stays on the canvas",
  live,
  async (t) => {
    const page = await graph(t);
    const { run, send, box, click, key } = page;
    const size = (width, height) =>
      send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1.25,
        mobile: false,
      });
    const waitFor = async (selector) => until(() => box(selector), 5000);
    const contains = (outer, inner) =>
      inner.left >= outer.left &&
      inner.right <= outer.right &&
      inner.top >= outer.top &&
      inner.bottom <= outer.bottom;
    await click(".outline-open", "Build");
    await click(".inspector-title .planet-info");
    await until(() => box(".model-details:popover-open .model-id", "mock-1"));
    await key("Escape");
    await click(".step-thinking .effort-control");
    await waitFor('.reasoning-menu [data-effort="max"]');
    await click('.reasoning-menu [data-effort="max"]');
    await waitFor(".fnode.chosen .planet[data-level='3']");
    assert.equal(await run("document.querySelectorAll(\".fnode .planet[data-level='3']\").length"), 1);
    await click(".step-thinking .effort-control");
    await waitFor(".reasoning-menu .use-task");
    await click(".reasoning-menu .use-task");
    await waitFor(".fnode.chosen .planet[data-level='2']");
    await click(".step-nav .quiet");
    await run(`{
    document.querySelector('.flow-bar [aria-label="Closer"]').click();
    document.querySelector('.flow-bar [aria-label="Normal size"]').click();
  }`);
    await pause(500);
    assert.equal(await run('document.querySelector(".flow-bar .quiet").textContent'), "100%");
    await click(".flow-bar .button", "Add step");
    await size(640, 480);
    await pause(500);
    assert.ok(contains(await box(".flow"), await box(".quick-add")));
    assert.equal(await run('document.activeElement.getAttribute("role")'), "combobox");
    const head = await box(".quick-title");
    const before = await box(".fnode", "Plan");
    await send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: head.x,
      y: head.y,
      deltaX: 0,
      deltaY: 125,
    });
    await until(() => run('document.querySelector(".quick-list").scrollTop > 80'), 5000);
    assert.deepEqual(await box(".fnode", "Plan"), before);
    await key("Tab");
    assert.equal(await run('document.activeElement.closest(".quick-title") !== null'), true);
    await key("Enter");
    await until(async () => !(await box(".quick-add")));
    assert.equal(await run('document.querySelectorAll(".fnode").length'), 4);
    await key("n");
    await waitFor(".quick-add");
    await page.type("Model step");
    await key("Enter");
    await until(() => run('document.querySelectorAll(".fnode").length === 5'));
    await pause(600);
    assert.ok(contains(await box(".flow"), await box(".fnode.chosen")));
    for (const [w, h] of [
      [640, 480],
      [725, 560],
      [780, 800],
      [840, 640],
      [862, 620],
      [1380, 920],
    ]) {
      await size(w, h);
      await pause(180);
      for (const selector of [".flow-side", ".flow-bar"]) {
        assert.ok(
          await run(`(() => {
        const el = document.querySelector('${selector}');
        return el.scrollWidth <= el.clientWidth + 1;
      })()`),
          selector + " fits at " + w,
        );
      }
    }
    assert.deepEqual(page.errors, []);
  },
);

test("Show all fits a 60-node graph and selecting a step restores readable text", live, async (t) => {
  const page = await graph(t);
  const { run, box, click } = page;
  await run(`(async () => {
    const { chainOf } = await import("/flow-compose.mjs");
    const { set, keepFlow } = await import("/store.mjs");
    const rows = Array.from({length: 59}, (_, i) => ({id:"n" + i, name:"Stage " + (i + 1), model:"one/mock-1"}));
    const flow = chainOf("long", "A large workflow", rows);
    keepFlow(flow);
    set({draft: {mode: "flow:" + flow.id}});
  })()`);
  await until(() => run('document.querySelectorAll(".fnode").length === 60'));
  await click('.flow-bar [aria-label="Show all"]');
  await until(async () => {
    const first = await box(".fnode.k-start");
    const last = await box(".fnode[data-node=n58]");
    return first.top > (await box(".flow")).top && last.bottom < (await box(".flow-bar")).top;
  }, 6000);
  await click(".outline-open", "Stage 59");
  await until(async () => {
    const last = await box(".fnode.chosen");
    return last && last.right - last.left > 180 && last.bottom < (await box(".flow-bar")).top;
  }, 6000);
  assert.deepEqual(page.errors, []);
});
