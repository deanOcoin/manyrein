import assert from "node:assert/strict";
import test from "node:test";
import { chainOf } from "../web/flow-compose.mjs";
import { skyFor } from "../web/sky.mjs";
import { ENGINE, mockHost, say, testApp, until } from "./helpers.mjs";
import { CHROME, openPage } from "./page.mjs";

const live = { skip: ENGINE && CHROME ? false : "needs Chrome and the engine" };
const main = "one/gpt-one";
const second = "two/claude-two";

async function prepare(t, flow) {
  const one = await mockHost(() => say("ok"), { models: ["gpt-one"] });
  const two = await mockHost(() => say("ok"), { models: ["claude-two"] });
  two.model = { efforts: ["low", "medium", "high", "xhigh"] };
  const lab = await testApp(t, { one, two });
  if (flow) await lab.api.saveFlow(flow);
  const page = await openPage(t, lab);
  const draft = { cwd: lab.cwd, models: { main }, effort: "high" };
  await page.run(`import('/store.mjs').then(({set})=>set({draft:${JSON.stringify(draft)}}))`);
  await until(() => page.box(".composer .menu-button", "gpt-one"));
  const horizon = (model, level) =>
    until(
      () =>
        page.run(
          `document.querySelector('.horizon img[src="${skyFor(model, level).src}"]')?.naturalWidth > 0`,
        ),
      5000,
    );
  return { ...page, api: lab.api, horizon, one, two };
}

