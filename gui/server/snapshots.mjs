// Checkpoints of a project folder, kept in a separate git store under the app's
// own data folder. The user's repository, index and branches are never touched,
// and folders that are not git repositories work just the same.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const TIMEOUT = 60_000;
const SKIP = ["node_modules", ".venv", "venv", ".next", "__pycache__", ".git", "*.sqlite-wal"];

/** Where the checkpoints of one folder are kept. */
export const storeOf = (dir, cwd) => path.join(dir, `${createHash("sha256").update(cwd).digest("hex").slice(0, 16)}.git`);

export class Snapshots {
  #dir;
  #ready = new Map(); // folder -> promise of its store

  constructor(dir) {
    this.#dir = dir;
  }

  get #env() {
    // No hooks, filters or signing from the user's own git settings.
    return { PATH: process.env.PATH, HOME: this.#dir, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "checkpoint", GIT_AUTHOR_EMAIL: "checkpoint@localhost", GIT_COMMITTER_NAME: "checkpoint", GIT_COMMITTER_EMAIL: "checkpoint@localhost" };
  }

  async #git(cwd, ...args) {
    return this.#run(await this.#store(cwd), cwd, args);
  }

  async #run(store, cwd, args, { input = "", env } = {}) {
    const job = run("git", [`--git-dir=${store}`, `--work-tree=${cwd}`, ...args], { cwd, timeout: TIMEOUT, maxBuffer: 256 * 1024 * 1024, env: { ...this.#env, ...env } });
    job.child.stdin.on("error", () => {}); // git's own error is reported below
    job.child.stdin.end(input);
    return (await job).stdout;
  }

  /**
   * Stages the folder as it is now. Not with `git add`: where the folder holds
   * another repository, git would run inside it and obey its .git/config, which
   * a sandboxed command can write. That runs code outside the sandbox.
   */
  async #stage(cwd) {
    const store = await this.#store(cwd);
    // Cargo marks its output, which can be gigabytes. Any other folder may hold source, unless .gitignore lists it.
    const output = fs.existsSync(path.join(cwd, "target/CACHEDIR.TAG")) ? ["/target"] : [];
    fs.writeFileSync(path.join(store, "info/exclude"), [...SKIP, ...output].join("\n"));
    const empty = { GIT_INDEX_FILE: path.join(store, "no-index") }; // so every file counts as new
    const list = async (dir) => {
      const found = await this.#run(store, dir, ["ls-files", "-oz", "--exclude-standard"], { env: empty });
      const files = [];
      for (const name of found.split("\0").filter(Boolean)) {
        if (!name.endsWith("/")) files.push(name);
        else for (const inner of await list(path.join(dir, name))) files.push(name + inner);
      }
      return files;
    };
    const known = (await this.#git(cwd, "ls-files", "-z")).split("\0").filter(Boolean);
    // git refuses to look at files whose folder has since become a link.
    const folders = new Map([[".", true]]);
    const isFolder = (dir) => {
      if (!folders.has(dir)) folders.set(dir, isFolder(path.dirname(dir)) && fs.lstatSync(path.join(cwd, dir), { throwIfNoEntry: false })?.isDirectory());
      return folders.get(dir);
    };
    const [kept, gone] = [known.filter((name) => isFolder(path.dirname(name))), known.filter((name) => !isFolder(path.dirname(name)))];
    if (gone.length) await this.#run(store, cwd, ["update-index", "-z", "--force-remove", "--stdin"], { input: gone.join("\0") });
    const files = new Set([...kept, ...(await list(cwd))]);
    for (;;) {
      try {
        return await this.#run(store, cwd, ["update-index", "-z", "--add", "--remove", "--replace", "--stdin"], { input: [...files].join("\0") });
      } catch (error) {
        // One file nobody may read is no reason to go without a checkpoint.
        const locked = error.stderr?.match(/^error: open\("(.+)"\): (?:Permission denied|Operation not permitted)/m)?.[1];
        if (!files.delete(locked)) throw error;
      }
    }
  }

  #store(cwd) {
    if (!this.#ready.has(cwd)) {
      const store = storeOf(this.#dir, cwd);
      const create = async () => {
        await run("git", ["init", "--quiet", "--bare", store], { env: this.#env });
        // Keep the exact bytes, whatever line endings the project asks git for.
        fs.writeFileSync(path.join(store, "info/attributes"), "* -text !filter !ident !working-tree-encoding\n");
        return store;
      };
      this.#ready.set(cwd, fs.existsSync(store) ? Promise.resolve(store) : create());
    }
    return this.#ready.get(cwd);
  }

  /** Records the folder as it is now and returns an id for that moment. */
  async take(cwd) {
    await this.#stage(cwd);
    const tree = (await this.#git(cwd, "write-tree")).trim();
    // A commit keeps the tree from being garbage collected.
    const commit = (await this.#git(cwd, "commit-tree", tree, "-m", "checkpoint")).trim();
    await this.#git(cwd, "update-ref", `refs/checkpoints/${commit}`, commit);
    return commit;
  }

  /** Everything that changed between two moments, however it was changed. Files go after "--". */
  diff(cwd, from, to, ...flags) {
    const only = flags.includes("--") ? flags.splice(flags.indexOf("--")) : [];
    return this.#git(cwd, "diff", "--no-ext-diff", "--no-color", ...flags, from, to, ...only);
  }

  /**
   * Brings the changes between two moments of one folder into another. The patch
   * stays a file, so text in any encoding survives. The other folder's own
   * repository is never opened: its settings could run code.
   */
  async transfer(cwd, from, before, after) {
    const patch = path.join(await this.#store(cwd), "patch");
    await this.#git(from, "diff", "--no-ext-diff", "--no-color", "--binary", `--output=${patch}`, before, after);
    await this.#git(cwd, "apply", "--whitespace=nowarn", patch);
  }

  /**
   * Puts files back as they were; files created since then are removed. With
   * `only`, other files stay as they are.
   */
  async restore(cwd, id, only) {
    await this.#stage(cwd);
    if (!only) return void (await this.#git(cwd, "read-tree", "-u", "--reset", id));
    const known = await this.#git(cwd, "diff", "--name-only", "--no-renames", "--cached", "-z", id);
    const wanted = new Set(only);
    const input = known.split("\0").filter((name) => wanted.has(name)).join("\0");
    if (!input) return;
    await this.#run(await this.#store(cwd), cwd, ["restore", `--source=${id}`, "--staged", "--worktree", "--pathspec-from-file=-", "--pathspec-file-nul"], { input, env: { GIT_LITERAL_PATHSPECS: "1" } });
  }
}

/**
 * The same jobs, each as one process inside walls: `exec(cwd, command)` runs it
 * there and gives back its output. One at a time per folder, because two tasks
 * can share one, and git allows only one change of an index at a time.
 */
export function walledSnapshots(dir, exec) {
  const busy = new Map(); // folder -> promise of the last job on it
  const job = (method, options = () => undefined) => (cwd, ...args) => {
    const start = () => exec(cwd, [process.execPath, import.meta.filename, dir, method, JSON.stringify([cwd, ...args])], options(...args));
    const next = (busy.get(cwd) ?? Promise.resolve()).then(start, start);
    busy.set(cwd, next.catch(() => {}));
    return next;
  };
  /** Packs stores that collected many small objects, each within its own walls. */
  const tidy = async () => {
    const gc = ["env", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1", "git", "--git-dir=.", "-c", "gc.autoDetach=false", "gc", "--auto", "--quiet"];
    for (const name of fs.readdirSync(dir)) {
      const some = path.join(dir, name, "objects/17"); // git, too, guesses from this one of 256 folders
      if (fs.existsSync(some) && fs.readdirSync(some).length > 26) await exec(path.join(dir, name), gc);
    }
  };
  const transfer = job("transfer", (from) => ({ read: [path.dirname(from), storeOf(dir, from)] }));
  return { take: job("take"), diff: job("diff"), transfer, restore: job("restore"), tidy };
}

if (process.argv[1] === import.meta.filename) {
  const [dir, method, args] = process.argv.slice(2);
  try {
    process.stdout.write((await new Snapshots(dir)[method](...JSON.parse(args))) ?? "");
  } catch (error) {
    process.stderr.write(error.stderr || error.message);
    process.exitCode = 1;
  }
}
