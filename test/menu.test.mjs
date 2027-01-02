import assert from "node:assert/strict";
import test from "node:test";
import { live as engine, mockHost, say, testApp, until } from "./helpers.mjs";
import { CHROME, openPage, pause } from "./page.mjs";

const live = CHROME ? engine : { skip: "needs Google Chrome" };
const trigger = ".topbar .menu-button";
const panel = ".menu:popover-open";

test(
  "the desktop preset menu accepts the wheel on titles and gutters and never pans the graph",
  live,
  async (t) => {
    const lab = await testApp(t, { one: await mockHost(() => say("Hi")) });
    const { click, run, send, errors, move, key } = await openPage(t, lab);
    await run(
      `document.documentElement.dataset.shell = "${process.platform === "win32" ? "windows" : "mac"}"`,
    );
    await click(".choice", "Race");
    await run('document.querySelector(".switch-view [aria-checked=true]").focus()');
    await key("ArrowRight");
    await until(() =>
      run(
        'document.activeElement.matches(".switch-view [aria-checked=true]") && !!document.querySelector(".flow")',
      ),
    );
    await click(trigger);
    const read = (code) =>
      run(`(() => {
    const menu = document.querySelector("${panel}");
    return ${code};
  })()`);
    const closed = () => until(() => read("!menu"), 3000);
    await until(() => read("menu?.querySelector('.option[aria-checked=true]') === document.activeElement"));
    await pause(250);
    assert.equal(await read("document.activeElement.querySelector('b').textContent"), "Race");
    const world = () => run('document.querySelector(".flow-world").style.transform');
    const before = await world();
    const [heading, gutter] = await read(`(() => {
    const { left, top, bottom } = menu.getBoundingClientRect();
    const title = [...menu.querySelectorAll(".nav-heading")].map(h => h.getBoundingClientRect())
      .find(r => r.top > top + 12 && r.bottom < bottom - 12);
    return [[title.left + 6, title.y + title.height / 2], [left + 4, (top + bottom) / 2]];
  })()`);
    async function wheel([x, y], deltaY, selector) {
      // Chromium delivers wheels over a drag region. Electron routes them to the OS.
      // Check the computed region at the precise hit point as well as sending a real wheel event.
      const hit = `document.elementFromPoint(${x}, ${y})`;
      assert.ok(await run(`${hit}.matches("${selector}")`));
      assert.equal(await run(`getComputedStyle(${hit}).webkitAppRegion`), "no-drag");
      const start = await read("menu.scrollTop");
      await move(x, y);
      await send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY });
      await until(() => read(`(menu.scrollTop - ${start}) * ${deltaY} > 0`));
    }
    await wheel(heading, 96, ".nav-heading");
    await wheel(gutter, -52, ".menu");
    assert.equal(await world(), before);

    // A second click must not light-dismiss the menu on press and then reopen it on release.
    await click(trigger);
    await closed();
    await key("ArrowDown");
    await until(() => read("menu?.contains(document.activeElement)"));
    await key("End");
    assert.ok(await read('document.activeElement === [...menu.querySelectorAll("button:enabled")].at(-1)'));
    await key("ArrowDown");
    assert.ok(await read('document.activeElement === menu.querySelector("button:enabled")'));
    await key("l");
    await key("e");
    assert.equal(await read("document.activeElement.querySelector('b').textContent"), "Lead and helper");
    await key("Escape");
    await closed();
    assert.ok(await run(`document.activeElement.matches("${trigger}")`));
    assert.equal(await run(`document.activeElement.textContent.trim()`), "Race");

    await click(trigger);
    await until(() => read("menu?.contains(document.activeElement)"));
    await key("Tab");
    await closed();
    assert.equal(await run(`document.activeElement.matches("${trigger}, body")`), false);
    const title = await run("document.activeElement.closest('[data-tip]')?.dataset.tipTitle");
    assert.ok(title);
    await until(
      async () =>
        (await run("document.querySelector('#tip-card:popover-open strong')?.textContent")) === title,
      3000,
    );

    await send("Emulation.setDeviceMetricsOverride", {
      width: 640,
      height: 480,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await click(trigger);
    await until(() => read("menu?.contains(document.activeElement)"));
    await pause(240);
    assert.ok(
      await read(`(() => {
    const r = menu.getBoundingClientRect(), a = document.activeElement.getBoundingClientRect();
    return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
      menu.scrollWidth <= menu.clientWidth && a.top >= r.top && a.bottom <= r.bottom;
  })()`),
    );
    await key("Home");
    assert.equal(await read("document.activeElement.querySelector('b').textContent"), "Solo");
    // Enter generates the native button click on keypress. A raw keydown alone does not.
    await send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Enter",
      text: "\r",
      windowsVirtualKeyCode: 13,
    });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", windowsVirtualKeyCode: 13 });
    await closed();
    assert.equal(await run(`document.querySelector("${trigger}").textContent.trim()`), "Solo");

    // A form inside a popover needs native input keys rather than list navigation.
    await click(".composer-tools .menu-button", "No cap");
    await click(panel + ' input[type="number"]');
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowUp", windowsVirtualKeyCode: 38 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowUp", windowsVirtualKeyCode: 38 });
    assert.ok(await run('document.activeElement.matches("input[type=number]")'));
    assert.equal(await run("document.activeElement.valueAsNumber"), 0.01);
    await click(trigger);
    await until(() => read("!!menu?.closest('.topbar')"));
    assert.equal(await run('document.querySelectorAll(".menu:popover-open").length'), 1);
    await key("Escape");
    await closed();
    assert.deepEqual(errors, []);
  },
);
