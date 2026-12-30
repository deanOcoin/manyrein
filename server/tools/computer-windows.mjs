// Windows has neither Spotlight nor Shortcuts. A shortcut here is a list of
// ordinary computer actions, with the same questions and Stop button as ever.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkpointsOf } from "../policy.mjs";
import { assertReadable, breather, Folder, No } from "../reach.mjs";
import { fitArguments } from "./arguments.mjs";

const lower = (text) => text.normalize("NFC").toLowerCase();
const skip = new Set(["appdata", "node_modules", ".git", ".agents", ".codex", "windows", "$recycle.bin"]);
const privateName = (name) => /^(?:\.env(?:\..*)?|.*\.(?:key|pem|pfx|p12|kdbx))$/i.test(name);

/** Search does not follow links and returns only names, dates and sizes. */
export const find = {
  id: "find_on_computer",
  name: "Find files anywhere",
  about: "Looks for files by name or text. Searches your home folder unless you choose another.",
  description:
    "Find files and folders on Windows by name or words in a text file. Returns paths with sizes and dates. To work with files outside the project, ask the user to choose that folder.",
  input: {
    words: { type: "string", description: "Words of the name or the text" },
    name_only: { type: "boolean" },
    inside: { type: "string", description: "Only below this folder, for example ~/Documents" },
  },
  required: ["words"],
  reach: "computer",
  rare: true,
  async run({ words, name_only: nameOnly, inside = "~" }, { app, leave, signal }) {
    const parts = lower(words).split(/\s+/).filter(Boolean);
    if (!parts.length) throw new No("Say what to look for.");
    const start = inside.replace(/^~(?=[\\/]|$)/, () => os.homedir());
    if (!/^[a-z]:[\\/]/i.test(start)) throw new No("Choose a folder on this computer.");
    const search = path.resolve(start);
    if (
      !(await leave({
        key: "find files " + search,
        title: "May I search for files on this computer?",
        detail: assertReadable(
          `Looking in ${search} for "${words}". Names, sizes and dates go to the model's host.`,
          "The search",
        ),
      }))
    )
      throw new No("The user did not allow that.");
    const data = app.store.dir;
    const folder = new Folder(search, {
      denied: [data, checkpointsOf(data), data + "-copies", path.join(os.homedir(), "AppData")],
    });
    const matches = (text) => parts.every((part) => text.includes(part));
    const breathe = breather();
    const pending = ["."];
    const shown = [];
    let checked = 0;
    let left = 64 * 1024 * 1024;
    while (pending.length && checked < 50_000 && shown.length < 40) {
      const next = pending.shift();
      let entries;
      try {
        entries = fs.readdirSync(folder.place(next).file, { withFileTypes: true });
      } catch {
        if (next === ".") throw new No("Choose a folder you can search.");
        continue;
      }
      for (const entry of entries) {
        signal?.throwIfAborted();
        await breathe();
        if (++checked > 50_000 || shown.length === 40) break;
        const name = entry.name;
        if (entry.isSymbolicLink() || skip.has(lower(name)) || privateName(name)) continue;
        const relative = path.join(next, name);
        try {
          const { file } = folder.place(relative);
          const stat = fs.lstatSync(file);
          const dir = stat.isDirectory();
          if (dir) pending.push(relative);
          else if (!stat.isFile() || stat.nlink !== 1) continue;
          if (!matches(lower(name))) {
            if (dir || nameOnly || left <= 0) continue;
            const { bytes } = folder.read(relative, { max: Math.min(left, 256 * 1024) });
            left -= bytes.length;
            if (bytes.includes(0) || !matches(lower(bytes.toString()))) continue;
          }
          shown.push(
            file +
              (dir
                ? path.sep
                : ` (${Math.ceil(stat.size / 1000)} kB, ${stat.mtime.toLocaleDateString("sv")})`),
          );
        } catch {
          // Private, busy or no longer there.
        }
      }
    }
    if (checked >= 50_000 || left <= 0 || shown.length === 40)
      shown.push("Stopped at the search limit. Choose a smaller folder to look further.");
    return shown.join("\n") || "Nothing found.";
  },
};

const actions = new Set(["look", "open", "menu", "key", "type", "click", "scroll", "drag"]);

