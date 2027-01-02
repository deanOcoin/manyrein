// The Windows sandbox needs a one-time setup. Only start it when the user asks, because Windows
// asks for an administrator then.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { driver } from "./drivers/windows.mjs";
import { cleanEnv } from "./engine.mjs";

const windows = process.platform === "win32";
const settingUp = new WeakMap();

// Commands that may go online, or only to the scope of an engagement, use the engine's
// proxy. The firewall lets the sandbox reach these two local ports and no others. The
// engine compares them before every command and asks for an administrator whenever they
// differ, so commands without internet name the same ones. They still cannot use the
// proxy: it asks Windows who is calling and only serves the command it was started for.
// Codex's own app has the same two, so neither undoes what the other has set up.
const PROXY_PORTS = [3128, 8081];
const PORTS = "CODEX_WINDOWS_SANDBOX_PROXY_PORTS";
const DELETE_ON_CLOSE = 0x40; // Windows deletes the file by itself; Node has no name for this

/**
 * Windows still gives long names a short form, and uses it for the temporary folder of everybody
 * whose name has more than eight letters or a space: C:\\Users\\CHRIST~1\\AppData. In the sandbox,
 * PowerShell may not look up which folder that is and fails.
 */
export const spellOut = (place) =>
  windows && /~\d/.test(place) && fs.existsSync(place) ? fs.realpathSync.native(place) : place;

export function spellOutTemp() {
  if (!windows) return;
  for (const name of ["TEMP", "TMP"]) if (process.env[name]) process.env[name] = spellOut(process.env[name]);
}

/** The ports that were set up, or undefined without a setup. */
function portsIn(home) {
  try {
    return JSON.parse(fs.readFileSync(path.join(home, ".sandbox", "setup_marker.json"), "utf8")).proxy_ports;
  } catch {
    return undefined;
  }
}

const openPortsIn = (home) => {
  const ports = portsIn(home);
  return ports?.length ? ports : PROXY_PORTS;
};

/**
 * PowerShell looks through one folder with modules after another, even for "cat". With many
 * modules installed that took 12 seconds for every command, so those of Windows come first. The
 * ones of PowerShell 7 stay out, because the PowerShell that comes with Windows cannot load them.
 */
export function moduleEnv(env = process.env) {
  if (!windows) return {};
  const value = (wanted) => Object.entries(env).find(([name]) => name.toLowerCase() === wanted)?.[1];
  const own = path.join(process.env.SystemRoot, "System32\\WindowsPowerShell\\v1.0\\Modules");
  const yours = [process.env.OneDrive, os.homedir()]
    .filter(Boolean)
    .map((dir) => path.join(dir, "Documents\\WindowsPowerShell\\Modules"))
    .filter((dir) => fs.existsSync(dir));
  const all = [own, ...(value("psmodulepath") ?? "").split(";"), ...yours].filter(
    (dir) => path.isAbsolute(dir) && !/[\\/]PowerShell[\\/]/i.test(dir),
  );
  const names = all.map((dir) => dir.toLowerCase());
  const index = value("psmoduleanalysiscachepath"); // where PowerShell noted which module has which command
  return {
    PSModulePath: all.filter((dir, n) => names.indexOf(dir.toLowerCase()) === n).join(";"),
    ...(index && { PSModuleAnalysisCachePath: index }),
  };
}

/**
 * What every command needs in its environment: the ports, so that Windows does not ask again,
 * a git that encrypts by itself, because Windows cannot do that in the sandbox, and a PowerShell
 * that finds its commands fast.
 */
export const commandEnv = (home) =>
  windows
    ? {
        ...moduleEnv(),
        [PORTS]: openPortsIn(home).join(","),
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.sslBackend",
        GIT_CONFIG_VALUE_0: "openssl",
      }
    : {};

/**
 * Where the proxy waits, for the rules of commands that may go online. If another program had
 * taken its usual ports once, the firewall knows the ones it got then, and it has to stay there.
 */
export function proxyPlace(home) {
  if (!windows) return {};
  const [web, socks] = openPortsIn(home).map((port) => `http://127.0.0.1:${port}`);
  return { proxy_url: web, ...(socks && { socks_url: socks }) };
}

export async function sandboxReady(engine) {
  if (!windows) return true;
  const { status } = await engine.call("windowsSandbox/readiness");
  return status === "ready" && portsIn(engine.home)?.length !== 0;
}

const UNLOCK = `$files = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:FILES)).Split([char]0)
foreach ($item in @(Get-Item -LiteralPath $files -Force -ErrorAction SilentlyContinue)) {
  $access = $item.GetAccessControl("Access")
  $locks = @($access.Access | Where-Object { $_.AccessControlType -eq "Deny" -and -not $_.IsInherited -and $_.IdentityReference.Value -match "^S-1-5-21-|CodexSandbox" })
  foreach ($lock in $locks) { [void]$access.RemoveAccessRule($lock) }
  if ($locks) { $item.SetAccessControl($access) }
}`;
/**
 * Makes files writable again that a task had locked. The engine forbids writing with an entry
 * in the permissions of the file and never takes it back, so no later task could change them.
 */
