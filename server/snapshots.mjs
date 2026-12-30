// Checkpoints of a project folder, kept in a separate git store in the app's own checkpoint
// folder. The user's repository, index and branches are never touched, and folders that are
// not git repositories work just the same.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { gitForWindows } from "./git.mjs";

const run = promisify(execFile);
const TIMEOUT = 60_000;
const SKIP = ["node_modules", ".venv", "venv", ".next", "__pycache__", ".git", "*.sqlite-wal"];

const DAY = 86_400;
const KEEP_DAYS = 30;
const git = process.platform === "win32" ? gitForWindows()?.git : "git";

/** git can write right through a Windows junction that has replaced a folder. */
function checkLinks(cwd, names) {
  const checked = new Set();
  for (const name of names.split("\0").filter(Boolean)) {
    let file = cwd;
    for (const part of name.split("/")) {
      file = path.join(file, part);
      if (checked.has(file)) continue;
      const info = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!info) break;
      if (info.isSymbolicLink() || (info.isFile() && info.nlink > 1))
        throw new Error(`"${name}" goes through a link. Move the link first.`);
      checked.add(file);
    }
  }
}

/** Path of the git store for one folder. */
export const storeOf = (dir, cwd) =>
  path.join(dir, `${createHash("sha256").update(cwd).digest("hex").slice(0, 16)}.git`);

export class Snapshots {
  #dir;
  #ready = new Map(); // folder -> promise of its store

  constructor(dir) {
    this.#dir = dir;
  }

