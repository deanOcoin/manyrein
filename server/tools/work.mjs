// Tools for software engineering: reading, searching and editing code, and running tests and
// checks with short output.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { cleanEnv } from "../engine.mjs";
import { onPath } from "../git.mjs";
import { No, sameName } from "../reach.mjs";
import { condense, detectChecks, detectTests } from "./work-output.mjs";

const AT_ONCE = 28_000; // max. characters of file content in one answer
const LINES = 400; // max. lines of one file if no range is given
const WIDE = 500; // max. characters of one line
const MATCHES = 150;
const CLOSED = /^\.(?:git|codex|agents)(?:\/|$)/i; // what is in these files can run later, outside the sandbox

const quote = (text) => `'${String(text).replaceAll("'", `'\\''`)}'`;
const fromSearch = (name) => name.replaceAll(path.sep, "/").replace(/^\.\//, "");
const cutLine = (line) => (line.length > WIDE ? `${line.slice(0, WIDE)}… (${line.length} characters)` : line);
const numbered = (lines, from) => lines.map((line, n) => `${from + n}: ${cutLine(line)}`).join("\n");

/**
 * Runs ripgrep, which comes with the engine and is the fastest way to search a project.
 * -> { stdout, isCut }
 */
function rg({ app, folder, signal }, args) {
  const own = path.join(
    path.dirname(path.dirname(app.engineBin ?? "")),
    "codex-path",
    process.platform === "win32" ? "rg.exe" : "rg",
  );
  const program =
    path.isAbsolute(own) && fs.existsSync(own) ? own : process.platform === "win32" ? onPath("rg.exe") : "rg";
  return new Promise((resolve, reject) => {
    if (!program) return reject(new Error("ripgrep is not installed."));
    execFile(
      program,
      ["--no-config", "--color=never", ...args],
      {
        cwd: folder.root,
        windowsHide: true,
        timeout: 20_000,
        maxBuffer: 30_000_000,
        signal,
        env: cleanEnv(process.env),
      },
      (error, stdout, stderr) => {
        if (error?.code === "ENOENT") return reject(new Error("ripgrep is not installed."));
        const isCut = error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
        if (error && error.code !== 1 && !stdout)
          return reject(
            error.killed
              ? new Error("The search took too long. Narrow it down with path or glob.")
              : new No(stderr.trim().split("\n")[0] || error.message),
          );
        resolve({ stdout: isCut ? stdout.slice(0, stdout.lastIndexOf("\n")) : stdout, isCut });
      },
    );
  });
}

/** "src/app.js:10-80" -> { name, from, to } */
function readRange(text) {
  const [, name, from, to] = /^(.*?)(?::(\d+)(?:-(\d+))?)?$/s.exec(String(text).trim());
  return { name, from: from ? Math.max(1, +from) : 1, to: to ? +to : from ? +from + 79 : undefined };
}

const looksBinary = (bytes) => bytes.subarray(0, 8000).includes(0);

// ------------------------------------------------------------------ edits

/**
 * Resolves a file name for writing. Throws if it is a link or outside the folder, locked, or
 * in a protected folder such as .git.
 */
export function placeFor({ folder, task }, name) {
  const { file, inside } = folder.place(String(name));
  if (!inside) throw new No("Say which file.");
  if (CLOSED.test(inside))
    throw new No(`"${name}" is protected: what stands there can run outside the sandbox.`);
  if (task.locked?.some((locked) => sameName(locked, inside)))
    throw new No(`"${name}" is locked for this task and cannot be changed.`);
  return { file, inside };
}

const squeeze = (line) => line.replace(/\s+/g, " ").trim();

/** Finds the lines most similar to `old`, for a model that did not remember them exactly. */
function closest(text, old) {
  const lines = text.split("\n");
  const wanted = old.split("\n").map(squeeze).filter(Boolean);
  if (!wanted.length || lines.length > 60_000) return undefined;
  const known = new Set(wanted);
  let best = { points: 0 };
  for (let at = 0; at < lines.length; at++) {
    if (!known.has(squeeze(lines[at])) && !squeeze(lines[at]).includes(wanted[0].slice(0, 30))) continue;
    const window = lines.slice(at, at + wanted.length + 2).map(squeeze);
    const points =
      wanted.filter((line) => window.includes(line)).length / wanted.length +
      (window[0] === wanted[0] ? 0.1 : 0);
    if (points > best.points) best = { points, at };
  }
  return best.points >= 0.3
    ? { from: best.at + 1, lines: lines.slice(best.at, best.at + wanted.length + 2) }
    : undefined;
}

/**
 * Applies all replacements in memory first, so nothing is changed if one does not match. ->
 * { text, places }
 */
export function applyEdits(name, before, edits) {
  let text = before;
  const places = [];
  for (const [n, edit] of edits.entries()) {
    const which = edits.length > 1 ? `Edit ${n + 1}: ` : "";
    let [old, fresh] = [String(edit?.old ?? ""), String(edit?.new ?? "")];
    if (!old)
      throw new No(`${which}"old" is empty. Copy the lines to replace, or use write_file for a new file.`);
    if (old === fresh) throw new No(`${which}"old" and "new" are the same.`);
    // Files from Windows have CRLF line endings, which models never write.
    if (text.includes("\r\n") && !old.includes("\r\n"))
      [old, fresh] = [old, fresh].map((part) => part.replaceAll("\n", "\r\n"));
    const at = text.indexOf(old);
    if (at < 0) {
      const near = closest(text, old);
      throw new No(
        `${which}These lines are not in ${name} exactly like this.${near ? ` The closest place:\n${numbered(near.lines, near.from)}\nCopy it exactly, with its spaces.` : " Read the file again."}${n ? " Nothing was changed." : ""}`,
      );
    }
    const count = text.split(old).length - 1;
    if (count > 1 && !edit.all) {
      const lines = [];
      for (let i = at; i >= 0 && lines.length < 10; i = text.indexOf(old, i + 1))
        lines.push(text.slice(0, i).split("\n").length);
      throw new No(
        `${which}These lines appear ${count} times, at lines ${lines.join(", ")}. Add a line around them to say which one, or set all: true.`,
      );
    }
    places.push({
      line: text.slice(0, at).split("\n").length,
      removed: old.split("\n").length,
      added: fresh.split("\n").length,
      count: edit.all ? count : 1,
    });
    text = edit.all
      ? text.replaceAll(old, () => fresh)
      : text.slice(0, at) + fresh + text.slice(at + old.length);
  }
  return { text, places };
}

/** A small diff with line numbers, limited to the changed places. */
export function shortDiff(before, after, around = 2, most = 120) {
  const [a, b] = [before.split("\n"), after.split("\n")];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end])
    end++;
  const out = [];
  for (let i = Math.max(0, start - around); i < start; i++) out.push(` ${i + 1}: ${cutLine(a[i])}`);
  const [gone, fresh] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  if (gone.length * fresh.length <= 400_000) {
    // Longest common subsequence of the lines, so that several small edits do not look like one
    // big one.
    const table = Array.from({ length: gone.length + 1 }, () => new Uint16Array(fresh.length + 1));
    for (let i = gone.length - 1; i >= 0; i--)
      for (let j = fresh.length - 1; j >= 0; j--)
        table[i][j] =
          gone[i] === fresh[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    let same = [];
    const flush = () => {
      if (same.length > around * 2 + 1) same = [...same.slice(0, around), " …", ...same.slice(-around)];
      out.push(...same);
      same = [];
    };
    for (let i = 0, j = 0; i < gone.length || j < fresh.length;) {
      if (i < gone.length && j < fresh.length && gone[i] === fresh[j])
        (same.push(` ${start + j + 1}: ${cutLine(fresh[j])}`), i++, j++);
      else if (j >= fresh.length || (i < gone.length && table[i + 1][j] >= table[i][j + 1]))
        (flush(), out.push(`-${start + i + 1}: ${cutLine(gone[i++])}`));
      else (flush(), out.push(`+${start + j + 1}: ${cutLine(fresh[j++])}`));
    }
    flush();
  } else out.push(`-${start + 1}: (${gone.length} lines)`, `+${start + 1}: (${fresh.length} lines)`);
  for (let i = b.length - end; i < Math.min(b.length, b.length - end + around); i++)
    out.push(` ${i + 1}: ${cutLine(b[i])}`);
  return out.length > most
    ? [...out.slice(0, most), `… (${out.length - most} more lines)`].join("\n")
    : out.join("\n");
}

// ------------------------------------------------------------------ tools

export default {
  id: "work",
  name: "Software engineering",
  icon: "edit",
  about:
    "Reads, searches and edits code precisely, runs tests and checks, and shows only what matters of their output.",
  when: () => "always",
  tools: [
    {
      id: "read_files",
      name: "Read files",
      about: "Reads one or several files, or parts of them, with line numbers.",
      description:
        'Read text files with line numbers, whole or a range: ["src/app.js:40-120", "README.md"]. Read all you need in one call.',
      input: {
        files: {
          type: "array",
          items: { type: "string" },
          description: "Paths, each with :from-to if wanted",
        },
      },
      required: ["files"],
      reach: "folder",
      sample: { files: ["hello.js:1-3"] },
      expect: /1: export function greeting/,
      run({ files }, { folder }) {
        const wanted = [files].flat().slice(0, 20).map(readRange);
        let left = AT_ONCE;
        return wanted
          .map(({ name, from, to }) => {
            try {
              const { bytes, size } = folder.read(name);
              if (looksBinary(bytes))
                return `${name}: not a text file (${size} bytes). inspect_file can look into it.`;
              const all = bytes.toString("utf8").split("\n");
              if (all.at(-1) === "") all.pop();
              if (from > all.length && all.length) return `${name}: it has only ${all.length} lines.`;
              const picked = all.slice(from - 1, to ?? from + LINES - 1);
              let shown = numbered(picked, from);
              if (shown.length > left) shown = shown.slice(0, Math.max(0, shown.lastIndexOf("\n", left)));
              left -= shown.length;
              const last = from + (shown ? shown.split("\n").length : 0) - 1;
              return `${name} (${all.length} lines${bytes.length < size ? ", the first 8 MB" : ""})\n${shown || "(empty)"}${last < (to ?? all.length) && last < all.length ? `\n(Go on with "${name}:${last + 1}-${Math.min(all.length, last + LINES)}")` : ""}`;
            } catch (error) {
              if (error instanceof No) return `${name}: ${error.message}`;
              throw error;
            }
          })
          .join("\n\n");
      },
    },
    {
      id: "search_files",
      name: "Search in files",
      about: "Finds text or a pattern in the whole project, grouped by file.",
      description:
        "Search the project's files with ripgrep. The answer is short, grouped by file, with line numbers.",
      input: {
        pattern: { type: "string", description: "Regular expression" },
        exact: { type: "boolean", description: "Plain text instead" },
        path: { type: "string", description: "Only in this folder or file" },
        glob: { type: "string", description: "Such as *.{ts,tsx} or !*.test.js" },
        word: { type: "boolean", description: "Whole words" },
        any_case: { type: "boolean" },
        around: { type: "integer", description: "Lines of context" },
      },
      required: ["pattern"],
      reach: "folder",
      sample: { pattern: "greeting" },
      expect: /hello\.js\n {2}1: export function greeting/,
      async run({ pattern, exact, path: place, glob, word, any_case: anyCase, around = 0 }, context) {
        const inside = (place && context.folder.place(place).inside) || ".";
        const more = Math.min(10, Math.max(0, Number(around) || 0));
        const { stdout, isCut } = await rg(context, [
          "--json",
          "--max-columns=2000",
          "--max-count=60",
          "--hidden",
          "--glob=!.git",
          ...(exact ? ["-F"] : []),
          ...(word ? ["-w"] : []),
          anyCase ? "-i" : "-S",
          ...(more ? [`-C${more}`] : []),
          ...(glob ? [`--glob=${glob}`] : []),
          "-e",
          String(pattern),
          "--",
          inside,
        ]);
        const files = new Map();
        // ripgrep opened the files by name. The lines shown are read again through the safe folder
        // API, so a link swapped in meanwhile shows nothing.
        const texts = new Map();
        const lineOf = (name, { line_number: n, lines }) => {
          if (!texts.has(name)) texts.set(name, context.folder.textOr(name).split("\n"));
          const line = texts.get(name)[n - 1]?.trimEnd();
          return line !== undefined && line === lines.text?.trimEnd()
            ? cutLine(line).slice(0, 240)
            : "(this line cannot be shown)";
        };
        let shown = 0;
        let total = 0;
        for (const line of stdout.split("\n")) {
          if (!line) continue;
          const { type, data } = JSON.parse(line);
          if (type !== "match" && type !== "context") continue;
          const name = fromSearch(data.path.text ?? "?");
          if (type === "match") total++;
          if (shown >= MATCHES) continue;
          if (type === "match") shown++;
          if (!files.has(name)) files.set(name, []);
          files.get(name).push(`${data.line_number}${type === "match" ? ":" : "-"} ${lineOf(name, data)}`);
        }
        if (!total)
          return `Nothing matches${place ? ` in ${place}` : ""}.${exact ? "" : " If the text has signs such as ( or [, set exact: true."}`;
        return `${isCut ? "At least " : ""}${total} ${total === 1 ? "match" : "matches"} in ${files.size} ${files.size === 1 ? "file" : "files"}${total > shown ? `, the first ${shown}` : ""}\n\n${[...files].map(([name, lines]) => `${name}\n${lines.map((line) => `  ${line}`).join("\n")}`).join("\n\n")}`;
      },
    },
    {
      id: "find_files",
      name: "Find files",
      about: "Lists files by name, newest first.",
      description:
        "Find files by a glob (src/**/*.test.ts) or part of a name, newest first. Without a name: an overview of the folders.",
      input: { name: { type: "string" }, path: { type: "string", description: "Only below this folder" } },
      reach: "folder",
      sample: {},
      expect: /\d+ files/,
      async run({ name, path: place = "." }, context) {
        const { folder } = context;
        const inside = folder.place(place || ".").inside || ".";
        const isGlob = /[*?[{]/.test(name ?? "");
        const { stdout } = await rg(context, [
          "--files",
          "--hidden",
          "--glob=!.git",
          ...(isGlob ? [`--glob=${name}`] : []),
          "--",
          inside,
        ]);
        const all = stdout
          .split("\n")
          .filter(Boolean)
          .map(fromSearch)
          .filter((file) => !name || isGlob || file.toLowerCase().includes(String(name).toLowerCase()));
        if (!all.length) return "No file has that name.";
        if (!name) {
          const folders = new Map();
          for (const file of all) {
            const dir = path.posix.dirname(file).split("/").slice(0, 3).join("/");
            folders.set(dir, (folders.get(dir) ?? 0) + 1);
          }
          return `${all.length} files\n${[...folders]
            .sort()
            .slice(0, 120)
            .map(([dir, count]) => `${dir}/ (${count})`)
            .join("\n")}`;
        }
        const list = all
          .slice(0, 5000)
          .map((file) => ({
            file,
            info: fs.lstatSync(path.join(folder.root, file), { throwIfNoEntry: false }),
          }))
          .filter(({ info }) => info)
          .sort((a, b) => b.info.mtimeMs - a.info.mtimeMs);
        return `${all.length} ${all.length === 1 ? "file" : "files"}\n${list
          .slice(0, 80)
          .map(({ file, info }) => `${file} (${info.size} bytes, ${info.mtime.toLocaleDateString("sv")})`)
          .join("\n")}${all.length > 80 ? `\n(${all.length - 80} more)` : ""}`;
      },
    },
    {
      id: "edit_file",
      name: "Edit a file",
      about: "Replaces exact lines in a file. Several changes are made together or not at all.",
      description:
        "Change a file by replacing exact text. Copy old exactly from the file, with enough lines to be unique. All edits of a call are made or none.",
      input: {
        file: { type: "string" },
        edits: {
          type: "array",
          items: {
            type: "object",
            properties: {
              old: { type: "string" },
              new: { type: "string" },
              all: { type: "boolean", description: "Replace every place" },
            },
            required: ["old", "new"],
          },
        },
      },
      required: ["file", "edits"],
      reach: "folder",
      writes: true,
      sample: { file: "README.md", edits: [{ old: "A small project", new: "A tiny project" }] },
      expect: /Changed README\.md in 1 place[^]*\+3: A tiny project/,
      run({ file: name, edits }, context) {
        const { inside } = placeFor(context, name);
        const { bytes, size } = context.folder.read(inside);
        if (size > bytes.length) throw new No("That file is too large to edit like this.");
        if (looksBinary(bytes)) throw new No("That is not a text file.");
        const before = bytes.toString("utf8");
        if (!Buffer.from(before).equals(bytes))
          throw new No("That file is not UTF-8, so editing it here would damage it. Use a command.");
        const { text, places } = applyEdits(inside, before, Array.isArray(edits) ? edits : [edits]);
        context.folder.write(inside, text);
        return `Changed ${inside} in ${places.reduce((sum, { count }) => sum + count, 0)} ${places.length === 1 && places[0].count === 1 ? "place" : "places"}.\n${shortDiff(before, text)}`;
      },
    },
    {
      id: "write_file",
      name: "Write a file",
      about: "Creates a new file, or replaces a whole one if the model says so.",
      description:
        "Create a file. replace: true overwrites one that exists; for smaller changes use edit_file.",
      input: { file: { type: "string" }, content: { type: "string" }, replace: { type: "boolean" } },
      required: ["file", "content"],
      reach: "folder",
      writes: true,
      sample: { file: "made.txt", content: "Made by a check.\n", replace: true },
      expect: /(?:Created|Replaced) made\.txt \(1 line\)/,
      run({ file: name, content, replace }, context) {
        const { file, inside } = placeFor(context, name);
        const there = fs.lstatSync(file, { throwIfNoEntry: false });
        if (there && !there.isFile()) throw new No(`"${name}" is a folder.`);
        if (there && !replace)
          throw new No(
            `"${name}" exists already (${there.size} bytes). Read it first, then use edit_file, or set replace: true.`,
          );
        const before = there ? context.folder.text(inside) : "";
        context.folder.write(inside, String(content), { isNew: !there });
        const count = String(content).replace(/\n$/, "").split("\n").length;
        const lines = `${count} ${count === 1 ? "line" : "lines"}`;
        return there
          ? `Replaced ${inside} (${lines}).\n${shortDiff(before, String(content), 1, 60)}`
          : `Created ${inside} (${lines}).`;
      },
    },
    {
      id: "run_tests",
      name: "Run tests",
      about: "Runs the project's tests in the sandbox and shows only the failures.",
      description:
        "Run the project's tests and get a short result with every failure. Finds the command by itself; give one to run a part, such as npm test -- login.",
      input: {
        command: { type: "string", description: "Only if needed" },
        seconds: { type: "integer", description: "At most, 300 by default" },
      },
      reach: "folder",
      sample: { command: "echo All good" },
      expect: /exit code 0[^]*All good/,
      async run({ command, seconds = 300 }, { folder, run, task }) {
        const chosen = command?.trim() || task.check || detectTests(folder);
        if (!chosen) throw new No("No test command was found in this project. Give one with command.");
        const limit = Math.min(1800, Math.max(5, Number(seconds) || 300));
        const { exitCode, stdout, stderr } = await run(chosen, { timeoutMs: limit * 1000 });
        return `${chosen}\n(exit code ${exitCode}${exitCode === 124 ? `: stopped after ${limit} seconds` : ""})\n${condense(`${stdout}\n${stderr}`, exitCode)}`;
      },
    },
    {
      id: "check_code",
      name: "Check code",
      about: "Runs the type checkers and linters a project uses, and lists the problems with file and line.",
      description:
        "Check code with the project's own type checker, linter or compiler: everything, or the files you name. Do this after editing, before you say it works.",
      input: { files: { type: "array", items: { type: "string" } } },
      reach: "folder",
      async run({ files }, { folder, run }) {
        const names = [files ?? []].flat().map((name) => {
          folder.read(name, { max: 1 }); // throws if it is missing or outside the folder
          return folder.relative(path.resolve(folder.root, name));
        });
        const checks = detectChecks(folder, names);
        if (!checks.length)
          return "This project has no type checker or linter that I know, and these files have no syntax check. Run its tests instead.";
        const results = [];
        for (const { name, command, all, each, fits } of checks) {
          const own = names.filter(fits).map(quote).join(" ");
          const line = each
            ? `bad=0; for file in ${own}; do ${command} "$file" || bad=1; done; exit $bad`
            : all || !own
              ? command
              : `${command} ${own}`;
          const { exitCode, stdout, stderr } = await run(line, { timeoutMs: 180_000 });
          const output = `${stdout}\n${stderr}`;
          const about =
            names.length && all
              ? output
                  .split("\n")
                  .filter((line) => names.some((file) => line.includes(file)))
                  .join("\n")
              : output;
          results.push(
            `${name}: ${exitCode === 0 ? "no problems" : `exit code ${exitCode}`}${exitCode === 0 ? "" : `\n${condense(about.trim() ? about : output, exitCode, 60)}`}`,
          );
        }
        return results.join("\n\n");
      },
    },
    {
      id: "code_intel",
      name: "Understand code exactly",
      about:
        "Asks the language's own server where something is defined, who uses it, what type it has, and what is wrong. Works where such a server is installed.",
      description:
        "Ask the language server: definition or references of a symbol, describe (its type), symbols (outline of a file) or problems (errors in a file). Exact, unlike a text search. Give the line if the name appears more than once.",
      input: {
        action: { type: "string", enum: ["definition", "references", "describe", "symbols", "problems"] },
        file: { type: "string" },
        symbol: { type: "string", description: "Its name" },
        line: { type: "integer", description: "Where it stands" },
      },
      required: ["action", "file"],
      reach: "folder",
      run(args, context) {
        const { languages } = context.app;
        const work = {
          definition: "definition",
          references: "references",
          describe: "describe",
          symbols: "symbols",
          problems: "problems",
        }[args.action];
        if (!work) throw new No("action is definition, references, describe, symbols or problems.");
        return languages[work](context, args);
      },
    },
    {
      id: "rename_symbol",
      name: "Rename everywhere",
      about: "Renames a function, class or variable in every file that uses it, exactly and at once.",
      description:
        "Rename a symbol in the whole project through the language server: exact, unlike search and replace. Give the file and line where it stands.",
      input: {
        file: { type: "string" },
        symbol: { type: "string" },
        new_name: { type: "string" },
        line: { type: "integer" },
      },
      required: ["file", "symbol", "new_name"],
      reach: "folder",
      writes: true,
      rare: true,
      async run(args, context) {
        const files = await context.app.languages.rename(context, args);
        const places = [...files].map(([name, text]) => ({
          ...placeFor(context, name),
          text,
          before: context.folder.text(name),
        })); // checks all files first, so either all are written or none
        for (const { inside, text } of places) context.folder.write(inside, text);
        const left = await context.app.languages.mentions(context, args.file, args.symbol);
        const still = left.length
          ? `\n(${args.symbol} is still in ${left.slice(0, 20).join(", ")}${left.length > 20 ? ` and ${left.length - 20} more` : ""}. That may be a text, a comment or something else with this name. Look before you go on.)`
          : "";
        return `Renamed ${args.symbol} to ${args.new_name} in ${places.length} ${places.length === 1 ? "file" : "files"}.\n${places.map(({ inside, before, text }) => `${inside}\n${shortDiff(before, text, 0, 30)}`).join("\n")}${still}`;
      },
    },
    {
      id: "git_overview",
      name: "Git overview",
      about: "Shows branch, uncommitted changes and recent commits in one look.",
      description:
        "One look at the repository: branch, how far ahead or behind, changed files with line counts, the latest commits. With file or commit: the changes themselves as a diff.",
      input: {
        file: { type: "string", description: "Show this file's uncommitted changes" },
        commit: { type: "string", description: "Show this commit" },
      },
      reach: "folder",
      rare: true,
      async run({ file, commit }, { run, folder }) {
        const git = async (args, lines = 80) => {
          // Without --git-dir, git may go up to a repository outside the project.
          const { stdout } = await run(
            `git --git-dir=.git --no-pager -c color.ui=false -c core.fsmonitor=false ${args}`,
            {
              timeoutMs: 30_000,
            },
          );
          const all = stdout.trimEnd().split("\n");
          return all.length > lines
            ? `${all.slice(0, lines).join("\n")}\n(${all.length - lines} more lines)`
            : all.join("\n");
        };
        if (commit) {
          if (!/^[\w./~^-]{1,100}$/.test(commit) || commit.startsWith("-"))
            throw new No("That is not the name of a commit.");
          return git(`show --stat --patch --unified=2 --no-ext-diff ${quote(commit)} --`, 400);
        }
        if (file)
          return (
            (await git(
              `diff HEAD --unified=2 --no-ext-diff -- ${quote(folder.relative(path.resolve(folder.root, file)))}`,
              400,
            )) || "This file has no uncommitted changes."
          );
        const status = await git("status --short --branch", 80);
        if (!status) return "This folder is not a git repository.";
        return `${status}\n\nUncommitted lines:\n${(await git("diff HEAD --stat --no-ext-diff", 60)) || "(none)"}\n\nLatest commits:\n${await git("log -12 --format='%h %ad %an: %s' --date=short", 12)}`;
      },
    },
    {
      id: "show_changes",
      name: "Show what changed",
      about: "Shows everything this request has changed so far, compared with the checkpoint from before it.",
      description:
        "See everything that was changed in the folder since the user's request, by edits or by commands, as a diff. Use it to review your own work before you finish.",
      input: { file: { type: "string", description: "Only this file" } },
      reach: "folder",
      rare: true,
      async run({ file }, { app, task }) {
        const diff = await app.modes.changesOf(task, file);
        if (diff === undefined) throw new No("There is no checkpoint to compare with. Use git_overview.");
        return diff.trim()
          ? diff.length > 24_000
            ? `${diff.slice(0, 24_000)}\n(${diff.length - 24_000} more characters; ask for one file)`
            : diff
          : "Nothing has changed since the request.";
      },
    },
  ],
};
