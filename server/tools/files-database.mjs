// Reads SQLite databases without changing them: a copy is opened read-only in a separate
// process that can be stopped at any time.
import { fork } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { No } from "../reach.mjs";
import { count, line, many, piecesOf, sizeText } from "./files-bytes.mjs";
import { kindOf } from "./files-kinds.mjs";

const MOST_BYTES = 500 << 20;
const MOST_ROWS = 200;
const MOST_TABLES = 80;
const MOST_TIME = 10_000;
const CHILD = path.join(import.meta.dirname, "files-database-child.mjs");

/** Removes strings, quoted names and comments from a statement, so that keywords inside them do not count. */
function bare(sql) {
  return sql.replace(
    /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g,
    (part) => (/^(?:--|\/\*)/.test(part) ? " " : "x"),
  );
}

const PRAGMAS =
  "table_info|table_xinfo|table_list|index_list|index_info|index_xinfo|foreign_key_list|foreign_key_check|database_list|collation_list|function_list|user_version|application_id|encoding|page_size|page_count|freelist_count|journal_mode|schema_version|auto_vacuum|integrity_check|quick_check|compile_options";

/**
 * Allows only a single read-only statement. The copy cannot be changed anyway, but this
 * gives a clear error message.
 */
export function checkSql(sql) {
  const text = bare(sql).trim().replace(/;\s*$/, "");
  if (text.includes(";")) throw new No("Only one statement at a time.");
  if (/^(?:select|with|values)\b/i.test(text)) {
    if (
      /\b(?:insert|update|delete|replace)\s+(?:or\s+\w+\s+)?(?:into|from|\w+\s+set)\b|\bdelete\s+from\b/i.test(
        text,
      )
    )
      throw new No("This tool only reads. Use SELECT.");
    return;
  }
  if (new RegExp(`^pragma\\s+(?:main\\.)?(?:${PRAGMAS})\\s*(?:\\([^)=]*\\))?$`, "i").test(text)) return;
  if (/^explain\s+(?:query\s+plan\s+)?(?:select|with)\b/i.test(text)) return;
  throw new No("This tool only reads. Use one SELECT, WITH or a statement like PRAGMA table_info(name).");
}

/** Sends a query to the child process and kills it if it takes too long. */
function ask(question, signal, time) {
  return new Promise((resolve, reject) => {
    // process.execPath may be Electron, which only behaves like Node with this variable.
    const env = {
      ELECTRON_RUN_AS_NODE: "1",
      ...(process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }),
    };
    const child = fork(CHILD, [], {
      execArgv: ["--no-warnings", "--max-old-space-size=256"],
      env,
      windowsHide: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const done = (finish, value) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      child.kill("SIGKILL");
      finish(value);
    };
    const stop = () => done(reject, signal.reason);
    const timer = setTimeout(
      () =>
        done(
          reject,
          new No(
            `That took longer than ${time / 1000} seconds and was stopped. Ask for less, for example with WHERE and LIMIT.`,
          ),
        ),
      time,
    );
    signal?.addEventListener("abort", stop, { once: true });
    child.once("message", (answer) => done(resolve, answer));
    child.once("error", (error) => done(reject, error));
    child.once("exit", () =>
      done(
        reject,
        new No(
          question.sql
            ? "That question ended the process that ran it, probably because its answer is too large. Ask for less."
            : "This database ended the process that opened it. It is damaged, perhaps on purpose.",
        ),
      ),
    );
    child.send(question);
  });
}

async function copy(source, file, pause) {
  const handle = fs.openSync(file, "wx", 0o600);
  try {
    for (const [, bytes] of piecesOf(source)) {
      fs.writeSync(handle, bytes);
      await pause();
    }
  } finally {
    fs.closeSync(handle);
  }
}

const showRow = (cells) => cells.map((cell) => line(cell, 420)).join(" | ");

/** `log`: the write-ahead log next to the database, which holds the latest changes. */
export async function describeDatabase(source, log, sql, { pause, signal, time = MOST_TIME }) {
  const kind = kindOf(source);
  if (kind.name !== "SQLite database")
    throw new No(
      source.size
        ? `This is not a SQLite database, but: ${kind.name}. If it should be one, it may be encrypted (SQLCipher); inspect_file shows its entropy.`
        : "This file is empty.",
    );
  if (source.size > MOST_BYTES)
    throw new No(
      `This database is larger than ${sizeText(MOST_BYTES)}. Use sqlite3 -readonly in the sandbox.`,
    );
  if (sql) checkSql(sql);
  const place = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "manyrein-db-"));
  try {
    const file = path.join(place, "copy.db");
    await copy(source, file, pause);
    if (log) await copy(log, `${file}-wal`, pause);
    const answer = await ask({ file, sql, most: sql ? MOST_ROWS : MOST_TABLES }, signal, time);
    if (answer.error)
      throw new No(
        `SQLite says: ${line(answer.error, 300)}${sql && /no such/.test(answer.error) ? ". Call it without sql to see the tables and columns." : ""}`,
      );
    const head = `${line(source.name, 120)}: SQLite database, ${sizeText(source.size)}${log ? `, with ${sizeText(log.size)} of newer changes from its -wal file` : ""}`;
    return sql ? rowsText(answer) : overviewText(head, answer);
  } finally {
    fs.rmSync(place, { recursive: true, force: true, maxRetries: 3 });
  }
}

function rowsText({ columns, rows, more }) {
  if (!rows.length) return "No rows.";
  return [
    columns.map((name) => line(name, 100)).join(" | "),
    ...rows.map(showRow),
    more
      ? `… more than ${count(rows.length)} rows. Use LIMIT and OFFSET, or count them with count(*).`
      : many(rows.length, "row"),
  ].join("\n");
}

function overviewText(head, { tables, total, others, indexes, facts }) {
  const free = Number(facts.freelist_count);
  return [
    head,
    `Tables (${count(total)}):\n${tables.map(({ name, columns, rows, why }) => `${line(name, 100)} (${rows === undefined ? (why ? `cannot be read: ${line(why, 100)}` : "not counted, there was no time") : many(rows, "row")}): ${columns.map((column) => line(column, 80)).join(", ")}`).join("\n")}${total > tables.length ? `\n… ${count(total - tables.length)} more. List them with: SELECT name FROM sqlite_schema` : ""}`,
    others.length ? `Views and triggers:\n${others.map((text) => line(text, 500)).join("\n")}` : undefined,
    [
      `Indexes: ${count(indexes)}`,
      `Version numbers: user_version ${facts.user_version}, application_id ${facts.application_id}`,
      free
        ? `${many(free, "page")} (${sizeText(free * Number(facts.page_size))}) free: deleted rows may still be in there. find_strings can show them.`
        : undefined,
    ]
      .filter(Boolean)
      .join("\n"),
    "Read rows with sql, for example: SELECT * FROM table LIMIT 20",
  ]
    .filter(Boolean)
    .join("\n\n");
}