export async function unlock(files) {
  if (!windows || !files.length) return;
  await promisify(execFile)(
    path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", UNLOCK],
    {
      env: { ...cleanEnv(process.env), FILES: Buffer.from(files.join("\0")).toString("base64") },
      windowsHide: true,
      timeout: 30_000,
    },
  ).catch(() => {}); // then the files stay as they are, and a model says that it cannot write them
}

const identity = () => `S-1-5-21-${Array.from({ length: 4 }, () => randomBytes(4).readUInt32LE()).join("-")}`;
/** The engine's spelling of a folder, even of one that is still to be made. */
function spell(place) {
  let there = place;
  while (!fs.existsSync(there) && there !== path.dirname(there)) there = path.dirname(there);
  const real = fs.existsSync(there) ? fs.realpathSync.native(there) : there;
  return path
    .join(real, path.relative(there, place))
    .replaceAll("\\", "/")
    .replace(/[A-Z]/g, (letter) => letter.toLowerCase()); // it leaves other letters, such as Ü, as they are
}

/**
 * The engine gives every folder that commands may change an identity and keeps them in one file.
 * For a new folder it writes that file again. Another command that starts at the same moment finds
 * half of it and replaces all identities, and then neither of them can write anything. So the app
 * notes new folders before a command starts, and the engine only ever reads the file.
 */
export function introduce(home, cwd, places = []) {
  if (!windows) return;
  const file = path.join(home, "cap_sid");
  let known = {};
  try {
    known = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") return; // not ours to repair
  }
  known.workspace ??= identity();
  known.readonly ??= identity();
  let isNew = false;
  for (const [list, place] of [
    ["workspace_by_cwd", cwd],
    ...[cwd, os.tmpdir(), ...places].map((one) => ["writable_root_by_path", one]),
  ]) {
    known[list] ??= {};
    const name = spell(place);
    if (known[list][name]) continue;
    known[list][name] = identity();
    isNew = true;
  }
  if (!isNew) return;
  const made = `${file}.${randomBytes(4).toString("hex")}`;
  fs.writeFileSync(made, JSON.stringify(known));
  for (let n = 0; n < 200; n++) {
    try {
      return fs.renameSync(made, file);
    } catch {
      // The engine is reading it right now.
    }
  }
  fs.rmSync(made, { force: true }); // then the engine notes the folder itself
}

/**
 * The engine cannot end a command in the Windows sandbox, and waits for as long as anything the
 * command started is still there. So the driver runs it, and ends all of that when `stop` lets
 * go of a file or when the app is gone. -> { command, patience, stop }
 */
export async function guarded(command, timeoutMs) {
  const file = path.join(os.tmpdir(), `manyrein-${randomBytes(8).toString("hex")}`);
  const program = await driver();
  const { O_CREAT, O_EXCL, O_RDWR } = fs.constants;
  let held = fs.openSync(file, O_CREAT | O_EXCL | O_RDWR | DELETE_ON_CLOSE);
  return {
    command: [program, "guard", file, String(timeoutMs), ...command],
    patience: timeoutMs + 15_000, // the engine's own limit, in case even the driver hangs
    stop() {
      if (held === undefined) return;
      fs.closeSync(held);
      held = undefined;
    },
  };
}

export function setupSandbox(engine) {
  if (!settingUp.has(engine)) {
    settingUp.set(
      engine,
      setup(engine).finally(() => settingUp.delete(engine)),
    );
  }
  return settingUp.get(engine);
}

async function setup(engine) {
  if (await sandboxReady(engine)) return true;
  const { status } = await engine.call("windowsSandbox/readiness");
  if (status === "ready") await openPorts(engine);
  else await begin(engine);
  if (!(await sandboxReady(engine))) throw new Error("Windows could not set up the sandbox. Try again.");
  return true;
}

/**
 * A sandbox from before 1.4.2 knows nothing about the proxy. The engine updates it with the
 * first command that names the ports, so run one that does nothing.
 */
async function openPorts(engine) {
  const { exitCode, stderr } = await engine.call(
    "command/exec",
    {
      command: [path.join(process.env.SystemRoot, "System32", "cmd.exe"), "/d", "/c", "exit 0"],
      cwd: process.env.SystemRoot,
      env: { [PORTS]: PROXY_PORTS.join(",") },
      timeoutMs: 300_000,
    },
    { isSetup: true },
  );
  if (exitCode) throw new Error(stderr.trim() || "Windows could not update the sandbox. Try again.");
}

async function begin(engine) {
  // setupStart only says that the request was accepted. The answer comes separately,
  // possibly even before we read that first reply.
  const { promise, resolve } = Promise.withResolvers();
  const done = ({ method, params }) => {
    if (method === "windowsSandbox/setupCompleted" && params.mode === "elevated") resolve(params);
  };
  const stopped = () => resolve({ error: "The engine stopped during setup." });
  const timer = setTimeout(() => resolve({ error: "Setup did not finish in five minutes." }), 300_000);
  engine.on("notification", done);
  engine.on("exit", stopped);
  try {
    // Without a project folder, setup grants no access to any workspace.
    const { started } = await engine.call("windowsSandbox/setupStart", { mode: "elevated" });
    if (!started) throw new Error("Windows did not start the sandbox setup.");
    const { success, error } = await promise;
    if (!success) throw new Error(error || "Windows could not set up the sandbox. Try again.");
  } finally {
    clearTimeout(timer);
    engine.off("notification", done);
    engine.off("exit", stopped);
  }
}