test(
  "Dropping a .manyrein setup on the draft previews it before importing and shows fixed step reasoning",
  live,
  async (t) => {
    const { run, click, type, box, horizon, one, two, api, errors } = await prepare(t);
    const flow = chainOf("fixedcase", "Fixed effort", [
      { id: "A", name: "Editor", model: second, prompt: "Review README", files: "read" },
    ]);
    flow.nodes[1].effort = "low";
    const setup = {
      manyrein: "setup",
      version: 1,
      name: flow.name,
      options: { models: { main }, effort: "high" },
      flow,
    };
    const drop = async () => {
      const handled = await run(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([${JSON.stringify(JSON.stringify(setup))}], "review.manyrein", { type: "application/json" }));
      const event = new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer });
      document.querySelector(".composer textarea").dispatchEvent(event);
      return event.defaultPrevented;
    })()`);
      assert.equal(handled, true);
      await until(() => box("dialog[open] h2", flow.name));
    };
    await click(".composer textarea");
    await type("Keep my draft");
    await drop();
    // Delay delivery of the first close until the next preview is on screen.
    await run(`{
      window.previousPreview = document.querySelector("dialog[open]");
      previousPreview.addEventListener("close", event => {
        event.stopImmediatePropagation();
        window.previewClosed = true;
      }, { once: true, capture: true });
    }`);
    await click("dialog[open] .dialog-actions button", "Cancel");
    await until(() => run('window.previewClosed && !document.querySelector("dialog")'));
    assert.equal((await api.state()).flows.filter((f) => f.own).length, 0);
    await horizon(main, "high");

    await drop();
    await run("previousPreview.dispatchEvent(new Event('close'))");
    assert.ok(
      await run('import("/store.mjs").then(({state}) => Boolean(state.setup))'),
      "the new preview stays open",
    );
    await click("dialog[open] .dialog-actions button", "Import and use");
    await until(() => box(".composer .effort-control", "By step"));
    assert.equal(await run('document.querySelector(".composer textarea").value'), "Keep my draft");
    await horizon(second, "low");
    await click(".composer .effort-control");
    await until(() => box(".step-efforts .row", "Editor"));
    assert.ok(await box(".step-efforts .row", "Editor"));
    assert.ok(await box(".step-efforts .row", "Quick"));
    assert.equal(await run('document.querySelectorAll(".reason-scene").length'), 0);
    assert.equal(one.requests.length + two.requests.length, 0);
    assert.deepEqual(errors, []);
  },
);

test(
  "Reasoning preview and task effort follow the inheriting model while a fixed step keeps its override",
  live,
  async (t) => {
    const flow = chainOf("mixedcase", "Mixed effort", [
      { id: "A", name: "Editor", model: main, prompt: "Review README", files: "read" },
      { id: "B", name: "Reviewer", model: second, prompt: "Summarize the review", files: "read" },
    ]);
    flow.nodes[1].effort = "low";
    const { run, click, type, box, point, key, horizon, one, two, api, errors } = await prepare(t, flow);
    await click(".choice", flow.name);
    await horizon(second, "high");
    await click(".composer .effort-control");
    await until(() => box(".reason-head", "claude-two"));
    assert.ok(await box(".reason-head", "claude-two"));
    assert.ok(await box(".reason-foot", "1 step"));
    assert.equal(
      await run('document.querySelector(".reason-scene[aria-checked=true] img").getAttribute("src")'),
      skyFor(second, "high").src,
    );
    const levels = ["low", "medium", "high", "max"];
    await until(() =>
      run(
        'document.querySelectorAll(".reason-scene img").length === 4 && Array.from(document.querySelectorAll(".reason-scene img")).every(img => img.naturalWidth > 0)',
      ),
    );
    assert.deepEqual(
      await run('Array.from(document.querySelectorAll(".reason-scene img"), img => img.getAttribute("src"))'),
      levels.map((level) => skyFor(second, level).src),
    );
    assert.ok(await box('.reason-scene[data-effort="max"]', "Uses extra high"));
    await point('.reason-scene[data-effort="max"]');
    await horizon(second, "max");
    assert.equal(
      await run('document.querySelector(".reason-scene[aria-checked=true]").dataset.effort'),
      "high",
    );
    await key("Escape");
    await horizon(second, "high");

    await click(".composer .effort-control");
    await until(() => box('.reason-scene[data-effort="max"]'));
    await click('.reason-scene[data-effort="max"]');
    await horizon(second, "max");
    await click(".composer textarea");
    await type("Check README");
    await click(".composer .send.runs");
    await until(() => two.requests.length, 30000);
    await until(async () => (await api.state()).tasks[0]?.status === "idle");
    assert.equal(one.requests[0].body.reasoning_effort, "low");
    assert.equal(two.requests[0].body.reasoning_effort, "xhigh");
    assert.equal((await api.state()).tasks[0].effort, "max");
    assert.deepEqual(errors, []);
  },
);

test(
  "the home artwork previews and edits only the selected saved step, with keyboard back and undo",
  live,
  async (t) => {
    const flow = chainOf("level-edit", "Individual levels", [
      { id: "A", name: "Plan", model: main, prompt: "Read README", files: "read" },
      { id: "B", name: "Review", model: second, prompt: "Review plan", files: "read" },
    ]);
    flow.nodes[1].effort = "low";
    flow.nodes[2].effort = "high";
    const { run, click, type, box, point, key, horizon, one, two, api, errors } = await prepare(t, flow);
    await click(".choice", flow.name);
    await click(".composer textarea");
    await type("Do not send");
    await click(".start-title .sky-choice");
    await until(() => box(".step-level", "Review"));
    await point(".step-level", "Review");
    await horizon(second, "high");
    await click(".step-level", "Review");
    await until(() => box(".reason-scene", "Maximum"));
    await key("Escape");
    await until(() => run("document.activeElement.matches('.step-level[data-step=B]')"), 3000);
    await key("Escape");
    await horizon(main, "low");
    await click(".composer .effort-control");
    await until(() => box(".step-level", "Review"));
    await click(".step-level", "Review");
    await until(() => box(".reason-scene", "Maximum"));
    await click(".reason-scene", "Maximum");
    const levels = async () =>
      (await api.state()).flows
        .find((f) => f.id === flow.id)
        .nodes.slice(1)
        .map((n) => n.effort);
    await until(async () => (await levels())[1] === "max", 4000);
    assert.deepEqual(await levels(), ["low", "max"]);
    assert.equal(await run("document.querySelector('.composer textarea').value"), "Do not send");
    await click(".switch-view button", "Graph");
    await until(() => box(".flow-bar [aria-label='Undo']:enabled"));
    await click(".flow-bar [aria-label='Undo']");
    await until(async () => (await levels())[1] === "high", 4000);
    assert.deepEqual(await levels(), ["low", "high"]);
    assert.equal(one.requests.length + two.requests.length, 0);
    assert.deepEqual(errors, []);
  },
);
