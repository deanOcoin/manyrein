// Sees and uses programs on a Mac through the system's accessibility interface.
// It runs in "osascript -l JavaScript", so nothing has to be compiled. One line
// of JSON comes in for every action, and one goes back. server/computer.mjs
// starts it and decides what may be done.
ObjC.import("AppKit");
ObjC.import("ApplicationServices");
const bind = (name, result, ...takes) => ObjC.bindFunction(name, [result, takes]);
bind("AXIsProcessTrusted", "bool");
bind("AXUIElementCreateApplication", "id", "int");
bind("AXUIElementCreateSystemWide", "id");
bind("AXUIElementCopyAttributeValue", "int", "id", "id", "id*");
bind("AXUIElementCopyMultipleAttributeValues", "int", "id", "id", "int", "id*");
bind("AXUIElementSetAttributeValue", "int", "id", "id", "id");
bind("AXUIElementPerformAction", "int", "id", "id");
bind("AXUIElementCopyActionNames", "int", "id", "id*");
bind("AXUIElementSetMessagingTimeout", "int", "id", "float");
bind("CFCopyDescription", "id", "id");
bind("CFHash", "unsigned long", "id");
bind("CFEqual", "bool", "id", "id");
bind("CGPreflightScreenCaptureAccess", "bool");

const NAMES = ["AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXValue", "AXFrame", "AXChildren", "AXEnabled", "AXFocused", "AXSelected", "AXPlaceholderValue", "AXHelp", "AXExpanded"];
const ATTRIBUTES = $(NAMES);
const [ROLE, SUBROLE, TITLE, DESCRIPTION, VALUE, FRAME, CHILDREN, ENABLED, FOCUSED, SELECTED, PLACEHOLDER, HELP, EXPANDED] = NAMES.keys();
const MOST = 1500; // elements of one window
const LONGEST = 2500; // milliseconds for looking at one window
let elements = []; // what the numbers stand for
let known = {}; // the system's own identity of an element -> its numbers

/** An element keeps its number for as long as it exists, so a number never means something else after an action. */
function numberOf(element) {
  if (elements.length > 30_000) [elements, known] = [[], {}];
  const same = (known[$.CFHash(element)] ??= []);
  let number = same.find((n) => $.CFEqual(elements[n], element));
  if (number === undefined) same.push((number = elements.push(element) - 1));
  return number;
}

const plain = (value) => {
  try {
    const out = ObjC.unwrap(value);
    return typeof out === "string" || typeof out === "number" || typeof out === "boolean" ? out : undefined;
  } catch (error) {
    return undefined;
  }
};
const attribute = (element, name) => {
  const ref = Ref();
  return $.AXUIElementCopyAttributeValue(element, $(name), ref) === 0 ? ref[0] : undefined;
};
/** The system hands frames out as an opaque value; its description has the numbers. */
const frameOf = (value) => {
  const found = String(ObjC.unwrap($.CFCopyDescription(value))).match(/x:(-?[\d.]+) y:(-?[\d.]+) w:([\d.]+) h:([\d.]+)/);
  return found && found.slice(1).map((n) => Math.round(Number(n)));
};

const programs = () => $.NSWorkspace.sharedWorkspace.runningApplications.js.filter((app) => app.activationPolicy == 0);
const describe = (app) => ({ name: app.localizedName.js, id: app.bundleIdentifier.js ?? "", pid: app.processIdentifier, front: Boolean(app.active), hidden: Boolean(app.hidden) });
function programNamed(name) {
  const all = programs();
  if (!name) return all.find((app) => app.active) ?? all[0];
  const wanted = name.toLowerCase();
  const found = all.find((app) => app.localizedName.js.toLowerCase() === wanted || (app.bundleIdentifier.js ?? "").toLowerCase() === wanted) ?? all.find((app) => app.localizedName.js.toLowerCase().includes(wanted));
  if (!found) throw new Error(`"${name}" is not running.`);
  return found;
}

const windowsOf = (root) => {
  const list = attribute(root, "AXWindows");
  return list ? Array.from({ length: Number(list.count) }, (_, i) => list.objectAtIndex(i)) : [];
};

