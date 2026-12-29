// The desktop app: one window around the same page and server that a browser
// can use, plus what belongs to a real app: menus, dialogs, files that open
// with a double-click, and a browser and hands for the models.
import {
  BrowserWindow,
  Menu,
  app,
  dialog,
  globalShortcut,
  ipcMain,
  nativeTheme,
  powerSaveBlocker,
  screen,
  session,
  shell,
  systemPreferences,
  utilityProcess,
} from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanEnv } from "../server/engine.mjs";
import { Browser } from "./browse.mjs";
import { shellEnv } from "./shell-env.mjs";
import { wire } from "./wire.mjs";

const isMac = process.platform === "darwin";
const NAME = "Manyrein";
const dataDir = process.env.MANYREIN_HOME ?? path.join(os.homedir(), ".manyrein");
const stateFile = path.join(dataDir, "window.json");
const SETUP = "manyrein"; // the ending of a saved setup

app.setName(NAME);
if (process.env.MANYREIN_HOME) app.setPath("userData", path.join(dataDir, "window")); // a second copy for tests keeps to itself
if (!app.requestSingleInstanceLock()) app.exit(0);

let window;
let origin; // of the page, once the server answers
let server; // { call, close }
let browser; // the one that models use, see browse.mjs
let wantsToQuit = false;
let isLeaving = false;
let busy = { running: 0, waiting: 0 };
let awake;
const toOpen = []; // files and folders that were opened before the page was ready

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
};

// ---------------------------------------------------------------- window

/** Where the window was the last time, if that place still exists. */
function lastPlace() {
  const { x, y, width = 1320, height = 860, full } = readJson(stateFile, {});
  const { workArea } = screen.getDisplayMatching({ x: x ?? 0, y: y ?? 0, width, height });
  const isSeen =
    x !== undefined &&
    x < workArea.x + workArea.width - 80 &&
    x + width > workArea.x + 80 &&
    y >= workArea.y - 10 &&
    y < workArea.y + workArea.height - 80;
  return {
    width: Math.min(width, workArea.width),
    height: Math.min(height, workArea.height),
    ...(isSeen && { x, y }),
    full,
  };
}

