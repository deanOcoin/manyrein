// Finds Docker or Podman on Windows, for those who have it running already and prefer it to
// the built-in engine. Only an engine on this computer counts.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const NEEDED =
  /^(?:systemroot|windir|path|pathext|programdata|appdata|localappdata|userprofile|temp|tmp|username|homedrive|homepath)$/i;

function locate(name) {
  const home = process.env.ProgramFiles;
  const usual =
    name === "docker"
      ? [home && path.join(home, "Docker/Docker/resources/bin")]
      : [
          home && path.join(home, "RedHat/Podman"),
          process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs/Podman"),
        ];
  for (const dir of [...usual, ...(process.env.PATH ?? "").split(";")]) {
    if (!dir || !/^[A-Z]:[\\/]/i.test(dir)) continue;
    const file = path.join(dir, name + ".exe");
    if (fs.existsSync(file)) return file;
  }
}

const localPodman = ({ IsMachine, URI, Identity }) =>
  IsMachine === true &&
  typeof URI === "string" &&
  /^ssh:\/\/[a-z0-9_-]+@127\.0\.0\.1:\d{1,5}\/run\/(?:user\/\d+\/)?podman\/podman\.sock$/i.test(URI) &&
  typeof Identity === "string" &&
  /^[A-Z]:[\\/][^\0\r\n]+$/i.test(Identity);

/**
 * Do not inherit the current Docker context, proxy settings or registry credentials.
 * -> { kind, name, program, args, env } or undefined; `args` come before every command
 */
export async function localEngine(dir, { find = locate, run = promisify(execFile) } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => NEEDED.test(name)));
  for (const name of ["Docker", "Podman"]) {
    const program = find(name.toLowerCase());
    if (!program) continue;
    const call = async (args) =>
      (await run(program, args, { env, cwd: path.dirname(program), timeout: 5000, windowsHide: true }))
        .stdout;
    const isPodman = name === "Podman";
    try {
      let args = ["--host=npipe:////./pipe/docker_engine", `--config=${path.join(dir, "docker-client")}`];
      if (isPodman) {
        const list = JSON.parse(await call(["system", "connection", "list", "--format", "json"]));
        const local = list.filter(localPodman);
        const entry = local.find((item) => item.Default) ?? local[0];
        if (!entry) continue;
        args = ["--ssh=golang", `--url=${entry.URI}`, `--identity=${entry.Identity}`];
      }
      const info = await call([...args, "info", "--format", isPodman ? "json" : "{{.OSType}}"]);
      const system = isPodman ? JSON.parse(info).host.os : info.trim();
      if (system.toLowerCase() === "linux") return { kind: name.toLowerCase(), name, program, args, env };
    } catch {
      // A client can be installed while its engine is off. Try the other one.
    }
  }
}
