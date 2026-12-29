// An append-only log in which every entry contains the hash of the previous one, so changed
// or removed entries can be detected. The number of entries is stored separately, because
// missing entries at the end would go unnoticed otherwise. It does not prove who wrote the
// log.
import { createHash } from "node:crypto";

export const sha256 = (text) => createHash("sha256").update(text).digest("hex");

export class Chain {
  #store;
  #file;
  #tail; // hash of the newest entry, once it is known
  #count;

  constructor(store, file) {
    this.#store = store;
    this.#file = file;
  }

  entries() {
    return this.#store.lines(this.#file);
  }

  add(entry) {
    if (this.#tail === undefined) {
      const entries = this.entries();
      [this.#tail, this.#count] = [entries.at(-1)?.hash ?? "", entries.length];
    }
    const whole = { ...entry, previous: this.#tail };
    whole.hash = sha256(JSON.stringify(whole));
    this.#store.append(this.#file, whole); // throws if the disk is full, and the log stays as it was
    this.#tail = whole.hash;
    this.#store.write(`${this.#file}.count`, ++this.#count);
    return whole;
  }

  /** Index of the first entry that was changed or removed, or -1. */
  broken(entries = this.entries()) {
    let before = "";
    const changed = entries.findIndex(({ hash, ...entry }) => {
      const intact = entry.previous === before && sha256(JSON.stringify(entry)) === hash;
      before = hash;
      return !intact;
    });
    if (changed >= 0) return changed;
    let count = 0;
    try {
      count = this.#store.read(`${this.#file}.count`, 0);
    } catch {
      // The count file can be damaged by a crash, which says nothing about the log.
    }
    return entries.length < count ? entries.length : -1;
  }
}
