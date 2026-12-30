// Optional Linux systems on Windows. The container that installs packages never
// sees a project. The one that gets a copy of it never has a network connection.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { No } from "./reach.mjs";

export const MACHINES = [
  {
    id: "ubuntu",
    name: "Ubuntu for building",
    about: "Compilers and languages, to build and test on Linux without touching Windows.",
    image: "docker.io/library/ubuntu:24.04",
    manager: "apt",
    size: "about 1.5 GB",
    room: 7,
    sets: [
      {
        id: "build",
        name: "Compilers",
        start: true,
        packages:
          "build-essential cmake ninja-build pkg-config git curl ca-certificates jq ripgrep file unzip zip",
      },
      {
        id: "languages",
        name: "Python, Node.js, Go",
        start: true,
        packages: "python3 python3-pip python3-venv nodejs npm golang-go",
      },
      {
        id: "more",
        name: "Java, Ruby, PHP, Rust",
        packages: "default-jdk-headless maven ruby-full php-cli composer rustc cargo",
      },
      { id: "debugging", name: "Debugging", packages: "gdb valgrind strace ltrace linux-tools-generic" },
      { id: "databases", name: "Databases", packages: "postgresql sqlite3 redis-server mariadb-server" },
    ],
  },
  {
    id: "debian",
    name: "Debian",
    about: "A plain, stable system.",
    image: "docker.io/library/debian:stable-slim",
    manager: "apt",
    size: "about 200 MB",
    room: 2,
    sets: [
      {
        id: "basics",
        name: "Basics",
        start: true,
        packages: "git curl ca-certificates python3 jq ripgrep file procps",
      },
    ],
  },
  {
    id: "fedora",
    name: "Fedora",
    about: "Recent versions of everything.",
    image: "docker.io/library/fedora:latest",
    manager: "dnf",
    size: "about 500 MB",
    room: 3,
    sets: [
      {
        id: "basics",
        name: "Basics",
        start: true,
        packages: "git curl python3 jq ripgrep file gcc make procps-ng",
      },
    ],
  },
];

const LABEL = "app.manyrein.windows";
const TIME = 30 * 60_000;
const idOf = () => "manyrein-" + randomBytes(12).toString("hex");
const tag = (id) => "localhost/manyrein/" + id + ":windows";
const PACKAGE = /^[a-z0-9][a-z0-9+._-]{0,80}(?<!-)(?<!(?<!\+)\+)$/i;
const ps = (arg) => "'" + arg.replaceAll("'", "''") + "'";

function definition(id) {
  const found = MACHINES.find((entry) => entry.id === id);
  if (!found) throw new No("Choose Ubuntu, Debian or Fedora.");
  return found;
}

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

// Do not inherit the current Docker context, proxy settings or registry credentials.
// There is no shell on the Windows side. In particular, input can be a binary archive.
function execute(program, args, { input, timeout = 15_000, signal, env }) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      program,
      args,
      {
        cwd: path.dirname(program),
        env,
        timeout,
        signal,
        windowsHide: true,
        encoding: "buffer",
        maxBuffer: 168 * 1024 * 1024,
      },
      (error, bytes, stderr) => {
        if (signal?.aborted) return reject(signal.reason);
        if (error?.killed) return reject(new No("The Linux engine did not answer in time."));
        if (error && !Number.isInteger(error.code))
          return reject(new No("The Linux engine stopped before it could answer."));
        resolve({ code: error?.code ?? 0, bytes, stderr });
      },
    );
    child.stdin?.on("error", () => {}); // a stopped container may not read the whole input
    child.stdin?.end(input);
  });
}

function checked({ code, bytes, stderr }) {
  if (code)
    throw new No(
      (stderr?.toString().trim() || bytes.toString().trim()).slice(-1000) || "Linux returned " + code + ".",
    );
  return bytes;
}

const localPodman = ({ IsMachine, URI, Identity }) =>
  IsMachine === true &&
  typeof URI === "string" &&
  /^ssh:\/\/[a-z0-9_-]+@127\.0\.0\.1:\d{1,5}\/run\/(?:user\/\d+\/)?podman\/podman\.sock$/i.test(URI) &&
  typeof Identity === "string" &&
  /^[A-Z]:[\\/][^\0\r\n]+$/i.test(Identity);

async function connection(dir, locate, execute) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(?:systemroot|windir|path|pathext|programdata|appdata|localappdata|userprofile|temp|tmp|username|homedrive|homepath)$/i.test(
        key,
      ),
    ),
  );
  for (const name of ["Docker", "Podman"]) {
    const file = locate(name.toLowerCase());
    if (!file) continue;
    const call = (args, options) => execute(file, args, { env, ...options });
    const podman = name === "Podman";
    try {
      let flags = ["--host=npipe:////./pipe/docker_engine", "--config=" + path.join(dir, "docker-client")];
      if (podman) {
        const list = checked(await call(["system", "connection", "list", "--format", "json"]));
        const local = JSON.parse(list).filter(localPodman);
        const entry = local.find((item) => item.Default) ?? local[0];
        if (!entry) continue;
        flags = ["--ssh=golang", "--url=" + entry.URI, "--identity=" + entry.Identity];
      }
      const run = (args, options) => call([...flags, ...args], options);
      const must = async (...args) => checked(await run(...args));
      const info = await must(["info", "--format", podman ? "json" : "{{.OSType}}"], { timeout: 5000 });
      const os = podman ? JSON.parse(info).host.os : info.toString().trim();
      if (os.toLowerCase() === "linux") return { name, file, flags, run, must, podman };
    } catch {
      // A client can be installed while its engine is off. Try the other one.
    }
  }
}