  get #env() {
    // Ignore hooks, filters and signing from the user's own git settings.
    return {
      PATH: process.env.PATH,
      HOME: this.#dir,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.hooksPath",
      GIT_CONFIG_VALUE_0: "/dev/null",
      GIT_AUTHOR_NAME: "checkpoint",
      GIT_AUTHOR_EMAIL: "checkpoint@localhost",
      GIT_COMMITTER_NAME: "checkpoint",
      GIT_COMMITTER_EMAIL: "checkpoint@localhost",
    };
  }

  async #git(cwd, ...args) {
    return this.#run(await this.#store(cwd), cwd, args);
  }

  async #run(store, cwd, args, { input = "", env, timeout = TIMEOUT } = {}) {
    if (!git) throw new Error("git is not installed");
    const job = run(git, [`--git-dir=${store}`, `--work-tree=${cwd}`, ...args], {
      cwd,
      windowsHide: true,
      timeout,
      maxBuffer: 256 * 1024 * 1024,
      env: { ...this.#env, ...env },
    });
    job.child.stdin.on("error", () => {}); // git's own error is reported below
    job.child.stdin.end(input);
    const { stdout } = await job.catch((error) => {
      throw /bad object|unknown revision/.test(error.stderr)
        ? new Error(`Checkpoints are kept for ${KEEP_DAYS} days, and this one is older.`)
        : error;
    });
    return stdout;
  }

  /**
   * git ls-files walks right through Windows junctions, even into another project.
   * Give git only regular files and let it decide which ones .gitignore leaves out.
   */
  async #windowsFiles(cwd, store, output, ignored, links) {
    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(path.join(cwd, dir), { withFileTypes: true })) {
        const name = dir + entry.name;
        if (entry.isDirectory()) {
          if (SKIP.includes(entry.name.toLowerCase()) || output.includes("/" + name))
            ignored.push(name + "/");
          else walk(name + "/");
        } else if (
          entry.isFile() &&
          fs.lstatSync(path.join(cwd, name), { throwIfNoEntry: false })?.nlink === 1
        ) {
          files.push(name);
        } else {
          links.add(name);
          ignored.push(name);
        }
      }
    };
    walk("");
    if (!files.length) return [];
    const left = await this.#run(store, cwd, ["check-ignore", "--no-index", "-z", "--stdin"], {
      input: files.join("\0") + "\0",
    }).catch((error) => {
      if (error.code === 1) return ""; // nothing ignored
      throw error;
    });
    const skip = new Set(left.split("\0").filter(Boolean));
    for (const name of skip) ignored.push(name);
    return files.filter((name) => !skip.has(name));
  }

  /**
   * Stages the current state of the folder. This does not use `git add`: if the folder
   * contains another repository, git would run inside it and obey its .git/config, which a
   * sandboxed command can write. That would run code outside the sandbox.
   *
   * Files that the project ignored at checkpoint `since` are left out, even if a new
   * .gitignore no longer ignores them, because they existed all along. -> what is left out now
   */
  async #stage(cwd, since) {
    const store = await this.#store(cwd);
    // Cargo marks its output folder, which can be gigabytes. Any other "target" folder may
    // contain source code, unless .gitignore lists it.
    const output = fs.existsSync(path.join(cwd, "target/CACHEDIR.TAG")) ? ["/target"] : [];
    fs.writeFileSync(path.join(store, "info/exclude"), [...SKIP, ...output].join("\n"));
    const empty = { GIT_INDEX_FILE: path.join(store, "no-index") }; // so every file counts as new
    const hidden = new Set(since && JSON.parse(await this.#git(cwd, "log", "-1", "--format=%b", since)));
    const isHidden = (name) =>
      hidden.has(name) ||
      name.split("/").some((_, n, parts) => n > 0 && hidden.has(`${parts.slice(0, n).join("/")}/`));
    const ignored = [];
    const list = async (dir, at = "") => {
      const names = async (...flags) =>
        (await this.#run(store, dir, ["ls-files", "-oz", "--exclude-standard", ...flags], { env: empty }))
          .split("\0")
          .filter(Boolean);
      for (const name of await names("-i", "--directory")) ignored.push(at + name);
      const files = [];
      for (const name of await names()) {
        if (name.endsWith("/")) files.push(...(await list(path.join(dir, name), at + name)));
        else files.push(at + name);
      }
      return files;
    };
    const links = new Set();
    const found =
      process.platform === "win32"
        ? await this.#windowsFiles(cwd, store, output, ignored, links)
        : await list(cwd);
    const known = (await this.#git(cwd, "ls-files", "-z")).split("\0").filter(Boolean);
    // git refuses files whose parent folder has been replaced by a symlink.
    const folders = new Map([[".", true]]);
    const isFolder = (dir) => {
      if (!folders.has(dir))
        folders.set(
          dir,
          isFolder(path.dirname(dir)) &&
            fs.lstatSync(path.join(cwd, dir), { throwIfNoEntry: false })?.isDirectory(),
        );
      return folders.get(dir);
    };
    const stays = (name) => isFolder(path.dirname(name)) && !links.has(name) && !isHidden(name);
    const [kept, gone] = [known.filter(stays), known.filter((name) => !stays(name))];
    if (gone.length)
      await this.#run(store, cwd, ["update-index", "-z", "--force-remove", "--stdin"], {
        input: gone.join("\0"),
      });
    const files = new Set([...kept, ...found.filter((name) => !isHidden(name))]);
    for (;;) {
      try {
        await this.#run(store, cwd, ["update-index", "-z", "--add", "--remove", "--replace", "--stdin"], {
          input: [...files].join("\0"),
        });
        return [...new Set([...ignored, ...hidden])];
      } catch (error) {
        // Skip a file that cannot be read, instead of failing the whole checkpoint.
        const locked = error.stderr?.match(
          /^error: open\("(.+)"\): (?:Permission denied|Operation not permitted)/m,
        )?.[1];
        if (!files.delete(locked)) throw error;
      }
    }
  }

  #store(cwd) {
    if (!this.#ready.has(cwd)) {
      const store = storeOf(this.#dir, cwd);
      const create = async () => {
        if (!git) throw new Error("git is not installed");
        await run(git, ["init", "--quiet", "--bare", store], { env: this.#env, windowsHide: true });
        // Keep the exact bytes, whatever line endings the project configures for git.
        fs.writeFileSync(
          path.join(store, "info/attributes"),
          "* -text !filter !ident !working-tree-encoding\n",
        );
        return store;
      };
      this.#ready.set(cwd, fs.existsSync(path.join(store, "HEAD")) ? Promise.resolve(store) : create());
    }
    return this.#ready.get(cwd);
  }

  /** Keep recent objects too, because a request may be writing them right now. */
  async tidy(store) {
    const old = Math.floor(Date.now() / 1000) - KEEP_DAYS * DAY;
    const refs = await this.#run(store, store, [
      "for-each-ref",
      "--format=%(committerdate:unix) %(refname)",
      "refs/checkpoints",
    ]);
    const input = refs
      .split("\n")
      .map((line) => line.split(" "))
      .filter(([at, ref]) => ref && Number(at) < old)
      .map(([, ref]) => `delete ${ref}\n`)
      .join("");
    if (input) await this.#run(store, store, ["update-ref", "--stdin"], { input });
    await this.#run(store, store, ["-c", "gc.autoDetach=false", "gc", "--quiet", "--prune=1.hour.ago"], {
      timeout: 600_000,
    });
    fs.writeFileSync(path.join(store, "tidied"), "");
  }

  /**
   * Records the current state of the folder and returns its checkpoint id. Pass `since` if the
   * result will be compared with that checkpoint.
   */
  async take(cwd, since) {
    const left = await this.#stage(cwd, since);
    const tree = (await this.#git(cwd, "write-tree")).trim();
    // The commit protects the tree from garbage collection, and its message lists what was left
    // out.
    const input = `checkpoint\n\n${JSON.stringify(left)}`;
    const commit = (
      await this.#run(await this.#store(cwd), cwd, ["commit-tree", tree, "-F", "-"], { input })
    ).trim();
    await this.#git(cwd, "update-ref", `refs/checkpoints/${commit}`, commit);
    return commit;
  }

  /** Diff of everything that changed between two checkpoints. File names go after "--". */
  diff(cwd, from, to, ...flags) {
    const only = flags.includes("--") ? flags.splice(flags.indexOf("--")) : [];
    return this.#git(cwd, "diff", "--no-ext-diff", "--no-color", ...flags, from, to, ...only);
  }

  /**
   * Applies the changes between two checkpoints of one folder to another. The patch stays a
   * file, so text in any encoding survives. The other folder's own repository is never opened,
   * because its settings could run code.
   */
  async transfer(cwd, from, before, after) {
    const patch = path.join(await this.#store(cwd), "patch");
    await this.#git(
      from,
      "diff",
      "--no-ext-diff",
      "--no-color",
      "--binary",
      `--output=${patch}`,
      before,
      after,
    );
    if (process.platform === "win32")
      checkLinks(cwd, await this.diff(from, before, after, "--name-only", "--no-renames", "-z"));
    await this.#git(cwd, "apply", "--whitespace=nowarn", patch);
  }

  /**
   * Restores files from a checkpoint and removes files created since then. With `only`, all
   * other files stay as they are. It contains file names, or pairs of checkpoints that stand
   * for everything that changed between them.
   */
  async restore(cwd, id, only) {
    await this.#stage(cwd, id);
    const changed = () => this.#git(cwd, "diff", "--name-only", "--no-renames", "--cached", "-z", id);
    if (!only) {
      if (process.platform === "win32") checkLinks(cwd, await changed());
      return void (await this.#git(cwd, "read-tree", "-u", "--reset", id));
    }
    const known = await changed();
    const wanted = new Set(only.filter((entry) => typeof entry === "string"));
    for (const pair of only.filter(Array.isArray))
      for (const name of (await this.diff(cwd, ...pair, "--name-only", "--no-renames", "-z")).split("\0"))
        wanted.add(name);
    const input = known
      .split("\0")
      .filter((name) => wanted.has(name))
      .join("\0");
    if (!input) return;
    if (process.platform === "win32") checkLinks(cwd, input);
    await this.#run(
      await this.#store(cwd),
      cwd,
      [
        "restore",
        `--source=${id}`,
        "--staged",
        "--worktree",
        "--pathspec-from-file=-",
        "--pathspec-file-nul",
      ],
      { input, env: { GIT_LITERAL_PATHSPECS: "1" } },
    );
  }
}

