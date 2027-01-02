import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { liveApp, mockHost, say, testApp, until } from "./helpers.mjs";
import { CHROME, openPage, pause } from "./page.mjs";
import { Hosts, readModel } from "../server/hosts.mjs";
import { toMessages } from "../server/messages.mjs";
import { sceneName, skyFor } from "../web/sky.mjs";
import { pickEffort } from "../web/levels.mjs";

const live = { skip: liveApp.skip || (!CHROME && "needs Chrome") };
const choices = ["low", "medium", "high", "max"];
test("all scene variants are local, distinct, deterministic and small", () => {
  const all = new Set();
  const titles = new Set();
  let bytes = 0;
  for (const [family, slug] of ["Local/Meteor", "router/openai/gpt-5", "vendor/Claude Opus"].entries()) {
    for (const [level, effort] of choices.entries()) {
      const art = skyFor(slug, effort);
      assert.equal(art.level, level);
      assert.equal(art.family, family);
      assert.deepEqual(art, skyFor(slug.toUpperCase(), effort));
      assert.match(art.src, /^\/skies\/[012]-[0123]\.webp$/);
      const file = fs.readFileSync(path.join(import.meta.dirname, "../web", art.src));
      assert.equal(file.toString("ascii", 8, 12), "WEBP");
      bytes += file.length;
      all.add(art.src);
      titles.add(sceneName(slug, effort));
    }
  }
  assert.equal(all.size, 12);
  assert.equal(titles.size, 12);
  assert.ok(Math.abs(skyFor("local/Model-1.1").seed - skyFor("local/Model-1.2").seed) > 0.1);
  assert.ok(bytes < 1100 * 1024);
  assert.notDeepEqual(skyFor("local/Artemis"), skyFor("local/Apollo"));
  assert.equal(skyFor("chatgpt/o3").family, 1);
  assert.equal(skyFor("anthropic/custom").family, 2);
  assert.match(skyFor("https://host.invalid/anything", "__proto__").src, /^\/skies\/0-2\.webp$/);
});

test("effort choices reflect the signed-in catalog and the advertised Messages capability", () => {
  const slug = "chatgpt/test";
  const hosts = new Hosts({
    store: { read: () => [] },
    allModels: () => [{ slug, efforts: ["low", "high", "xhigh"] }],
  });
  assert.equal(hosts.effortFor(slug, "max"), "xhigh");
  assert.equal(hosts.effortFor(slug, "low"), "low");
  const catalog = {
    low: { supported: true },
    medium: { supported: false },
    high: { supported: true },
    max: { supported: true },
    supported: true,
  };
  const model = readModel({ id: "one", capabilities: { effort: catalog } }, { wire: "messages" });
  assert.deepEqual(model.efforts, ["low", "high", "max"]);
  assert.equal(pickEffort("medium", model.efforts), "high");
  assert.equal(toMessages({ messages: [], model: "one", max_tokens: 200 }).output_config, undefined);
  assert.deepEqual(toMessages({ messages: [], model: "one", reasoning_effort: "max" }).output_config, {
    effort: "max",
  });
});

test("Messages metadata distinguishes unlisted levels from disabled effort", () => {
  const dev = { reasoning_options: [{ type: "effort", values: ["minimal", "low", "high"] }] };
  const levels = (effort, source = dev) =>
    readModel(
      { id: "one", capabilities: { effort }, supported_parameters: ["reasoning_effort"] },
      { wire: "messages" },
      source,
    ).efforts;
  assert.deepEqual(levels(true), ["low", "high"]);
  assert.deepEqual(levels({ supported: true }), ["low", "high"]);
  assert.deepEqual(levels({ supported: true }, {}), ["low", "medium", "high"]);
  assert.deepEqual(levels({ supported: false }), []);
  assert.deepEqual(levels({ low: false, medium: true }), ["medium"]);
  assert.deepEqual(levels(false), []);
});

test(
  "a Messages endpoint rejecting the optional effort field is retried once",
  liveApp,
  async (t) => {
    const host = await mockHost(
      (body, n) =>
        n === 1
          ? { status: 400, body: { error: { message: "unknown parameter output_config" } } }
          : {
              status: 200,
              headers: { "content-type": "application/json" },
              body: {
                type: "message",
                role: "assistant",
                content: [{ type: "text", text: "Done." }],
                stop_reason: "end_turn",
                usage: { input_tokens: 100, output_tokens: 10 },
              },
            },
      { usage: null },
    );
    host.wire = "messages";
    const { start } = await testApp(t, { one: host });
    await start({ prompt: "Say done.", effort: "max" });
    assert.equal(host.requests.length, 2);
    assert.deepEqual(host.requests[0].body.output_config, { effort: "high" });
    assert.equal(host.requests[1].body.output_config, undefined);
  },
);

