// Lets models see and control your computer, one small action at a time. A window is shown
// as a numbered outline, like a web page in browser.mjs; screenshots are for what an outline
// cannot show. The platform-specific part is in drivers/.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { cleanEnv } from "./engine.mjs";
import { No, assertReadable } from "./reach.mjs";
import { startDriver } from "./drivers/windows.mjs";

const run = promisify(execFile);
const windows = process.platform === "win32";
const ANSWER_LIMIT = 15_000;
const WIDEST = 1280; // width of a screenshot in pixels; more costs more and helps little
const OUTLINE = 12_000; // characters
const HANDS_OFF = 1200; // ms without mouse movement before a model continues

/**
 * Programs that store or ask for passwords, and this app itself, because a model could press
 * "Allow" on its own requests.
 */
const NEVER =
  /1password|bitwarden|lastpass|dashlane|keepass|enpass|nordpass|proton\.?pass|com\.apple\.(?:keychainaccess|passwords|securityagent|localauthentication|coreauth|loginwindow)|manyrein/i;
/** In the browser version, this app is a web page, where a model could also answer its own requests. */
const isOwnPage = (title) => /^(?:\(\d+\) )?Manyrein(?: [-\u2013\u2014] .*)?$/.test(title ?? "");
/**
 * Programs in which typed text runs with all your rights, or which can change the security
 * settings of the computer.
 */
const CAREFUL =
  /terminal|iterm|warp|kitty|alacritty|ghostty|wezterm|hyper|scripteditor|automator|shortcuts|systempreferences|systemsettings|activitymonitor|diskutility|consol/i;
const PRIVATE_WINDOWS =
  /^(?:consent|credentialuibroker|logonui|lockapp|winlogon|useroobebroker|passwords|dashlane|keeper|windowssecurity)$/i;
const CAREFUL_WINDOWS =
  /^(?:cmd|powershell(?:_ise)?|pwsh|conhost|explorer|taskmgr|regedit|mmc|control|wscript|cscript|mintty|bash|wsl|code|devenv|rundll32|applicationframehost)$/i;

const FLAGS = {
  cmd: 0x100000,
  command: 0x100000,
  super: 0x100000,
  meta: 0x100000,
  shift: 0x20000,
  ctrl: 0x40000,
  control: 0x40000,
  alt: 0x80000,
  option: 0x80000,
  fn: 0x800000,
};
const KEYS = {
  a: 0,
  s: 1,
  d: 2,
  f: 3,
  h: 4,
  g: 5,
  z: 6,
  x: 7,
  c: 8,
  v: 9,
  b: 11,
  q: 12,
  w: 13,
  e: 14,
  r: 15,
  y: 16,
  t: 17,
  1: 18,
  2: 19,
  3: 20,
  4: 21,
  6: 22,
  5: 23,
  "=": 24,
  9: 25,
  7: 26,
  "-": 27,
  8: 28,
  0: 29,
  "]": 30,
  o: 31,
  u: 32,
  "[": 33,
  i: 34,
  p: 35,
  return: 36,
  enter: 36,
  l: 37,
  j: 38,
  "'": 39,
  k: 40,
  ";": 41,
  "\\": 42,
  ",": 43,
  "/": 44,
  n: 45,
  m: 46,
  ".": 47,
  tab: 48,
  space: 49,
  "`": 50,
  backspace: 51,
  delete: 51,
  escape: 53,
  esc: 53,
  f1: 122,
  f2: 120,
  f3: 99,
  f4: 118,
  f5: 96,
  f6: 97,
  f7: 98,
  f8: 100,
  f9: 101,
  f10: 109,
  f11: 103,
  f12: 111,
  home: 115,
  pageup: 116,
  forwarddelete: 117,
  end: 119,
  pagedown: 121,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
  arrowleft: 123,
  arrowright: 124,
  arrowdown: 125,
  arrowup: 126,
};

// Windows virtual keys. Accept command as an alias for Ctrl for saved shortcuts.
const WINDOWS_KEYS = {
  ...Object.fromEntries(
    [..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((c) => [c.toLowerCase(), c.charCodeAt(0)]),
  ),
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => ["f" + (i + 1), 112 + i])),
  backspace: 8,
  tab: 9,
  return: 13,
  enter: 13,
  escape: 27,
  esc: 27,
  space: 32,
  pageup: 33,
  pagedown: 34,
  end: 35,
  home: 36,
  left: 37,
  up: 38,
  right: 39,
  down: 40,
  arrowleft: 37,
  arrowup: 38,
  arrowright: 39,
  arrowdown: 40,
  insert: 45,
  delete: 46,
  forwarddelete: 46,
  ";": 186,
  "=": 187,
  ",": 188,
  "-": 189,
  ".": 190,
  "/": 191,
  "`": 192,
  "[": 219,
  "\\": 220,
  "]": 221,
  "'": 222,
};

/** Characters above others on the same key: "*" is shift+8. */
const SHIFTED = Object.fromEntries(
  Array.from('!@#$%^&*()_+{}|:"<>?~', (above, n) => [above, "1234567890-=[]\\;',./`"[n]]),
);

