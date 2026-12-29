// A real browser for models. A page is shown as a text outline with a number for every
// usable element, not as a screenshot: that is smaller, exact, and works for models without
// vision. The desktop app uses its own built-in browser, which you can watch and take over;
// without it, headless Chrome runs in the background. Both speak the DevTools protocol.
import { execFile, spawn } from "node:child_process";
import dns from "node:dns/promises";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { cleanEnv } from "./engine.mjs";
import { openGate, refusal } from "./gate.mjs";
import { parseScope } from "./policy.mjs";
import { No, Target, isHere, publicAddresses } from "./reach.mjs";

const SETTLED = 400; // ms without a request after which a page counts as loaded
const PATIENCE = 8000;
const LOAD_LIMIT = 30_000;
const OUTLINE = 12_000; // characters
const USABLE = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "treeitem",
  "listbox",
  "DisclosureTriangle",
  "PopUpButton",
  "ColorWell",
  "Date",
  "DateTime",
  "InputTime",
]);
const QUIET = new Set([
  "none",
  "generic",
  "InlineTextBox",
  "LineBreak",
  "ListMarker",
  "RootWebArea",
  "Section",
  "LayoutTable",
  "LayoutTableRow",
  "LayoutTableCell",
  "group",
  "paragraph",
  "strong",
  "emphasis",
  "code",
  "mark",
  "superscript",
  "subscript",
  "time",
  "FigureCaption",
  "LabelText",
  "Legend",
  "Pre",
  "list",
  "definition",
  "term",
  "DescriptionList",
  "blockquote",
  "Abbr",
  "rowgroup",
  "tablist",
  "menubar",
  "toolbar",
  "Iframe",
  "IframePresentational",
  "StaticText",
]);

const CHROMES = {
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  ],
  win32: [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ],
  linux: ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"],
};

/**
 * Kills a browser that is still running after a crash of the app. It locks the profile
 * folder, so a new browser would exit at once.
 */
async function endLeftover(profile) {
  let holder;
  try {
    holder = fs.readlinkSync(path.join(profile, "SingletonLock")).match(/-(\d+)$/)?.[1];
  } catch {
    return; // not locked
  }
  // The process id may belong to another program by now.
  const isIt = () =>
    promisify(execFile)("ps", ["-ww", "-o", "command=", "-p", holder]).then(
      ({ stdout }) => stdout.includes(`--user-data-dir=${profile} `),
      () => false,
    );
  if (await isIt()) process.kill(Number(holder), "SIGKILL");
  for (let i = 0; i < 50 && (await isIt()); i++) await sleep(100);
  for (const name of ["SingletonLock", "SingletonCookie", "SingletonSocket"])
    fs.rmSync(path.join(profile, name), { force: true });
}

/** Headless Chrome, for when the app runs without its desktop shell. */
class Chrome {
  #child;
  #starting;
  #next = 1;
  #open = new Map();
  #sessions = new Map(); // session id -> its event handler
  #gone;

  /** `gone()` is called when the browser exits, for whatever reason. */
  constructor(gone) {
    this.#gone = gone;
  }

  static find = () => (CHROMES[process.platform] ?? []).find((file) => fs.existsSync(file));

