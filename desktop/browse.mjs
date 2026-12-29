// The browser that models use and that the user can watch and take over. It is a real
// Chromium view with its own profile, separate from the user's browser and from the app's
// page. The server controls it over the DevTools protocol, see server/browser.mjs.
import { BrowserWindow, WebContentsView, session } from "electron";
import { refusal } from "../server/gate.mjs";

const SIZE = { width: 1280, height: 860 }; // the viewport of a page, whatever size it is shown at

export class Browser {
  #window;
  #tell;
  #views = new Map(); // id -> { view, rules }
  #stage; // hidden window that holds the views while they are not shown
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
   * rules: { profile, gate, … }. `profile` is the session partition that keeps sign-ins apart,
   * `gate` is the proxy for all traffic, and the rest is for refusal() in server/gate.mjs.
   */
  async #open(id, rules) {
    if (this.#views.has(id)) return void Object.assign(this.#views.get(id).rules, rules);
    this.#stage ??= new BrowserWindow({ ...SIZE, show: false, webPreferences: { sandbox: true } });
    const view = new WebContentsView({
      webPreferences: {
        partition: rules.profile,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        webviewTag: false,
      },
    });
    const entry = { view, rules: { ...rules } };
    this.#views.set(id, entry);
    const { gate } = rules;
    const own = view.webContents.session;
    this.#guard(own);
    await own.setProxy({ proxyRules: `127.0.0.1:${gate.port}`, proxyBypassRules: "<-loopback>" });
    this.#stage.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, ...SIZE });
    view.setBackgroundColor("#ffffff");
    const page = view.webContents;
    page.setUserAgent(page.getUserAgent().replace(/ (?:manyrein[^ ]*|Electron)\/\S+/gi, "")); // some sites reject unknown user agents
    page.setWebRTCIPHandlingPolicy("disable_non_proxied_udp"); // WebRTC would bypass the proxy
    page.on(
      "login",
      (event, _details, { isProxy }, answer) => (
        event.preventDefault(),
        isProxy ? answer(gate.name, gate.password) : answer()
      ),
    );
    page.setWindowOpenHandler(({ url }) => (page.loadURL(url).catch(() => {}), { action: "deny" })); // no popups, links open in the same view
    page.on("will-prevent-unload", (event) => event.preventDefault()); // no "Leave this page?" dialog, nobody would answer it
    await page.loadURL("about:blank"); // the protocol does not answer before a page is loaded
    page.debugger.attach("1.3");
    page.debugger.on("message", (_event, method, params) => this.#tell("browser", { id, method, params }));
    page.debugger.on("detach", () => this.#tell("browser", { id, method: "gone", params: {} }));
  }

  /** Checks every request of a profile. What its host name resolves to is checked by the proxy. */
  #guard(profile) {
    if (profile.isGuarded) return;
    profile.isGuarded = true;
    profile.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
    profile.setPermissionCheckHandler(() => false);
    profile.on("will-download", (event, item) => {
      event.preventDefault();
      const id = [...this.#views].find(([, { view }]) => view.webContents.session === profile)?.[0];
      this.#tell("browser", {
        id,
        method: "download",
        params: { url: item.getURL(), name: item.getFilename(), size: item.getTotalBytes() },
      });
    });
    profile.webRequest.onBeforeRequest(({ url, method, webContentsId }, decide) => {
      if (/^(?:chrome-extension|devtools):/.test(url)) return decide({});
      const views = [...this.#views].filter(
        ([, { view }]) => !view.webContents.isDestroyed() && view.webContents.session === profile,
      );
      const [id, entry] =
        views.find(([, { view }]) => view.webContents.id === webContentsId) ?? views[0] ?? []; // requests from workers have no webContentsId
      if (!entry) return decide({ cancel: true });
      const why = refusal({ url, method }, entry.rules);
      if (why)
        this.#tell("browser", {
          id,
          method: "refused",
          params: { host: URL.parse(url)?.host || url.slice(0, 100), why },
        });
      decide({ cancel: Boolean(why) });
    });
  }

  /** Shows a view in an area of the app's window. Without `bounds`, hides it again. */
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
      const { x, y, width, height } = Object.fromEntries(
        Object.entries(area).map(([key, value]) => [key, Math.max(0, Math.round(value))]),
      );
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
