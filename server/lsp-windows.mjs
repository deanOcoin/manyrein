// Runs in the task's read-only sandbox. The server can start build scripts, so
// keep it here even if the program was installed outside the project.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { shellCommand } from "./engine-home.mjs";
import { sessionFor } from "./lsp.mjs";
import { Folder } from "./reach.mjs";

function stream([program, ...args], hear) {
  // npm installs a shell script beside its .cmd file. Let Git Bash run it.
  const [file, ...options] = program.endsWith(".exe")
    ? [program, ...args]
    : [...shellCommand('exec "$@"'), "lsp", program.replaceAll("\\", "/"), ...args];
  const child = spawn(file, options, { windowsHide: true });
  let errors = "";
  child.stderr.on("data", (bytes) => (errors = (errors + bytes.toString()).slice(-600)));
  child.stdout.on("data", hear);
  child.stdin.on("error", () => {}); // the process stopped
  return {
    done: once(child, "exit"),
    complaint: () => errors.trim().split("\n").at(-1),
    write: (bytes) => child.stdin.write(bytes),
    end: () => child.kill(),
  };
}

const { file, command, method, params, symbol } = JSON.parse(
  Buffer.from(process.argv[2], "base64url").toString(),
);
const folder = new Folder(process.cwd());
const session = sessionFor(folder.root, file, command);
try {
  const text = folder.text(file);
  await session.start(stream);
  if (symbol) await session.openRelated({ folder }, file, symbol);
  const uri = session.show(file, text);
  const result = method === "problems" ? await session.problems(uri) : await session.ask(method, params);
  process.stdout.write(JSON.stringify({ result }));
} catch (error) {
  process.stdout.write(JSON.stringify({ error: error.message }));
} finally {
  session.end();
}
