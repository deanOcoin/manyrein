// The browser that models use, and that you can watch and take over. It is a
// real Chromium view with a profile of its own, apart from your own browser and
// from the app's page. The server steers it over the DevTools protocol; see
// server/browser.mjs.
import { BrowserWindow, WebContentsView, session } from "electron";
import dns from "node:dns/promises";
import net from "node:net";
import { inScope } from "../server/policy.mjs";
import { isPrivate } from "../server/reach.mjs";

const SIZE = { width: 1280, height: 860 }; // what a page sees, however small it is shown
const LOCAL = /^(?:localhost|.*\.localhost)$/i;

export class Browser {
  #window;
  #tell;
  #views = new Map(); // id -> { view, rules }
  #stage; // a window nobody sees, where views live while they are not shown
  #shown;

  /** `window()` is the app's window; `tell(name, data)` reports events to the server. */
  constructor(window, tell) {
    this.#window = window;
    this.#tell = tell;
    this.offers = {
      browserOpen: (id, rules) => this.#open(id, rules),
      browserRules: async (id, rules) => void Object.assign(this.#views.get(id)?.rules ?? {}, rules),
      browserCdp: async (id, method, params) => this.#contents(id).debugger.sendCommand(method, params ?? {}),
      browserClose: async (id) => this.#close(id),
      browserPlace: async (id, bounds) => this.place(id, bounds),
      browserForget: async (profile) => session.fromPartition(profile).clearStorageData(),
    };
  }

  #contents(id) {
    const { view } = this.#views.get(id) ?? {};
    if (!view || view.webContents.isDestroyed()) throw new Error("The browser is closed.");
    return view.webContents;
  }

  /**
   * rules: { profile, domains, local }. `profile` keeps sign-ins apart; with
   * `domains`, only the scope of an engagement can be reached; `local` lists the
   * addresses on this computer that you allowed.
   */
  async #open(id, rules) {
    if (this.#views.has(id)) return void Object.assign(this.#views.get(id).rules, rules);
    this.#stage ??= new BrowserWindow({ ...SIZE, show: false, webPreferences: { sandbox: true } });
    const view = new WebContentsView({ webPreferences: { partition: rules.profile, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, webviewTag: false } });
    const entry = { view, rules: { ...rules } };
    this.#views.set(id, entry);
    this.#guard(view.webContents.session);
    this.#stage.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, ...SIZE });
    view.setBackgroundColor("#ffffff");
    const page = view.webContents;
    page.setUserAgent(page.getUserAgent().replace(/ (?:manyrein[^ ]*|Electron)\/\S+/gi, "")); // sites turn unknown programs away
    page.setWindowOpenHandler(({ url }) => (page.loadURL(url).catch(() => {}), { action: "deny" })); // one page at a time
    page.on("will-prevent-unload", (event) => event.preventDefault()); // no "Leave this page?" that nobody answers
    await page.loadURL("about:blank"); // without a page, the protocol never answers
    page.debugger.attach("1.3");
    page.debugger.on("message", (_event, method, params) => this.#tell("browser", { id, method, params }));
    page.debugger.on("detach", () => this.#tell("browser", { id, method: "gone", params: {} }));
  }

  /** Every request of a profile is looked at: its name, and where that name leads. */
  #guard(profile) {
    if (profile.isGuarded) return;
    profile.isGuarded = true;
    profile.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
    profile.setPermissionCheckHandler(() => false);
    profile.on("will-download", (event, item) => {
      event.preventDefault();
      const id = [...this.#views].find(([, { view }]) => view.webContents.session === profile)?.[0];
      this.#tell("browser", { id, method: "download", params: { url: item.getURL(), name: item.getFilename(), size: item.getTotalBytes() } });
    });
    const seen = new Map(); // host -> whether it leads into a private network
    const leadsInside = async (host) => {
      if (LOCAL.test(host)) return true;
      if (net.isIP(host)) return isPrivate(host);
      if (!seen.has(host)) {
        seen.set(host, dns.lookup(host, { all: true }).then((list) => list.some(({ address }) => isPrivate(address)), () => false));
        setTimeout(() => seen.delete(host), 30_000).unref();
      }
      return seen.get(host);
    };
    profile.webRequest.onBeforeRequest(async ({ url, webContentsId }, decide) => {
      const { protocol, hostname, host, port } = new URL(url);
      if (["data:", "blob:", "about:", "chrome-extension:", "devtools:"].includes(protocol)) return decide({});
      const [id, { rules } = {}] = [...this.#views].find(([, { view }]) => view.webContents.id === webContentsId) ?? [undefined];
      const name = hostname.replace(/^\[|\]$/g, "");
      const refuse = (why) => (this.#tell("browser", { id, method: "refused", params: { url: url.slice(0, 300), host, why } }), decide({ cancel: true }));
      if (!["http:", "https:", "ws:", "wss:"].includes(protocol)) return refuse("Only web addresses can be opened.");
      if (!rules) return decide({ cancel: true }); // a page that is gone
      if (rules.domains) return inScope(rules.domains, name) ? decide({}) : refuse("It is not in the scope of the engagement.");
      if (await leadsInside(name)) return rules.local?.includes(`${name}:${port || (protocol === "https:" ? 443 : 80)}`) ? decide({}) : refuse("It is on this computer or in your own network.");
      decide({});
    });
  }

  /** Shows a page in a part of the app's window, or takes it back out of sight. */
  place(id, bounds) {
    const window = this.#window();
    const { id: _id, ...area } = bounds ?? {};
    const next = bounds && this.#views.get(id);
    if (!next && !this.#shown) return;
    if (this.#shown && this.#shown !== next && !this.#shown.view.webContents.isDestroyed()) {
      this.#stage.contentView.addChildView(this.#shown.view);
      this.#shown.view.setBounds({ x: 0, y: 0, ...SIZE });
      this.#shown.view.webContents.setZoomFactor(1);
    }
    if (next && window && !window.isDestroyed()) {
      if (this.#shown !== next) window.contentView.addChildView(next.view);
      const { x, y, width, height } = Object.fromEntries(Object.entries(area).map(([key, value]) => [key, Math.max(0, Math.round(value))]));
      next.view.setBounds({ x, y, width, height });
      next.view.setBorderRadius(8);
      next.view.webContents.setZoomFactor(Math.max(0.25, Math.min(1, width / SIZE.width)));
    }
    this.#shown = next || undefined;
  }

  #close(id) {
    const entry = this.#views.get(id);
    if (!entry) return;
    if (this.#shown === entry) this.place();
    this.#views.delete(id);
    this.#stage?.contentView.removeChildView(entry.view);
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
  }

  close() {
    for (const id of [...this.#views.keys()]) this.#close(id);
    this.#stage?.destroy();
    this.#stage = undefined;
  }
}