  async #start(profile) {
    const program = Chrome.find();
    if (!program)
      throw new No(
        "There is no browser here. Install Google Chrome, or use the desktop app, which brings its own.",
      );
    await endLeftover(profile);
    const child = (this.#child = spawn(
      program,
      [
        "--headless=new",
        "--remote-debugging-pipe",
        `--user-data-dir=${profile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-networking",
        "--disable-features=PreconnectToSearch",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        "--window-size=1280,860",
      ],
      { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env: cleanEnv(process.env) },
    ));
    let rest = "";
    child.stdio[4].setEncoding("utf8").on("data", (chunk) => {
      const parts = (rest + chunk).split("\0");
      rest = parts.pop();
      for (const part of parts) this.#hear(JSON.parse(part));
    });
    child.stdio[3].on("error", () => {});
    const gone = () => {
      if (this.#child !== child) return;
      this.#child = undefined;
      for (const { reject } of this.#open.values()) reject(new Error("The browser stopped."));
      this.#open.clear();
      this.#sessions.clear();
      this.#gone();
    };
    child.on("exit", gone);
    child.on("error", gone);
  }

  #hear({ id, sessionId, method, params, result, error }) {
    if (method) return this.#sessions.get(sessionId)?.(method, params);
    const waiting = this.#open.get(id);
    this.#open.delete(id);
    error ? waiting?.reject(new Error(error.message)) : waiting?.resolve(result);
  }

  send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = this.#next++;
      if (!this.#child) return reject(new Error("The browser stopped."));
      this.#open.set(id, { resolve, reject });
      this.#child.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }

  /** Opens a page in its own browser context. -> { send, close } */
  async open(profile, gate, hear) {
    if (!this.#child)
      await (this.#starting ??= this.#start(profile).finally(() => (this.#starting = undefined)));
    const { browserContextId } = await this.send("Target.createBrowserContext", {
      disposeOnDetach: true,
      proxyServer: `http://127.0.0.1:${gate.port}`,
      proxyBypassList: "<-loopback>",
    });
    const { targetId } = await this.send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    this.#sessions.set(sessionId, hear);
    return {
      send: (method, params) => this.send(method, params, sessionId),
      close: () => (
        this.#sessions.delete(sessionId),
        this.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {})
      ),
    };
  }

  stop() {
    this.#child?.kill();
  }
}

const short = (text, limit = 120) => (text.length > limit ? `${text.slice(0, limit)}…` : text);
const oneLine = (text) =>
  String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();