const actions = {
  status: () => ({ control: Boolean($.AXIsProcessTrusted()), screen: Boolean($.CGPreflightScreenCaptureAccess()), front: describe(programNamed()), programs: programs().map(describe), screens: $.NSScreen.screens.js.map((screen) => [screen.frame.origin.x, screen.frame.origin.y, screen.frame.size.width, screen.frame.size.height, screen.backingScaleFactor]) }),

  /** The front window of a program: [{ number, role, title, value, frame, depth, … }] */
  look({ app, menu }) {
    const program = programNamed(app);
    const root = $.AXUIElementCreateApplication(program.processIdentifier);
    $.AXUIElementSetMessagingTimeout(root, 1.5); // a program that hangs must not hang us
    const windows = windowsOf(root);
    const top = menu ? attribute(root, "AXMenuBar") : (attribute(root, "AXFocusedWindow") ?? attribute(root, "AXMainWindow") ?? windows[0]);
    const until = Date.now() + LONGEST;
    const list = [];
    let cut = false;
    const visit = (element, depth) => {
      if (list.length >= MOST || Date.now() > until) return void (cut = true);
      const ref = Ref();
      if ($.AXUIElementCopyMultipleAttributeValues(element, ATTRIBUTES, 0, ref) !== 0) return;
      const at = (i) => ref[0].objectAtIndex(i);
      const words = (i) => {
        const value = plain(at(i));
        return value === undefined ? undefined : String(value).slice(0, 2000);
      };
      const role = words(ROLE) ?? "";
      if (menu && depth > 0 && role === "AXMenuBarItem" && words(TITLE) === "Apple") return;
      list.push({ number: numberOf(element), role: words(SUBROLE) === "AXSecureTextField" ? "AXSecureTextField" : role, subrole: words(SUBROLE), title: words(TITLE), description: words(DESCRIPTION), value: words(VALUE), frame: frameOf(at(FRAME)), depth, enabled: plain(at(ENABLED)) !== false, focused: plain(at(FOCUSED)) === true, selected: plain(at(SELECTED)) === true, placeholder: words(PLACEHOLDER), help: words(HELP), expanded: plain(at(EXPANDED)) });
      const children = at(CHILDREN);
      if (children.isKindOfClass($.NSArray)) for (let i = 0; i < Number(children.count); i++) visit(children.objectAtIndex(i), depth + 1);
    };
    if (top) visit(top, 0);
    return { app: describe(program), windows: windows.map((window) => plain(attribute(window, "AXTitle")) ?? "").slice(0, 20), list, cut };
  },

  /** What lies at a place of the screen, and whose it is. */
  under({ x, y }) {
    const all = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0))) ?? [];
    const hit = all.find(({ kCGWindowBounds: b, kCGWindowLayer: layer, kCGWindowAlpha: alpha }) => alpha > 0 && layer < 1000 && x >= b.X && y >= b.Y && x < b.X + b.Width && y < b.Y + b.Height);
    const app = hit && programs().find((entry) => entry.processIdentifier === hit.kCGWindowOwnerPID);
    return hit ? { name: app ? app.localizedName.js : hit.kCGWindowOwnerName, id: app?.bundleIdentifier.js ?? "", pid: hit.kCGWindowOwnerPID, window: hit.kCGWindowName } : { name: "the desktop", id: "com.apple.finder" };
  },

  /** Which program lies at a path. */
  bundle({ place }) {
    const found = $.NSBundle.bundleWithPath($(place));
    return { id: found.bundleIdentifier.js ?? "", name: ($.NSFileManager.defaultManager.displayNameAtPath($(place)).js ?? "").replace(/\.app$/, "") };
  },

  front({ app }) {
    const program = programNamed(app);
    program.activateWithOptions($.NSApplicationActivateIgnoringOtherApps);
    return describe(program);
  },

  /** Presses an element the way assistive programs do: no mouse, and it works for what is covered. */
  press({ number }) {
    const element = elements[number];
    if (!element) throw new Error("gone");
    const names = Ref();
    const known = $.AXUIElementCopyActionNames(element, names) === 0 ? ObjC.deepUnwrap(names[0]) : [];
    const action = ["AXPress", "AXConfirm", "AXOpen", "AXPick", "AXShowMenu"].find((name) => known.includes(name));
    return { done: Boolean(action) && $.AXUIElementPerformAction(element, $(action)) === 0 };
  },

  /** Puts text into a field directly. Many fields allow it; for the others, typing works. */
  fill({ number, text }) {
    const element = elements[number];
    if (!element) throw new Error("gone");
    $.AXUIElementSetAttributeValue(element, $("AXFocused"), $(true));
    const set = $.AXUIElementSetAttributeValue(element, $("AXValue"), $(text));
    return { done: set === 0 && String(plain(attribute(element, "AXValue")) ?? "") === text };
  },

  focus({ number }) {
    const element = elements[number];
    if (!element) throw new Error("gone");
    return { done: $.AXUIElementSetAttributeValue(element, $("AXFocused"), $(true)) === 0 };
  },

  mouse({ kind, x, y, button = "left", count = 1, flags = 0 }) {
    const [down, up, drag, which] = button === "right" ? [$.kCGEventRightMouseDown, $.kCGEventRightMouseUp, $.kCGEventRightMouseDragged, $.kCGMouseButtonRight] : button === "middle" ? [$.kCGEventOtherMouseDown, $.kCGEventOtherMouseUp, $.kCGEventOtherMouseDragged, $.kCGMouseButtonCenter] : [$.kCGEventLeftMouseDown, $.kCGEventLeftMouseUp, $.kCGEventLeftMouseDragged, $.kCGMouseButtonLeft];
    const post = (type, clicks) => {
      const event = $.CGEventCreateMouseEvent($(), type, { x, y }, which);
      if (clicks) $.CGEventSetIntegerValueField(event, $.kCGMouseEventClickState, clicks);
      $.CGEventSetFlags(event, flags);
      $.CGEventPost($.kCGHIDEventTap, event);
      delay(0.012);
    };
    if (kind === "move") post($.kCGEventMouseMoved);
    if (kind === "drag") post(drag);
    if (kind === "down" || kind === "click") for (let n = 1; n <= count; n++) post(down, n), kind === "click" && post(up, n);
    if (kind === "up") post(up, 1);
    return {};
  },

  scroll({ x, y, dx = 0, dy = 0 }) {
    if (x !== undefined) $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent($(), $.kCGEventMouseMoved, { x, y }, 0));
    delay(0.02);
    for (let left = Math.max(Math.abs(dx), Math.abs(dy)); left > 0; left--) {
      $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateScrollWheelEvent2($(), $.kCGScrollEventUnitLine, 2, Math.sign(dy) * 3, Math.sign(dx) * 3, 0));
      delay(0.015);
    }
    return {};
  },

  /** `code` is a key of the keyboard, `flags` the keys that are held with it. */
  key({ code, flags = 0, times = 1 }) {
    for (let n = 0; n < times; n++) {
      for (const isDown of [true, false]) {
        const event = $.CGEventCreateKeyboardEvent($(), code, isDown);
        $.CGEventSetFlags(event, flags);
        $.CGEventPost($.kCGHIDEventTap, event);
        delay(0.01);
      }
    }
    return {};
  },

  where: () => {
    const at = $.CGEventGetLocation($.CGEventCreate($()));
    return { x: Math.round(at.x), y: Math.round(at.y) };
  },

  clipboard({ text }) {
    const board = $.NSPasteboard.generalPasteboard;
    const now = board.stringForType($.NSPasteboardTypeString).js ?? "";
    if (text !== undefined) board.clearContents, board.setStringForType($(text), $.NSPasteboardTypeString);
    return { text: now };
  },
};

function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput;
  const output = $.NSFileHandle.fileHandleWithStandardOutput;
  const say = (value) => output.writeData($(`${JSON.stringify(value)}\n`).dataUsingEncoding($.NSUTF8StringEncoding));
  let rest = $.NSMutableData.data;
  for (;;) {
    const data = input.availableData;
    if (Number(data.length) === 0) return; // the app is gone. Counts arrive as text here
    rest.appendData(data);
    const text = $.NSString.alloc.initWithDataEncoding(rest, $.NSUTF8StringEncoding).js;
    if (text === undefined || !text.endsWith("\n")) continue; // the rest of a long line is still coming
    rest = $.NSMutableData.data;
    for (const line of text.split("\n").filter(Boolean)) {
      const { id, name, args } = JSON.parse(line);
      try {
        say({ id, result: actions[name](args ?? {}) });
      } catch (error) {
        say({ id, error: String(error.message ?? error) });
      }
    }
  }
}