async function workspace(t) {
  const host = await mockHost(() => say("Done."), { models: ["GPT-5", "Claude Sonnet", "Artemis"] });
  host.model = { efforts: ["low", "medium", "high", "xhigh"] };
  const lab = await testApp(t, { one: host });
  const page = await openPage(t, lab);
  const main = async (model) => {
    await page.run(
      `import('/store.mjs').then(({set})=>set({draft:{cwd:${JSON.stringify(lab.cwd)},models:{main:"one/${model}"}}}))`,
    );
    await until(() =>
      page.run(`document.querySelector('.composer-tools button').textContent.includes('${model}')`),
    );
  };
  await page.run(`document.documentElement.dataset.shell = "${process.platform === "win32" ? "windows" : "mac"}"`);
  await main("GPT-5");
  return { host, lab, main, ...page };
}

test("keyboard preview, escape, pointer choice, model switching and actual wire effort", live, async (t) => {
  const { host, click, main, run, point, key, type, errors } = await workspace(t);
  const scene = () => run('document.querySelector(".horizon .sky").getAttribute("src")');
  const label = () => run('document.querySelector(".effort-control").textContent.trim()');
  const open = async () => {
    await click(".effort-control");
    await until(() => run('document.querySelectorAll(".reason-scene").length===4'));
  };
  await open();
  assert.equal(await scene(), "/skies/1-2.webp");
  await key("ArrowDown");
  assert.equal(await scene(), "/skies/1-3.webp");
  assert.equal(await label(), "Deep");
  await key("Escape");
  await until(async () => (await scene()) === "/skies/1-2.webp");
  await main("Claude Sonnet");
  await open();
  await point(".reason-scene[data-effort=low]");
  await until(async () => (await scene()) === "/skies/2-0.webp");
  await click(".reason-scene[data-effort=medium]");
  await until(async () => (await label()) === "Balanced");
  await main("Artemis");
  await open();
  assert.equal(await scene(), "/skies/0-1.webp");
  assert.ok(await run('document.querySelector("[data-effort=max]").textContent.includes("Uses extra high")'));
  await click(".reason-scene", "Deep");
  await click(".composer textarea");
  await type("Say done.");
  await click(".send.runs");
  await until(() => run("!!document.querySelector('.receipt')"));
  assert.equal(host.requests[0].body.reasoning_effort, "high");
  assert.ok(await run('document.querySelector(".answer-by").textContent.includes("Artemis")'));
  assert.deepEqual(errors, []);
});

test("a rejected send restores both drafts even if the composer was replaced", live, async (t) => {
  const { click, run, type, errors } = await workspace(t);
  await run(`{
 const original=window.fetch;
 window.fetch=(url,options)=>url==="/api/newTask" ? new Promise(resolve=>{
  window.rejectTest=()=>resolve(new Response(JSON.stringify({error:"Simulated disconnect"}),{status:400}));
 }) : original(url,options);
 }`);
  await click(".composer textarea");
  await type("Draft one");
  await click(".send.runs");
  await click(".switch-view button", "Graph");
  assert.ok(await run("document.querySelector('.send.runs').disabled"));
  await click(".composer textarea");
  await type("Draft two");
  await click(".nav-item", "Settings");
  await click(".sidebar .button", "New task");
  await run("window.rejectTest()");
  const text = "Draft one\nDraft two";
  await until(async () => (await run("document.querySelector('.composer textarea').value")) === text, 3000);
  assert.equal(await run("JSON.parse(sessionStorage.getItem('drafts')).new"), text);
  assert.deepEqual(errors, []);
});

