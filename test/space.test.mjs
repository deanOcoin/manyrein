import assert from "node:assert/strict";
import test from "node:test";
import { ENGINE, mockHost, say, testApp, until } from "./helpers.mjs";
import { CHROME, openPage, pause } from "./page.mjs";

const live = { skip: ENGINE && CHROME ? false : "needs Chrome and the engine" };
const levels = ["low", "medium", "high", "max"];
const banner = ".start-title .orbit-target";
const horizon = ".horizon canvas";
const stage = ".observatory-stage";
const scene = (level) => `.reason-scene[data-effort="${level}"]`;

async function workspace(t, { reduced = false, fallback = false } = {}) {
  const host = await mockHost(() => say("ok"), { models: ["GPT-5"] });
  host.model = { efforts: ["low", "medium", "high", "xhigh"] };
  const lab = await testApp(t, { local: host });
  const page = await openPage(t, lab);
  if (fallback) {
    // Simulate disabled hardware acceleration before the app creates its
    // shared renderer. This CDP target and page profile belong to this test.
    await page.send("Page.enable");
    await page.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `
        const original = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (type, ...args) {
          if (type === "webgl2" || type === "webgl") return null;
          return original.call(this, type, ...args);
        };
        window.noWebGL = true;
      `,
    });
    await page.send("Page.reload");
    await until(() =>
      page.run('window.noWebGL && document.querySelectorAll(".choice").length > 8').catch(() => false),
    );
  } else if (!(await page.run('!!document.createElement("canvas").getContext("webgl2")'))) {
    t.skip("WebGL2 is unavailable in Chrome");
    return;
  }
  await page.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: reduced ? "reduce" : "no-preference" }],
  });
  const draft = { cwd: lab.cwd, models: { main: "local/GPT-5" }, effort: "high" };
  await page.run(`import('/store.mjs').then(({set})=>set({draft:${JSON.stringify(draft)}}))`);
  await until(() => page.box(".composer .menu-button", "GPT-5"));
  t.after(() => {
    assert.equal(host.requests.length, 0);
    assert.deepEqual(page.errors, []);
  });
  return { ...page, renderer: fallback ? "fallback" : "webgl" };
}

// The WebGL renderer composites into ordinary canvases. Compare small samples
// from this browser session only, ignoring blank frames while rendering starts.
async function frame(page, selector) {
  return page.run(`(() => {
    const source = document.querySelector(${JSON.stringify(selector)});
    if (!source?.width || !source.height || !source.checkVisibility()) return null;
    if (!source.dataset.renderer) return null;
    if (source.dataset.renderer !== "${page.renderer}")
      throw new Error("Expected ${page.renderer} rendering, got " + source.dataset.renderer);
    const ctx = new OffscreenCanvas(64, 24).getContext("2d", { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, 64, 24);
    const rgba = ctx.getImageData(0, 0, 64, 24).data;
    return new Set(new Uint32Array(rgba.buffer)).size > 8 ? Array.from(rgba) : null;
  })()`);
}

function difference(image, reference) {
  return image.reduce((sum, value, i) => sum + Math.abs(value - reference[i]), 0) / image.length;
}

async function sample(page, selector, reference, changed = true) {
  let image;
  await until(async () => {
    image = await frame(page, selector);
    if (!image) return false;
    if (!reference) return true;
    const delta = difference(image, reference);
    return changed ? delta > 0.1 : delta < 0.05;
  }, 5000).catch((error) => {
    throw new Error(`${selector} did not ${!reference ? "render" : changed ? "move" : "return to rest"}`, {
      cause: error,
    });
  });
  return image;
}

// Wait for a settled camera before saving a reference. Opening a menu or
// choosing a different scene can take several frames on software renderers.
async function resting(page, selector) {
  let previous;
  await until(async () => {
    const current = await sample(page, selector);
    if (previous && difference(current, previous) < 0.05) return true;
    previous = current;
    await pause(120);
    return false;
  }, 5000);
  return previous;
}

async function drag(page, selector, check) {
  const { x, y, left, top } = await page.point(selector);
  const mouse = (type, X, Y, buttons) =>
    page.send("Input.dispatchMouseEvent", {
      type,
      x: X,
      y: Y,
      button: "left",
      buttons,
      clickCount: 1,
    });
  await mouse("mousePressed", x, y, 1);
  const dx = (x - left) * 0.55,
    dy = (y - top) * 0.4;
  for (let n = 1; n <= 4; n++) await mouse("mouseMoved", x + (dx * n) / 4, y - (dy * n) / 4, 1);
  if (check) await check();
  await mouse("mouseReleased", x + dx, y - dy, 0);
}