// Check the whole list before the first action. A shortcut cannot run other
// shortcuts, switch on a disabled tool or use a different set of permissions.
async function run(steps, context, title, saveAs) {
  const { app, task, lane, signal, by, leave } = context;
  if (!Array.isArray(steps) || !steps.length || steps.length > 20)
    throw new No("Give a list of one to twenty actions.");
  const commands = steps.map((step) => {
    if (!actions.has(step?.action)) throw new No(`Use one of these actions: ${[...actions].join(", ")}.`);
    const { action, ...rest } = step;
    const id = "computer_" + action;
    const tool = app.tools.get(id);
    if (!tool || (by === "work" && ["off", "blocked"].includes(app.tools.modeOf(tool, task, lane))))
      throw new No(`This task cannot use ${id}.`);
    const { args, ignored } = fitArguments(tool, rest);
    if (ignored.length) throw new No(`Check the arguments of ${action}: ${ignored.join(", ")}.`);
    if (saveAs && ("element" in args || "x" in args || "y" in args || action === "drag"))
      throw new No("Numbers and positions belong to one window. Use menu names or keys in a saved shortcut.");
    return { id, args, action };
  });
  const detail = assertReadable(
    commands.map(({ id, args }) => id + " " + JSON.stringify(args)).join("\n"),
    "The actions",
  );
  if (!(await leave({ title, detail, once: true }))) throw new No("The user did not allow that.");
  let last;
  for (const { id, args } of commands) {
    signal?.throwIfAborted();
    last = await app.tools.call(task, lane, id, args, { signal, by });
  }
  if (saveAs) {
    const plan = commands.map(({ action, args }) => ({ action, ...args }));
    app.store.write("shortcuts.json", [...list(app), { name: saveAs, plan }]);
  }
  return last;
}

const list = (app) => app.store.read("shortcuts.json", []);
export const automation = [
  {
    id: "run_windows_actions",
    name: "Run actions in Windows",
    about:
      "Does several things in order. To keep them as a shortcut, give them a new name here on the Tools page.",
    description:
      'Run up to twenty Windows computer tools in order. Give a JSON list, e.g. [{"action":"open","what":"Notepad"},{"action":"look","app":"Notepad"}]. Actions are open, look, menu, key, type, click, scroll and drag, with the same arguments as computer_open and the others. The user can save shortcuts by hand.',
    input: {
      steps: { type: "string", description: "List of actions as JSON" },
      save_as: { type: "string", description: "Only on the Tools page. Save after a successful run" },
    },
    required: ["steps"],
    shown: () => "Windows actions",
    sample: { steps: '[{"action":"look","app":"Notepad"}]' },
    reach: "computer",
    rare: true,
    async run({ steps, save_as: name }, context) {
      let plan;
      try {
        plan = JSON.parse(steps);
      } catch {
        throw new No("Give the actions as a JSON list.");
      }
      if (name && context.by !== "you") throw new No("Only you can save shortcuts on the Tools page.");
      if (name && (!name.trim() || name.length > 100 || list(context.app).some((item) => item.name === name)))
        throw new No("Give this shortcut a new name of up to 100 characters.");
      return run(plan, context, "May I run these actions?", name);
    },
  },
  {
    id: "run_shortcut",
    name: "Run a shortcut",
    about: "Runs a sequence you saved with Run actions in Windows. Without a name it lists your shortcuts.",
    description: "List Manyrein shortcuts or run one by name. The input replaces {{input}} in text fields.",
    input: { name: { type: "string" }, input: { type: "string" } },
    reach: "computer",
    rare: true,
    sample: {},
    shown: ({ name }) => name || "List shortcuts",
    async run({ name, input = "" }, context) {
      const all = list(context.app);
      if (!name) return all.map((item) => item.name).join("\n") || "There are no shortcuts.";
      const found = all.find((item) => item.name === name);
      if (!found) throw new No(`There is no shortcut "${name}".`);
      const plan = found.plan.map((step) =>
        step.action === "type" && typeof step.text === "string"
          ? { ...step, text: step.text.replaceAll("{{input}}", () => input) }
          : step,
      );
      return run(plan, context, `May I run your shortcut "${name}"?`);
    },
  },
];
