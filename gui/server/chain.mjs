// A log in which every entry carries the hash of the one before it, so an entry
// that was changed or taken out later shows. It cannot prove who wrote it.
import { createHash } from "node:crypto";

export const sha256 = (text) => createHash("sha256").update(text).digest("hex");

export class Chain {
  #store;
  #file;
  #tail; // hash of the newest entry, once it is known

  constructor(store, file) {
    this.#store = store;
    this.#file = file;
  }

  entries() {
    return this.#store.lines(this.#file);
  }

  add(entry) {
    const previous = (this.#tail ??= this.entries().at(-1)?.hash ?? "");
    const whole = { ...entry, previous };
    whole.hash = this.#tail = sha256(JSON.stringify(whole));
    this.#store.append(this.#file, whole);
    return whole;
  }

  /** Index of the first entry that was changed or removed, or -1. */
  broken(entries = this.entries()) {
    let before = "";
    return entries.findIndex(({ hash, ...entry }) => {
      const intact = entry.previous === before && sha256(JSON.stringify(entry)) === hash;
      before = hash;
      return !intact;
    });
  }
}
