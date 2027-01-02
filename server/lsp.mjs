// Language servers: exact definitions, references, types and problems, if one is installed.
// They run in the same sandbox as the commands of a task, because some of them run a
// project's own build scripts.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { No } from "./reach.mjs";

const START_LIMIT = 40_000; // a large project takes a while to load
const ANSWER_LIMIT = 30_000;
const IDLE = 10 * 60_000;

/** File extensions, the programs to try in order, and how to install one. */
const SERVERS = [
  {
    id: "typescript",
    ends: {
      ".ts": "typescript",
      ".tsx": "typescriptreact",
      ".mts": "typescript",
      ".cts": "typescript",
      ".js": "javascript",
      ".jsx": "javascriptreact",
      ".mjs": "javascript",
      ".cjs": "javascript",
    },
    try: [
      "node_modules/.bin/typescript-language-server --stdio",
      "typescript-language-server --stdio",
      "vtsls --stdio",
      "node_modules/.bin/tsgo --lsp --stdio",
    ],
    get: "npm install -g typescript typescript-language-server",
  },
  {
    id: "python",
    ends: { ".py": "python", ".pyi": "python" },
    try: [
      "basedpyright-langserver --stdio",
      "pyright-langserver --stdio",
      ".venv/bin/pyright-langserver --stdio",
      "pylsp",
      "jedi-language-server",
    ],
    get: "npm install -g pyright",
  },
  { id: "go", ends: { ".go": "go" }, try: ["gopls"], get: "go install golang.org/x/tools/gopls@latest" },
  { id: "rust", ends: { ".rs": "rust" }, try: ["rust-analyzer"], get: "rustup component add rust-analyzer" },
  {
    id: "c",
    ends: {
      ".c": "c",
      ".h": "c",
      ".cpp": "cpp",
      ".cc": "cpp",
      ".cxx": "cpp",
      ".hpp": "cpp",
      ".hh": "cpp",
      ".m": "objective-c",
      ".mm": "objective-cpp",
    },
    try: ["clangd --background-index=false", "xcrun clangd --background-index=false"],
    get:
      process.platform === "win32"
        ? "install clangd and put it on PATH"
        : "xcode-select --install, or brew install llvm",
    onlyOpen: true, // it knows no other files, because its index would leave a folder in the project
  },
  { id: "swift", ends: { ".swift": "swift" }, try: ["sourcekit-lsp", "xcrun sourcekit-lsp"], get: "Xcode" },
  { id: "java", ends: { ".java": "java" }, try: ["jdtls"], get: "brew install jdtls" },
  {
    id: "kotlin",
    ends: { ".kt": "kotlin", ".kts": "kotlin" },
    try: ["kotlin-lsp --stdio", "kotlin-language-server"],
    get: "brew install kotlin-language-server",
  },
  {
    id: "csharp",
    ends: { ".cs": "csharp" },
    try: ["csharp-ls"],
    get: "dotnet tool install --global csharp-ls",
  },
  { id: "ruby", ends: { ".rb": "ruby" }, try: ["ruby-lsp", "solargraph stdio"], get: "gem install ruby-lsp" },
  {
    id: "php",
    ends: { ".php": "php" },
    try: ["intelephense --stdio", "phpactor language-server"],
    get: "npm install -g intelephense",
  },
  {
    id: "lua",
    ends: { ".lua": "lua" },
    try: ["lua-language-server"],
    get: "brew install lua-language-server",
  },
  { id: "zig", ends: { ".zig": "zig" }, try: ["zls"], get: "brew install zls" },
  {
    id: "bash",
    ends: { ".sh": "shellscript", ".bash": "shellscript" },
    try: ["bash-language-server start"],
    get: "npm install -g bash-language-server",
  },
  {
    id: "elixir",
    ends: { ".ex": "elixir", ".exs": "elixir" },
    try: ["elixir-ls"],
    get: "brew install elixir-ls",
  },
  {
    id: "terraform",
    ends: { ".tf": "terraform" },
    try: ["terraform-ls serve"],
    get: "brew install hashicorp/tap/terraform-ls",
  },
  {
    id: "vue",
    ends: { ".vue": "vue" },
    try: ["node_modules/.bin/vue-language-server --stdio", "vue-language-server --stdio"],
    get: "npm install -g @vue/language-server",
  },
  {
    id: "svelte",
    ends: { ".svelte": "svelte" },
    try: ["svelteserver --stdio"],
    get: "npm install -g svelte-language-server",
  },
];
const SEVERITY = { 1: "error", 2: "warning", 3: "note", 4: "hint" };
const KIND = {
  2: "module",
  3: "namespace",
  5: "class",
  6: "method",
  7: "property",
  8: "field",
  9: "constructor",
  10: "enum",
  11: "interface",
  12: "function",
  13: "variable",
  14: "constant",
  22: "enum member",
  23: "struct",
  26: "type parameter",
};

