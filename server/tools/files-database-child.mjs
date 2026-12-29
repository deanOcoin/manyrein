// Runs one question on a copy of a database in a process of its own. A question
// without an end, or a database made to break SQLite, then harms nobody.
import { DatabaseSync } from "node:sqlite";

const LONGEST = 400; // characters of one cell
const ENOUGH = 100_000; // characters of one answer
const COLUMNS = 100; // that are named for one table
const MEMORY = 400 << 20;
const COUNTING = 6000; // ms for counting rows

const cell = (value) => {
  if (value === null) return "NULL";
  if (value instanceof Uint8Array) {
    const bytes = Buffer.from(value.buffer, value.byteOffset, Math.min(value.length, 24));
    return `(${value.length} bytes: ${bytes.toString("hex")}${value.length > 24 ? "…" : ""})`;
  }
  const text = String(value);
  return text.length > LONGEST ? `${text.slice(0, LONGEST)}… (${text.length} characters)` : text;
};
const quoted = (name) => `"${name.replaceAll('"', '""')}"`;

/** Tables with their columns and how many rows they have. */
function overview(db, most) {
  const until = Date.now() + COUNTING;
  const objects = db
    .prepare("SELECT type, name, tbl_name AS parent, sql FROM sqlite_schema ORDER BY rowid LIMIT 5000")
    .all();
  const tables = objects.filter(({ type, name }) => type === "table" && !/^sqlite_(?!sequence)/.test(name));
  const described = tables.slice(0, most).map(({ name }) => {
    const table = { name, columns: [], rows: undefined };
    try {
      const columns = db.prepare(`PRAGMA table_xinfo(${quoted(name)})`).all();
      table.columns = columns
        .slice(0, COLUMNS)
        .map(
          (column) =>
            `${cell(column.name)}${column.type ? ` ${cell(column.type)}` : ""}${column.pk ? " key" : ""}`,
        );
      if (columns.length > COLUMNS) table.columns.push(`… ${columns.length - COLUMNS} more`);
      if (Date.now() < until)
        table.rows = Number(db.prepare(`SELECT count(*) AS n FROM ${quoted(name)}`).get().n);
    } catch (error) {
      table.why = error.message;
    }
    return table;
  });
  const single = (pragma) => Object.values(db.prepare(`PRAGMA ${pragma}`).get() ?? {})[0];
  return {
    tables: described,
    total: tables.length,
    others: objects
      .filter(({ type }) => type === "view" || type === "trigger")
      .slice(0, 60)
      .map(({ type, name, sql }) => `${type} ${name}: ${cell((sql ?? "").replace(/\s+/g, " "))}`),
    indexes: objects.filter(({ type }) => type === "index").length,
    facts: Object.fromEntries(
      ["user_version", "application_id", "freelist_count", "page_size", "page_count", "encoding"].map(
        (name) => [name, String(single(name) ?? "")],
      ),
    ),
  };
}

function answer(db, sql, most) {
  const statement = db.prepare(sql);
  statement.setReadBigInts(true); // large numbers would be an error otherwise
  statement.setReturnArrays?.(true);
  const columns = statement.columns?.().map(({ name }) => cell(name));
  const rows = [];
  let size = 0;
  for (const row of statement.iterate()) {
    if (rows.length === most || size > ENOUGH)
      return { columns: columns ?? Object.keys(row).map(cell), rows, more: true };
    rows.push((Array.isArray(row) ? row : Object.values(row)).map(cell));
    size += rows.at(-1).reduce((sum, text) => sum + text.length, 0);
  }
  return { columns: columns ?? [], rows };
}

process.once("message", ({ file, sql, most }) => {
  let result;
  try {
    const db = new DatabaseSync(file, {
      readOnly: true,
      allowExtension: false,
      enableDoubleQuotedStringLiterals: false,
      defensive: true,
    });
    for (const rule of [
      "trusted_schema = OFF",
      "cell_size_check = ON",
      "mmap_size = 0",
      "query_only = ON",
      "temp_store = MEMORY",
      `hard_heap_limit = ${MEMORY}`,
    ])
      db.exec(`PRAGMA ${rule}`);
    result = sql ? answer(db, sql, most) : overview(db, most);
  } catch (error) {
    result = { error: error.message };
  }
  process.send(result, () => process.exit());
});