/** "cmd+shift+s" -> { code, flags } */
export function readKeys(text) {
  const parts = String(text)
    .toLowerCase()
    .split("+")
    .map((part) => part.trim());
  if (String(text).endsWith("+")) parts.splice(-2, 2, parts.length > 2 ? "=" : "+"); // "cmd++", or only "+"
  const last = parts.pop();
  const shifted = Object.hasOwn(SHIFTED, last);
  const name = shifted ? SHIFTED[last] : last;
  const flags = parts.reduce(
    (sum, part) => {
      if (windows && !["ctrl", "control", "shift", "alt", "cmd", "command", "option"].includes(part))
        throw new No("Use ctrl, shift or alt.");
      if (!Object.hasOwn(FLAGS, part))
        throw new No(`"${part}" is not a key to hold. Use cmd, shift, ctrl, alt or fn.`);
      return sum | FLAGS[part];
    },
    shifted ? FLAGS.shift : 0,
  );
  const codes = windows ? WINDOWS_KEYS : KEYS;
  if (!Object.hasOwn(codes, name))
    throw new No(
      `"${name}" is not a key. Use letters, digits, symbols, return, tab, escape, delete, space, arrows, home, end, pageup, pagedown or f1 to f12.`,
    );
  if (windows && ((flags & FLAGS.alt && name === "tab") || (flags && codes[name] === 27)))
    throw new No("Use computer_look to choose a program.");
  return { code: codes[name], flags };
}

const ROLES = {
  AXButton: "button",
  AXTextField: "field",
  AXSecureTextField: "password field",
  AXTextArea: "text area",
  AXCheckBox: "checkbox",
  AXRadioButton: "radio",
  AXPopUpButton: "menu button",
  AXMenuButton: "menu button",
  AXComboBox: "combo box",
  AXLink: "link",
  AXSlider: "slider",
  AXIncrementor: "stepper",
  AXDisclosureTriangle: "triangle",
  AXMenuItem: "menu item",
  AXMenuBarItem: "menu",
  AXRow: "row",
  AXCell: "cell",
  AXColorWell: "color",
  AXTabGroup: "tabs",
  AXHeading: "heading",
  AXImage: "picture",
  AXStaticText: "text",
  AXSearchField: "search field",
  AXSwitch: "switch",
  AXDateTimeArea: "date",
};
const USABLE = new Set([
  "AXButton",
  "AXTextField",
  "AXSecureTextField",
  "AXTextArea",
  "AXCheckBox",
  "AXRadioButton",
  "AXPopUpButton",
  "AXMenuButton",
  "AXComboBox",
  "AXLink",
  "AXSlider",
  "AXIncrementor",
  "AXDisclosureTriangle",
  "AXMenuItem",
  "AXMenuBarItem",
  "AXRow",
  "AXColorWell",
]);
const oneLine = (text) =>
  String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
const short = (text, limit) => (text.length > limit ? `${text.slice(0, limit)}…` : text);

/**
 * Turns the element list of a driver into lines: a [number] before every usable element, and
 * plain text in between.
 */
export function outlineOf(list) {
  const lines = [];
  const kids = (n) => {
    const out = [];
    for (let i = n + 1; i < list.length && list[i].depth > list[n].depth; i++) out.push(i);
    return out;
  };
  const nameOf = (entry) =>
    oneLine(entry.title) || oneLine(entry.description) || oneLine(entry.placeholder) || oneLine(entry.help);
  const told = new Set(); // elements whose text is already part of a line above
  list.forEach((entry, n) => {
    if (told.has(n)) return;
    const { role } = entry;
    const isHidden = entry.frame && (entry.frame[2] < 1 || entry.frame[3] < 1);
    if (isHidden && role !== "AXMenuItem") return;
    if (role === "AXStaticText" || role === "AXHeading") {
      const text = oneLine(entry.value) || nameOf(entry);
      if (text) lines.push([n, `${role === "AXHeading" ? "# " : ""}${short(text, 400)}`]);
      return;
    }
    if (role === "AXImage" && nameOf(entry))
      return void lines.push([n, `(picture: ${short(nameOf(entry), 100)})`]);
    if (!USABLE.has(role)) return;
    let name = nameOf(entry);
    if (!name || role === "AXRow") {
      const inside = kids(n).filter((i) => ["AXStaticText", "AXTextField", "AXImage"].includes(list[i].role));
      const words = inside
        .map((i) => (told.add(i), oneLine(list[i].value) || nameOf(list[i])))
        .filter(Boolean);
      name = [name, ...words].filter(Boolean).join(" | ");
    }
    if (role === "AXRow" && !name) return;
    if (role === "AXMenuItem" && !name) return; // a separator
    const isSecret = role === "AXSecureTextField";
    const value = oneLine(entry.value);
    const isOn = ["AXCheckBox", "AXRadioButton"].includes(role) || entry.subrole === "AXSwitch";
    const states = [
      !entry.enabled && "disabled",
      entry.focused && "focused",
      entry.selected && "selected",
      isOn && (value === "1" ? "on" : "off"),
      entry.expanded === true && "open",
    ].filter(Boolean);
    lines.push([
      n,
      `[${entry.number}] ${entry.subrole === "AXTabButton" ? "tab" : entry.subrole === "AXSwitch" ? "switch" : (ROLES[role] ?? role)} ${JSON.stringify(short(name, 160))}${value && !isOn && value !== name ? ` = ${isSecret ? "(hidden)" : JSON.stringify(short(value, 300))}` : ""}${states.length ? ` (${states.join(", ")})` : ""}`,
    ]);
  });
  return lines.map(([, line]) => line);
}

