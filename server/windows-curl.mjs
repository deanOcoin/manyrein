// The encryption of Windows does not work in the sandbox, so its curl cannot open https there.
// Git for Windows has a curl as well, and next to its library the same one with OpenSSL. Put
// together in a folder of their own, they work. Commands can read that folder but not change it.
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gitForWindows } from "./git.mjs";
import { inMemory } from "./tools/files-bytes.mjs";
import { readPe } from "./tools/files-pe.mjs";

const CURL = "libcurl-4.dll";
const OPENSSL = "libcurl-openssl-4.dll";

/** -> { system, dir }: where Git has its programs and where ours belong, or undefined without OpenSSL */
function find(dataDir) {
  const bash = process.platform === "win32" && gitForWindows()?.bash;
  const system =
    bash &&
    ["ucrt64", "mingw64", "clangarm64", "mingw32"] // Git 2.47 has the second one, 2.56 the first
      .map((name) => path.resolve(bash, "../..", name))
      .find((dir) => ["curl.exe", OPENSSL].every((name) => fs.existsSync(path.join(dir, "bin", name))));
  if (!system) return undefined;
  // A new version of Git gets a new folder.
  const age = ["curl.exe", OPENSSL].map((name) => fs.statSync(path.join(system, "bin", name)).mtimeMs);
  const stamp = createHash("sha256").update(`${system} ${age}`).digest("hex").slice(0, 12);
  return { system, dir: path.join(`${dataDir}-programs`, `curl-${stamp}`) };
}

/** What the engine needs in its environment, so that models find this curl, also if it is made later. */
export function curlEnv(dataDir) {
  const { dir } = find(dataDir) ?? {};
  if (!dir) return {};
  const name = Object.keys(process.env).find((key) => /^path$/i.test(key)) ?? "PATH";
  return { [name]: `${dir};${process.env[name]}` };
}

/** The same for Git Bash, which puts its own curl first. It reads this file before every command. */
export function bashEnv(dataDir) {
  const { dir } = find(dataDir) ?? {};
  return dir ? { BASH_ENV: path.join(dir, "path.sh") } : {};
}

const failed = new Set(); // folders that could not be made, so that not every command tries again

/** Puts the folder together if it is not there yet. Every task that may go online calls this. */
export async function makeCurl(dataDir) {
  const { system, dir } = find(dataDir) ?? {};
  if (!dir || failed.has(dir) || fs.existsSync(dir)) return;
  const made = path.join(path.dirname(dir), `new-${randomBytes(4).toString("hex")}`);
  try {
    await build(system, dir, made);
  } catch (error) {
    await fs.promises.rm(made, { recursive: true, force: true }).catch(() => {});
    if (fs.existsSync(dir)) return; // another task was faster
    failed.add(dir);
    throw error;
  }
}

async function build(system, dir, made) {
  const from = (name) => path.join(system, "bin", name === CURL ? OPENSSL : name);
  const needed = new Set(["curl.exe"]);
  for (const name of needed)
    for (const library of readPe(inMemory(fs.readFileSync(from(name)))).libraries) {
      const [file] = library.split(" (");
      if (fs.existsSync(from(file))) needed.add(file);
    }
  const put = (source, name) => fs.promises.copyFile(source, path.join(made, name));
  fs.mkdirSync(made, { recursive: true });
  await Promise.all([...needed].map((name) => put(from(name), name)));
  await put(path.join(system, "etc/ssl/certs/ca-bundle.crt"), "curl-ca-bundle.crt"); // curl looks for it next to itself
  const own = dir.replace(/^[a-z]:/i, (drive) => `/${drive[0].toLowerCase()}`).replaceAll("\\", "/");
  fs.writeFileSync(path.join(made, "path.sh"), `PATH='${own.replaceAll("'", `'\\''`)}':"$PATH"\n`);
  fs.renameSync(made, dir);
  const all = path.dirname(dir);
  for (const name of fs.readdirSync(all))
    if (path.join(all, name) !== dir)
      await fs.promises.rm(path.join(all, name), { recursive: true, force: true }).catch(() => {});
}