/**
 * The same operations, each in its own sandboxed process: `exec(cwd, command)` runs the
 * command there and returns its output.
 */
export function walledSnapshots(dir, exec) {
  const job =
    (method, options = () => undefined) =>
    async (cwd, ...args) => {
      // Windows can only give the sandbox write access to a folder that already exists.
      if (method === "take" && process.platform === "win32")
        fs.mkdirSync(storeOf(dir, cwd), { recursive: true });
      const command = [process.execPath, import.meta.filename, dir, method, JSON.stringify([cwd, ...args])];
      if (method !== "diff" || process.platform !== "win32") return exec(cwd, command, options(...args));
      // The Windows sandbox cuts off long output. Keep the whole diff in the checkpoint
      // folder, where the project cannot change it.
      const file = path.join(storeOf(dir, cwd), `diff-${randomUUID()}`);
      try {
        await exec(cwd, [...command, file], options(...args));
        return fs.readFileSync(file, "utf8");
      } finally {
        fs.rmSync(file, { force: true });
      }
    };
  // Two tasks can share a folder, but git allows only one index change at a time.
  const busy = new Map(); // folder -> promise of the last change
  const oneByOne =
    (change) =>
    (cwd, ...args) => {
      const start = () => change(cwd, ...args);
      const next = (busy.get(cwd) ?? Promise.resolve()).then(start, start);
      busy.set(
        cwd,
        next.catch(() => {}),
      );
      return next;
    };
  /** Cleans up every store once a week, each in its own sandbox. */
  const tidy = async () => {
    for (const name of fs.readdirSync(dir).filter((entry) => entry.endsWith(".git"))) {
      const store = path.join(dir, name);
      const last = fs.statSync(path.join(store, "tidied"), { throwIfNoEntry: false })?.mtimeMs ?? 0;
      if (Date.now() - last <= 7 * DAY * 1000) continue;
      // Windows protects git's files in the project folder. Start in an empty folder
      // and give the helper write access to this one store.
      const cwd = process.platform === "win32" ? path.join(dir, "empty") : store;
      if (cwd !== store) fs.mkdirSync(cwd, { recursive: true });
      const command = [process.execPath, import.meta.filename, dir, "tidy", JSON.stringify([store])];
      await exec(cwd, command, { timeoutMs: 600_000, write: [store] }).catch(() => {}); // try again next time
    }
  };
  const transfer = job("transfer", (from) => ({ read: [path.dirname(from), storeOf(dir, from)] }));
  return {
    take: oneByOne(job("take")),
    diff: job("diff"),
    transfer: oneByOne(transfer),
    restore: oneByOne(job("restore")),
    tidy,
  };
}

if (process.argv[1] === import.meta.filename) {
  const [dir, method, args, file] = process.argv.slice(2);
  try {
    const output = (await new Snapshots(dir)[method](...JSON.parse(args))) ?? "";
    if (file) fs.writeFileSync(file, output, { flag: "wx" });
    else process.stdout.write(output);
  } catch (error) {
    process.stderr.write(error.stderr || error.message);
    process.exitCode = 1;
  }
}