function openWindow() {
  const { full, ...place } = lastPlace();
  window = new BrowserWindow({
    ...place,
    minWidth: 640,
    minHeight: 480,
    title: NAME,
    show: false,
    // The sidebar shows what is behind the window, as Mac apps do.
    ...(isMac
      ? {
          titleBarStyle: "hiddenInset",
          trafficLightPosition: { x: 17, y: 18 },
          vibrancy: "sidebar",
          visualEffectState: "followWindow",
        }
      : {
          titleBarStyle: "hidden",
          titleBarOverlay: {
            height: 50,
            color: "#00000000",
            symbolColor: nativeTheme.shouldUseDarkColors ? "#e7e9ea" : "#1b1e20",
          },
          backgroundColor: nativeTheme.shouldUseDarkColors ? "#101214" : "#f3f3ef",
        }),
    webPreferences: {
      preload: path.join(import.meta.dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  if (full) window.maximize();
  const page = window.webContents;
  window.once("ready-to-show", () => window.show());
  const remember = () => {
    if (window.isMinimized() || window.isDestroyed()) return;
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(stateFile, JSON.stringify({ ...window.getNormalBounds(), full: window.isMaximized() }), {
      mode: 0o600,
    });
  };
  for (const change of ["resized", "moved", "maximize", "unmaximize"]) window.on(change, remember);
  window.on("close", (event) => {
    // On a Mac an app goes on without its window, and so does the work in it.
    if (!isMac || wantsToQuit) return;
    event.preventDefault();
    if (window.isFullScreen()) window.once("leave-full-screen", () => window.hide()).setFullScreen(false);
    else window.hide();
  });
  // Links lead to your own browser; this window shows nothing but the app.
  const outside = (url) => /^(?:https?|mailto):/i.test(url) && shell.openExternal(url);
  page.setWindowOpenHandler(({ url }) => (outside(url), { action: "deny" }));
  page.on("will-navigate", (event) => {
    if (origin && new URL(event.url).origin === origin) return;
    event.preventDefault();
    outside(event.url);
  });
  page.on(
    "context-menu",
    (_event, { isEditable, selectionText, misspelledWord, dictionarySuggestions, editFlags }) => {
      const items = [
        ...(misspelledWord
          ? [
              ...dictionarySuggestions
                .slice(0, 4)
                .map((word) => ({ label: word, click: () => page.replaceMisspelling(word) })),
              {
                label: "Add to dictionary",
                click: () => page.session.addWordToSpellCheckerDictionary(misspelledWord),
              },
              { type: "separator" },
            ]
          : []),
        ...(isEditable
          ? [
              { role: "cut", enabled: editFlags.canCut },
              { role: "copy", enabled: editFlags.canCopy },
              { role: "paste", enabled: editFlags.canPaste },
              { type: "separator" },
              { role: "selectAll" },
            ]
          : selectionText
            ? [{ role: "copy" }]
            : []),
      ];
      if (items.length) Menu.buildFromTemplate(items).popup({ window });
    },
  );
  page.on(
    "render-process-gone",
    (_event, { reason }) => reason !== "clean-exit" && !isLeaving && page.reload(),
  );
  return window;
}

const isOurs = (event) =>
  event.senderFrame === window?.webContents.mainFrame &&
  (event.senderFrame.url.startsWith("file:") || new URL(event.senderFrame.url).origin === origin);
/** Only the app's own page gets an answer, whatever else may ever be shown in the window. */
const answer = (channel, work) =>
  ipcMain.handle(channel, (event, ...args) =>
    isOurs(event) ? work(...args) : Promise.reject(new Error("Not allowed.")),
  );
const listen = (channel, work) => ipcMain.on(channel, (event, ...args) => isOurs(event) && work(...args));

const tell = (channel, ...args) => window?.webContents.send(channel, ...args);
const command = (name, data) => {
  show();
  tell("command", name, data);
};

function show() {
  if (!window || window.isDestroyed()) return start();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

// ---------------------------------------------------------------- server

let restarts = [];
let environment; // what your shell sets, looked up once

/** Runs the server beside the window, and starts it again if it should ever crash. */
async function startServer() {
  const child = utilityProcess.fork(path.join(import.meta.dirname, "server.mjs"), [], {
    serviceName: `${NAME} server`,
    env: cleanEnv(process.env),
    stdio: ["ignore", "pipe", "pipe"],
    allowLoadingUnsignedLibraries: false,
  });
  let lastWords = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      lastWords = (lastWords + chunk).slice(-3000);
      if (!app.isPackaged) process.stderr.write(chunk);
    });
  browser = new Browser(
    () => window,
    (name, data) => server.call("event", name, data).catch(() => {}),
  );
  server = wire(
    { on: (hear) => child.on("message", hear), post: (message) => child.postMessage(message) },
    {
      progress: async (text, share) => tell("progress", text, share),
      permissions: async (ask) => permissions(ask),
      hideWindow: async (hidden) => (hidden ? window?.hide() : window?.showInactive()),
      hands: async ({ on, title }) => (on ? showHands(title) : hideHands()),
      ...browser.offers,
    },
  );
  child.on("exit", (code) => {
    server.close("The server stopped.");
    browser.close();
    hideHands();
    if (isLeaving) return;
    restarts = [...restarts.filter((at) => Date.now() - at < 60_000), Date.now()];
    if (restarts.length < 4) return void open().catch(giveUp);
    giveUp(new Error(`The server keeps stopping (${code}).\n\n${lastWords.trim().slice(-900)}`));
  });
  environment ??= shellEnv();
  return server.call("start", await environment);
}

async function open() {
  const { already, urlOnce } = await startServer();
  const url = urlOnce ?? already;
  origin = new URL(url).origin;
  if (!window || window.isDestroyed()) return;
  await window.loadURL(url);
}

function giveUp(error) {
  dialog.showErrorBox(`${NAME} could not start`, error.message);
  isLeaving = true;
  app.quit();
}

async function start() {
  openWindow();
  await window.loadFile(path.join(import.meta.dirname, "starting.html"));
  if (origin) return window.loadURL(origin); // the server is still there
  await open().catch(giveUp);
}

// -------------------------------------------- a model has the mouse
// A panel above everything else says so, and one click or one shortcut takes it
// back, whatever program is in front.

const STOP = isMac ? ["Command+Shift+Escape", "⌘⇧esc"] : ["Control+Shift+F12", "Ctrl+Shift+F12"];
let hands;
const stopHands = () => server?.call("event", "hands").catch(() => {});

async function showHands(title = "") {
  if (!hands) {
    const { workArea } = screen.getPrimaryDisplay();
    const width = Math.min(560, workArea.width - 40);
    hands = new BrowserWindow({
      width,
      height: 68,
      x: Math.round(workArea.x + (workArea.width - width) / 2),
      y: workArea.y + 6,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      show: false,
      ...(isMac && { type: "panel" }),
      webPreferences: {
        preload: path.join(import.meta.dirname, "hands.cjs"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    hands.setAlwaysOnTop(true, "screen-saver");
    hands.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    hands.setContentProtection(true); // pictures that a model takes show what is behind it
    globalShortcut.register(STOP[0], stopHands);
    await hands.loadFile(path.join(import.meta.dirname, "hands.html"));
  }
  if (!hands || hands.isDestroyed()) return;
  hands.webContents.send("title", title, STOP[1]);
  hands.showInactive();
}

function hideHands() {
  globalShortcut.unregister(STOP[0]);
  hands?.destroy();
  hands = undefined;
}

ipcMain.on("hands-stop", (event) => event.sender === hands?.webContents && stopHands());

// ----------------------------------------------- what the page may ask for

/** What macOS lets this app do with the screen and the keyboard. `ask` opens the system's own question. */
function permissions(ask) {
  if (!isMac) return { screen: true, control: true };
  if (ask === "control") systemPreferences.isTrustedAccessibilityClient(true);
  if (ask === "screen")
    shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture");
  return {
    screen: systemPreferences.getMediaAccessStatus("screen") === "granted",
    control: systemPreferences.isTrustedAccessibilityClient(false),
  };
}

const readSetup = (file) => {
  if (fs.statSync(file).size > 1_000_000) throw new Error("That file is too large for a setup.");
  return { name: path.basename(file), text: fs.readFileSync(file, "utf8") };
};

answer("pick-folder", async () => {
  const { filePaths } = await dialog.showOpenDialog(window, {
    title: "Choose the project folder",
    buttonLabel: "Choose",
    properties: ["openDirectory", "createDirectory"],
  });
  return { folder: filePaths[0] ?? "" };
});
answer("save-file", async (name, text) => {
  const { filePath } = await dialog.showSaveDialog(window, {
    defaultPath: path.join(app.getPath("downloads"), path.basename(String(name))),
  });
  if (filePath) fs.writeFileSync(filePath, String(text));
  return filePath || undefined;
});
answer("open-setup", async () => {
  const { filePaths } = await dialog.showOpenDialog(window, {
    title: "Import a setup",
    properties: ["openFile"],
    filters: [{ name: "Setup", extensions: [SETUP, "json"] }],
  });
  return filePaths[0] ? readSetup(filePaths[0]) : undefined;
});
answer("reveal", (file) => shell.showItemInFolder(path.resolve(String(file))));
answer("permissions", (ask) => permissions(ask));
listen("theme", (theme) => (nativeTheme.themeSource = ["light", "dark"].includes(theme) ? theme : "system"));
listen("place-browser", (bounds) => {
  const isPlace = bounds && ["x", "y", "width", "height"].every((key) => Number.isFinite(bounds[key]));
  browser?.place(String(bounds?.id), isPlace ? bounds : undefined);
});
listen("ready", () => {
  if (window.webContents.getURL().startsWith("file:")) return;
  for (const place of toOpen.splice(0)) openPlace(place);
});
listen("busy", (state) => {
  busy = { running: Number(state?.running) || 0, waiting: Number(state?.waiting) || 0 };
  app.setBadgeCount(busy.waiting);
  // A computer that falls asleep would stop the work half-way.
  if (busy.running && awake === undefined) awake = powerSaveBlocker.start("prevent-app-suspension");
  if (!busy.running && awake !== undefined) (powerSaveBlocker.stop(awake), (awake = undefined));
});

/** A folder starts a task in it; a setup is shown before it is imported. */
function openPlace(place) {
  if (!origin || !window || window.webContents.isLoading()) return toOpen.push(place);
  try {
    fs.statSync(place).isDirectory() ? command("folder", place) : command("setup", readSetup(place));
  } catch (error) {
    dialog.showErrorBox("This cannot be opened", error.message);
  }
}
const placesIn = (args) =>
  args
    .slice(1)
    .filter(
      (arg) =>
        !arg.startsWith("-") &&
        path.isAbsolute(arg) &&
        fs.existsSync(arg) &&
        (arg.endsWith(`.${SETUP}`) || fs.statSync(arg).isDirectory()) &&
        !app.getAppPath().startsWith(arg),
    );

// ------------------------------------------------------------------ menu

function buildMenu() {
  const item = (label, name, accelerator) => ({ label, accelerator, click: () => command(name) });
  const template = [
    ...(isMac
      ? [
          {
            label: NAME,
            submenu: [
              { role: "about" },
              { type: "separator" },
              item("Settings…", "settings", "Cmd+,"),
              { type: "separator" },
              { role: "services" },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [
        item("New Task", "new-task", "CmdOrCtrl+N"),
        item("Choose Folder…", "pick-folder", "CmdOrCtrl+O"),
        { type: "separator" },
        item("Save Setup…", "save-setup", "CmdOrCtrl+S"),
        item("Import Setup…", "import-setup", "CmdOrCtrl+Shift+O"),
        ...(isMac
          ? [{ type: "separator" }, { role: "close" }]
          : [{ type: "separator" }, item("Settings", "settings", "Ctrl+,"), { role: "quit" }]),
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        item("Find Anything…", "palette", "CmdOrCtrl+K"),
        { type: "separator" },
        item("Sidebar", "sidebar", "CmdOrCtrl+B"),
        item("Details", "panel", "CmdOrCtrl+Shift+B"),
        { type: "separator" },
        item("Flows", "flows", "CmdOrCtrl+Shift+F"),
        item("Tools", "tools", "CmdOrCtrl+Shift+T"),
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" }, { role: "reload" }]),
      ],
    },
    {
      label: "Task",
      submenu: [
        item("Stop", "stop", "CmdOrCtrl+."),
        { type: "separator" },
        item("Previous Task", "previous-task", "CmdOrCtrl+["),
        item("Next Task", "next-task", "CmdOrCtrl+]"),
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        item("Explain What I Click", "explain", "CmdOrCtrl+Shift+H"),
        { label: "Show Data Folder", click: () => shell.openPath(dataDir) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  if (isMac) app.dock?.setMenu(Menu.buildFromTemplate([item("New Task", "new-task")]));
}

// ------------------------------------------------------------- lifecycle

app.on("second-instance", (_event, args) => {
  show();
  for (const place of placesIn(args)) openPlace(place);
});
app.on("open-file", (event, place) => {
  event.preventDefault();
  openPlace(place);
});
app.on("activate", show);
app.on("window-all-closed", () => isMac || app.quit());
app.on("before-quit", (event) => {
  wantsToQuit = true;
  if (isLeaving) return;
  event.preventDefault();
  if (busy.running) {
    const many = busy.running > 1 ? `${busy.running} tasks are` : "A task is";
    const choice = dialog.showMessageBoxSync(window, {
      type: "question",
      message: `${many} still working`,
      detail: "If you quit now, the work stops. What was done so far stays, and you can go on later.",
      buttons: ["Keep Working", "Quit"],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 0) return void (wantsToQuit = false);
  }
  isLeaving = true;
  // The server ends its engine and commands first; if it does not answer, it ends with the app.
  Promise.race([server?.call("stop"), new Promise((resolve) => setTimeout(resolve, 1500))])
    .catch(() => {})
    .finally(() => app.quit());
});

app.setAboutPanelOptions({
  applicationName: NAME,
  applicationVersion: app.getVersion(),
  copyright: "Apache 2.0. Runs on OpenAI's open-source Codex engine. Not made or endorsed by OpenAI.",
});
// Not with a top-level await: Electron only gets ready once this file has been read to its end.
app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((contents, permission, allow) =>
    allow(
      contents === window?.webContents && ["notifications", "clipboard-sanitized-write"].includes(permission),
    ),
  );
  session.defaultSession.setPermissionCheckHandler(
    (contents, permission) =>
      contents === window?.webContents && ["notifications", "clipboard-sanitized-write"].includes(permission),
  );
  buildMenu();
  toOpen.push(...placesIn(process.argv));
  await start();
});
