// Pass files through the machine's serial port. Neither Windows nor Linux ever
// mounts the other's disk. Only the files a task can use are sent to its machine.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { TextDecoder } from "node:util";
import { entry } from "./linux-windows-vm.mjs";
import { Folder, No } from "./reach.mjs";

const MAX = 128 * 1024 * 1024;
const MAX_FILES = 30_000;
const PRIVATE = /^(?:\.git|\.codex|\.agents|node_modules)$/i;
const simple = (name) => name.normalize("NFC").toLowerCase();
const hash = (data) => createHash("sha256").update(data).digest("hex");
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// Backslashes, streams, short Windows names and names ending with a dot or
// space can all make a file on Windows stand for something else.
const allowed = (name) =>
  name
    .split("/")
    .every((part) => part && !PRIVATE.test(part) && !/[\\:"<>|?*\x00-\x1f]|[. ]$|~\d+(?:\.|$)/.test(part));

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

/** Read the whole reply before applying anything. No links, special files or partial copies. */
export function unpack(bytes, before = new Map()) {
  const files = new Map();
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
    const raw = utf8.decode(bytes.subarray(at + 110, end - 1));
    if (raw === "TRAILER!!!") {
      if (length || bytes.subarray(start).some((byte) => byte !== 0)) break;
      return files;
    }
    const name = raw.replace(/^\.\//, "");
    const type = field(1) & 0o170000;
    const key = simple(name);
    const old = originals.get(key);
    if (seen.has(key) || (old && name !== old))
      throw new No(`Two files have the same Windows name: "${name}".`);
    seen.add(key);
    if (!allowed(name)) throw new No(`Linux cannot copy "${name}" to Windows.`);
    if (type === 0o100000 && field(4) === 1) files.set(name, bytes.subarray(start, start + length));
    else if (old || type !== 0o040000) throw new No(`"${name}" is a link or changed its kind in Linux.`);
    at = align(start + length);
    checkSize(files.size, at);
  }
  throw new No("The copy from Linux is incomplete.");
}

export class Work {
  #folder;
  #before = new Map();
  #readOnly;

  constructor(cwd, denied, readOnly) {
    this.#folder = new Folder(cwd, { denied });
    this.#readOnly = readOnly;
  }

  async send(vm) {
    const items = [];
    const before = new Map();
    let size = 0;
    for await (const { name } of this.#folder.files({
      max: MAX_FILES + 1,
      skip: new Set(["node_modules", ".git", ".agents", ".codex"]),
    })) {
      if (!allowed(name)) continue;
      this.#folder.place(name);
      const file = this.#folder.read(name, { max: MAX + 1 });
      size += file.size;
      checkSize(before.size + 1, size);
      const digest = hash(file.bytes);
      if (this.#before.get(name) !== digest) items.push([name, file.bytes]);
      before.set(name, digest);
    }
    const removed = [...this.#before.keys()].filter((name) => !before.has(name));
    if (removed.length) {
      const erase = "cd /work && xargs -0 rm -f --";
      await vm.must(this.#readOnly ? erase : worker(erase), Buffer.from(removed.join("\0") + "\0"));
    }
    if (items.length) {
      const extract = "cd /work && cpio -idu";
      await vm.must(this.#readOnly ? extract : worker(extract), archive(items));
    }
    this.#before = before;
  }

  async receive(vm, mayWrite = () => true) {
    if (this.#readOnly) return [];
    const script =
      "set -o pipefail; cd /work && find . -mindepth 1 \\( -iname .git -o -iname .codex -o -iname .agents -o -iname node_modules \\) -prune -o -print0 | cpio -o -0 -H newc 2>/dev/null";
    const files = unpack(await vm.must(worker(script)), this.#before);
    if (!mayWrite()) throw new No("The task's access changed, so no Linux files were copied back.");
    const after = new Map();
    const changes = [];
    const kept = [];
    for (const [name, data] of files) {
      const digest = hash(data);
      after.set(name, digest);
      if (this.#before.get(name) !== digest) changes.push([name, data]);
    }
    for (const name of this.#before.keys()) if (!files.has(name)) changes.push([name]);
    for (const [name] of changes) this.#folder.place(name);
    for (const [name, data] of changes) {
      const place = this.#folder.place(name);
      const was = this.#before.get(name);
      if (was ? !place.exists || hash(this.#folder.read(name, { max: MAX }).bytes) !== was : place.exists) {
        kept.push(`"${name}" changed on Windows meanwhile. I kept your copy.`);
        continue;
      }
      if (data) this.#folder.write(name, data, { isNew: !was });
      else fs.unlinkSync(place.file);
    }
    this.#before = after;
    return kept;
  }
}

export const quote = (text) => "'" + String(text).replaceAll("'", "'\\''") + "'";
export const worker = (command) => 'su worker -s "$(command -v bash || command -v sh)" -c ' + quote(command);