// Decline to replace or remove an image that someone else named the same way.
async function ready(engine, id) {
  const result = await engine.run(["image", "inspect", tag(id)]);
  if (result.code && /no such (?:image|object)|image not known|image not found/i.test(result.stderr))
    return false;
  checked(result);
  const [image] = JSON.parse(result.bytes);
  if ((image.Config?.Labels?.[LABEL] ?? image.Labels?.[LABEL]) !== id)
    throw new No("There is already another image called " + tag(id) + ".");
  return true;
}

function launch(engine, name, image, { installer = false, shell = false } = {}) {
  return [
    "run",
    "--rm",
    ...(shell ? ["-it", "--user=worker", "--workdir=/work"] : ["-d"]),
    "--name",
    name,
    ...(engine.podman ? ["--http-proxy=false"] : []),
    ...(installer ? [] : ["--network=none", "--security-opt=no-new-privileges", "--pids-limit=512"]),
    "--pull=never",
    "--entrypoint=/bin/bash",
    image,
    ...(shell ? [] : ["-c", "exec sleep infinity"]),
  ];
}

const cleanup = (engine, name) => engine.run(["rm", "-f", name]).catch(() => {});
const removeImage = (engine, image) => engine.run(["image", "rm", image]).catch(() => {});

const common = "ca-certificates bash coreutils findutils cpio util-linux ";
function setup(manager, names) {
  const tools = common + (manager === "apt" ? "passwd procps" : "shadow-utils procps-ng");
  const packages = tools + " " + names.join(" ");
  const install =
    manager === "apt"
      ? "export DEBIAN_FRONTEND=noninteractive\napt-get update -qq\napt-get install -y -qq --no-install-recommends " +
        packages +
        "\napt-get clean"
      : "dnf install -y -q --allowerasing " + packages + "\ndnf clean all";
  return [
    "set -eu",
    install,
    "if ! /bin/sh -c 'set -o pipefail' 2>/dev/null; then ln -sf /bin/bash /bin/sh; fi",
    "id worker >/dev/null 2>&1 || useradd -m -U -s /bin/bash worker",
    "mkdir -p /work /home/worker",
    "chown worker:worker /work /home/worker",
    "chmod 755 /work",
    'for cmd in cpio find xargs su sleep timeout setsid; do command -v "$cmd" >/dev/null; done',
    "su worker -s /bin/sh -c 'test -w /work && test -w /home/worker'",
  ].join("\n");
}

// Only an official base image or another empty image prepared here reaches this point.
// Never commit a machine a task has used.
async function build(engine, machine, source, dest, packages, signal, tell) {
  const name = idOf();
  try {
    tell?.("Starting a clean copy of " + machine.name, 0.2);
    await engine.must(launch(engine, name, source, { installer: true }), { timeout: 90_000, signal });
    tell?.("Installing programs in " + machine.name, 0.35);
    await engine.must(["exec", name, "/bin/bash", "-c", setup(machine.manager, packages)], {
      timeout: TIME,
      signal,
    });
    tell?.("Saving " + machine.name, 0.9);
    await engine.must(["commit", "--change", "LABEL " + LABEL + "=" + machine.id, name, dest], {
      timeout: TIME,
      signal,
    });
  } finally {
    await cleanup(engine, name);
  }
}

async function guest(engine, image, readOnly, signal) {
  const name = idOf();
  try {
    await engine.must(launch(engine, name, image), { timeout: 90_000, signal });
    if (readOnly) await engine.must(["exec", name, "chown", "root:root", "/work"], { signal });
    return name;
  } catch (error) {
    await cleanup(engine, name);
    throw error;
  }
}

class Guest {
  #engine;
  #name;
  #machine;
  #image;
  #readOnly;
  #turn = Promise.resolve();
  #stop = new AbortController();

  constructor(engine, machine, name, readOnly) {
    this.#engine = engine;
    this.#machine = machine;
    this.#name = name;
    this.#image = tag(machine.id);
    this.#readOnly = readOnly;
  }

