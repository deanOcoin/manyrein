// Opens the app's page in an invisible Chrome and uses it like a person would. The browser
// speaks the DevTools protocol over a pipe, so it ends together with the test.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { until } from "./helpers.mjs";

export const CHROME = [
  ...[process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]
    .filter(Boolean)
    .map((root) => path.join(root, "Google", "Chrome", "Application", "chrome.exe")),
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
].find((file) => existsSync(file));

export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const KEYS = { Escape: 27, Enter: 13, Tab: 9, Backspace: 8 };

/** Opens the page of a running test app. */
export async function openPage(t, { url }) {
  const profile = mkdtempSync(path.join(os.tmpdir(), "gui-page-"));
  const child = spawn(
    CHROME,
    [
      "--headless=new",
      "--remote-debugging-pipe",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--disable-extensions",
      "--disable-background-networking",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true },
  );
  const gone = new Promise((resolve) => child.once("exit", resolve));
  t.after(async () => {
    child.kill("SIGKILL");
    await gone;
    rmSync(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 }); // its helpers leave a bit later
  });
  const waiting = new Map();
  const errors = [];
  let count = 0;
  let rest = "";
  let session;
  child.stdio[4].setEncoding("utf8").on("data", (chunk) => {
    const parts = (rest + chunk).split("\0");
    rest = parts.pop();
    for (const { id, result, error, method, params } of parts.map((part) => JSON.parse(part))) {
      if (method === "Runtime.exceptionThrown") errors.push(params.exceptionDetails.exception?.description);
      const [resolve, reject] = waiting.get(id) ?? [];
      waiting.delete(id);
      error ? reject?.(new Error(error.message)) : resolve?.(result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      waiting.set(++count, [resolve, reject]);
      child.stdio[3].write(`${JSON.stringify({ id: count, method, params, sessionId: session })}\0`);
    });
  const { targetInfos } = await send("Target.getTargets");
  const { targetId } = targetInfos.find(({ type }) => type === "page");
  session = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1360,
    height: 880,
    deviceScaleFactor: 1,
    mobile: false,
  });

  /** Runs code in the page and returns its value. */
  const run = async (code) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression: code,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description);
    return result.value;
  };
  /** The box of the first visible element that fits and contains the text. */
  const box = (selector, text = "") =>
    run(`(() => {
      const fits = (e) => e.checkVisibility() && e.textContent.includes(${JSON.stringify(text)});
      const found = [...document.querySelectorAll(${JSON.stringify(selector)})].find(fits);
      if (!found) return null;
      found.scrollIntoView({ block: "nearest" });
      const { left, top, right, bottom } = found.getBoundingClientRect();
      return { left, top, right, bottom, x: (left + right) / 2, y: (top + bottom) / 2 };
    })()`);
  await send("Page.navigate", { url });
  await until(() => run(`document.querySelectorAll(".choice").length > 8`).catch(() => false));

  let at = { x: 0, y: 0 };
  const mouse = (type, more) => send("Input.dispatchMouseEvent", { type, ...at, ...more });
  const move = async (x, y, steps = 4) => {
    const from = at;
    for (let n = 1; n <= steps; n++) {
      at = { x: from.x + ((x - from.x) * n) / steps, y: from.y + ((y - from.y) * n) / steps };
      await mouse("mouseMoved");
    }
  };
  const point = async (selector, text) => {
    let place;
    const deadline = Date.now() + 5000;
    do {
      place = await box(selector, text);
      if (place) break;
      await pause(30);
    } while (Date.now() < deadline);
    if (!place) throw new Error(`The page has no ${selector} with "${text ?? ""}".`);
    await move(place.x, place.y);
    return place;
  };
  // A click can schedule a store update for the next frame. Wait for that
  // frame and the resulting layout before measuring the next target.
  const painted = () =>
    run(`(async () => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      // The side panel moves the transcript and its Latest button horizontally.
      const layout = document.querySelector(".app")?.getAnimations() ?? [];
      await Promise.allSettled(layout.filter(a => a.transitionProperty === "grid-template-columns")
        .map(a => a.finished));
    })()`);
  const press = { button: "left", clickCount: 1 };
  return {
    errors,
    send,
    run,
    box,
    move,
    point,
    painted,
    async click(selector, text) {
      await point(selector, text);
      await mouse("mousePressed", { ...press, buttons: 1 });
      await mouse("mouseReleased", press);
      await painted();
    },
    /** 4 for the platform shortcut key, 8 for Shift */
    async key(key, modifiers = 0) {
      if (process.platform === "win32" && modifiers & 4) modifiers = (modifiers & ~4) | 2;
      const code = KEYS[key] ?? key.toUpperCase().charCodeAt(0);
      for (const type of ["rawKeyDown", "keyUp"])
        await send("Input.dispatchKeyEvent", { type, key, windowsVirtualKeyCode: code, modifiers });
      await painted();
    },
    type: (text) => send("Input.insertText", { text }),
  };
}