export class Browsers {
  #app;
  #pages = new Map(); // id -> Page; see #idOf
  #opening = new Map(); // id -> promise of a page that is being opened
  #gates = new Map(); // profile -> { gate, local }
  #chrome = new Chrome(() => {
    this.#pages.clear();
    this.#tell();
  });

  constructor(app) {
    this.#app = app;
    app.shell?.events.on("browser", ({ id, method, params }) =>
      method === "gone" ? this.#drop(id) : this.#pages.get(id)?.hear(method, params),
    );
  }

  /** Parallel steps have a page each, or one would click on what another one opened. */
  #idOf = (task, lane) => (!lane || lane.key === "main" ? task.id : `${task.id}/${lane.key}`);
  #ofTask = (task) => [...this.#pages].filter(([, page]) => page.task.id === task.id);

  /** The page of one step, or undefined if it has not used one. */
  of = (task, lane) => this.#pages.get(this.#idOf(task, lane));

  /** The most recently used page of a task, which is the one you see. */
  latest = (task) => this.#ofTask(task).sort(([, a], [, b]) => b.usedAt - a.usedAt)[0]?.[1];

  /** The page of a step, opened the first time it is needed. */
  async page(task, lane) {
    const id = this.#idOf(task, lane);
    const known = this.#pages.get(id);
    if (!known) {
      if (!this.#opening.has(id))
        this.#opening.set(
          id,
          this.#open(id, task).finally(() => this.#opening.delete(id)),
        );
      return this.#opening.get(id);
    }
    known.usedAt = Date.now();
    await known.follow(this.#scopeOf(task));
    await known.wake();
    return known;
  }

  /** The current scope of the engagement. It can change while a page is open. */
  #scopeOf(task) {
    const engagement = this.#app.security.engagementOf(task);
    return engagement
      ? { domains: parseScope(engagement.scope, engagement.exclude), passive: Boolean(engagement.passive) }
      : {};
  }

  /**
   * One proxy per browser profile. It looks up the scope for every connection, so a change
   * applies at once.
   */
  #gateFor(profile, task) {
    if (!this.#gates.has(profile)) {
      const local = new Set();
      const { security, port: ownPort } = this.#app;
      const addressesOf = async (host, port) => {
        const engagement = security.engagementOf(task);
        if (engagement) return new Target(engagement, { ownPort }).addresses(host, port);
        if (!local.has(`${host}:${port}`)) return publicAddresses(host);
        const list = await dns.lookup(host, { all: true });
        if (port === ownPort && list.some(({ address }) => isHere(address)))
          throw new No("That is this app itself.");
        return list;
      };
      const refused = (host, port, why) => {
        for (const page of this.#pages.values())
          if (page.profile === profile) page.hear("unreached", { host, port, why });
      };
      this.#gates.set(
        profile,
        openGate({ addressesOf, refused }).then((gate) => ({ ...gate, local })),
      );
    }
    return this.#gates.get(profile);
  }

  async #open(id, task) {
    const { security, shell, store } = this.#app;
    const engagement = security.engagementOf(task);
    // Every engagement has its own profile; other tasks share your sign-ins in this browser.
    const profile = engagement ? `engagement-${engagement.id}` : "persist:browsing";
    const { port, name, password, local } = await this.#gateFor(profile, task);
    const gate = { port, name, password };
    const rules = { profile, gate, local: [], closed: [...local], ...this.#scopeOf(task) };
    const page = new Page(task, rules, () => this.#tell());
    this.#pages.set(id, page);
    try {
      if (shell) {
        await shell.call("browserOpen", id, rules);
        await page.start({
          send: (method, params) => shell.call("browserCdp", id, method, params),
          close: () => shell.call("browserClose", id),
          rules: (changed) => shell.call("browserRules", id, changed),
        });
      } else {
        const driver = await this.#chrome.open(path.join(store.dir, "browser"), gate, (method, params) =>
          page.hear(method, params),
        );
        await page.start({ ...driver, isGuarded: true });
      }
    } catch (error) {
      this.#drop(id);
      throw error;
    }
    return page;
  }

  /** Lets a task use one local address that you allowed, such as a development server. */
  async allowLocal(page, place) {
    const { local } = await this.#gates.get(page.profile);
    local.add(place);
    page.local.add(place);
    for (const other of this.#pages.values())
      if (other.profile === page.profile)
        await other.follow({
          local: [...other.local],
          closed: [...local].filter((entry) => !other.local.has(entry)),
        });
  }

  /** Lets the pages of a finished task stop rendering. */
  rest(task) {
    for (const [, page] of this.#ofTask(task)) page.wake(false).catch(() => {});
  }

  /** What the browser panel shows: which tasks have a page open, and its address. */
  view() {
    const pages = [...this.#pages].sort(([, a], [, b]) => a.usedAt - b.usedAt); // the latest page of a task wins
    return Object.fromEntries(
      pages.map(([id, page]) => [page.task.id, { id, url: page.url, title: page.title }]),
    );
  }
  #tell = () => this.#app.emit("patch", { patch: { browsing: this.view() } });

  #drop(id) {
    if (this.#pages.delete(id)) this.#tell();
  }

  close(task) {
    for (const [id, page] of this.#ofTask(task)) {
      this.#pages.delete(id);
      Promise.resolve(page.close()).catch(() => {});
    }
    this.#tell();
  }

  stop() {
    this.#chrome.stop();
    for (const gate of this.#gates.values())
      gate.then(
        ({ close }) => close(),
        () => {},
      );
  }
}

class Page {
  url = "about:blank";
  title = "";
  console = [];
  requests = []; // the latest ones: { method, url, status, type }
  notes = []; // things the model did not ask for: dialogs, downloads, blocked addresses
  #driver;
  #rules;
  #changed;
  #numbers = new Map(); // element -> its number on this page
  #elements = new Map(); // number -> { node, role, name }
  #pending = new Set();
  #lastRequest = 0;
  #isParsed = true; // false from the start of a navigation until the document is parsed
  #shown = []; // lines of the last outline
  #acceptNext = false;

  local = new Set(); // local addresses that the task may use
  usedAt = Date.now();

  constructor(task, rules, changed) {
    this.task = task;
    this.profile = rules.profile;
    this.#rules = rules;
    this.#changed = changed;
  }

  /** Applies new rules to a page that is already open. */
  async follow(rules) {
    if (JSON.stringify({ ...this.#rules, ...rules }) === JSON.stringify(this.#rules)) return;
    Object.assign(this.#rules, rules);
    await this.#driver?.rules?.(rules);
  }

  async start(driver) {
    this.#driver = driver;
    await Promise.all(
      ["Page.enable", "Runtime.enable", "Network.enable", "DOM.enable", "Accessibility.enable"].map(
        (method) => this.send(method),
      ),
    );
    if (driver.isGuarded)
      await this.send("Fetch.enable", { patterns: [{ urlPattern: "*" }], handleAuthRequests: true });
    await this.wake();
  }

  #isAwake = false;
  /**
   * A page in the background is not rendered, and clicks never reach it. Focus emulation keeps
   * it active while a model works with it.
   */
  async wake(isAwake = true) {
    if (this.#isAwake === isAwake) return;
    this.#isAwake = isAwake;
    await this.send("Emulation.setFocusEmulationEnabled", { enabled: isAwake });
  }

  send = (method, params) => this.#driver.send(method, params);
  close = () => this.#driver?.close();

  hear(method, params) {
    if (method === "Network.requestWillBeSent") {
      this.#lastRequest = Date.now();
      if (params.type !== "WebSocket") this.#pending.add(params.requestId);
      this.requests.push({
        id: params.requestId,
        method: params.request.method,
        url: params.request.url,
        type: params.type,
      });
      if (this.requests.length > 400) this.requests.splice(0, 100);
    } else if (method === "Network.responseReceived") {
      const known = this.requests.findLast((request) => request.id === params.requestId);
      if (known) Object.assign(known, { status: params.response.status, mime: params.response.mimeType });
    } else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
      this.#pending.delete(params.requestId);
      this.#lastRequest = Date.now();
    } else if (method === "Page.frameNavigated" && !params.frame.parentId) {
      this.url = params.frame.url + (params.frame.urlFragment ?? "");
      this.#numbers.clear();
      this.#elements.clear();
      this.#pending.clear();
      this.#isParsed = false;
      this.#shown = [];
      this.#changed();
    } else if (method === "Page.domContentEventFired") {
      this.#isParsed = true;
    } else if (method === "Page.navigatedWithinDocument") {
      this.url = params.url;
      this.#changed();
    } else if (method === "Runtime.consoleAPICalled" || method === "Runtime.exceptionThrown") {
      const text = params.exceptionDetails
        ? (params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
        : params.args.map((arg) => arg.value ?? arg.description ?? "").join(" ");
      this.console.push(`${params.type ?? "error"}: ${short(String(text), 400)}`);
      if (this.console.length > 200) this.console.splice(0, 50);
    } else if (method === "Page.javascriptDialogOpening") {
      const accept = params.type === "alert" || this.#acceptNext;
      this.#acceptNext = false;
      this.notes.push(
        `The page asked (${params.type}): "${short(oneLine(params.message), 300)}". It was ${accept ? "accepted" : "dismissed. To accept such a question, repeat the action with accept: true"}.`,
      );
      this.send("Page.handleJavaScriptDialog", { accept }).catch(() => {});
    } else if (method === "refused") this.notes.push(`Blocked: ${params.host}. ${params.why}`);
    else if (method === "unreached") {
      // Pages with the same sign-ins share a proxy, and the browser sends requests of its own, so
      // only report hosts that this page asked for.
      const isMine = this.requests
        .slice(-100)
        .some(({ url }) => URL.parse(url)?.hostname.replace(/^\[|\]$/g, "") === params.host);
      if (isMine) this.notes.push(`Not reached: ${params.host}:${params.port}. ${params.why}`);
    } else if (method === "download")
      this.notes.push(
        `The page offered a download that was not saved: ${params.name} (${params.size} bytes) from ${short(params.url, 200)}`,
      );
    else if (method === "Fetch.requestPaused") this.#judge(params);
    else if (method === "Fetch.authRequired") {
      const { name: username, password } = this.#rules.gate;
      this.send("Fetch.continueWithAuth", {
        requestId: params.requestId,
        authChallengeResponse:
          params.authChallenge.source === "Proxy"
            ? { response: "ProvideCredentials", username, password }
            : { response: "CancelAuth" },
      }).catch(() => {});
    }
  }

  /** Checks a request in Chrome. The desktop app checks every request itself. */
  #judge({ requestId, request }) {
    const why = refusal(request, this.#rules);
    if (why) this.notes.push(`Blocked: ${short(URL.parse(request.url)?.host || request.url, 100)}. ${why}`);
    this.send(why ? "Fetch.failRequest" : "Fetch.continueRequest", {
      requestId,
      ...(why && { errorReason: "BlockedByClient" }),
    }).catch(() => {});
  }

  /** Waits until the page has finished loading, up to a limit because some pages never do. */
  async settle(signal) {
    const until = Date.now() + PATIENCE;
    await sleep(120, undefined, { signal });
    while (
      Date.now() < until &&
      (!this.#isParsed || this.#pending.size || Date.now() - this.#lastRequest < SETTLED)
    )
      await sleep(80, undefined, { signal });
  }

  async goto(url, signal) {
    const { errorText } = await Promise.race([
      this.send("Page.navigate", { url }),
      sleep(LOAD_LIMIT, { errorText: "it took longer than 30 seconds" }, { signal }),
    ]);
    if (errorText && errorText !== "net::ERR_ABORTED")
      throw new No(`The page did not open: ${this.notes.splice(0).join(" ") || errorText}`);
    await this.settle(signal);
  }

  async back(signal) {
    const { currentIndex, entries } = await this.send("Page.getNavigationHistory");
    if (currentIndex < 1 || entries[currentIndex - 1].url === "about:blank")
      throw new No("There is no page before this one.");
    await this.send("Page.navigateToHistoryEntry", { entryId: entries[currentIndex - 1].id });
    await this.settle(signal);
  }

  // ------------------------------------------------------------- reading

  #numberOf(node, role, name) {
    if (!this.#numbers.has(node)) this.#numbers.set(node, this.#numbers.size + 1);
    const number = this.#numbers.get(node);
    this.#elements.set(number, { node, role, name });
    return number;
  }

  /** The page as lines of text, with a [number] before every usable element. */
  async #lines() {
    const { nodes } = await this.send("Accessibility.getFullAXTree");
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    const nameless = await this.#hintsFor(
      nodes
        .filter(
          (node) =>
            !node.ignored &&
            USABLE.has(node.role?.value) &&
            !oneLine(node.name?.value) &&
            node.backendDOMNodeId,
        )
        .slice(0, 40),
    );
    const lines = [];
    let text = "";
    const flush = () => (oneLine(text) && lines.push(oneLine(text)), (text = ""));
    const prop = (node, name) => node.properties?.find((entry) => entry.name === name)?.value?.value;
    const visit = (node, depth, inside) => {
      if (!node || depth > 200) return;
      const role = node.role?.value ?? "generic";
      const name = oneLine(node.name?.value);
      const children = () => node.childIds?.forEach((id) => visit(byId.get(id), depth + 1, inside));
      if (node.ignored) return children();
      if (role === "StaticText") return void (text += inside ? "" : `${node.name?.value ?? ""} `);
      if (role === "heading")
        return (
          flush(),
          void (
            name && lines.push(`${"#".repeat(Math.min(6, prop(node, "level") ?? 2))} ${name}`),
            node.childIds?.forEach((id) => visit(byId.get(id), depth + 1, true))
          )
        );
      if (USABLE.has(role) && node.backendDOMNodeId) {
        flush();
        const value = oneLine(node.value?.value);
        const isSecret = role === "textbox" && prop(node, "protected");
        const states = [
          prop(node, "disabled") && "disabled",
          ["true", "mixed"].includes(String(prop(node, "checked"))) && "checked",
          prop(node, "pressed") === "true" && "pressed",
          prop(node, "selected") && "selected",
          prop(node, "expanded") === true && "open",
          prop(node, "expanded") === false && "closed",
          prop(node, "required") && "required",
          prop(node, "invalid") && prop(node, "invalid") !== "false" && "invalid",
          prop(node, "focused") && "focused",
        ].filter(Boolean);
        const url = role === "link" && prop(node, "url");
        const own = !name && nameless.get(node.backendDOMNodeId);
        lines.push(
          `[${this.#numberOf(node.backendDOMNodeId, role, name || own || "")}] ${role} ${JSON.stringify(short(name, 160))}${own ? ` {${own}}` : ""}${value && value !== name ? ` = ${isSecret ? "(hidden)" : JSON.stringify(short(value, 160))}` : ""}${states.length ? ` (${states.join(", ")})` : ""}${url ? ` -> ${this.#near(url)}` : ""}`,
        );
        return ["combobox", "listbox", "link", "treeitem", "tab"].includes(role)
          ? node.childIds?.forEach((id) => visit(byId.get(id), depth + 1, true))
          : undefined;
      }
      if (role === "image" || role === "img")
        return void (name && !inside && (text += `(picture: ${short(name)}) `));
      if (role === "row") {
        flush();
        const from = lines.length;
        const cells = (node.childIds ?? []).map((id) => {
          const start = lines.length;
          visit(byId.get(id), depth + 1, inside);
          flush();
          return lines.splice(start).join(" ");
        });
        return void lines.splice(from, 0, `| ${cells.join(" | ")} |`);
      }
      if (
        [
          "dialog",
          "alertdialog",
          "alert",
          "status",
          "form",
          "navigation",
          "main",
          "complementary",
          "banner",
          "contentinfo",
          "table",
          "region",
          "search",
        ].includes(role) &&
        !inside
      ) {
        flush();
        if (name || ["dialog", "alertdialog", "alert"].includes(role))
          lines.push(`(${role}${name ? `: ${name}` : ""})`);
      }
      const isBlock =
        !QUIET.has(role) ||
        ["paragraph", "Section", "Pre", "blockquote", "term", "definition", "listitem"].includes(role) ||
        role === "listitem";
      if (isBlock) flush();
      if (role === "listitem" && !inside) text += "- ";
      children();
      if (isBlock) flush();
    };
    visit(nodes[0], 0, false);
    flush();
    // Skip lines without letters or digits, and labels that repeat the field right before them.
    return lines.filter(
      (line, n) => /[\p{L}\p{N}]/u.test(line) && !lines[n - 1]?.includes(`${JSON.stringify(line)}`),
    );
  }

  /**
   * Describes elements without an accessible name by their HTML attributes: { node:
   * "type=password name=pw" }
   */
  async #hintsFor(nodes) {
    const described = await Promise.all(
      nodes.map(({ backendDOMNodeId }) =>
        this.send("DOM.describeNode", { backendNodeId: backendDOMNodeId }).catch(() => undefined),
      ),
    );
    return new Map(
      nodes.map(({ backendDOMNodeId }, n) => {
        const list = described[n]?.node.attributes ?? [];
        const having = (name) => list.indexOf(name) % 2 === 0 && list[list.indexOf(name) + 1];
        return [
          backendDOMNodeId,
          ["type", "name", "id", "placeholder", "title", "class"]
            .filter(having)
            .slice(0, 2)
            .map((name) => `${name}=${short(having(name), 40)}`)
            .join(" "),
        ];
      }),
    );
  }

  /** Leaves out the origin of addresses on the same site. */
  #near(url) {
    const here = URL.parse(this.url);
    const there = URL.parse(url);
    return short(
      here && there && here.origin === there.origin ? there.pathname + there.search + there.hash : url,
      160,
    );
  }

  async #describe() {
    const { result } = await this.send("Runtime.evaluate", {
      expression: "[document.title, Math.round(scrollY), document.documentElement.scrollHeight, innerHeight]",
      returnByValue: true,
    });
    const [title = "", top = 0, height = 0, view = 0] = result.value ?? [];
    if (title !== this.title) ((this.title = title), this.#changed());
    return `${this.title || "(no title)"}\n${this.url}${height > view * 1.5 ? `\n(scrolled to ${top} of ${height - view})` : ""}`;
  }

  #news = () => (this.notes.length ? `\n${this.notes.splice(0).slice(0, 8).join("\n")}` : "");

  async outline({ find, start = 0 } = {}) {
    const lines = await this.#lines();
    this.#shown = lines;
    const wanted = String(find ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    const chosen = wanted.length
      ? lines.filter((line) => wanted.some((word) => line.toLowerCase().includes(word)))
      : lines.slice(start);
    let size = 0;
    const fits = chosen.findIndex((line) => (size += line.length + 1) > OUTLINE);
    const shown = fits < 0 ? chosen : chosen.slice(0, fits);
    const rest = chosen.length - shown.length;
    return `${await this.#describe()}${this.#news()}\n\n${shown.join("\n") || (wanted.length ? "(nothing on the page has these words)" : "(the page is empty)")}${rest ? `\n\n(${rest} more lines. Read on with start: ${start + shown.length}, or look for words with find.)` : ""}`;
  }

  /** After an action, returns only what changed, because most of the page stays the same. */
  async changes(did, signal) {
    const [before, from] = [this.#shown, this.url];
    await this.settle(signal);
    const lines = await this.#lines();
    this.#shown = lines;
    const known = new Set(before);
    const now = new Set(lines);
    const fresh = lines.filter((line) => !known.has(line));
    const gone = before.filter((line) => !now.has(line)).length;
    if (this.url !== from && fresh.length > lines.length / 2) return `${did}\n\n${await this.outline()}`;
    const list = fresh.slice(0, 60);
    return `${did} ${await this.#describe()}${this.#news()}\n\n${fresh.length || gone ? `New on the page${gone ? ` (${gone} lines are gone)` : ""}:\n${list.join("\n") || "(nothing)"}${fresh.length > list.length ? `\n(and ${fresh.length - list.length} more; browser_read shows all)` : ""}` : "Nothing visible changed."}`;
  }

  // -------------------------------------------------------------- acting

  element(number) {
    const found = this.#elements.get(Number(number));
    if (!found)
      throw new No(
        `There is nothing with the number ${number} on this page now. Look again with browser_read: numbers change when a page does.`,
      );
    return found;
  }

  /** The center of an element, after scrolling it into view and checking that nothing covers it. */
  async #pointOf({ node, name }) {
    await this.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node }).catch(() => {});
    const { quads } = await this.send("DOM.getContentQuads", { backendNodeId: node }).catch(() => ({
      quads: [],
    }));
    const quad =
      quads.find(([x1, y1, x2, , , y3]) => Math.abs(x2 - x1) > 1 && Math.abs(y3 - y1) > 1) ?? quads[0];
    if (!quad) throw new No(`"${name}" is not visible right now.`);
    return { x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4, y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4 };
  }

  async click(number, { right, twice, accept } = {}) {
    const element = this.element(number);
    this.#acceptNext = Boolean(accept);
    const at = await this.#pointOf(element);
    const button = right ? "right" : "left";
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
    for (const clickCount of twice ? [1, 2] : [1])
      for (const type of ["mousePressed", "mouseReleased"])
        await this.send("Input.dispatchMouseEvent", { type, ...at, button, clickCount });
    return element;
  }

  /** Whether an element is a password field, which a model should not fill in without you. */
  async isPassword(number) {
    return (await this.#on(number, "function () { return this.type === 'password' }")) === true;
  }

  async #on(number, functionDeclaration, ...args) {
    const { object } = await this.send("DOM.resolveNode", { backendNodeId: this.element(number).node });
    const { result, exceptionDetails } = await this.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
    });
    if (exceptionDetails)
      throw new No(
        exceptionDetails.exception?.description?.split("\n")[0] ?? "That did not work on this element.",
      );
    return result.value;
  }

  async type(number, text, { keep, submit, accept } = {}) {
    const element = this.element(number);
    const takesText = await this.#on(
      number,
      "function () { return this.isContentEditable || this.tagName === 'TEXTAREA' || (this.tagName === 'INPUT' && !/^(button|submit|reset|checkbox|radio|file|image|range|color|hidden)$/.test(this.type)) }",
    );
    if (!takesText) throw new No(`${element.role} "${element.name}" takes no text.`);
    this.#acceptNext = Boolean(accept);
    await this.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: element.node }).catch(() => {});
    await this.send("DOM.focus", { backendNodeId: element.node }).catch(() => this.click(number));
    if (!keep)
      await this.#on(
        number,
        "function () { if (this.select) this.select(); else if (this.isContentEditable) document.getSelection().selectAllChildren(this); }",
      );
    if (!keep && !text) await this.key("Backspace");
    else await this.send("Input.insertText", { text });
    if (submit) await this.key("Enter");
    return element;
  }

  /** Selects an option of a <select> by its text or value. */
  async choose(number, option) {
    const found = await this.#on(
      number,
      "function (wanted) { if (this.tagName !== 'SELECT') throw new Error('This is not a simple list. Click it, then click the option.'); const all = [...this.options]; const hit = all.find((o) => o.text.trim() === wanted || o.value === wanted) ?? all.find((o) => o.text.toLowerCase().includes(wanted.toLowerCase())); if (!hit) throw new Error('There is no such option. There are: ' + all.map((o) => o.text.trim()).slice(0, 40).join(', ')); this.value = hit.value; this.dispatchEvent(new Event('input', { bubbles: true })); this.dispatchEvent(new Event('change', { bubbles: true })); return hit.text.trim(); }",
      String(option),
    );
    return found;
  }

  async key(name) {
    const [key, ...held] = String(name).split("+").reverse();
    const codes = {
      Enter: 13,
      Tab: 9,
      Escape: 27,
      Backspace: 8,
      Delete: 46,
      Space: 32,
      ArrowUp: 38,
      ArrowDown: 40,
      ArrowLeft: 37,
      ArrowRight: 39,
      Home: 36,
      End: 35,
      PageUp: 33,
      PageDown: 34,
    };
    const known = Object.keys(codes).find((code) => code.toLowerCase() === key.toLowerCase());
    if (!known && key.length !== 1)
      throw new No(
        `"${name}" is not a key. Use one of ${Object.keys(codes).join(", ")}, a letter, or a combination such as Control+a.`,
      );
    const modifiers = held.reduce(
      (sum, word) =>
        sum | ({ alt: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, shift: 8 }[word.toLowerCase()] ?? 0),
      0,
    );
    const text =
      known === "Enter" ? "\r" : known === "Space" ? " " : !known && !(modifiers & 7) ? key : undefined;
    const event = {
      key: known === "Space" ? " " : (known ?? key),
      code: known ?? `Key${key.toUpperCase()}`,
      windowsVirtualKeyCode: known ? codes[known] : key.toUpperCase().charCodeAt(0),
      modifiers,
    };
    await this.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...event, text });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  }

  async scroll(direction, number) {
    if (number != null)
      return void (await this.send("DOM.scrollIntoViewIfNeeded", {
        backendNodeId: this.element(number).node,
      }));
    const by = {
      up: "0, -innerHeight * 0.85",
      down: "0, innerHeight * 0.85",
      top: "0, -1e9",
      bottom: "0, 1e9",
    }[direction];
    if (!by) throw new No("Scroll up, down, to the top or to the bottom.");
    await this.send("Runtime.evaluate", { expression: `scrollBy(${by})` });
  }

  /** -> a screenshot of the visible part, of one element, or of the whole page */
  async picture({ number, whole } = {}) {
    let clip;
    if (number != null) {
      const element = this.element(number);
      await this.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: element.node }).catch(() => {});
      const { model } = await this.send("DOM.getBoxModel", { backendNodeId: element.node });
      const { cssVisualViewport: view } = await this.send("Page.getLayoutMetrics");
      clip = {
        x: model.border[0] + view.pageX,
        y: model.border[1] + view.pageY,
        width: Math.max(1, model.width),
        height: Math.max(1, model.height),
        scale: 1,
      };
    } else if (whole) {
      const { cssContentSize: size } = await this.send("Page.getLayoutMetrics");
      clip = { x: 0, y: 0, width: size.width, height: Math.min(size.height, 6000), scale: 1 };
    }
    const { data } = await this.send("Page.captureScreenshot", {
      format: "jpeg",
      quality: 72,
      ...(clip && { clip, captureBeyondViewport: true }),
    });
    return `data:image/jpeg;base64,${data}`;
  }

  async run(code) {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", {
      expression: code,
      awaitPromise: true,
      replMode: true,
      returnByValue: true,
      userGesture: true,
      timeout: 15_000,
    });
    if (exceptionDetails)
      throw new No(
        `The page's JavaScript failed: ${exceptionDetails.exception?.description?.split("\n").slice(0, 3).join("\n") ?? exceptionDetails.text}`,
      );
    return result.type === "undefined"
      ? "(no value)"
      : typeof result.value === "string"
        ? result.value
        : JSON.stringify(result.value ?? result.description, null, 1);
  }
}
