import assert from "node:assert/strict";
import test from "node:test";
import { Activity } from "../server/activity.mjs";
import { Chain } from "../server/chain.mjs";
import { live as engine, mockHost, say, testApp, until } from "./helpers.mjs";
import { CHROME, openPage, pause } from "./page.mjs";

test("Activity paginates events within one millisecond without losing filtered entries", () => {
  const history = [];
  const store = {
    names: () => ["2026-03.jsonl"],
    read: () => history.length,
    write: () => {},
    lines: () => history,
    append: (_, record) => history.push(record),
  };
  const chain = new Chain(store, "activity/2026-03.jsonl");
  for (let i = 0; i < 620; i++) chain.add({ at: 1, what: "Line " + i, kind: i % 2 ? "command" : "edit" });
  const activity = new Activity({ store });
  const options = { month: "2026-03", kind: "edit" };
  const first = activity.list(options);
  assert.equal(first.found, 310);
  assert.equal(first.entries.length, 300);
  const last = first.entries.at(-1);
  assert.equal(activity.list({ ...options, before: last.at }).found, 0);
  const next = activity.list({ ...options, before: last.at, beforeHash: last.hash });
  assert.equal(next.entries.length, 10);
  assert.equal(next.entries.at(-1).what, "Line 0");
  assert.equal(new Set([...first.entries, ...next.entries].map((e) => e.hash)).size, 310);
});

const live = CHROME ? engine : { skip: "needs Google Chrome" };
const size = (page, width, height) =>
  page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
const fit = async (page) => {
  await pause(160);
  assert.equal(
    await page.run(
      '[...document.querySelectorAll(".main,.page,.page-body,dialog,.dialog-body,.catalog")].every(el=>el.scrollWidth<=el.clientWidth+1)',
    ),
    true,
  );
};
const setup = async (t, models) => {
  const host = await mockHost(() => say("Hello"), { models });
  host.model = { scores: { coding: 45 }, price: { in: 0.1, out: 0.2 } };
  const lab = await testApp(t, { Atlas: host });
  const page = await openPage(t, lab);
  await page.run(
    `document.documentElement.dataset.shell = "${process.platform === "win32" ? "windows" : "mac"}"`,
  );
  return { ...lab, page };
};

test(
  "Settings previews apply themes and the model picker keeps a usable first row in a small window",
  live,
  async (t) => {
    const { api, page } = await setup(t, ["Slate", "Cobalt"]);
    const { click, run } = page;
    await click(".nav-item", "Settings");
    await size(page, 640, 480);
    await fit(page);
    for (const theme of ["dark", "light", "system"]) {
      await click('[data-swatch="' + theme + '"] .sky-preview');
      await until(async () => (await api.state()).settings.theme === theme);
      await until(() => run('(document.documentElement.dataset.theme ?? "system") === "' + theme + '"'));
      assert.equal(await run('document.querySelector(".theme-picker input:checked").value'), theme);
    }
    await click(".settings-page .collection-tabs button", "Models");
    await click(".settings-page .menu-button");
    await fit(page);
    assert.equal(await run('document.querySelectorAll("dialog .suggested .choice").length'), 1);
    assert.ok(
      await run(
        'document.querySelector("dialog .models tbody .button").getBoundingClientRect().bottom <= document.querySelector("dialog").getBoundingClientRect().bottom',
      ),
    );
    await click("dialog .models tbody .button", "Choose");
    await until(async () => Boolean((await api.state()).settings.expert));
    await until(() => run('!document.querySelector("dialog")'));
    assert.deepEqual(page.errors, []);
  },
);

test(
  "The model catalog resets its viewport on search and a favorite survives a filter change",
  live,
  async (t) => {
    const { api, page } = await setup(
      t,
      Array.from({ length: 137 }, (_, i) => "Model " + i),
    );
    const { run, click } = page;
    await click(".nav-item", "Models and keys");
    await click(".provider-page button", "Browse");
    await fit(page);
    assert.equal(await run('document.querySelectorAll(".catalog tbody tr").length'), 120);
    await run('document.querySelector(".catalog .table-scroll").scrollTo(0, 900)');
    await click('.catalog input[type="search"]');
    await page.type("Model 1");
    await until(() => run('document.querySelector(".catalog .table-scroll").scrollTop===0'));
    await click(".catalog tbody .icon-button");
    await until(async () => (await api.state()).settings.favorites.length === 1);
    await click('.catalog input[type="search"]');
    await page.type("xy");
    await until(() => page.box(".catalog .empty", "No models"));
    await click(".catalog .empty button", "Clear filters");
    await until(() =>
      run('document.querySelector(".catalog tbody .icon-button")?.getAttribute("aria-pressed")==="true"'),
    );
    await size(page, 760, 545);
    await fit(page);
    await click(".provider-page button", "Add provider");
    assert.ok(await page.box("dialog .provider-form", "API type"));
    await fit(page);
    await page.key("Escape");
    assert.deepEqual(page.errors, []);
  },
);