/**
 * Finds an installed program. The usual folders come first, because other places can contain
 * something with the same name.
 */
function findProgram(name) {
  const wanted = `${name.toLowerCase().replace(/\.app$/, "")}.app`;
  for (const dir of [
    "/Applications",
    "/System/Applications",
    "/Applications/Utilities",
    "/System/Applications/Utilities",
    path.join(os.homedir(), "Applications"),
    "/System/Library/CoreServices",
  ]) {
    const found = fs.existsSync(dir) && fs.readdirSync(dir).find((entry) => entry.toLowerCase() === wanted);
    if (found) return path.join(dir, found);
  }
}

export class Computer {
  #app;
  #child;
  #starting;
  #next = 1;
  #open = new Map(); // question id -> { resolve, reject, timer }
  #looks = new Map(); // task id -> { app, list, lines } of its last look, which its numbers refer to
  #pictures = new Map(); // task id -> its last screenshot, to convert coordinates to the screen
  #cursor; // where we last put the mouse, to notice when you move it
  #users = new Set(); // tasks that are using the computer now
  #busy = Promise.resolve(); // queue, so that only one action runs at a time

  constructor(app) {
    this.#app = app;
    app.shell?.events.on("hands", () => this.stop()); // Stop on the floating panel, or its shortcut
  }

  get isSupported() {
    return windows || process.platform === "darwin";
  }

  async #drive(name, args = {}) {
    if (!this.isSupported) throw new No("Using the computer works on Windows and Macs.");
    if (!this.#child) {
      const child = windows
        ? await (this.#starting ??= startDriver().finally(() => (this.#starting = undefined)))
        : spawn(
            "/usr/bin/osascript",
            ["-l", "JavaScript", path.join(import.meta.dirname, "drivers/mac.js")],
            { stdio: ["pipe", "pipe", "ignore"], env: cleanEnv(process.env) },
          );
      if (!this.#child) this.#listen(child);
    }
    return new Promise((resolve, reject) => {
      const id = this.#next++;
      const timer = setTimeout(
        () => (this.#child?.kill("SIGKILL"), reject(new Error("The program did not answer in time."))),
        ANSWER_LIMIT,
      );
      this.#open.set(id, { resolve, reject, timer });
      this.#child.stdin.write(`${JSON.stringify({ id, name, args })}\n`);
    });
  }

  #listen(child) {
    this.#child = child;
    createInterface({ input: child.stdout }).on("line", (line) => {
      const { id, result, error } = JSON.parse(line);
      const waiting = this.#open.get(id);
      this.#open.delete(id);
      clearTimeout(waiting?.timer);
      error === undefined
        ? waiting?.resolve(result)
        : waiting?.reject(
            error === "gone" ? new No("That is not there any more. Look again.") : new No(error),
          );
    });
    child.stdin.on("error", () => {});
    child.on("error", () => {});
    child.on("close", () => {
      this.#child = undefined;
      this.#looks.clear();
      this.#pictures.clear();
      for (const { reject, timer } of this.#open.values())
        (clearTimeout(timer), reject(new Error("The connection to the screen was lost. Try again.")));
      this.#open.clear();
    });
  }

  /** The permissions that the system gives this app, and the running programs. */
  status() {
    return this.#drive("status");
  }

  async #assertAllowed(what) {
    const { control, screen } = await this.status();
    if (what === "screen" ? screen : control) return;
    if (windows) throw new No("The desktop is unavailable. Unlock Windows or close the system prompt first.");
    this.#app.shell?.call("permissions", what).catch(() => {});
    throw new No(
      what === "screen"
        ? "macOS does not let this app see the screen yet. The user has to allow it under System Settings, Privacy & Security, Screen & System Audio Recording, and then restart the app."
        : "macOS does not let this app use other programs yet. The user has to allow it under System Settings, Privacy & Security, Accessibility.",
    );
  }

  // ------------------------------------------------------------ permission

  /**
   * Asks for permission to use a program. "For this task" covers everything the model does in
   * it. Some programs are never allowed, and some ask every time. `text` is what would be
   * typed.
   */
  async #ask({ leave }, program, what, text) {
    const name = `${program.name} ${windows ? path.basename(program.id) : program.id}`;
    if (
      NEVER.test(name) ||
      (windows && PRIVATE_WINDOWS.test(program.name)) ||
      program.pid === process.pid ||
      program.pid === process.ppid ||
      isOwnPage(program.window)
    )
      throw new No(
        `${isOwnPage(program.window) ? "That window" : program.name} is off limits: it holds passwords, or belongs to this app.`,
      );
    const isCareful =
      CAREFUL.test(name.replace(/\s/g, "")) || (windows && CAREFUL_WINDOWS.test(program.name));
    const where = windows ? `\n\n${program.id}` : "";
    const question = isCareful
      ? {
          title: `May I ${what}?`,
          detail: `${program.name} can change anything on this computer, so you are asked every time.${text === undefined ? "" : `\n\nThis would be typed:\n${assertReadable(text, "The text")}`}${where}`,
          once: true,
        }
      : {
          key: `computer ${program.id || program.name}`,
          title: `May I use ${program.name}?`,
          detail: `See its windows, click and type there. Now: ${what}${text === undefined ? "" : `: ${short(oneLine(text), 200)}`}.${where}`,
        };
    if (!(await leave(question)))
      throw new No("The user did not allow that. Do not look for another way to do it.");
  }