  #next(signal, job) {
    const stop = this.#stop.signal;
    const both = signal ? AbortSignal.any([stop, signal]) : stop;
    const next = this.#turn.then(() => {
      both.throwIfAborted();
      return job(both);
    });
    this.#turn = next.catch(() => {});
    return next;
  }

  run(script, input = Buffer.alloc(0), { timeout = 120_000, signal } = {}) {
    return this.#next(signal, async (signal) => {
      try {
        const { code, bytes, stderr } = await this.#engine.run(
          // Merge the command's streams in Linux, keeping client diagnostics out of binary replies.
          ["exec", "-i", this.#name, "/bin/bash", "-c", "exec 2>&1\n" + script],
          { input, timeout, signal },
        );
        return { code, bytes: code && stderr.length ? Buffer.concat([bytes, stderr]) : bytes };
      } catch (error) {
        // Stopping the client alone would leave its command running in the container.
        this.close();
        throw error;
      }
    });
  }

  async must(...args) {
    return checked(await this.run(...args));
  }

  async #dispose(name, image) {
    await cleanup(this.#engine, name);
    if (image !== tag(this.#machine.id)) await removeImage(this.#engine, image);
  }

  install(packages, signal) {
    return this.#next(signal, async (signal) => {
      const image = "localhost/manyrein/" + idOf() + ":task";
      let name;
      try {
        await build(this.#engine, this.#machine, this.#image, image, packages, signal);
        name = await guest(this.#engine, image, this.#readOnly, signal);
        signal.throwIfAborted();
      } catch (error) {
        if (name) await cleanup(this.#engine, name);
        await removeImage(this.#engine, image);
        throw error;
      }
      const old = this.#dispose(this.#name, this.#image);
      this.#name = name;
      this.#image = image;
      await old;
      return "";
    });
  }

  get stopped() {
    return this.#stop.signal.aborted;
  }

  close() {
    if (this.stopped) return;
    this.#stop.abort(new No("The Linux machine was closed."));
    return this.#dispose(this.#name, this.#image);
  }
}

export class LinuxDocker {
  #connect;
  #connecting;
  #preparing = new Map();

  constructor(app, { find = locate, run = execute } = {}) {
    this.#connect = () => connection(app.store.dir, find, run);
  }

  async #client(optional = false) {
    this.#connecting ??= this.#connect().finally(() => (this.#connecting = undefined));
    const engine = await this.#connecting;
    if (!engine && !optional)
      throw new No("Start Docker Desktop with Linux containers or a local Podman machine first.");
    return engine;
  }

  async status() {
    const engine = await this.#client(true);
    if (!engine) return { engine: undefined, machines: [] };
    const machines = await Promise.all(
      MACHINES.map(async ({ id, name, about, size, sets }) => ({
        id,
        name,
        about,
        size,
        sets,
        ready: await ready(engine, id).catch(() => false),
      })),
    );
    return { engine: engine.name, machines };
  }

  async prepare(id, wanted, tell) {
    const machine = definition(id);
    if (
      wanted != null &&
      (!Array.isArray(wanted) || [...wanted].some((value) => !machine.sets.some((set) => set.id === value)))
    )
      throw new No("Choose groups of programs from the list for this machine.");
    if (!this.#preparing.has(id)) {
      const names = machine.sets
        .filter((set) => (wanted ? wanted.includes(set.id) : set.start))
        .flatMap(({ packages }) => packages.split(" "));
      const prepare = async () => {
        const engine = await this.#client();
        const prepared = await ready(engine, id);
        if (!prepared) {
          tell?.("Downloading " + machine.name, 0.05);
          await engine.must(["pull", machine.image], { timeout: TIME });
        }
        await build(engine, machine, prepared ? tag(id) : machine.image, tag(id), names, undefined, tell);
      };
      this.#preparing.set(
        id,
        prepare().finally(() => this.#preparing.delete(id)),
      );
    }
    return this.#preparing.get(id);
  }

  async assertReady(id, leave) {
    const machine = definition(id);
    if (this.#preparing.has(id)) return this.#preparing.get(id);
    const engine = await this.#client();
    if (await ready(engine, id)) return;
    if (
      !(await leave({
        title: "May I set up " + machine.name + "?",
        detail:
          "This downloads " +
          machine.size +
          " with " +
          engine.name +
          ". You can remove it on the Tools page.",
        once: true,
      }))
    )
      throw new No("The user did not allow that.");
    await this.prepare(id);
  }

  async remove(id) {
    definition(id);
    if (this.#preparing.has(id)) throw new No("Wait until the machine is ready first.");
    const engine = await this.#client();
    if (await ready(engine, id)) await engine.must(["image", "rm", tag(id)]);
  }

  async shellCommand(id) {
    definition(id);
    const engine = await this.#client();
    if (!(await ready(engine, id))) throw new No("Set this machine up first.");
    const args = launch(engine, idOf(), tag(id), { shell: true });
    return "& " + [engine.file, ...engine.flags, ...args].map(ps).join(" ");
  }

  async start(id, readOnly) {
    const machine = definition(id);
    const engine = await this.#client();
    if (!(await ready(engine, id))) throw new No("Set this machine up first.");
    return new Guest(engine, machine, await guest(engine, tag(id), readOnly), readOnly);
  }

  async add(vm, packages, signal) {
    if (
      !(vm instanceof Guest) ||
      !Array.isArray(packages) ||
      !packages.length ||
      packages.length > 40 ||
      ![...packages].every((name) => typeof name === "string" && PACKAGE.test(name))
    )
      throw new No("Give up to 40 package names from the distribution.");
    return vm.install([...packages], signal);
  }
}