test("small windows keep the sidebar, palette and check field operable", live, async (t) => {
  const { run, click, type, key, send, painted, errors } = await workspace(t);
  // At this width the sidebar slides over the choices. Wait for it to arrive
  // before clicking inside it and to leave before choosing Race underneath.
  const sidebarSettled = () =>
    run(`(async () => {
      const moves = document.querySelector(".sidebar").getAnimations();
      await Promise.allSettled(moves.map(a => a.finished));
    })()`);
  const resize = async (width, height) => {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await painted();
    await sidebarSettled();
  };
  await resize(640, 480);
  await click(".sidebar-button button");
  await sidebarSettled();
  await click(".brand .icon-button");
  await click(".palette input");
  await type("Settings");
  await key("Enter");
  await until(() => run("!!document.querySelector('.settings-page')"), 3000);
  assert.equal(await run("document.querySelector('main').inert"), false);
  await click(".sidebar-button button");
  await sidebarSettled();
  await click(".sidebar .button", "New task");
  await sidebarSettled();
  await click('.choice[data-mode="race"]');
  await until(() => run('!!document.querySelector(".task-check input")'), 3000);
  await click(".switch-view button", "Graph");
  for (const [w, h] of [
    [640, 480],
    [740, 620],
    [861, 650],
    [1228, 836],
  ]) {
    await resize(w, h);
    assert.ok(
      await run(`(()=>{
      const rect=q=>document.querySelector(q).getBoundingClientRect();
      const caption=rect('.task-check span'),field=rect('.task-check input'),run=rect('.send.runs');
      const cards=[...document.querySelectorAll('.flow-world [data-node]')];
      return cards.length===2 && cards.every(card=>card.getBoundingClientRect().bottom<=rect('.flow-bar').top)
        && (caption.right<=field.left || caption.bottom<=field.top)
        && run.right<=innerWidth && run.bottom<=innerHeight+1
        && ['.composer','.flow-body','.topbar','.composer-area'].every(q=>{
          const el=document.querySelector(q);
          return el.scrollWidth<=el.clientWidth+1;
        });
    })()`),
      "no overlapping labels or inaccessible Run at " + w,
    );
  }
  assert.deepEqual(errors, []);
});

test("a race still inherits the task preference beside a fixed model step", live, async (t) => {
  const { run } = await workspace(t);
  const result =
    await run(`import('/composer.mjs').then(({reasoningOf})=>reasoningOf({isOwn:true, flow:{nodes:[
    {kind:'model',model:'one/GPT-5',effort:'high'},
    {kind:'race',models:['one/Claude Sonnet','one/Artemis']}
  ]}}, {models:{main:'one/GPT-5'},effort:'low'}))`);
  assert.equal(result.fixed, false);
  assert.equal(result.overrides, 1);
  assert.equal(result.slug, "one/Claude Sonnet");
  assert.equal(result.effort, "low");
});

test(
  "keyboard selection at the home artwork keeps the composer and reasoning meter in sync",
  live,
  async (t) => {
    const { click, run, key, host, errors } = await workspace(t);
    await click(".sky-choice");
    await until(() => run("document.activeElement.matches('.reason-scene[data-effort=high]')"));
    await key("ArrowUp");
    await key(" ");
    await until(() =>
      run("document.querySelector('.composer .effort-control').textContent.includes('Balanced')"),
    );
    assert.ok(await run("document.querySelector('.sky-choice').textContent.includes('Balanced')"));
    assert.equal(await run("document.querySelectorAll('.sky-meter .lit').length"), 2);
    assert.equal(host.requests.length, 0);
    assert.deepEqual(errors, []);
  },
);

test("the chat planet opens a model card and copies just the provider ID", live, async (t) => {
  const { click, run, send, key, type, box, host, errors } = await workspace(t);
  await run(
    "Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedId=text;}}});true",
  );
  await click(".composer textarea");
  await type("Say done.");
  await click(".send.runs");
  await until(() => box(".receipt"));
  await send("Emulation.setDeviceMetricsOverride", {
    width: 640,
    height: 480,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await pause(350);
  await click(".answer-by .planet-info");
  await until(() => box(".model-card"));
  assert.ok(await box(".model-card", "GPT-5"));
  assert.ok(await box(".model-card", "extra high"));
  const rect = await box(".menu.model-details");
  assert.ok(rect.left >= 0 && rect.right <= 640 && rect.top >= 0 && rect.bottom <= 480);
  await click(".copy-id");
  await until(() => box(".copy-id", "Copied"));
  assert.equal(await run("window.copiedId"), "GPT-5");
  await key("Escape");
  await until(() => run("document.activeElement.matches('.answer-by .planet-info')"));
  assert.equal(host.requests.length, 1);
  assert.deepEqual(errors, []);
});