test(
  "All three model families have four distinct WebGL scenes with reversible camera movement",
  live,
  async (t) => {
    const page = await workspace(t);
    if (!page) return;
    await page.run(`import("/space.mjs").then(({createView}) => {
      const el = document.createElement("div");
      el.id = "test-scene";
      el.style.cssText = "width:320px;height:128px;position:fixed;top:0;left:0";
      document.body.append(el);
      window.testScene = createView(el);
    })`);
    const scenes = [];
    for (const model of ["local/Artemis", "local/GPT-5", "local/Claude Sonnet"]) {
      for (const level of levels) {
        const render = (yaw) => page.run(`testScene.render("${model}", "${level}", {yaw: ${yaw}})`);
        const canvas = '#test-scene canvas[data-renderer="webgl"]';
        await render(0);
        const rest = await sample(page, canvas);
        assert.ok(
          scenes.every((other) => difference(rest, other) > 0.1),
          model + " " + level + " must have unique artwork",
        );
        scenes.push(rest);
        await render(0.5);
        await sample(page, canvas, rest);
        await render(0);
        await sample(page, canvas, rest, false);
      }
    }
    await page.run(
      'testScene.dispose(); delete window.testScene; document.getElementById("test-scene").remove()',
    );
  },
);

test(
  "Each reasoning scene animates under a still pointer, returns to rest and leaves the task unchanged",
  live,
  async (t) => {
    const page = await workspace(t);
    if (!page) return;
    await page.click(".sky-choice");
    await page.point(".reason-head");
    const scenes = [];
    for (const level of levels) {
      const target = scene(level);
      const canvas = target + " canvas";
      const rest = await resting(page, canvas);
      assert.ok(
        scenes.every((other) => difference(rest, other) > 0.1),
        level + " must have its own artwork",
      );
      scenes.push(rest);
      await page.point(target);
      const moving = await sample(page, canvas, rest);
      await pause(200);
      await sample(page, canvas, moving);
      await page.point(".reason-head");
      await sample(page, canvas, rest, false);
      assert.equal(
        await page.run('document.querySelector(".reason-scene[aria-checked=true]").dataset.effort'),
        "high",
      );
    }
    await page.key("Escape");
    assert.ok(await page.box(".sky-choice", "Deep"));
  },
);

test(
  "The home scene responds to hover and drag at every reasoning level without opening the viewer on drag",
  live,
  async (t) => {
    const page = await workspace(t);
    if (!page) return;
    for (const level of levels) {
      await page.click(".sky-choice");
      await page.click(scene(level));
      await page.move(1, 1, 1);
      await until(() =>
        page.run(`document.querySelectorAll(".sky-meter .lit").length === ${levels.indexOf(level) + 1}`),
      );
      const rest = await resting(page, horizon);
      await page.point(banner);
      const moving = await sample(page, horizon, rest);
      await pause(200);
      await sample(page, horizon, moving);
      await drag(page, banner);
      await page.move(1, 1, 1);
      assert.equal(await page.box("dialog.observatory"), null);
      await sample(page, horizon, rest, false);
    }
  },
);

