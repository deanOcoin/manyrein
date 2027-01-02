// On Windows a Linux machine works on a copy of the project. Neither system ever opens the
// other's disk. Only the files a task can use are sent, and what changed comes back.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { TextDecoder } from "node:util";
import { entry } from "./linux-machine.mjs";
import { Folder, No, ambiguousName } from "./reach.mjs";

const MAX = 128 * 1024 * 1024;
const MAX_FILES = 30_000;
// What git, Codex and other programs trust, and packages that only fit the system they are for.
const OWN = [".git", ".codex", ".agents", "node_modules", ".venv", "venv", "__pycache__"];
const PRIVATE = new RegExp(`^(?:${OWN.join("|").replaceAll(".", "\\.")})$`, "i");
// The same folders as Folder.files() leaves out: those, and caches that say so themselves.
const FIND = `find . -ignore_readdir_race -mindepth 1 \\( ${OWN.map((name) => `-iname ${name}`).join(" -o ")} -o -type d -exec test -e '{}/CACHEDIR.TAG' \\; \\) -prune -o -print0`;
/** The list is complete before anything is read. Without a file in it, that file would look deleted. */
const PACK = `cd /work && list=$(mktemp) && ${FIND} >"$list" && cpio -o -0 -H newc --quiet <"$list" 2>/dev/null; code=$?; rm -f "$list"; exit $code`;
const MOST_NOTES = 8;
const simple = (name) => name.normalize("NFC").toLowerCase();
const hash = (data) => createHash("sha256").update(data).digest("hex");
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const nameOf = (bytes) => {
  try {
    return [utf8.decode(bytes), true];
  } catch {
    return [bytes.toString("latin1"), false]; // from an old archive, for example
  }
};

