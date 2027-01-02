import assert from "node:assert/strict";
import test from "node:test";
import { BUILT_IN } from "../server/flow-library.mjs";
import { live as engine, mockHost, say, testApp, until } from "./helpers.mjs";
import { CHROME, openPage } from "./page.mjs";

const live = { skip: engine.skip || (!CHROME && "needs Chrome") };
const tabs = ".library .collection-tabs button";
const search = ".library .workflow-search input";
const text = ".composer textarea";
const menu = ".mode-picker:popover-open";
const card = (id) => `.library .choice[data-mode="flow:${id}"]`;
const example = (id) => BUILT_IN.find((f) => f.id === id).example;
const agenda = "study-agenda";

async function setup(t, small = false) {
  const host = await mockHost(() => say("unexpected request"));
  const lab = await testApp(t, { one: host });
  const page = await openPage(t, lab);
  await page.run(
    `document.documentElement.dataset.shell="${process.platform === "win32" ? "windows" : "mac"}"`,
  );
  if (small)
    await page.send("Emulation.setDeviceMetricsOverride", {
      width: 640,
      height: 480,
      deviceScaleFactor: 1,
      mobile: false,
    });
  const verify = async () => {
    assert.deepEqual((await lab.api.state()).tasks, []);
    assert.equal(host.requests.length, 0);
    assert.deepEqual(page.errors, []);
  };
  // The switch is shared between both views. Wait for the destination as well,
  // otherwise the next action can still hit the previous view on a busy Mac.
  const switchTo = async (name) => {
    await page.click(".switch-view button", name);
    const target = name === "Simple" ? search : ".topbar .mode-picker";
    await until(() =>
      page.run(`document.querySelector(".switch-view [aria-checked=true]")?.textContent.trim() === "${name}"
        && !!document.querySelector("${target}") && !!document.querySelector("${text}")`),
    );
  };
  const category = async (name) => {
    await page.click(tabs, name);
    await until(() =>
      page.run(`document.querySelector("${tabs}[aria-pressed=true]")?.textContent === "${name}"`),
    );
  };
  return { ...page, verify, switchTo, category };
}

test(
  "Library categories, step and example search, and editable examples preserve the request",
  live,
  async (t) => {
    const { click, run, key, type, verify, category } = await setup(t);
    const ids = () =>
      run('[...document.querySelectorAll(".library .choice[data-mode]")].map(button=>button.dataset.mode)');
    const all = await ids();
    for (const [tab, expected] of [
      ["Coding", "code-feature"],
      ["Research", agenda],
      ["Security", "defense-backups"],
    ]) {
      await category(tab);
      const filtered = await ids();
      assert.ok(filtered.includes("flow:" + expected), tab);
      assert.equal(filtered.includes("flow:" + agenda), tab === "Research");
      assert.ok(filtered.length < all.length);
      assert.equal(
        await run('Number(document.querySelector(".library [role=status]").textContent)'),
        filtered.length,
      );
    }
    await category("Yours");
    assert.deepEqual(await ids(), []);
    await category("Research");
    await click(search);
    // The name, a step and a word from the example are indexed together.
    await type("PRÍORITIZE allocate documentation");
    await until(async () => (await ids()).length === 1, 4000);
    assert.deepEqual(await ids(), ["flow:" + agenda]);
    await key("ArrowDown");
    assert.ok(await run(`document.activeElement.matches('${card(agenda)}')`));
    await key(" ");
    await until(() => run('!!document.querySelector(".choice-actions")'), 4000);
    await click(".choice-actions button", "Go to request");
    assert.ok(await run(`document.activeElement.matches("${text}")`));
    await click(".example-prompt");
    const draft = () => run(`document.querySelector("${text}").value`);
    assert.equal(await draft(), example(agenda));
    await type(" Edited.");
    const edited = await draft();
    assert.match(edited, /Edited/);
    await category("Coding");
    await click(".library .empty button", "Clear filters");
    await click(card("code-feature"));
    assert.ok(
      await run(`document.querySelector('${card("code-feature")}').getAttribute("aria-pressed")==="true"`),
    );
    assert.equal(await draft(), edited);
    assert.ok(await run('!document.querySelector(".example-prompt")'));
    await verify();
  },
);

test(
  "A deep library card keeps its actions and filters reachable in a 640 by 480 window",
  live,
  async (t) => {
    const { click, run, box, move, send, verify, switchTo, category } = await setup(t, true);
    const target = card(agenda);
    // Send a real wheel gesture down to a late entry in the full library.
    const [x, y, deltaY] = await run(`(()=>{
    const rect=document.querySelector('${target}').getBoundingClientRect();
    const area=document.querySelector('.page.start').getBoundingClientRect();
    return [area.right-24,area.bottom-100,rect.top-(area.top+145)];
  })()`);
    assert.ok(deltaY > 480);
    await move(x, y);
    await send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY });
    await until(
      () =>
        run(`(()=>{
    const card=document.querySelector('${target}'),r=card.getBoundingClientRect();
    const filters=document.querySelector(".library .filter-bar").getBoundingClientRect();
    return filters.top>=0 && filters.bottom<=r.top && r.bottom<=innerHeight &&
      card.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  })()`),
      5000,
    );
    await click(target);
    assert.ok(await box(".choice-actions button", "Go to request"));
    await click(".choice-actions button", "View graph");
    await until(() => box(".topbar .menu-button", "Prioritize research"), 4000);
    assert.ok(
      await run(
        '[...document.querySelectorAll(".work,.topbar,.composer-area,.composer")].every(el=>el.scrollWidth<=el.clientWidth+1)',
      ),
    );
    await switchTo("Simple");
    await category("Security");
    await click(card("defense-backups"));
    await click(".choice-actions button", "Go to request");
    await until(() => run('document.querySelector(".page.start").scrollTop===0'), 4000);
    await click(".example-prompt");
    assert.equal(await run(`document.querySelector("${text}").value`), example("defense-backups"));
    await verify();
  },
);