test(
  "Reduced motion keeps hover still and the expanded view allows deliberate drag and reset at all levels",
  live,
  async (t) => {
    const page = await workspace(t, { reduced: true });
    if (!page) return;
    const home = await resting(page, horizon);
    await page.point(banner);
    await pause(300);
    await sample(page, horizon, home, false);
    await drag(page, banner, () => sample(page, horizon, home));
    await page.move(1, 1, 1);
    await sample(page, horizon, home, false);
    assert.equal(await page.box("dialog.observatory"), null);
    await page.click(".sky-choice");
    const card = scene("low") + " canvas";
    const idle = await resting(page, card);
    await page.point(scene("low"));
    await pause(300);
    await sample(page, card, idle, false);
    await page.key("Escape");
    await page.click(banner);
    await until(() => page.box("dialog.observatory"));
    const view = stage + " canvas";
    for (const level of levels) {
      const target = `.observatory-levels button[data-effort="${level}"]`;
      await page.click(target);
      await until(() => page.box(target + '[aria-pressed="true"]'));
      const rest = await resting(page, view);
      await drag(page, stage);
      await sample(page, view, rest);
      await page.click(".observatory-reset");
      await sample(page, view, rest, false);
    }
    const baseline = await sample(page, view);
    await page.click(".observatory-zoom-in");
    assert.ok(await page.box(".observatory-zoom output", "120%"));
    await sample(page, view, baseline);
    await page.key("0");
    await sample(page, view, baseline, false);
    assert.ok(await page.box(".observatory-zoom output", "100%"));
    for (const [direction, limit, presses] of [
      ["in", "240%", 5],
      ["out", "60%", 3],
    ]) {
      for (let i = 0; i < presses; i++) await page.click(".observatory-zoom-" + direction);
      assert.ok(await page.box(".observatory-zoom output", limit));
      assert.ok(await page.run('document.activeElement.closest("dialog.observatory") !== null'));
      await page.key("0");
      assert.ok(await page.box(".observatory-zoom output", "100%"));
      await sample(page, view, baseline, false);
    }
    await page.click(".observatory-orbit");
    await sample(page, view, baseline);
    await page.key("ArrowLeft");
    assert.ok(await page.box('.observatory-orbit[aria-pressed="false"]'));
    await page.key("Escape");
    await until(() => page.run('!document.querySelector("dialog.observatory")'));
    assert.ok(await page.box(".sky-choice", "Deep"));
    await sample(page, horizon, home, false);
  },
);

test("Disabling WebGL still allows interactive previews and camera controls", live, async (t) => {
  const page = await workspace(t, { fallback: true });
  const home = await resting(page, horizon);
  await page.point(banner);
  await sample(page, horizon, home);
  await page.move(1, 1, 1);
  await sample(page, horizon, home, false);
  await page.click(".sky-choice");
  await page.point(".reason-head");
  for (const level of levels) {
    const target = scene(level);
    const canvas = target + " canvas";
    const rest = await resting(page, canvas);
    await page.point(target);
    await sample(page, canvas, rest);
    await page.point(".reason-head");
    await sample(page, canvas, rest, false);
  }
  await page.click(scene("max"));
  await page.click(banner);
  const view = stage + " canvas";
  await until(() => page.box("dialog.observatory"));
  await page.point(".observatory-reset");
  const rest = await resting(page, view);
  await drag(page, stage);
  await sample(page, view, rest);
  await page.click(".observatory-reset");
  await sample(page, view, rest, false);
  await page.click(".observatory-close");
  await until(() => page.box(".sky-choice", "Maximum"));
  await until(() => page.run('!document.querySelector("dialog.observatory")'));
});

test(
  "Exploring the enlarged scenes loops only during hover and leaves the draft unchanged",
  live,
  async (t) => {
    const page = await workspace(t);
    if (!page) return;
    // state.draft is consumed by the composer on mount. Check the user's live inputs.
    await page.click(".composer textarea");
    await page.type("Hold this draft while I orbit");
    const draft = () =>
      page.run(`[
      document.querySelector(".composer textarea").value,
      document.querySelector(".composer .effort-control").textContent,
      document.querySelector(".composer .menu-button").textContent,
      document.querySelector(".sky-choice").textContent
    ]`);
    const before = await draft();
    await page.click(banner);
    await until(() => page.box("dialog.observatory"));
    for (const level of levels) {
      await page.click(`.observatory-levels [data-effort="${level}"]`);
      const view = stage + " canvas";
      const reference = await resting(page, view);
      await page.point(stage);
      const changed = await sample(page, view, reference);
      await pause(280);
      await sample(page, view, changed);
      await page.point(".observatory-reset");
      await sample(page, view, reference, false);
    }
    await page.key("Escape");
    await until(() => page.run('!document.querySelector("dialog.observatory")'));
    assert.deepEqual(await draft(), before);
    assert.ok(await page.run('document.activeElement.matches(".orbit-target")'));
    await page.send("Emulation.setDeviceMetricsOverride", {
      width: 640,
      height: 480,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const clickable = await page.run(`(()=>{
    const flow=document.querySelector(".start-title .current-flow");
    flow.querySelector(".clip").textContent="A long workflow title ".repeat(12);
    const rect=flow.getBoundingClientRect();
    return flow.contains(document.elementFromPoint(rect.right-5,rect.y+rect.height/2));
  })()`);
    assert.equal(clickable, true);
  },
);