const serverFor = (file) => SERVERS.find(({ ends }) => ends[path.extname(file).toLowerCase()]);

// On Windows the sandbox gives us a command's output only once it has finished.
// Run both sides of the conversation there and bring back just the answer. In
// particular a rename still comes back as edits for us to check before writing.
function oneQuestion({ task, lane, signal, folder }, tasks, file, command) {
  const quote = (name) => `'${name.replaceAll("\\", "/").replaceAll("'", `'\\''`)}'`;
  const node = quote(process.execPath);
  const helper = quote(path.join(import.meta.dirname, "lsp-windows.mjs"));
  let symbol;
  const ask = async (method, params) => {
    // The file stays off the command line. The helper reads it in the sandbox.
    const request = Buffer.from(JSON.stringify({ file, command, method, params, symbol })).toString(
      "base64url",
    );
    const { stdout, stderr, exitCode } = await tasks.exec(
      task,
      `ELECTRON_RUN_AS_NODE=1 OPENSSL_CONF=NUL exec ${node} ${helper} ${request}`,
      { cwd: lane.cwd, access: "look", timeoutMs: START_LIMIT + ANSWER_LIMIT + 5000, signal },
    );
    if (exitCode)
      throw new No(stderr.trim().slice(-600) || "The language server stopped before it could answer.");
    let answer;
    try {
      answer = JSON.parse(stdout);
    } catch {
      throw new No("The language server's answer was cut short. Use find_symbol and search_files instead.");
    }
    if (answer.error) throw new No(answer.error);
    return answer.result;
  };
  return {
    // Find the related files in the sandbox too. A list of names can exceed the command line limit.
    openRelated(_context, _file, name) {
      symbol = name;
    },
    show: () => pathToFileURL(path.join(folder.root, file)).href,
    ask,
    problems: () => ask("problems"),
  };
}

export function sessionFor(folder, file, command) {
  return new Session(folder, { ...serverFor(file), command });
}
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordOf = (symbol) => new RegExp(`(?<![\\w$])${escape(symbol)}(?![\\w$])`);
const MOST_OPEN = 200; // files that are opened for one question
const CPLUSPLUS = /\.(?:cpp|cc|cxx|hpp|hh|mm?)$/i;
const C_SETTINGS = ["compile_commands.json", "build/compile_commands.json", "compile_flags.txt", ".clangd"];

/** The files in the language of `file` that contain a name as a whole word. */
async function mentions({ folder, signal }, file, symbol) {
  const { ends } = serverFor(file);
  const word = wordOf(String(symbol));
  const found = [];
  for await (const { name, size } of folder.files()) {
    signal?.throwIfAborted();
    if (ends[path.extname(name).toLowerCase()] && size < 1_000_000 && word.test(folder.textOr(name)))
      found.push(name);
  }
  return found;
}

/** A running language server for one folder. */
class Session {
  #next = 1;
  #open = new Map();
  #chunks = []; // received data that is not a complete message yet
  #size = 0;
  #need = 0; // bytes needed before that message can be complete
  #documents = new Map(); // URI -> { text, version }
  #problems = new Map(); // URI -> the latest diagnostics
  #heard = new Map(); // URI -> callbacks waiting for diagnostics

  constructor(folder, setup) {
    Object.assign(this, { folder, setup });
  }

  async start(stream) {
    const name = path.basename(this.setup.command.find((word) => !word.endsWith("xcrun")));
    this.process = await stream(this.setup.command, (chunk) => this.#hear(chunk));
    this.process.done.then(
      () => this.#gone(),
      () => this.#gone(),
    );
    const root = pathToFileURL(this.folder).href;
    const work = this.#ask(
      "initialize",
      {
        processId: null,
        rootUri: root,
        workspaceFolders: [{ uri: root, name: path.basename(this.folder) }],
        capabilities: {
          textDocument: {
            definition: {},
            references: {},
            hover: { contentFormat: ["plaintext", "markdown"] },
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            rename: {},
            publishDiagnostics: {},
            implementation: {},
            synchronization: { didSave: true },
          },
          workspace: { workspaceFolders: true, configuration: true, symbol: {} },
          window: { workDoneProgress: false },
        },
      },
      START_LIMIT,
    );
    await work.catch((error) => {
      this.end();
      throw new No(
        `${name} did not start: ${this.process.complaint() || error.message}. Use find_symbol and search_files instead. (To get it: ${this.setup.get})`,
      );
    });
    this.#say("initialized", {});
  }

  #gone() {
    this.isGone = true;
    for (const { reject } of this.#open.values()) reject(new Error("the language server stopped"));
    this.#open.clear();
  }

  end() {
    this.process?.end();
    this.#gone();
  }

  #send(message) {
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
    this.process.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
  }

  #say = (method, params) => this.#send({ method, params });

  #ask(method, params, limit = ANSWER_LIMIT) {
    if (this.isGone) return Promise.reject(new Error("the language server stopped"));
    return new Promise((resolve, reject) => {
      const id = this.#next++;
      const timer = setTimeout(() => (this.#open.delete(id), reject(new Error("no answer in time"))), limit);
      const settle = (finish) => (value) => (clearTimeout(timer), finish(value));
      this.#open.set(id, { resolve: settle(resolve), reject: settle(reject) });
      this.#send({ id, method, params });
    });
  }

  #hear(chunk) {
    if (this.isGone) return;
    this.#chunks.push(chunk);
    this.#size += chunk.length;
    if (this.#size < this.#need) return;
    let rest = Buffer.concat(this.#chunks);
    const keep = (need) => (
      ([this.#chunks, this.#size, this.#need] = [[rest], rest.length, need]),
      undefined
    );
    for (;;) {
      const end = rest.indexOf("\r\n\r\n");
      if (end < 0) return rest.length > 64_000 ? this.end() : keep(0); // no header after 64 KB, so it does not speak the protocol
      const length = Number(/Content-Length: (\d{1,9})/i.exec(rest.subarray(0, end).toString("latin1"))?.[1]);
      if (!length || length > 60_000_000) return this.end();
      if (rest.length < end + 4 + length) return keep(end + 4 + length);
      const text = rest.subarray(end + 4, end + 4 + length).toString("utf8");
      rest = rest.subarray(end + 4 + length);
      try {
        this.#receive(JSON.parse(text));
      } catch {
        // Skip a message that cannot be parsed.
      }
    }
  }

  #receive({ id, method, params, result, error }) {
    if (method === "textDocument/publishDiagnostics") {
      this.#problems.set(params.uri, params.diagnostics);
      for (const tell of this.#heard.get(params.uri) ?? []) tell();
      return;
    }
    // Requests from the server get the simplest answer that lets it continue.
    if (method && id !== undefined)
      return this.#send({
        id,
        result:
          method === "workspace/configuration"
            ? params.items.map(() => null)
            : method === "workspace/applyEdit"
              ? { applied: false }
              : null,
      });
    if (method) return;
    const waiting = this.#open.get(id);
    this.#open.delete(id);
    error ? waiting?.reject(new No(error.message)) : waiting?.resolve(result);
  }

  /** Sends the current content of a file to the server. -> the file's URI */
  show(file, text) {
    const uri = pathToFileURL(path.join(this.folder, file)).href;
    const known = this.#documents.get(uri);
    if (!known) {
      this.#documents.set(uri, { text, version: 1 });
      this.#say("textDocument/didOpen", {
        textDocument: {
          uri,
          languageId: this.setup.ends[path.extname(file).toLowerCase()],
          version: 1,
          text,
        },
      });
    } else if (known.text !== text) {
      Object.assign(known, { text, version: known.version + 1 });
      this.#problems.delete(uri);
      this.#say("textDocument/didChange", {
        textDocument: { uri, version: known.version },
        contentChanges: [{ text }],
      });
    }
    return uri;
  }

  ask = (method, params) => this.#ask(method, params);

  /** Without settings of the project, clangd takes every .h for C++ and does not connect it to C code. */
  headersAreC(names) {
    const commands = names.map((name) => {
      const file = path.join(this.folder, name);
      const compilationCommand = ["clang", "-xc-header", file];
      return [file, { workingDirectory: this.folder, compilationCommand }];
    });
    this.#say("workspace/didChangeConfiguration", {
      settings: { compilationDatabaseChanges: Object.fromEntries(commands) },
    });
  }

  async openRelated(context, file, symbol) {
    const others = (await mentions(context, file, symbol)).slice(0, MOST_OPEN);
    const headers = others.filter((name) => /\.h$/i.test(name));
    const isPlain =
      !others.some((name) => CPLUSPLUS.test(name)) && !C_SETTINGS.some((name) => context.folder.has(name));
    if (headers.length && isPlain) this.headersAreC(headers);
    await Promise.all(others.map((name) => this.problems(this.show(name, context.folder.textOr(name)))));
  }

  /** The server publishes diagnostics whenever it is done, so wait for them, up to a limit. */
  async problems(uri, limit = 12_000) {
    if (!this.#problems.has(uri)) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, limit);
        // The first list is often empty, with the real one shortly after.
        const tell = () => (
          clearTimeout(timer),
          setTimeout(resolve, this.#problems.get(uri)?.length ? 150 : 1200)
        );
        this.#heard.set(uri, [...(this.#heard.get(uri) ?? []), tell]);
      });
      this.#heard.delete(uri);
    }
    return this.#problems.get(uri);
  }
}

export class LanguageServers {
  #app;
  #sessions = new Map(); // folder and server -> promise of its Session
  #timers = new Map();

  constructor(app) {
    this.#app = app;
  }

  /** The command of an installed server, or an error that says how to get one. */
  async #findCommand(server, folder) {
    const places = (process.env.PATH ?? "").split(path.delimiter);
    for (const line of server.try) {
      let [name, ...args] = line.split(" ");
      if (process.platform === "win32") name = name.replace(".venv/bin/", ".venv/Scripts/");
      const names = process.platform === "win32" ? [`${name}.exe`, name] : [name];
      if (name === "xcrun") {
        if (
          process.platform === "darwin" &&
          fs.existsSync("/usr/bin/xcrun") &&
          fs.existsSync("/Library/Developer")
        )
          return ["/usr/bin/xcrun", ...args];
      } else if (name.includes("/")) {
        for (const file of names) if (folder.has(file)) return [path.join(folder.root, file), ...args];
      } else {
        const found = places
          .flatMap((dir) => names.map((file) => path.join(dir, file)))
          .find((file) => path.isAbsolute(file) && fs.existsSync(file));
        if (found) return [found, ...args];
      }
    }
    throw new No(
      `No language server for ${server.id} is installed on this computer. Use find_symbol and search_files instead. (To get one: ${server.get})`,
    );
  }

  async #session(context, file) {
    const { folder, task, lane } = context;
    const server = serverFor(file);
    if (!server)
      throw new No(
        `There is no language server for ${path.extname(file) || "this kind of file"}. Use find_symbol and search_files instead.`,
      );
    if (process.platform === "win32")
      return oneQuestion(context, this.#app.tasks, file, await this.#findCommand(server, folder));
    const key = `${folder.root}\0${server.id}`;
    clearTimeout(this.#timers.get(key));
    this.#timers.set(key, setTimeout(() => this.#end(key), IDLE).unref());
    // With several calls at once, the first one starts the server and the others wait for it.
    const known = this.#sessions.get(key);
    if (known) {
      const session = await known.catch(() => undefined);
      if (session && !session.isGone) return session;
      if (this.#sessions.has(key) && this.#sessions.get(key) !== known) return this.#session(context, file); // another call was faster
    }
    const starting = (async () => {
      const session = sessionFor(folder.root, file, await this.#findCommand(server, folder));
      await session.start((command, hear) => this.#app.tasks.stream(task, command, { cwd: lane.cwd, hear }));
      return session;
    })();
    this.#sessions.set(key, starting);
    return starting.catch((error) => {
      if (this.#sessions.get(key) === starting) this.#sessions.delete(key);
      throw error;
    });
  }

  #end(key) {
    Promise.resolve(this.#sessions.get(key)).then(
      (session) => session?.end(),
      () => {},
    );
    this.#sessions.delete(key);
  }

  close() {
    for (const key of this.#sessions.keys()) this.#end(key);
  }

  // -------------------------------------------------------------- answers

  /** Position of a name in a file: on or next to the given line, or its first occurrence. */
  #positionOf(text, { symbol, line }, file) {
    const lines = text.split("\n");
    const word = wordOf(symbol);
    const order = line ? [line - 1, line, line - 2] : lines.keys();
    for (const n of order) {
      const found = word.exec(lines[n] ?? "");
      if (found) return { line: n, character: found.index };
    }
    throw new No(`"${symbol}" is not in ${file}${line ? ` around line ${line}` : ""}.`);
  }

  mentions = mentions;

  /** `everywhere`: the answer depends on other files, too. */
  async #at(context, { file, symbol, line }, { everywhere } = {}) {
    if (!symbol) throw new No("Say which symbol.");
    const inside = context.folder.relative(path.resolve(context.folder.root, String(file)));
    const text = context.folder.text(inside);
    const session = await this.#session(context, inside);
    if (everywhere && serverFor(inside).onlyOpen) await session.openRelated(context, inside, symbol);
    return {
      session,
      inside,
      params: {
        textDocument: { uri: session.show(inside, text) },
        position: this.#positionOf(text, { symbol: String(symbol), line: Number(line) || undefined }, inside),
      },
    };
  }

  /**
   * Lines of code at the locations that the server returned, including files outside the
   * project, such as libraries.
   */
  #lines(context, places, around) {
    const byFile = new Map();
    for (const { uri, targetUri, range, targetSelectionRange } of places) {
      const file = fileURLToPath(targetUri ?? uri);
      byFile.set(file, [...(byFile.get(file) ?? []), (targetSelectionRange ?? range).start.line]);
    }
    return [...byFile].map(([file, rows]) => {
      const name = context.folder.relative(file);
      if (name.startsWith(".."))
        return `${file} (outside the project), line ${rows.map((row) => row + 1).join(", ")}`;
      const lines = context.folder.textOr(name).split("\n");
      const shown = [
        ...new Set(
          rows.flatMap((row) =>
            Array.from({ length: around * 2 + 1 }, (_, i) => row - Math.min(around, 1) + i),
          ),
        ),
      ]
        .filter((row) => row >= 0 && row < lines.length)
        .sort((a, b) => a - b);
      return `${name}\n${shown.map((row) => `  ${row + 1}${rows.includes(row) ? ":" : "-"} ${lines[row].slice(0, 220)}`).join("\n")}`;
    });
  }

  async definition(context, args) {
    const { session, params } = await this.#at(context, args, { everywhere: true });
    const places = [await session.ask("textDocument/definition", params)].flat().filter(Boolean);
    return places.length
      ? this.#lines(context, places.slice(0, 10), 4).join("\n\n")
      : "The language server knows no definition of it.";
  }

  async references(context, args) {
    const { session, params } = await this.#at(context, args, { everywhere: true });
    const places = [
      await session.ask("textDocument/references", { ...params, context: { includeDeclaration: true } }),
    ]
      .flat()
      .filter(Boolean);
    const files = new Set(places.map(({ uri }) => uri));
    return places.length
      ? `${places.length} places in ${files.size} ${files.size === 1 ? "file" : "files"}\n\n${this.#lines(context, places.slice(0, 120), 0).join("\n\n")}${places.length > 120 ? `\n(${places.length - 120} more)` : ""}`
      : "Nothing refers to it.";
  }

  async describe(context, args) {
    const { session, params } = await this.#at(context, args);
    const hover = await session.ask("textDocument/hover", params);
    const text = [hover?.contents ?? []]
      .flat()
      .map((part) => (typeof part === "string" ? part : part.value))
      .join("\n")
      .trim();
    return text ? text.slice(0, 5000) : "The language server says nothing about it.";
  }

  async symbols(context, { file }) {
    const inside = context.folder.relative(path.resolve(context.folder.root, String(file)));
    const session = await this.#session(context, inside);
    const list =
      (await session.ask("textDocument/documentSymbol", {
        textDocument: { uri: session.show(inside, context.folder.text(inside)) },
      })) ?? [];
    const lines = [];
    const visit = (symbol, depth) => {
      const range = symbol.range ?? symbol.location.range;
      lines.push(
        `${"  ".repeat(depth)}${range.start.line + 1}-${range.end.line + 1} ${KIND[symbol.kind] ?? "symbol"} ${symbol.name}${symbol.detail ? ` ${symbol.detail.slice(0, 120)}` : ""}`,
      );
      if (depth < 3) for (const child of symbol.children ?? []) visit(child, depth + 1);
    };
    for (const symbol of list) visit(symbol, 0);
    return lines.length ? `${inside}\n${lines.slice(0, 400).join("\n")}` : "There are no symbols in it.";
  }

  async problems(context, { file }) {
    const inside = context.folder.relative(path.resolve(context.folder.root, String(file)));
    const session = await this.#session(context, inside);
    const list = await session.problems(session.show(inside, context.folder.text(inside)));
    if (!list)
      return "The language server has not reported anything yet. It may still be loading the project; try again, or use check_code.";
    const lines = list
      .sort((a, b) => (a.severity ?? 1) - (b.severity ?? 1) || a.range.start.line - b.range.start.line)
      .map(
        ({ range, severity, message, code }) =>
          `${inside}:${range.start.line + 1}:${range.start.character + 1} ${SEVERITY[severity] ?? "error"}: ${message.replace(/\s+/g, " ").slice(0, 400)}${code ? ` (${typeof code === "object" ? code.value : code})` : ""}`,
      );
    return lines.length
      ? `${lines.slice(0, 80).join("\n")}${lines.length > 80 ? `\n(${lines.length - 80} more)` : ""}`
      : `No problems in ${inside}.`;
  }

  /** -> Map of file name -> its new text; does not write any files */
  async rename(context, args) {
    const name = String(args.new_name ?? "");
    if (!/^[\p{L}_$][\p{L}\p{N}_$]{0,100}$/u.test(name))
      throw new No("The new name is not a name that code can use.");
    const { session, params } = await this.#at(context, args, { everywhere: true });
    const edit = await session.ask("textDocument/rename", { ...params, newName: name });
    const changes = edit?.documentChanges
      ? edit.documentChanges
          .filter((entry) => entry.textDocument)
          .map((entry) => [entry.textDocument.uri, entry.edits])
      : Object.entries(edit?.changes ?? {});
    if (!changes.length) throw new No("The language server cannot rename that.");
    return new Map(
      changes.map(([uri, edits]) => {
        const inside = context.folder.relative(fileURLToPath(uri));
        const text = context.folder.text(inside); // throws outside the project
        const starts = [0];
        for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
        const place = ({ line, character }) => (starts[line] ?? text.length) + character;
        // Apply edits from the end to the start, so earlier positions stay valid.
        return [
          inside,
          [...edits]
            .sort((a, b) => place(b.range.start) - place(a.range.start))
            .reduce(
              (now, { range, newText }) =>
                now.slice(0, place(range.start)) + newText + now.slice(place(range.end)),
              text,
            ),
        ];
      }),
    );
  }
}