  /**
   * Keystrokes go to the program in front, and answering a question brings this app to the
   * front. So bring the allowed program back first, and give up if that fails.
   */
  async #bring(target, signal) {
    const { id, name, pid } = target;
    for (let tries = 0; tries < 10; tries++) {
      const front = await this.#drive("ahead");
      if (front.pid === pid && (!windows || front.hwnd === target.hwnd)) return;
      if (tries % 4 === 0) await this.#drive("front", { app: id || name, target });
      await sleep(120, undefined, { signal });
    }
    throw new No(`${name} does not come to the front, so nothing was done.`);
  }

  /** Checks that the position still belongs to the same program right before the mouse is used. */
  async #assertThere(at, program, signal) {
    for (const isLast of [false, true]) {
      const now = await this.#drive("under", at);
      if (now.pid === program.pid && (!windows || now.hwnd === program.hwnd)) return;
      if (isLast)
        throw new No(
          `That place is not visible in ${program.name}: it is scrolled out of view, or something covers it. Scroll or look again.`,
        );
      await this.#bring(program, signal);
    }
  }

  /** Runs actions one after the other, and shows you that a model is using the mouse. */
  #act(context, work) {
    const { task, signal } = context;
    const next = this.#busy.then(async () => {
      signal?.throwIfAborted();
      if (context.by === "work" && !this.#users.has(task.id)) {
        this.#users.add(task.id);
        this.#app.shell?.call("hands", { on: true, title: task.title }).catch(() => {});
      }
      return work();
    });
    this.#busy = next.catch(() => {});
    return next;
  }

  /** Forgets a task that is done or stopped, and hides the panel if no other task uses the computer. */
  release(task) {
    this.#looks.delete(task.id);
    this.#pictures.delete(task.id);
    if (!this.#users.delete(task.id) || this.#users.size) return;
    this.#cursor = undefined;
    this.#app.shell?.call("hands", { on: false }).catch(() => {});
  }

  stop() {
    for (const id of [...this.#users]) this.#app.tasks.stop(id);
  }

  /** Waits while you are moving the mouse yourself. */
  async #whenFree(signal) {
    const until = Date.now() + 60_000;
    const isSame = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < 4;
    let at = await this.#drive("where");
    if (this.#cursor && isSame(at, this.#cursor)) return; // not moved since our last action
    const enough = this.#cursor ? HANDS_OFF : 200;
    for (let still = 0; still < enough && Date.now() < until; still += 200) {
      await sleep(200, undefined, { signal });
      const now = await this.#drive("where");
      if (!isSame(now, at)) still = -200;
      at = now;
    }
    this.#cursor = at;
  }

  // --------------------------------------------------------------- looking

  async look(context, { app, menu, find } = {}) {
    await this.#assertAllowed("control");
    return this.#act(context, async () => {
      const { app: program } = await this.#drive("window", { app });
      await this.#ask(context, program, "look at its window");
      const seen = await this.#drive("look", { app: program.id || program.name, menu, target: program });
      if (isOwnPage(seen.app.window)) throw new No("That window is off limits: it belongs to this app.");
      const lines = outlineOf(seen.list);
      this.#looks.set(context.task.id, { ...seen, lines, menu });
      return this.#show(seen, lines, find);
    });
  }

  #show({ app, windows, cut }, lines, find) {
    const words = String(find ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    const chosen = words.length
      ? lines.filter((line) => words.some((word) => line.toLowerCase().includes(word)))
      : lines;
    let size = 0;
    const end = chosen.findIndex((line) => (size += line.length + 1) > OUTLINE);
    const shown = end < 0 ? chosen : chosen.slice(0, end);
    return `${app.name}${windows.length ? `, windows: ${windows.map((title) => JSON.stringify(short(title, 80))).join(", ")}` : ", no windows"}\n\n${shown.join("\n") || (words.length ? "(nothing here has these words)" : "(this program does not describe its window; take a picture instead)")}${end >= 0 ? `\n(${chosen.length - shown.length} more lines; use find)` : ""}${cut ? "\n(the window has more than could be read in time)" : ""}`;
  }

  #lookOf = ({ task }) => {
    const seen = this.#looks.get(task.id);
    if (!seen) throw new No("Look at the window first with computer_look.");
    return seen;
  };

  #entry(context, number) {
    const seen = this.#lookOf(context);
    const entry = seen.list.find((other) => other.number === Number(number));
    if (!entry) throw new No(`There is nothing with the number ${number}. Look again.`);
    return {
      seen,
      entry,
      name: `${ROLES[entry.role] ?? "part"} "${short(oneLine(entry.title) || oneLine(entry.description) || oneLine(entry.value) || oneLine(entry.placeholder), 80)}"`,
    };
  }

  /** After an action, returns what changed in the same window. */
  async #changes(context, did) {
    const before = this.#looks.get(context.task.id);
    await sleep(350, undefined, { signal: context.signal });
    const seen = await this.#drive("look", {
      app: before?.app.id || before?.app.name,
      menu: false,
      target: before?.app,
    }).catch(() => undefined);
    if (!seen) return `${did}\nThe program closed.`;
    const lines = outlineOf(seen.list);
    this.#looks.set(context.task.id, { ...seen, lines });
    const known = new Set(before?.lines ?? []);
    const now = new Set(lines);
    const fresh = lines.filter((line) => !known.has(line));
    const gone = (before?.lines ?? []).filter((line) => !now.has(line)).length;
    if (!before || before.menu || fresh.length > 60) return `${did}\n${this.#show(seen, lines)}`;
    return `${did}\n${fresh.length || gone ? `New or different in ${seen.app.name}${gone ? ` (${gone} lines are gone)` : ""}:\n${fresh.join("\n") || "(nothing new)"}` : "Nothing visible changed."}`;
  }

  /** -> a screenshot of the front window, or of a part of the screen */
  async picture(context, { app, whole, x, y, width, height } = {}) {
    await this.#assertAllowed("screen");
    return this.#act(context, async () => {
      const last = this.#pictures.get(context.task.id);
      let area;
      let source = last?.source; // the window that was allowed, or undefined for the whole screen
      if (x !== undefined && width) {
        if (!last) throw new No("Take a picture first, and then say which part of it.");
        const from = this.#toScreen(context, { x, y });
        const [left, top] = [Math.max(last.left, from.x), Math.max(last.top, from.y)];
        area = [
          left,
          top,
          Math.min(last.left + last.wide, from.x + width * last.scale) - left,
          Math.min(last.top + last.high, from.y + (height ?? width) * last.scale) - top,
        ];
        if (area[2] < 4 || area[3] < 4) throw new No("That part lies outside of the last picture.");
      } else if (whole) source = undefined;
      else {
        source = await this.#drive("window", { app });
        if (!source.frame) throw new No("That program has no window open.");
        area = source.frame;
      }
      if (source) {
        await this.#ask(context, source.app, "take a picture of its window");
        const now = await this.#drive("window", {
          app: source.app.id || source.app.name,
          target: source.app,
        });
        if (now.id !== source.id || String(now.frame) !== String(source.frame) || isOwnPage(now.app.window))
          throw new No("That window changed meanwhile. Take a new picture of it.");
      } else {
        if (
          !(await context.leave({
            key: "computer the whole screen",
            title: "May I see the whole screen?",
            detail: "Everything that is visible now goes to the model's host.",
          }))
        )
          throw new No("The user did not allow that.");
        const [[, , width, height]] = (await this.status()).screens;
        area ??= [0, 0, width, height];
      }
      const [left, top, wide, high] = area.map(Math.round);
      if (windows) {
        const { image, width, height } = await this.#drive("picture", {
          target: source?.app,
          frame: source?.frame,
          area: [left, top, wide, high],
          pixels: Math.min(WIDEST, wide),
        });
        this.#pictures.set(context.task.id, { left, top, wide, high, scale: wide / width, source });
        return {
          text: `${wide} x ${high} on screen, shown as ${width} x ${height} pixels. Places are counted in these pixels.`,
          images: [`data:image/jpeg;base64,${image}`],
        };
      }
      const file = path.join(os.tmpdir(), `look-${randomBytes(6).toString("hex")}.jpg`);
      try {
        // Capture only the window itself, not what covers it. A smaller area is cropped afterwards.
        if (source?.id) {
          await run("/usr/sbin/screencapture", ["-x", "-o", "-t", "jpg", "-l", String(source.id), file]);
          const { stdout } = await run("/usr/bin/sips", ["-g", "pixelWidth", file]);
          const dense = Number(stdout.match(/pixelWidth: (\d+)/)?.[1]) / source.frame[2]; // pixels per screen point
          if (wide < source.frame[2] || high < source.frame[3])
            await run("/usr/bin/sips", [
              "-c",
              ...[high, wide].map((size) => String(Math.round(size * dense))),
              "--cropOffset",
              ...[top - source.frame[1], left - source.frame[0]].map((from) =>
                String(Math.round(from * dense)),
              ),
              file,
            ]);
        } else
          await run("/usr/sbin/screencapture", [
            "-x",
            "-t",
            "jpg",
            "-R",
            `${left},${top},${wide},${high}`,
            file,
          ]);
        const pixels = Math.min(WIDEST, wide * 2);
        await run("/usr/bin/sips", ["--resampleWidth", String(pixels), "-s", "formatOptions", "70", file]);
        this.#pictures.set(context.task.id, { left, top, wide, high, scale: wide / pixels, source });
        return {
          text: `${wide} x ${high} points of the screen, shown as ${pixels} x ${Math.round((high * pixels) / wide)} pixels. Places are counted in these pixels.`,
          images: [`data:image/jpeg;base64,${fs.readFileSync(file).toString("base64")}`],
        };
      } finally {
        fs.rmSync(file, { force: true });
      }
    });
  }

  /**
   * Converts coordinates in the last screenshot to screen points. Without a screenshot, they
   * are screen points already.
   */
  #toScreen({ task }, { x, y }) {
    const { left = 0, top = 0, scale = 1 } = this.#pictures.get(task.id) ?? {};
    return { x: Math.round(left + Number(x) * scale), y: Math.round(top + Number(y) * scale) };
  }

  // ---------------------------------------------------------------- acting

  /** Returns the position to use, after asking for permission for the program that is really there. */
  async #aim(context, { element, x, y }, what, text) {
    await this.#assertAllowed("control");
    if (element == null && (x == null || y == null))
      throw new No("Say what: the number of an element, or x and y in the last picture.");
    if (element != null) {
      const { seen, entry, name } = this.#entry(context, element);
      await this.#ask(context, seen.app, `${what} ${name}`, text);
      const [left, top, width, height] = entry.frame ?? [0, 0, 0, 0];
      return {
        seen,
        entry,
        name,
        program: seen.app,
        at: { x: Math.round(left + width / 2), y: Math.round(top + height / 2) },
      };
    }
    const at = this.#toScreen(context, { x, y });
    const program = await this.#drive("under", at);
    await this.#ask(context, program, `${what} at ${x}, ${y}`);
    this.#remember(context, program);
    return { at, program, name: `${x}, ${y} in ${program.name}` };
  }

  #remember(context, program) {
    const previous = this.#looks.get(context.task.id);
    if (!previous || (windows && previous.app.hwnd !== program.hwnd))
      this.#looks.set(context.task.id, { app: program, list: [], lines: [], menu: true });
  }

  async click(context, { element, x, y, button = "left", count = 1, hold = "", mouse }) {
    return this.#act(context, async () => {
      const { entry, at, name, program } = await this.#aim(context, { element, x, y }, "click");
      if (entry && !entry.enabled) throw new No(`${name} is disabled.`);
      const flags = hold
        ? hold.split("+").reduce((sum, key) => sum | (FLAGS[key.trim().toLowerCase()] ?? 0), 0)
        : 0;
      // Pressing through accessibility does not move your mouse. Rows and fields only react to a
      // real click.
      const canPress =
        entry &&
        button === "left" &&
        count === 1 &&
        !flags &&
        !mouse &&
        !["AXRow", "AXTextField", "AXTextArea", "AXSecureTextField", "AXCell"].includes(entry.role);
      if (canPress && (await this.#drive("press", { number: Number(element), target: program })).done)
        return this.#changes(context, `Pressed ${name}.`);
      await this.#whenFree(context.signal);
      if (entry) await this.#bring(program, context.signal);
      await this.#assertThere(at, program, context.signal);
      if (!windows) await this.#drive("mouse", { kind: "move", ...at });
      await this.#drive("mouse", {
        target: program,
        kind: "click",
        ...at,
        button,
        count: Math.min(3, Math.max(1, count)),
        flags,
      });
      this.#cursor = at;
      return this.#changes(context, `Clicked ${name}.`);
    });
  }

  async type(context, { text, element, keep }) {
    return this.#act(context, async () => {
      await this.#assertAllowed("control");
      let target;
      if (element != null) {
        const { entry, seen, name } = await this.#aim(context, { element }, "type into", text);
        target = seen.app;
        if (
          entry.role === "AXSecureTextField" &&
          !(await context.leave({
            title: `May I type a password into ${seen.app.name}?`,
            detail: name,
            once: true,
          }))
        )
          throw new No("The user did not allow that.");
        if (!keep && (await this.#drive("fill", { number: Number(element), text, target })).done)
          return this.#changes(context, `Filled in ${name}.`);
        await this.#whenFree(context.signal);
        await this.#bring(seen.app, context.signal);
        await this.#drive("focus", { number: Number(element), target });
        if (!keep) await this.#drive("key", { ...readKeys("cmd+a"), target });
      } else {
        const front = await this.#drive("ahead");
        target = front;
        await this.#ask(context, front, "type there", text);
        await this.#whenFree(context.signal);
        await this.#bring(front, context.signal);
        this.#remember(context, front);
      }
      if (windows) await this.#drive("type", { text, target });
      else await this.#paste(text);
      return this.#changes(context, `Typed ${text.length} characters.`);
    });
  }

  /**
   * Inserts text through the clipboard, which works in every program and for every character,
   * and then restores what you had copied.
   */
  async #paste(text) {
    await this.#drive("lend", { text });
    try {
      await this.#drive("key", readKeys("cmd+v"));
      await sleep(250);
    } finally {
      await this.#drive("giveBack");
    }
  }

  async key(context, { keys, times = 1 }) {
    const wanted = readKeys(keys);
    return this.#act(context, async () => {
      await this.#assertAllowed("control");
      const front = await this.#drive("ahead");
      await this.#ask(context, front, `press ${keys}`);
      await this.#whenFree(context.signal);
      await this.#bring(front, context.signal);
      this.#remember(context, front);
      await this.#drive("key", {
        ...wanted,
        target: front,
        times: Math.min(100, Math.max(1, Number(times) || 1)),
      });
      return this.#changes(context, `Pressed ${keys}${times > 1 ? ` ${times} times` : ""}.`);
    });
  }

  async scroll(context, { direction, amount = 5, element, x, y }) {
    const by = { up: { dy: 1 }, down: { dy: -1 }, left: { dx: 1 }, right: { dx: -1 } }[direction];
    if (!by) throw new No("Scroll up, down, left or right.");
    return this.#act(context, async () => {
      const { at, program, entry } = await this.#aim(
        context,
        { element: element ?? (x == null ? this.#lookOf(context).list[0]?.number : undefined), x, y },
        "scroll",
      );
      // An element can be further down than the window reaches. That is why somebody scrolls.
      const { frame } = entry
        ? await this.#drive("window", { app: program.id || program.name, target: program })
        : {};
      if (frame) {
        const [left, top, width, height] = frame;
        const isInside = at.x > left && at.x < left + width && at.y > top && at.y < top + height;
        if (!isInside)
          Object.assign(at, { x: Math.round(left + width / 2), y: Math.round(top + height / 2) });
      }
      await this.#whenFree(context.signal);
      await this.#assertThere(at, program, context.signal);
      const steps = Math.min(50, Math.max(1, Number(amount) || 5));
      await this.#drive(windows ? "mouse" : "scroll", {
        ...at,
        kind: "scroll",
        target: program,
        dx: (by.dx ?? 0) * steps,
        dy: (by.dy ?? 0) * steps,
      });
      this.#cursor = at;
      return this.#changes(context, `Scrolled ${direction}.`);
    });
  }

  async drag(context, { from_x, from_y, to_x, to_y }) {
    return this.#act(context, async () => {
      const { at, name, program } = await this.#aim(context, { x: from_x, y: from_y }, "drag");
      const to = this.#toScreen(context, { x: to_x, y: to_y });
      const drop = await this.#drive("under", to);
      await this.#ask(context, drop, "drop something");
      await this.#whenFree(context.signal);
      await this.#assertThere(at, program, context.signal);
      if (windows) {
        await this.#drive("mouse", { kind: "drag", ...at, dx: to.x, dy: to.y, target: program, drop });
        this.#cursor = to;
        return this.#changes(context, `Dragged from ${name} to ${to_x}, ${to_y}.`);
      }
      await this.#drive("mouse", { kind: "move", ...at });
      await this.#drive("mouse", { kind: "down", ...at });
      for (let step = 1; step <= 12; step++)
        await this.#drive("mouse", {
          kind: "drag",
          x: Math.round(at.x + ((to.x - at.x) * step) / 12),
          y: Math.round(at.y + ((to.y - at.y) * step) / 12),
        });
      await this.#drive("mouse", { kind: "up", ...to });
      this.#cursor = to;
      return this.#changes(context, `Dragged from ${name} to ${to_x}, ${to_y}.`);
    });
  }

  /** Chooses a menu item by its path: "File > Export as PDF…" */
  async menu(context, { app, path: words }) {
    return this.#act(context, async () => {
      await this.#assertAllowed("control");
      const { app: chosen } = await this.#drive("window", { app });
      await this.#ask(context, chosen, `choose ${words} in its menu`);
      const wanted = String(words)
        .split(">")
        .map((word) =>
          word
            .trim()
            .toLowerCase()
            .replace(/(?:\.\.\.|…)$/, ""),
        );
      if (windows) {
        await this.#bring(chosen, context.signal);
        await this.#drive("menu", { words: wanted, target: chosen });
        this.#remember(context, chosen);
        return this.#changes(context, `Chose ${words}.`);
      }
      const seen = await this.#drive("look", { app: chosen.id || chosen.name, menu: true });
      const same = (entry, word) =>
        oneLine(entry.title)
          .toLowerCase()
          .replace(/(?:\.\.\.|…)$/, "") === word;
      let [from, to] = [0, seen.list.length];
      let hit = -1;
      for (const word of wanted) {
        hit = seen.list.findIndex(
          (entry, n) =>
            n >= from && n < to && ["AXMenuBarItem", "AXMenuItem"].includes(entry.role) && same(entry, word),
        );
        if (hit < 0) {
          const depth = Math.min(
            ...seen.list
              .slice(from, to)
              .filter((entry) => ["AXMenuBarItem", "AXMenuItem"].includes(entry.role))
              .map((entry) => entry.depth),
          );
          throw new No(
            `There is no "${word}" here. There are: ${seen.list
              .slice(from, to)
              .filter((entry) => entry.depth === depth && oneLine(entry.title))
              .map((entry) => entry.title)
              .slice(0, 50)
              .join(", ")}`,
          );
        }
        const next = seen.list.findIndex((entry, n) => n > hit && entry.depth <= seen.list[hit].depth);
        [from, to] = [hit + 1, next < 0 ? seen.list.length : next];
      }
      if (!seen.list[hit].enabled) throw new No(`"${words}" is disabled right now.`);
      if (!(await this.#drive("press", { number: seen.list[hit].number })).done)
        throw new Error("The menu did not react.");
      this.#looks.set(context.task.id, { ...seen, list: [], lines: [], menu: true });
      return this.#changes(context, `Chose ${words}.`);
    });
  }

  /** Opens a program, one of your files or folders, or an address in your default browser. */
  async open(context, { what }) {
    const isAddress = /^(?:https?|mailto):/i.test(what);
    const isPlace = /^[~/]/.test(what) || (windows && path.isAbsolute(what));
    const place = isPlace ? path.resolve(what.replace(/^~(?=[/\\]|$)/, os.homedir())) : undefined;
    if (windows && isPlace && !/^[a-z]:\\/i.test(place)) throw new No("Choose a file on a local drive.");
    if (isPlace && !fs.existsSync(place)) throw new No(`There is no "${what}".`);
    return this.#act(context, async () => {
      if (isAddress || isPlace) {
        if (
          !(await context.leave({
            key: isAddress ? `open ${new URL(what).host}` : undefined,
            once: isPlace,
            title: `May I open ${short(what, 80)}?`,
            detail:
              (windows ? assertReadable(place ?? what, "The address") + "\n\n" : "") +
              (isPlace
                ? "It opens in the program that belongs to it. A script or program would run."
                : "It opens in your usual browser."),
          }))
        )
          throw new No("The user did not allow that.");
        if (windows) await this.#drive("open", { what: place ?? what });
        else
          await run("/usr/bin/open", [isPlace ? place : what]).catch((error) =>
            Promise.reject(new No(error.stderr.trim())),
          );
        await sleep(900, undefined, { signal: context.signal });
        const { front } = await this.status();
        return front ? `Opened. In front now: ${front.name}.` : "Opened.";
      }
      if (windows) {
        const program = await this.#drive("installed", { what });
        await this.#ask(context, program, "open it");
        await this.#drive("open", { what: program.id });
        for (let i = 0; i < 12; i++) {
          await sleep(300, undefined, { signal: context.signal });
          const found = await this.#drive("window", { app: program.id }).catch(() => undefined);
          if (!found || found.app.id.toLowerCase() !== program.id.toLowerCase()) continue;
          const seen = await this.#drive("look", { target: found.app });
          const lines = outlineOf(seen.list);
          this.#looks.set(context.task.id, { ...seen, lines });
          return this.#show(seen, lines);
        }
        return `${program.name} is starting. Look again in a moment.`;
      }
      const program = findProgram(what);
      if (!program)
        throw new No(
          `There is no program "${what}" in the usual folders. find_on_computer can look elsewhere.`,
        );
      const { id, name } = await this.#drive("bundle", { place: program });
      await this.#ask(context, { id, name }, "open it");
      await run("/usr/bin/open", [program]).catch((error) => Promise.reject(new No(error.stderr.trim())));
      // The window can take a moment to appear, and longer on the first start.
      let seen;
      for (let tries = 0; tries < 26 && !seen?.list.length; tries++) {
        await sleep(tries ? 400 : 250, undefined, { signal: context.signal });
        seen = await this.#drive("look", { app: id }).catch(() => undefined);
      }
      if (!seen) return `${name} is starting. Look again in a moment.`;
      const lines = outlineOf(seen.list);
      this.#looks.set(context.task.id, { ...seen, lines });
      return this.#show(seen, lines);
    });
  }

  async clipboard(context, { text }) {
    const isWriting = text !== undefined;
    if (
      !(await context.leave({
        key: `clipboard ${isWriting ? "write" : "read"}`,
        title: isWriting ? "May I put text on your clipboard?" : "May I read your clipboard?",
        detail: isWriting ? short(text, 200) : "Whatever you copied last goes to the model's host.",
      }))
    )
      throw new No("The user did not allow that.");
    const { text: before } = await this.#drive("clipboard", { text });
    return isWriting ? "It is on the clipboard." : before || "(There is no text on the clipboard.)";
  }

  close() {
    this.#child?.kill();
    this.#starting?.then((child) => child.kill()).catch(() => {});
  }
}