test(
  "Spending shows known costs, unknown prices and time buckets for the selected period",
  live,
  async (t) => {
    const { app, page } = await setup(t, ["Slate", "Cobalt"]);
    const now = Date.now();
    const append = (slug, days, cost) =>
      app.store.append("ledger.jsonl", {
        host: "Atlas",
        model: "Atlas/" + slug,
        taskId: "t",
        at: now - days * 86400000,
        cost,
      });
    append("Slate", 2, 2.5);
    append("Slate", 2);
    append("Cobalt", 0, 1);
    append("Slate", 20, 4);
    const { run, click } = page;
    await click(".nav-item", "Spending");
    await until(() => page.box(".cost-summary", "$7.50"));
    await click(".collection-tabs button", "7 days");
    assert.equal(await run('document.querySelectorAll(".cost-bars i").length'), 7);
    assert.ok(await page.box(".spending-page strong", "$3.50"));
    assert.ok(await page.box(".spending-page td", "1 unpriced"));
    await click(".cost-bars > span:last-child");
    await page.key("Home");
    assert.equal(await run('document.querySelector(".cost-bars").getAttribute("aria-valuenow")'), "0");
    await page.key("End");
    assert.ok(await page.box(".cost-plot figcaption", "$1.00"));
    await page.key("ArrowLeft");
    await page.key("ArrowLeft");
    assert.ok(await page.box(".cost-plot figcaption", "1 unpriced"));
    await click(".cost-search");
    await page.type("slate");
    await until(() => page.box(".spending-page strong", "$2.50"));
    assert.ok(await page.box(".cost-summary", "$6.50"));
    await click(".collection-tabs button", "24 hours");
    await until(() => page.box(".spending-page .empty", "No requests"));
    await click(".spending-page .empty button", "Clear filters");
    append("Cobalt", 0, 1);
    await click(".spending-page header button", "Refresh");
    await until(() => page.box(".cost-summary", "$8.50"));
    await size(page, 640, 480);
    await fit(page);
    assert.deepEqual(page.errors, []);
  },
);

test("Activity handles keyboard navigation, stale filters and live matches", live, async (t) => {
  const { app, page } = await setup(t, ["Slate"]);
  const add = (kind, what) => app.activity.add(null, null, { kind, what, by: "you" });
  add("edit", "Changed docs");
  add("command", "List files");
  const { run, click } = page;
  await click(".nav-item", "Activity");
  await until(() => run('document.querySelectorAll(".activity li").length === 2'));
  await click('.activity-page [role="radio"]', "Everything");
  await page.key("ArrowRight");
  await until(() => run('document.querySelectorAll(".activity li").length === 1'));
  assert.ok(await page.box(".activity .awhat", "List files"));
  await click(".page-search input");
  await page.type("readme");
  await until(() => page.box(".activity-page .empty", "No activity"));
  add("edit", "Write README");
  add("command", "Check README");
  await until(() => page.box(".activity .awhat", "Check README"));
  assert.equal(await run('document.querySelectorAll(".activity li").length'), 1);
  await size(page, 735, 520);
  await fit(page);
  assert.deepEqual(page.errors, []);
});

test(
  "Provider planets filter the catalog, reset stale searches and open setup without submitting a key",
  live,
  async (t) => {
    const lab = await testApp(t, {
      Atlas: await mockHost(() => say("Hello"), { models: ["Slate", "Cobalt"] }),
      Lumen: await mockHost(() => say("Hello"), { models: ["Slate"] }),
    });
    const page = await openPage(t, lab);
    const { click, run } = page;
    await click(".nav-item", "Models and keys");
    await click('.provider-planet[aria-label="Browse Atlas models"]');
    await until(() => run('document.activeElement.matches(".catalog input[type=search]")'));
    assert.equal(await run('document.querySelector(".provider-filter").value'), "Atlas");
    assert.equal(await run('document.querySelectorAll(".catalog tbody tr").length'), 2);
    await page.type("does not exist");
    await until(() => page.box(".catalog .empty", "No models"));
    await run("document.querySelector('.provider-planet[aria-label=\"Browse Lumen models\"]').focus()");
    await page.key(" ");
    await until(() => run('document.activeElement.matches(".catalog input[type=search]")'));
    assert.equal(await run('document.querySelector(".provider-filter").value'), "Lumen");
    assert.equal(await run('document.querySelectorAll(".catalog tbody tr").length'), 1);
    assert.ok(await page.box(".catalog tbody tr", "Slate"));
    await click(".provider-page button", "Browse");
    await until(() => run('document.querySelectorAll(".catalog tbody tr").length === 3'));
    await click(".provider-search");
    await page.type("Anthropic");
    await until(() => page.box(".host-card h3", "Anthropic"));
    await click(".provider-planet");
    await until(() => page.box("dialog h2", "Anthropic"));
    assert.ok(await page.box('dialog input[type="password"]'));
    assert.equal(await run('document.querySelector("dialog input[type=password]").spellcheck'), false);
    await page.key("Escape");
    await until(() => run('!document.querySelector("dialog")'));
    await size(page, 640, 480);
    await fit(page);
    assert.deepEqual(page.errors, []);
  },
);

test(
  "Suggested models respond to the pointer, respect reduced motion and still select by keyboard",
  live,
  async (t) => {
    const { api, page } = await setup(t, ["Slate"]);
    const { click, run, send, move } = page;
    await click(".nav-item", "Settings");
    await click(".settings-page .collection-tabs button", "Models");
    await click(".settings-page .menu-button");
    await until(() => page.box("dialog .suggested .choice"));
    await send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
    });
    await pause(250);
    const tile = await page.box("dialog .suggested .choice");
    const offset = () =>
      run('document.querySelector(".suggested .choice").style.getPropertyValue("--sky-x")');
    await move(tile.right - 15, tile.y);
    await until(async () => parseFloat(await offset()) > 1);
    await move(1, 1);
    await until(async () => !(await offset()));
    await send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    await until(() => run('matchMedia("(prefers-reduced-motion: reduce)").matches'));
    await move(tile.left + 10, tile.y);
    await pause(100);
    assert.equal(await offset(), "");
    assert.equal(await run('getComputedStyle(document.querySelector(".pick-sky")).translate'), "none");
    await run('document.querySelector(".suggested .choice").focus()');
    await page.key(" ");
    await until(async () => (await api.state()).settings.expert === "Atlas/Slate");
    await until(() => run('!document.querySelector("dialog")'));
    assert.deepEqual(page.errors, []);
  },
);