// Backslashes, streams, devices such as "con", short Windows names and names ending with a dot
// or space can all make a file on Windows stand for something else.
const allowed = (name) =>
  name
    .split("/")
    .every(
      (part) =>
        part &&
        !PRIVATE.test(part) &&
        !ambiguousName(part) &&
        !/[\\:"<>|?*\x00-\x1f]|[. ]$|~\d+(?:\.|$)/.test(part),
    );

function checkSize(count, size) {
  if (count > MAX_FILES || size > MAX)
    throw new No("Linux can copy up to 30,000 files and 128 MB. Choose a smaller project folder.");
}

export function archive(items) {
  const chunks = [];
  let inode = 1;
  for (const [name, data] of items) {
    const mode = data.subarray(0, 2).toString() === "#!" ? 0o100755 : 0o100644;
    chunks.push(...entry("./" + name, mode, data, inode++));
  }
  chunks.push(...entry("TRAILER!!!", 0, Buffer.alloc(0), inode));
  return Buffer.concat(chunks);
}

/**
 * Reads the whole reply before anything is applied, and refuses one that is not complete.
 * -> { files, left }; `left` says why a file stays in Linux: links, special files, and names
 * that stand for something else on Windows.
 */
export function unpack(bytes, before = new Map()) {
  const files = new Map();
  const left = new Map();
  const seen = new Set();
  const originals = new Map([...before.keys()].map((name) => [simple(name), name]));
  const align = (n) => Math.ceil(n / 4) * 4;
  let at = 0;
  while (at + 110 <= bytes.length && bytes.toString("ascii", at, at + 6) === "070701") {
    const field = (i) => parseInt(bytes.toString("ascii", at + 6 + 8 * i, at + 14 + 8 * i), 16);
    const length = field(6);
    const end = at + 110 + field(11);
    const start = align(end);
    if (!(end > at + 110 && start + length <= bytes.length && bytes[end - 1] === 0)) break;
    const [raw, isText] = nameOf(bytes.subarray(at + 110, end - 1));
    if (raw === "TRAILER!!!") {
      if (length || bytes.subarray(start).some((byte) => byte !== 0)) break;
      return { files, left };
    }
    const name = raw.replace(/^\.\//, "");
    const type = field(1) & 0o170000;
    const key = simple(name);
    const old = originals.get(key);
    if (seen.has(key) || (old && name !== old)) left.set(name, "Windows has a file with that name already");
    else if (!isText || !allowed(name)) left.set(name, "Windows cannot have that name");
    else if (type === 0o100000 && field(4) === 1) files.set(name, bytes.subarray(start, start + length));
    else if (type !== 0o040000) left.set(name, "it is a link or a special file");
    else if (old) left.set(name, "it is a folder there and a file here");
    seen.add(key);
    at = align(start + length);
    checkSize(files.size, at);
  }
  throw new No("The copy from Linux is incomplete.");
}

export class Copy {
  #folder;
  #before = new Map(); // name -> checksum, as both sides last had it
  #readOnly;
  #run;
  #turn = Promise.resolve();

  /**
   * `run(script, { input, isRoot })` runs a script in the machine, as root or as the user who
   * runs the commands, and returns its output as bytes. It throws if the script fails.
   */
  constructor(cwd, { denied = [], readOnly = false, run }) {
    this.#folder = new Folder(cwd, { denied });
    this.#readOnly = readOnly;
    this.#run = run;
  }

  /** Commands can run side by side, but only one at a time may move files. */
  #inTurn(work) {
    const mine = this.#turn.then(work);
    this.#turn = mine.catch(() => {});
    return mine;
  }

  /** Brings the copy up to date with the project. */
  send() {
    return this.#inTurn(() => this.#send());
  }

  /**
   * Brings back what changed in the copy. A file that you changed meanwhile stays as you have
   * it. -> what was left alone, for the model
   */
  receive(mayWrite = () => true) {
    return this.#inTurn(() => this.#receive(mayWrite));
  }

  async #send() {
    const items = [];
    const before = new Map();
    let size = 0;
    for await (const { name } of this.#folder.files({
      max: MAX_FILES + 1,
      skip: new Set(OWN),
    })) {
      if (!allowed(name)) continue;
      let file;
      try {
        this.#folder.place(name);
        file = this.#folder.read(name, { max: MAX + 1 });
      } catch (error) {
        if (!(error instanceof No) && !error.code) throw error;
        // Another program has it open. Linux keeps what it has.
        if (this.#before.has(name)) before.set(name, this.#before.get(name));
        continue;
      }
      size += file.size;
      checkSize(before.size + 1, size);
      const digest = hash(file.bytes);
      if (this.#before.get(name) !== digest) items.push([name, file.bytes]);
      before.set(name, digest);
    }
    const removed = [...this.#before.keys()].filter((name) => !before.has(name));
    const isRoot = this.#readOnly; // what belongs to root cannot be changed by the commands
    if (removed.length)
      await this.#run("cd /work && xargs -0 rm -f --", {
        isRoot,
        input: Buffer.from(`${removed.join("\0")}\0`),
      });
    if (items.length) await this.#run("cd /work && cpio -idu --quiet", { isRoot, input: archive(items) });
    this.#before = before;
  }

  async #receive(mayWrite) {
    if (this.#readOnly) return [];
    // As root, because a command may have closed a file to everybody else.
    const packed = await this.#run(PACK, { isRoot: true }).catch((error) => {
      throw error instanceof No ? error : new No(error.message); // what the command said still counts
    });
    const { files, left } = unpack(packed, this.#before);
    if (!mayWrite()) throw new No("The task's access changed, so no Linux files were copied back.");
    const after = new Map();
    const changes = [];
    const kept = [...left].map(([name, reason]) => `"${name}" stays in Linux: ${reason}`);
    for (const [name, data] of files) {
      const digest = hash(data);
      after.set(name, digest);
      if (this.#before.get(name) !== digest) changes.push([name, data]);
    }
    const here = new Set([...files.keys(), ...left.keys()].map(simple));
    for (const [name, digest] of this.#before) {
      if (files.has(name)) continue;
      if (here.has(simple(name)))
        after.set(name, digest); // something else has its name there
      else changes.push([name]);
    }
    for (const [name, data] of changes) {
      const was = this.#before.get(name);
      try {
        const place = this.#folder.place(name);
        if (was ? !place.exists || hash(this.#folder.read(name, { max: MAX }).bytes) !== was : place.exists)
          kept.push(`"${name}" changed on Windows meanwhile. I kept your copy.`);
        else if (data) this.#folder.write(name, data, { isNew: !was });
        else fs.unlinkSync(place.file);
      } catch (error) {
        if (!(error instanceof No) && !error.code) throw error;
        kept.push(`"${name}" stays in Linux: ${error.message}`);
        was ? after.set(name, was) : after.delete(name); // so that it is tried again
      }
    }
    this.#before = after;
    return kept.length > MOST_NOTES
      ? [...kept.slice(0, MOST_NOTES), `${kept.length - MOST_NOTES} more files were not copied`]
      : kept;
  }
}