test(
  "Graph search clears on Escape and opens the matching recipe with its inspector example",
  live,
  async (t) => {
    const { click, type, run, key, box, verify, switchTo } = await setup(t, true);
    await click(".composer textarea");
    await type("Keep this unsent request.");
    await switchTo("Graph");
    await click(".topbar .menu-button");
    await until(() => box(menu + " input[data-menu-search]"));
    await click(menu + " input[data-menu-search]");
    await type("none-of-these-words-xyz");
    await until(() => box(menu + " .empty", "No matching workflows"), 4000);
    await key("Escape");
    await until(() => run(`document.querySelector("${menu} input")?.value===""`), 4000);
    await type("research agenda backlog");
    await until(() => run(`document.querySelectorAll("${menu} .option").length===1`), 4000);
    assert.ok(await box(menu + " .option", "Prioritize research"));
    await key("Enter");
    await until(() => box(".topbar .menu-button", "Prioritize research"), 4000);
    if (await box(".canvas-panel [aria-expanded=false]")) await click(".canvas-panel button");
    await click(".flow-example summary");
    assert.equal(await run('document.querySelector(".flow-example[open] p").textContent'), example(agenda));
    assert.equal(await run(`document.querySelector("${text}").value`), "Keep this unsent request.");
    assert.ok(await run('!document.querySelector(".example-prompt")'));
    await verify();
  },
);

test("A starter adds to a draft and brings the request back into view", live, async (t) => {
  const { run, click, type, verify } = await setup(t, true);
  await click(text);
  await type("Keep the interface unchanged.");
  await click(".starters button", "Write missing tests");
  const draft = await run(`document.querySelector("${text}").value`);
  assert.match(draft, /^Keep the interface unchanged\.\n\nFind the most important/);
  assert.ok(await run(`document.activeElement.matches("${text}")`));
  assert.ok(await run('document.querySelector(".page.start").scrollTop === 0'));
  await verify();
});

test("Previewing a graph preserves the library search and category in Simple", live, async (t) => {
  const { run, click, type, box, verify, switchTo, category } = await setup(t);
  await category("Research");
  await click(search);
  await type("prioritize allocate");
  await until(() => run('document.querySelectorAll(".library .choice[data-mode]").length===1'));
  await click(card(agenda));
  await click(".choice-actions button", "View graph");
  await until(() => box(".topbar .menu-button", "Prioritize research"));
  await switchTo("Simple");
  assert.equal(await run(`document.querySelector("${search}").value`), "prioritize allocate");
  assert.equal(await run(`document.querySelector('${tabs}[aria-pressed=true]').textContent`), "Research");
  assert.ok(await run(`document.querySelector('${card(agenda)}[aria-pressed=true]') !== null`));

  // Choosing a different workflow in Graph should not leave the new selection hidden.
  await switchTo("Graph");
  await click(".topbar .menu-button");
  await until(() => box(menu + " .option", "Solo"));
  await click(menu + " .option", "Solo");
  await until(() => box(".topbar .menu-button", "Solo"));
  await switchTo("Simple");
  assert.ok(
    await run('document.querySelector(".library .choice[aria-pressed=true]")?.dataset.mode==="solo"'),
  );
  await verify();
});

test("Switching between Simple and Graph keeps the editing position in a request", live, async (t) => {
  const { run, click, type, verify, switchTo } = await setup(t);
  await click(text);
  await type("Change these words in the request.");
  await run(`document.querySelector("${text}").setSelectionRange(7, 18, 'backward')`);
  const selection = () =>
    run(`(() => {
    const input = document.querySelector("${text}");
    return [input.selectionStart, input.selectionEnd, input.selectionDirection];
  })()`);
  const expected = [7, 18, "backward"];
  assert.deepEqual(await selection(), expected);
  await switchTo("Graph");
  assert.deepEqual(await selection(), expected);
  await switchTo("Simple");
  assert.deepEqual(await selection(), expected);
  await verify();
});

test("Find anything matches library terms and reveals a selection hidden by old filters", live, async (t) => {
  const { run, click, type, key, box, verify, category } = await setup(t);
  await category("Coding");
  await click(search);
  await type("feature from a brief");
  await click(".brand .icon-button");
  await until(() => box(".palette[open] input"));
  await click(".palette input");
  await type("PRÍORITIZE allocate documentation");
  const result = () => run('document.querySelector(".palette-list [aria-selected=true]")?.textContent');
  await until(() => run('document.querySelector(".palette input").value.includes("allocate")'));
  assert.ok((await result())?.includes("Prioritize research"));
  await key("Enter");
  await until(() =>
    run('document.querySelector(".current-flow").textContent.includes("Prioritize research")'),
  );
  await until(() => run(`!!document.querySelector('${card(agenda)}[aria-pressed=true]')`));
  assert.ok(await run(`document.querySelector('${card(agenda)}[aria-pressed=true]') !== null`));
  await verify();
});
