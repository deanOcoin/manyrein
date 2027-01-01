// JSON files in one private folder. Nothing here is ever sent anywhere.
import fs from "node:fs";
import path from "node:path";

export class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  path(...parts) {
    return path.join(this.dir, ...parts);
  }

  read(name, fallback) {
    try {
      return JSON.parse(fs.readFileSync(this.path(name), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return fallback;
      // Never overwrite data that could not be read.
      throw new Error(`${this.path(name)} is damaged: ${error.message}`);
    }
  }

  /** Writes to a temporary file first, so a crash never leaves half a file. */
  write(name, value) {
    const file = this.path(name);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 1), {
      mode: 0o600,
    });
    fs.renameSync(`${file}.tmp`, file);
  }

  #whole = new Set(); // files known to end with a complete line

  append(name, entry) {
    const file = this.path(name);
    // A crash can cut off the last line, and the next entry must not be appended to it.
    let start = "";
    if (!this.#whole.has(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      if (this.#isCut(file)) start = "\n";
    }
    try {
      fs.appendFileSync(file, `${start}${JSON.stringify(entry)}\n`, { mode: 0o600 });
      this.#whole.add(file);
    } catch (error) {
      // A full disk can leave half a line even without restarting the app.
      this.#whole.delete(file);
      throw error;
    }
  }

  /** Whether the last line is incomplete. Reads only the last byte, because a log can be large. */
  #isCut(file) {
    const { size } = fs.statSync(file, { throwIfNoEntry: false }) ?? { size: 0 };
    if (!size) return false;
    const handle = fs.openSync(file, "r");
    const last = Buffer.alloc(1);
    try {
      fs.readSync(handle, last, 0, 1, size - 1);
      return last[0] !== 10;
    } finally {
      fs.closeSync(handle);
    }
  }

  names(dir) {
    return fs.existsSync(this.path(dir)) ? fs.readdirSync(this.path(dir)) : [];
  }

  lines(name) {
    let text;
    try {
      text = fs.readFileSync(this.path(name), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
    return text.split("\n").flatMap((line) => {
      try {
        return line ? [JSON.parse(line)] : [];
      } catch {
        return []; // skip a line that was cut off by a crash
      }
    });
  }

  remove(name) {
    this.#whole.clear(); // the folder of such a file may be removed too
    fs.rmSync(this.path(name), { recursive: true, force: true });
  }
}
