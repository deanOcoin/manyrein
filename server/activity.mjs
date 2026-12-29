// Everything that really happened on this computer, in one list: commands, file
// changes, tools, clicks, and who allowed them. It is worked out from what ran,
// never from what a model says it did.
import { plainCommand } from "../web/command.mjs";
import { Chain } from "./chain.mjs";
import { blank } from "./guards.mjs";

const SHOWN = 300; // entries in one answer
const LONGEST = 1500;

export const KINDS = ["command", "edit", "tool", "outside", "decision", "change"];

const monthOf = (at) => new Date(at).toLocaleDateString("sv").slice(0, 7); // YYYY-MM, local time

export class Activity {
  #app;
  #chains = new Map(); // month -> Chain
  #asked = new Map(); // item id -> who allowed it

  constructor(app) {
    this.#app = app;
  }

  #chain(month) {
    if (!this.#chains.has(month))
      this.#chains.set(month, new Chain(this.#app.store, `activity/${month}.jsonl`));
    return this.#chains.get(month);
  }

  /**
   * kind: "command"   a shell command
   *       "edit"      files that were changed
   *       "tool"      one of the app's tools, or an extra one
   *       "outside"   something outside the sandbox: your browser, screen or programs
   *       "decision"  something was allowed or refused, and by whom
   *       "change"    you changed what a task may do
   */
  add(task, lane, { kind, what, ok, by = lane?.model, ...more }) {
    if (task?.exact) return; // a check of a model in a practice folder
    const short = (text) => blank(this.#app.shield.mask(String(text)).slice(0, LONGEST));
    const entry = {
      at: Date.now(),
      task: task?.id,
      title: task?.title,
      kind,
      what: short(what),
      ...(ok !== undefined && { ok }),
      by,
      ...Object.fromEntries(
        Object.entries(more)
          .filter(([, value]) => value != null && value !== "")
          .map(([key, value]) => [key, typeof value === "string" ? short(value) : value]),
      ),
    };
    const saved = this.#chain(monthOf(entry.at)).add(entry);
    this.#app.emit("activity", { entry: saved });
  }

  /** Who allowed a call is known before its result is. */
  allowed(itemId, by) {
    this.#asked.set(itemId, by);
  }

  /** What the engine reports as done. */
  onItem(task, lane, item) {
    const allowedBy = this.#asked.get(item.id);
    this.#asked.delete(item.id);
    if (item.type === "commandExecution") {
      // One that was refused did nothing; the decision is in the list already.
      if (item.status !== "declined")
        this.add(task, lane, {
          kind: "command",
          what: plainCommand(item.command),
          ok: item.exitCode === 0,
          code: item.exitCode,
          ms: item.durationMs,
          allowedBy,
        });
    }
    if (item.type === "fileChange" && item.status !== "declined")
      this.add(task, lane, {
        kind: "edit",
        what: item.changes
          .map(({ path, kind }) => `${{ add: "new", delete: "deleted" }[kind?.type] ?? "changed"} ${path}`)
          .join("\n"),
        ok: item.status !== "failed",
        allowedBy,
      });
    if (item.type === "mcpToolCall")
      this.add(task, lane, {
        kind: "tool",
        what: `${item.server}: ${item.tool} ${JSON.stringify(item.arguments ?? {})}`,
        ok: item.status !== "failed",
        why: item.error?.message,
        ms: item.durationMs,
        allowedBy,
      });
  }

  /** `kind`, `query` and `taskId` narrow it down. Newest first; `before` is where the last answer ended. */
  list({ month = monthOf(Date.now()), kind, query = "", taskId, before = Infinity } = {}) {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("Unknown month.");
    const entries = this.#chain(month).entries();
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const fitting = entries.filter(
      (entry) =>
        entry.at < before &&
        (!kind || entry.kind === kind) &&
        (!taskId || entry.task === taskId) &&
        words.every((word) =>
          `${entry.what} ${entry.title ?? ""} ${entry.by ?? ""} ${entry.where ?? ""}`
            .toLowerCase()
            .includes(word),
        ),
    );
    return {
      month,
      months: this.#months(),
      total: entries.length,
      found: fitting.length,
      broken: this.#chain(month).broken(entries),
      entries: fitting.slice(-SHOWN).reverse(),
    };
  }

  #months() {
    const names = this.#app.store
      .names("activity")
      .flatMap((name) => name.match(/^(\d{4}-\d{2})\.jsonl$/)?.[1] ?? []);
    return [...new Set([...names, monthOf(Date.now())])].sort().reverse();
  }

  /** The whole month as it is on disk, for keeping elsewhere. */
  text(month) {
    return (
      this.list({ month }) &&
      this.#chain(month)
        .entries()
        .map((entry) => JSON.stringify(entry))
        .join("\n")
    );
  }
}
