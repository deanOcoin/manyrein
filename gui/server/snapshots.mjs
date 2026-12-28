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
const SKIP = ["node_modules", ".venv", "venv", "target", "dist", "build", ".next", "__pycache__", ".git", "*.sqlite-wal"];

export class Snapshots {
  #dir;
  #ready = new Map(); // folder -> promise of its store

  constructor(dir) {
    this.#dir = dir;
  }

  async #git(cwd, ...args) {
    const store = await this.#store(cwd);
    const { stdout } = await run("git", [`--git-dir=${store}`, `--work-tree=${cwd}`, ...args], {
      cwd,
      timeout: TIMEOUT,
      maxBuffer: 64 * 1024 * 1024,
      env: {
        PATH: process.env.PATH,
        HOME: this.#dir, // no hooks, filters or signing from the user's config
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "checkpoint",
        GIT_AUTHOR_EMAIL: "checkpoint@localhost",
        GIT_COMMITTER_NAME: "checkpoint",
        GIT_COMMITTER_EMAIL: "checkpoint@localhost",
      },
    });
    return stdout;
  }

  #store(cwd) {
    if (!this.#ready.has(cwd)) {
      const name = createHash("sha256").update(cwd).digest("hex").slice(0, 16);
      const store = path.join(this.#dir, `${name}.git`);
      const create = async () => {
        await run("git", ["init", "--quiet", "--bare", store]);
        fs.writeFileSync(path.join(store, "info/exclude"), SKIP.join("\n"));
        return store;
      };
      this.#ready.set(cwd, fs.existsSync(store) ? Promise.resolve(store) : create());
    }
    return this.#ready.get(cwd);
  }

  /** Records the folder as it is now and returns an id for that moment. */
  async take(cwd) {
    await this.#git(cwd, "add", "--all", ".");
    const tree = (await this.#git(cwd, "write-tree")).trim();
    // A commit keeps the tree from being garbage collected.
    const commit = (await this.#git(cwd, "commit-tree", tree, "-m", "checkpoint")).trim();
    await this.#git(cwd, "update-ref", `refs/checkpoints/${commit}`, commit);
    return commit;
  }

  /** Everything that changed between two moments, however it was changed. */
  diff(cwd, from, to, ...flags) {
    return this.#git(cwd, "diff", "--no-ext-diff", "--no-color", ...flags, from, to);
  }

  /** Puts files back as they were; files created since then are removed. */
  async restore(cwd, id) {
    await this.#git(cwd, "add", "--all", ".");
    await this.#git(cwd, "read-tree", "-u", "--reset", id);
  }
}
