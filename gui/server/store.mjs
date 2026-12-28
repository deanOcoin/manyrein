// Small files under one private folder. Nothing here is ever sent anywhere.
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
      // Never overwrite data we could not understand.
      throw new Error(`${this.path(name)} is damaged: ${error.message}`);
    }
  }

  /** Written to a temporary file first, so a crash never leaves half a file. */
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
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    // A crash can cut the last line short; the next one must not be glued to it.
    const isCut = !this.#whole.has(file) && fs.existsSync(file) && !fs.readFileSync(file, "utf8").endsWith("\n") && fs.statSync(file).size > 0;
    this.#whole.add(file);
    fs.appendFileSync(file, `${isCut ? "\n" : ""}${JSON.stringify(entry)}\n`, { mode: 0o600 });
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
        return []; // a line cut short by a crash
      }
    });
  }

  remove(name) {
    fs.rmSync(this.path(name), { recursive: true, force: true });
  }
}
