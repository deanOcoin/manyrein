// Linux machines (containers) for tools that only exist on Linux. On a Mac they run with
// Apple's own open-source engine, on Windows with QEMU, both kept in the app's folder:
// nothing is installed on the system and no other app is needed. Docker and Podman work as
// well.
//
// A machine is prepared once and saved as an image. Every task then gets its own container
// from it, which sees nothing of your computer but the project folder.
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { cleanEnv } from "./engine.mjs";
import { localEngine } from "./linux-docker.mjs";
import { Copy } from "./linux-files.mjs";
import { HOST, NETWORK } from "./linux-machine.mjs";
import { Qemu } from "./linux-qemu.mjs";
import { checkpointsOf, inScope, parseScope } from "./policy.mjs";
import { No, isPrivate } from "./reach.mjs";

const windows = process.platform === "win32";
const run = promisify(execFile);
const APPLE = {
  version: "1.8.0",
  url: "https://github.com/apple/container/releases/download/1.8.0/container-1.8.0-installer-signed.pkg",
  sha256: "bfa054108ad09e93d338d5a1c3e78eb36b7520893e38650aad47ffefa984fe45",
  size: 170_667_213,
};
const LONGEST = 400_000; // max characters of output that are read
const LARGEST = 512 * 1024 * 1024; // the same for the files of a project
const USER = "worker"; // runs the commands of models, without the rights to change the network lock
const KEPT = [".git", ".codex", ".agents"]; // read-only, because other programs run or trust what is in them

/**
 * `sets` are groups of packages; those with `start` are installed by default, and `then`
 * runs after the installation. `room` is the free disk space in GB needed for preparing,
 * when several copies exist for a moment.
 */
export const MACHINES = [
  {
    id: "kali",
    name: "Kali Linux",
    about: "The usual tools for security tests, ready to run.",
    image: "docker.io/kalilinux/kali-rolling:latest",
    manager: "apt",
    size: "about 1.5 GB",
    room: 7,
    sets: [
      {
        id: "network",
        name: "Networks",
        start: true,
        packages: "nmap ncat dnsutils whois masscan sslscan testssl.sh curl",
      },
      {
        id: "web",
        name: "Web",
        start: true,
        packages: "sqlmap ffuf gobuster nikto whatweb wafw00f nuclei httpx-toolkit subfinder dirb",
        then: "nuclei -update-templates -silent",
      },
      {
        id: "code",
        name: "Code and secrets",
        start: true,
        packages: "git python3 python3-pip jq ripgrep file xxd gitleaks",
      },
      { id: "lists", name: "Large word lists (2 GB)", packages: "seclists wordlists" },
      { id: "containers", name: "Images and packages", packages: "trivy" },
      { id: "windows", name: "Windows networks", packages: "smbclient ldap-utils snmp enum4linux-ng" },
      { id: "passwords", name: "Password hashes", packages: "john hashcat hashid" },
      {
        id: "reversing",
        name: "Reverse engineering",
        packages: "gdb radare2 binwalk checksec strace ltrace upx-ucl python3-pwntools",
      },
      {
        id: "forensics",
        name: "Forensics",
        packages: "foremost sleuthkit yara libimage-exiftool-perl steghide tshark pdf-parser oletools",
      },
      {
        id: "directory",
        name: "Active Directory",
        packages: "impacket-scripts netexec bloodhound.py certipy-ad",
      },
    ],
  },
  {
    id: "ubuntu",
    name: "Ubuntu for building",
    about: "Compilers and languages, to build and test on Linux without touching this computer.",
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
    id: "alpine",
    name: "Alpine",
    about: "Tiny and ready within a second.",
    image: "docker.io/library/alpine:3.22",
    manager: "apk",
    size: "about 60 MB",
    room: 1,
    sets: [{ id: "basics", name: "Basics", start: true, packages: "bash git curl python3 jq ripgrep file" }],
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
  {
    id: "parrot",
    name: "Parrot Security",
    about: "Another system made for security work.",
    image: "docker.io/parrotsec/core:latest",
    manager: "apt",
    size: "about 900 MB",
    room: 5,
    sets: [
      {
        id: "basics",
        name: "Basics",
        start: true,
        packages: "nmap ncat dnsutils whois sqlmap nikto whatweb git python3 jq ripgrep file",
      },
    ],
  },
  {
    id: "remnux",
    name: "REMnux",
    about: "Everything for taking malware apart. Large.",
    image: "docker.io/remnux/remnux-distro:noble",
    manager: "apt",
    size: "about 14 GB",
    room: 35,
    sets: [],
  },
];

const INSTALL = {
  apt: (names, options = "") =>
    `export DEBIAN_FRONTEND=noninteractive; apt-get update -qq && apt-get install -y -qq --no-install-recommends ${options} ${names}`,
  apk: (names) => `apk add --no-cache ${names}`,
  dnf: (names) => `dnf install -y -q ${names}`,
};
/** Packages that every machine needs for the network lock, for running commands and for files. */
const FILES = windows ? " cpio findutils" : "";
const BASE = {
  apt: `iptables socat ca-certificates procps coreutils${FILES}`,
  apk: `iptables ip6tables socat ca-certificates procps coreutils shadow${FILES}`,
  dnf: `iptables-nft socat ca-certificates procps-ng coreutils shadow-utils util-linux${FILES}`,
};

const quote = (text) => `'${String(text).replaceAll("'", `'\\''`)}'`;
/** Always set, because engines disagree about the default entrypoint of an image. */
const WAITS = (image) => ["--entrypoint", "/bin/sh", image, "-c", "sleep infinity"];
/** Locked tests are single files, but only whole folders can be kept from changing. */
const canOnlyRead = (task, lane) =>
  task.access === "look" || Boolean(lane.readOnly) || task.locked?.length > 0;
const PACKAGE = /^[a-z0-9][a-z0-9+._-]{0,80}(?<!-)(?<!(?<!\+)\+)$/i; // apt removes a package for "name-", and installs it for "name+"; g++ is a real name

/** Whether a folder or one above it is a git repository. */
const isInRepository = (folder) =>
  fs.existsSync(path.join(folder, ".git")) ||
  (path.dirname(folder) !== folder && isInRepository(path.dirname(folder)));

/** Hosts and IP addresses that a command mentions. */
const HERE = ["localhost", "127.0.0.1"];
const hostsIn = (command) => [
  ...new Set(
    command.match(/(?:\d{1,3}\.){3}\d{1,3}|(?:[a-z0-9](?:[a-z0-9-]{0,62})\.)+[a-z][a-z0-9-]{1,62}/gi) ?? [],
  ),
];

/** Local ports that a command mentions: localhost:3000, or http://127.0.0.1/. */
const portsIn = (command) =>
  [
    ...new Set(
      [...command.matchAll(/(?:(https?):\/\/)?\b(?:localhost|127\.0\.0\.1)(?::(\d{1,5}))?/gi)].map(
        ([, scheme, port]) => Number(port ?? { http: 80, https: 443 }[scheme?.toLowerCase()] ?? 0),
      ),
    ),
  ].filter((port) => port > 0 && port < 65536);
const answers = (port) =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1", timeout: 1000 });
    for (const [event, is] of [
      ["connect", true],
      ["error", false],
      ["timeout", false],
    ])
      socket.once(event, () => (socket.destroy(), resolve(is)));
  });

export class Linux {
  #app;
  #found; // the engine in use
  #starting;
  #machines = new Map(); // container name -> its state, see #box
  #jobs = new Map(); // job id -> { box, task, lane, id, command, at }
  #work; // { id, text, share } while something is downloading or being prepared
  #qemu;
  #find; // finds Docker or Podman on Windows

  constructor(app, { find = localEngine } = {}) {
    this.#app = app;
    this.dir = app.store.path("linux");
    this.#qemu = new Qemu(this.dir);
    this.#find = find;
    this.#prefix = `manyrein-${createHash("sha256").update(this.dir).digest("hex").slice(0, 6)}-`; // keeps the containers of two copies of the app apart
  }
  #prefix;

  // --------------------------------------------------------------- engine

  get #program() {
    return path.join(this.dir, `container-${APPLE.version}`, "Payload/bin/container");
  }

  /** Whether Apple's engine can run here at all: an Apple chip and macOS 26. */
  get #hasApple() {
    return (
      process.platform === "darwin" && process.arch === "arm64" && Number(os.release().split(".")[0]) >= 25
    );
  }

  /** Whether the built-in engine can run on this computer, and whether it is there already. */
  get #hasOwn() {
    return windows ? Qemu.runsHere : this.#hasApple;
  }
  get #isInstalled() {
    return windows ? this.#qemu.isInstalled : fs.existsSync(this.#program);
  }

  #quick = (program, args) =>
    run(program, args, { timeout: 5000, env: cleanEnv(process.env) }).then(
      ({ stdout }) => stdout.trim(),
      () => undefined,
    );

  /**
   * Finds an engine that is ready. -> { kind, name, program } or undefined. `choice`: "auto",
   * "apple" or "docker". The one for Windows runs in this process and comes as `own`.
   */
  async #look(choice = this.#app.settings.linuxEngine ?? "auto") {
    if (choice !== "docker" && this.#hasOwn && this.#isInstalled)
      return windows
        ? { kind: "qemu", name: "Built in (QEMU)", own: this.#qemu }
        : { kind: "apple", name: "Built in (Apple)", program: this.#program };
    if (choice === "apple") return undefined;
    if (windows) return this.#find(this.dir);
    for (const program of ["docker", "podman"]) {
      const version = await this.#quick(program, ["version", "--format", "{{.Server.Version}}"]);
      if (version) return { kind: program, name: program === "docker" ? "Docker" : "Podman", program };
    }
  }

  async engine() {
    this.#found ??= await this.#look();
    if (!this.#found) return undefined;
    await (this.#starting ??= this.#start().catch(
      (error) => ((this.#starting = undefined), Promise.reject(error)),
    ));
    return this.#found;
  }

  async #start() {
    const { kind, program, own, args = [] } = this.#found;
    if (own) return; // its machines end by themselves when the app is gone
    if (kind === "apple") await this.#startApple();
    // Remove containers that are still running after a crash of the app.
    const list = await this.#quick(program, [
      ...args,
      ...(kind === "apple" ? ["ls", "-a"] : ["ps", "-a", "--format", "{{.Names}}"]),
    ]);
    const old = this.#ownIn(list ?? "");
    if (old.length) await this.#quick(program, [...args, "rm", "-f", ...old]);
  }
  #ownIn = (list) =>
    [...new Set(list.match(/manyrein-[\w-]+/g) ?? [])].filter((name) => name.startsWith(this.#prefix));

  async #startApple() {
    const state = await this.#quick(this.#program, ["system", "status"]);
    if (/^status\s+running/m.test(state ?? "")) {
      this.#ours = state.includes(path.join(this.dir, "data")); // left running by a crash of this app, so stop it when the app closes
      return;
    }
    fs.mkdirSync(path.join(this.dir, "data"), { recursive: true, mode: 0o700 });
    await run(
      this.#program,
      [
        "system",
        "start",
        "--app-root",
        path.join(this.dir, "data"),
        "--install-root",
        path.join(this.dir, `container-${APPLE.version}`, "Payload"),
        "--enable-kernel-install",
        "--timeout",
        "60",
      ],
      { timeout: 180_000, env: cleanEnv(process.env) },
    ).catch((error) => {
      throw new Error(
        `Linux could not be started: ${(error.stderr || error.message).trim().split("\n").at(-1)}`,
      );
    });
    this.#ours = true;
  }
  #ours = false; // we started the engine, so we stop it

  /** Runs one engine command. -> { code, stdout, stderr }; with `isRaw`, stdout is a buffer */
  async #call(args, { timeout = 60_000, signal, input, isRaw, ...more } = {}) {
    const engine = await this.engine();
    if (!engine) throw new No("There is no Linux here yet. It can be set up on the Tools page.");
    const read = ({ code, stdout, stderr }) => ({
      code,
      stdout: isRaw ? stdout : stdout.toString("utf8").slice(0, LONGEST),
      stderr: stderr.toString("utf8").slice(0, LONGEST),
    });
    if (engine.own) return read(await engine.own.call(args, { timeout, signal, input, ...more }));
    return new Promise((resolve, reject) => {
      const child = spawn(engine.program, [...(engine.args ?? []), ...args], {
        env: engine.env ?? cleanEnv(process.env),
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
      const out = { stdout: [], stderr: [] };
      for (const name of ["stdout", "stderr"]) {
        let room = isRaw && name === "stdout" ? LARGEST : LONGEST * 4; // a character has up to four bytes
        child[name].on("data", (chunk) => room > 0 && ((room -= chunk.length), out[name].push(chunk)));
      }
      const timer = setTimeout(() => child.kill("SIGKILL"), timeout);
      const stop = () => child.kill("SIGKILL");
      signal?.addEventListener("abort", stop, { once: true });
      child.stdin.on("error", () => {});
      child.stdin.end(input);
      child.on("error", reject);
      child.on("close", (code) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        const [stdout, stderr] = [out.stdout, out.stderr].map((chunks) => Buffer.concat(chunks));
        signal?.aborted ? reject(signal.reason) : resolve(read({ code: code ?? 124, stdout, stderr }));
      });
    });
  }

  async #must(args, what, options) {
    const { code, stdout, stderr } = await this.#call(args, options);
    if (code)
      throw new Error(`${what}: ${(stderr || stdout).trim().split("\n").slice(-3).join(" ").slice(0, 400)}`);
    return stdout;
  }

  #tell(work) {
    this.#work = work;
    this.#app.emit("patch", { patch: { linux: { ...this.#last, work } } });
  }
  #last = {};

  /** State for the Tools page. */
  async status() {
    const engine = await this.engine().catch((error) => ({ name: "", problem: error.message }));
    const others = this.#hasOwn ? await this.#look("docker") : undefined;
    const list =
      engine && !engine.problem
        ? (await this.#call(["image", "ls"], { timeout: 15_000 }).catch(() => ({ stdout: "" }))).stdout
        : "";
    const ready = (id) => new RegExp(`manyrein/${id}\\s`).test(list);
    this.#last = {
      engine: engine && { name: engine.name, kind: engine.kind, problem: engine.problem },
      builtIn: this.#hasOwn ? (this.#isInstalled ? "installed" : "available") : "unavailable",
      isSlow: windows && this.#hasOwn && !Qemu.isFast(),
      docker: others?.name,
      size: windows ? this.#qemu.size : APPLE.size,
      machines: MACHINES.map(({ id, name, about, size, sets }) => ({
        id,
        name,
        about,
        size,
        sets: sets.map(({ id: set, name: title, start, packages }) => ({
          id: set,
          name: title,
          start,
          packages,
        })),
        ready: ready(id),
      })),
    };
    return { ...this.#last, work: this.#work };
  }

  /** The same for QEMU. Every file is checked against a checksum in linux-qemu.mjs. */
  async #installQemu() {
    if (!this.#hasOwn)
      throw new No(
        "The built-in Linux needs Windows on a 64-bit Intel or AMD processor. Docker or Podman work too.",
      );
    try {
      await this.#qemu.install((text, share) => this.#tell({ id: "engine", text, share }));
      this.#found = undefined;
      await this.engine();
    } finally {
      this.#tell(undefined);
      this.#app.emit("patch", { patch: { linux: await this.status() } });
    }
  }

  /** Downloads Apple's engine into the app's folder, and verifies that it really comes from Apple. */
  async install() {
    if (windows) return this.#installQemu();
    if (!this.#hasApple)
      throw new No(
        "The built-in Linux needs a Mac with an Apple chip and macOS 26. Docker or Podman work too.",
      );
    if (fs.existsSync(this.#program)) return;
    const partial = path.join(this.dir, "partial");
    fs.rmSync(partial, { recursive: true, force: true });
    fs.mkdirSync(partial, { recursive: true, mode: 0o700 });
    const file = path.join(partial, "container.pkg");
    try {
      this.#tell({ id: "engine", text: "Downloading Apple's Linux engine", share: 0 });
      const response = await fetch(APPLE.url);
      if (!response.ok) throw new Error(`The download failed: ${response.status}`);
      const hash = createHash("sha256");
      const out = fs.createWriteStream(file, { mode: 0o600 });
      let got = 0;
      let told = 0;
      for await (const chunk of response.body) {
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise((resolve) => out.once("drain", resolve));
        got += chunk.length;
        if (Date.now() - told > 250)
          ((told = Date.now()),
            this.#tell({ id: "engine", text: "Downloading Apple's Linux engine", share: got / APPLE.size }));
      }
      await new Promise((resolve, reject) => out.end((error) => (error ? reject(error) : resolve())));
      if (hash.digest("hex") !== APPLE.sha256)
        throw new Error("The downloaded engine does not match its checksum, so it was not used.");
      this.#tell({ id: "engine", text: "Unpacking" });
      const { stdout } = await run("/usr/sbin/pkgutil", ["--check-signature", file]);
      if (!/Developer ID Installer: Apple Inc\./.test(stdout))
        throw new Error("The downloaded engine is not signed by Apple, so it was not used.");
      await run("/usr/sbin/pkgutil", ["--expand-full", file, path.join(partial, "unpacked")], {
        timeout: 120_000,
      });
      fs.renameSync(path.join(partial, "unpacked"), path.join(this.dir, `container-${APPLE.version}`));
      this.#found = undefined;
      this.#tell({ id: "engine", text: "Starting it for the first time" });
      await this.engine();
    } finally {
      fs.rmSync(partial, { recursive: true, force: true });
      this.#tell(undefined);
      this.#app.emit("patch", { patch: { linux: await this.status() } });
    }
  }

  // ------------------------------------------------------------- machines

  #definition(id) {
    const found = MACHINES.find((machine) => machine.id === id);
    if (!found)
      throw new No(
        `There is no machine "${id}". There are: ${MACHINES.map((machine) => machine.id).join(", ")}.`,
      );
    return found;
  }

  #preparing = new Map(); // machine id -> promise, so two tasks do not prepare the same one twice

  /** Pulls a base image, installs the packages, and saves the result as an image. */
  prepare(id, wanted) {
    const machine = this.#definition(id);
    if (!this.#preparing.has(id))
      this.#preparing.set(
        id,
        this.#prepare(machine, wanted).finally(() => this.#preparing.delete(id)),
      );
    return this.#preparing.get(id);
  }

  async #prepare({ id, name, image, manager, sets, room }, wanted) {
    const { bavail, bsize } = fs.statfsSync(this.#app.store.dir);
    const free = Math.floor((bavail * bsize) / 1e9);
    if (free < room)
      throw new No(
        `${name} needs about ${room} GB of free space while it is prepared, and there are ${free} GB. Free some space first.`,
      );
    const chosen = sets.filter((set) => (wanted ? wanted.includes(set.id) : set.start));
    const from = (await this.#isReady(id)) ? `manyrein/${id}` : image;
    const box = `${this.#prefix}prepare-${id}`;
    const say = (text) => this.#tell({ id, text: `${name}: ${text}` });
    try {
      if (!(await this.engine())) await this.install();
      await this.#call(["rm", "-f", box]);
      say("getting the system");
      await this.#must(["run", "-d", "--name", box, ...WAITS(from)], `${name} could not be downloaded`, {
        timeout: 1_800_000,
        keep: true,
        tell: (share) => this.#tell({ id, text: `${name}: getting the system`, share }),
      });
      const exec = (command, what) =>
        this.#must(["exec", box, "sh", "-c", command], what, { timeout: 1_800_000 });
      say("installing the basics");
      await exec(
        `${INSTALL[manager](BASE[manager])}; id ${USER} >/dev/null 2>&1 || useradd -m -s /bin/sh ${USER}`,
        `${name} could not be prepared`,
      );
      for (const [n, set] of chosen.entries()) {
        this.#tell({ id, text: `${name}: installing ${set.name}`, share: n / chosen.length });
        // A single package that a new release dropped must not make all the others fail.
        const { code } = await this.#call(["exec", box, "sh", "-c", INSTALL[manager](set.packages)], {
          timeout: 1_800_000,
        });
        if (code)
          await this.#call(
            [
              "exec",
              box,
              "sh",
              "-c",
              `for p in ${set.packages}; do ${INSTALL[manager]("$p").replace("apt-get update -qq && ", "")} || echo "missing: $p"; done`,
            ],
            { timeout: 1_800_000 },
          );
        if (set.then)
          await this.#call(["exec", "-u", USER, "-e", `HOME=/home/${USER}`, box, "sh", "-c", set.then], {
            timeout: 600_000,
          });
      }
      if (manager === "apt")
        await this.#call(["exec", box, "sh", "-c", "apt-get clean; rm -rf /var/lib/apt/lists/*"]);
      say("saving it");
      await this.#must(["commit", box, `manyrein/${id}:latest`], `${name} could not be saved`, {
        timeout: 900_000,
      });
    } finally {
      await this.#call(["rm", "-f", box]).catch(() => {});
      this.#tell(undefined);
      this.#app.emit("patch", { patch: { linux: await this.status() } });
    }
  }

  async #isReady(id) {
    if (!(await this.engine())) return false;
    const { stdout } = await this.#call(["image", "ls"], { timeout: 15_000 });
    return new RegExp(`manyrein/${id}\\s`).test(stdout);
  }

  async remove(id) {
    this.#definition(id);
    for (const [name, box] of this.#machines) if (box.id === id) await this.#end(name);
    await this.#must(["image", "rm", `manyrein/${id}:latest`], "It could not be removed");
    this.#app.emit("patch", { patch: { linux: await this.status() } });
  }

  /** The container for one task and one folder, started on first use. -> its name */
  async #box(task, lane, id) {
    const isLook = canOnlyRead(task, lane);
    const name = `${this.#prefix}${createHash("sha256").update(`${task.id} ${lane.cwd} ${isLook}`).digest("hex").slice(0, 12)}-${id}`;
    // One that ended by itself gets a new one in its place.
    const gone = this.#found?.own?.isGone(name) && this.#machines.has(name) ? this.#end(name) : undefined;
    if (!this.#machines.has(name)) {
      const box = {
        id,
        task: task.id,
        lock: undefined, // the network rules that are set now
        turn: Promise.resolve(), // queue for changes of the network rules
        busy: new Map(), // mark or job id -> the running command
        relays: new Map(), // local port -> { server, gateway, through }
        made: [], // empty folders created only as mount points
        watch: [], // { file, was } for files that a mount cannot protect
      };
      const boot = () =>
        windows
          ? this.#bootCopy(name, box, lane.cwd, isLook)
          : this.#boot(name, box, lane.cwd, isLook, task.access);
      box.ready = gone ? gone.then(boot) : boot();
      this.#machines.set(name, box);
      box.ready.catch(() => (this.#machines.delete(name), this.#leave(box)));
    }
    await this.#machines.get(name).ready;
    return name;
  }

  /** Starts a machine with a copy of the project, where a folder cannot be shared. */
  async #bootCopy(name, box, cwd, isLook) {
    const data = this.#app.store.dir;
    const as = (isRoot) => (isRoot ? [] : ["-u", USER]);
    box.copy = new Copy(cwd, {
      denied: [data, checkpointsOf(data)],
      readOnly: isLook,
      run: (script, { input, isRoot }) =>
        this.#must(["exec", "-i", ...as(isRoot), name, "sh", "-c", script], "The files could not be copied", {
          input,
          isRaw: true,
          timeout: 300_000,
        }),
    });
    const image = WAITS(`manyrein/${box.id}:latest`);
    await this.#must(
      ["run", "-d", "--name", name, "--cap-add", "NET_ADMIN", "-w", "/work", ...image],
      "The machine did not start",
      { timeout: 600_000 },
    );
    await this.#must(
      [
        "exec",
        name,
        "sh",
        "-c",
        `mkdir -p /work && chown ${isLook ? "root" : USER} /work && chmod 755 /work`,
      ],
      "The machine did not answer",
    );
  }

  async #boot(name, box, cwd, isLook, access) {
    const isApple = this.#found.kind === "apple";
    if (cwd.includes(isApple ? "," : ":"))
      throw new No(`Linux cannot use a folder with "${isApple ? "," : ":"}" in its path: ${cwd}`);
    const share = (from, to, isReadOnly) =>
      isApple
        ? ["--mount", `type=bind,source=${from},target=${to}${isReadOnly ? ",readonly" : ""}`]
        : ["-v", `${from}:${to}${isReadOnly ? ":ro" : ""}`];
    const shares = share(cwd, "/work", isLook);
    if (!isLook && !["full", "bypass"].includes(access)) {
      for (const place of KEPT) {
        const file = path.join(cwd, place);
        const info = fs.statSync(file, { throwIfNoEntry: false });
        if (info?.isDirectory()) shares.push(...share(fs.realpathSync(file), `/work/${place}`, true));
        else if (info)
          box.watch.push({ file, was: fs.readFileSync(file) }); // in a worktree, .git is a file
        else if (place === ".git" && isInRepository(path.dirname(cwd)))
          box.watch.push({ file }); // even an empty .git would cut this folder off from its repository
        else {
          fs.mkdirSync(file);
          box.made.push(file);
          shares.push(...share(file, `/work/${place}`, true));
        }
      }
    }
    await this.#must(
      [
        "run",
        "-d",
        "--name",
        name,
        "--cap-add",
        "NET_ADMIN",
        ...shares,
        "-w",
        "/work",
        ...WAITS(`manyrein/${box.id}:latest`),
      ],
      "The machine did not start",
      { timeout: 120_000 },
    );
  }

  /** Restores files that the mount could not protect. -> a description of what was restored */
  #restore({ watch }) {
    const said = [];
    for (const { file, was } of watch) {
      const now = fs.lstatSync(file, { throwIfNoEntry: false });
      if (was ? now?.isFile() && fs.readFileSync(file).equals(was) : !now) continue;
      const name = path.basename(file);
      if (now) {
        const aside = `${file}.from-linux-${randomBytes(2).toString("hex")}`;
        fs.renameSync(file, aside);
        said.push(
          `${name} may not be changed from here, so what the command made was renamed to ${path.basename(aside)}`,
        );
      } else said.push(`${name} may not be removed from here, so it was put back`);
      if (was) fs.writeFileSync(file, was);
    }
    return said;
  }

  /** Removes a container with everything that runs in it. */
  async #end(name) {
    const box = this.#machines.get(name);
    this.#machines.delete(name);
    for (const [job, entry] of this.#jobs) if (entry.box === name) this.#jobs.delete(job);
    await this.#call(["rm", "-f", name]).catch(() => {});
    this.#leave(box);
  }

  #leave(box) {
    for (const { server } of box.relays.values()) server?.close();
    this.#restore(box);
    for (const folder of box.made) {
      try {
        fs.rmdirSync(folder); // only if it is still empty
      } catch {}
    }
  }

  /**
   * What you test often runs on this computer, where a container cannot reach it. So a local
   * port that a command names is forwarded, only for this container and only if something is
   * listening there. -> all forwarded ports
   */
  async #relay(name, open, ports) {
    for (const port of ports) {
      if (open.has(port) || port === this.#app.port || !(await answers(port))) continue;
      const listen = (gateway, through) =>
        this.#call([
          "exec",
          name,
          "sh",
          "-c",
          `setsid socat TCP-LISTEN:${port},bind=127.0.0.1,fork,reuseaddr TCP:${gateway}:${through} >/dev/null 2>&1 </dev/null &`,
        ]);
      if (this.#found.own) {
        // QEMU itself leads this address to the local ports of this computer.
        open.set(port, { gateway: HOST, through: port });
        await listen(HOST, port);
        continue;
      }
      const { stdout } = await this.#call(["exec", name, "cat", "/proc/net/route", "/proc/net/fib_trie"]);
      const gateway = stdout
        .match(/^\S+\t0{8}\t([0-9A-F]{8})/m)?.[1]
        .match(/../g)
        .reverse()
        .map((pair) => parseInt(pair, 16))
        .join(".");
      const own = stdout.match(/\|-- ((?!127\.|0\.)[\d.]+)\n\s+\/32 host LOCAL/)?.[1];
      if (!gateway || !own) continue;
      const server = net.createServer((socket) => {
        if (socket.remoteAddress !== own) return socket.destroy();
        const to = net.connect(port, "127.0.0.1");
        for (const [end, other] of [
          [socket, to],
          [to, socket],
        ])
          end.on("error", () => other.destroy()).on("close", () => other.destroy());
        socket.pipe(to).pipe(socket);
      });
      const listens = await new Promise((resolve) =>
        server.once("error", () => resolve(false)).listen(0, gateway, () => resolve(true)),
      );
      if (!listens) continue; // Docker Desktop hides its network from the host
      server.unref();
      open.set(port, { server, gateway, through: server.address().port });
      await listen(gateway, server.address().port);
    }
    return open;
  }

  /**
   * Updates the network rules for a new command and all running ones. One update at a time, or
   * the last one would cut off the others.
   */
  #lock(name, task, command) {
    const box = this.#machines.get(name);
    return this.#inTurn(box, () => this.#setLock(name, box, task, command));
  }
  #inTurn(box, work) {
    const mine = box.turn.then(work);
    box.turn = mine.catch(() => {});
    return mine;
  }

  /**
   * Sets what a container can reach: nothing, the public internet, or the hosts of an
   * engagement that its commands name. The firewall rules and host names are set as root;
   * commands run as a user who cannot change them.
   */
  async #setLock(name, box, task, command) {
    const all = [...box.busy.values(), command].join("\n");
    const engagement = this.#app.security.engagementOf(task);
    const isOnline = !engagement && ["internet", "full", "bypass"].includes(task.access);
    const rules = [
      "iptables -P OUTPUT DROP",
      "iptables -F OUTPUT",
      "iptables -A OUTPUT -o lo -j ACCEPT",
      "iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT",
    ];
    const names = [];
    const refused = [];
    let here = [];
    if (engagement) {
      const domains = parseScope(engagement.scope, engagement.exclude);
      const named = [
        ...hostsIn(all),
        ...Object.keys(domains).filter(
          (host) => domains[host] === "allow" && !host.startsWith("*") && !net.isIP(host),
        ),
      ];
      const allowed = new Set();
      for (const host of new Set(named.map((host) => host.toLowerCase()))) {
        if (!inScope(domains, host)) {
          if (
            hostsIn(command).includes(host) &&
            /\.\d|\.[a-z]{2,}$/i.test(host) &&
            !/\.(?:txt|json|xml|py|sh|js|html|php|csv|log|md|nse|conf|ya?ml|lst|out|gz|zip)$/i.test(host)
          )
            refused.push(host);
          continue;
        }
        const list = net.isIP(host)
          ? [{ address: host }]
          : await dns.lookup(host, { all: true, family: 4 }).catch(() => []);
        for (const { address } of list) {
          if (domains[address] === "deny" || (isPrivate(address) && domains[address] !== "allow")) continue;
          allowed.add(address);
          if (!net.isIP(host)) names.push(`${address} ${host}`);
        }
      }
      for (const line of engagement.scope)
        if (/^\d+\.\d+\.\d+\.\d+(?:\/\d+)?$/.test(line.trim())) allowed.add(line.trim());
      const isHere =
        HERE.some((host) => inScope(domains, host)) && HERE.every((host) => domains[host] !== "deny");
      const relays = isHere ? await this.#relay(name, box.relays, portsIn(all)) : new Map();
      const open = [...relays.values()].map(
        ({ gateway, through }) => `iptables -A OUTPUT -d ${gateway} -p tcp --dport ${through} -j ACCEPT`,
      );
      // QEMU leads to every port of this computer, whatever the scope says about its address.
      if (this.#found.own) rules.push(...open.splice(0), `iptables -A OUTPUT -d ${NETWORK} -j REJECT`);
      for (const [host, rule] of Object.entries(domains))
        if (rule === "deny" && net.isIP(host) === 4) rules.push(`iptables -A OUTPUT -d ${host} -j REJECT`);
      for (const address of allowed)
        if (!address.startsWith("127.")) rules.push(`iptables -A OUTPUT -d ${address} -j ACCEPT`);
      rules.push(...open);
      here = portsIn(command).filter((port) => relays.has(port));
    } else if (isOnline) {
      // Allow the container's own name server first, then everything except this computer and your
      // local network.
      rules.push(
        "for s in $(sed -n 's/^nameserver //p' /etc/resolv.conf); do iptables -A OUTPUT -d $s -p udp --dport 53 -j ACCEPT; iptables -A OUTPUT -d $s -p tcp --dport 53 -j ACCEPT; done",
      );
      for (const range of [
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16",
        "169.254.0.0/16",
        "100.64.0.0/10",
        "224.0.0.0/3",
        ...(this.#found.own ? [NETWORK] : []),
      ])
        rules.push(`iptables -A OUTPUT -d ${range} -j REJECT`);
      rules.push("iptables -A OUTPUT -j ACCEPT");
    }
    rules.push("iptables -A OUTPUT -j REJECT", "ip6tables -P OUTPUT DROP 2>/dev/null; true");
    // Remove the name servers when the container is offline, so lookups fail at once. With a
    // blocked name server, nmap retries for minutes.
    const lookups = `[ -f /etc/resolv.open ] || cat /etc/resolv.conf > /etc/resolv.open\n${isOnline ? "cat /etc/resolv.open" : ":"} > /etc/resolv.conf`;
    const script = `set -e\n${lookups}\n${rules.join("\n")}\nsed -i '/# scope$/d' /etc/hosts 2>/dev/null || { grep -v '# scope$' /etc/hosts > /tmp/hosts; cat /tmp/hosts > /etc/hosts; }\n${names.map((line) => `echo ${quote(`${line} # scope`)} >> /etc/hosts`).join("\n")}`;
    // QEMU can also pull the cable, which nothing in the machine can undo.
    await this.#found.own?.link(name, isOnline || Boolean(engagement));
    if (box.lock === script) return { refused, here };
    box.lock = undefined;
    await this.#must(
      ["exec", name, "sh", "-c", script],
      "The network lock could not be set, so nothing was run",
    );
    box.lock = script;
    return { refused, here };
  }

  /** Makes sure that a machine is ready to use, and asks you before the first setup. */
  async assertReady(id, leave) {
    const machine = this.#definition(id);
    if (this.#preparing.has(id)) return this.#preparing.get(id);
    if (await this.#isReady(id)) return;
    const engine = await this.engine();
    const parts = [
      !engine &&
        `${windows ? "QEMU" : "Apple's Linux engine"} (${Math.round((windows ? this.#qemu.size : APPLE.size) / 1e6)} MB, kept in this app's folder)`,
      `${machine.name} (${machine.size})`,
    ].filter(Boolean);
    if (
      !(await leave({
        title: `May I set up ${machine.name}?`,
        detail: `This downloads ${parts.join(" and ")}. It happens once and takes a few minutes. You can remove it on the Tools page.`,
        once: true,
      }))
    )
      throw new No("The user does not want that. Use the tools that are there.");
    await this.prepare(id);
  }

  /**
   * Runs one command. -> { code, output, refused, here, restored }; `refused` are the hosts it
   * named that are out of scope, `here` the ports that lead to this computer. `isPeek` only
   * checks on a job and needs no network.
   */
  async exec(task, lane, id, command, { timeout = 120_000, signal, input, isPeek } = {}) {
    await this.engine();
    const name = await this.#box(task, lane, id);
    const box = this.#machines.get(name);
    if (!box) throw new No("That machine was just removed. Try again.");
    const mark = randomBytes(5).toString("hex");
    const seconds = Math.ceil(timeout / 1000);
    // Killing the engine's client would leave the command running in the container. So find it
    // by its mark, and kill it with all its child processes.
    const stop = () =>
      this.#call([
        "exec",
        name,
        "sh",
        "-c",
        `tree() { echo "$1"; for c in $(pgrep -P "$1"); do tree "$c"; done; }; for p in $(pgrep -f '[${mark[0]}]${mark.slice(1)}'); do tree "$p"; done | xargs kill -KILL`,
      ]).catch(() => {});
    if (!isPeek) box.busy.set(mark, command);
    try {
      const reaches = isPeek ? { refused: [], here: [] } : await this.#lock(name, task, command);
      if (!isPeek) await box.copy?.send();
      signal?.throwIfAborted();
      signal?.addEventListener("abort", stop, { once: true });
      // --no-new-privs, so that no program in there can gain more rights than this user has.
      const { code, stdout, stderr } = await this.#call(
        [
          "exec",
          ...(input == null ? [] : ["-i"]),
          "-u",
          USER,
          "-w",
          "/work",
          "-e",
          `HOME=/home/${USER}`,
          "-e",
          "TERM=dumb",
          name,
          "setpriv",
          "--no-new-privs",
          "timeout",
          "-k",
          "3",
          String(seconds),
          "sh",
          "-c",
          `: ${mark}; ${command}`,
        ],
        { timeout: timeout + 15_000, signal, input },
      );
      const isLook = canOnlyRead(task, lane); // it may have changed meanwhile
      const kept = await box.copy
        ?.receive(() => canOnlyRead(task, lane) === isLook && !isLook)
        // What the command said still counts.
        .catch((error) =>
          error instanceof No ? [`Nothing was copied back. ${error.message}`] : Promise.reject(error),
        );
      return {
        code,
        output: [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join("\n"),
        ...reaches,
        restored: [...this.#restore(box), ...(kept ?? [])],
      };
    } finally {
      box.busy.delete(mark);
      signal?.removeEventListener("abort", stop);
      this.#restore(box);
    }
  }

  /** Starts a long command in the background, with its output in a file. -> job id */
  async begin(task, lane, id, command) {
    const job = randomBytes(3).toString("hex");
    const name = await this.engine().then(() => this.#box(task, lane, id));
    const { busy } = this.#machines.get(name);
    busy.set(job, command); // keeps its hosts reachable while other commands run
    const { code, output, ...reaches } = await this.exec(
      task,
      lane,
      id,
      `mkdir -p /tmp/jobs; (setsid sh -c ${quote(`${command}; echo "(exit code $?)"`)} > /tmp/jobs/${job}.log 2>&1 & echo $! > /tmp/jobs/${job}.pid)`,
      { timeout: 20_000 },
    ).catch((error) => (busy.delete(job), Promise.reject(error)));
    if (code) throw new Error(`It did not start: ${output}`);
    this.#jobs.set(job, { box: name, task: task.id, lane, id, command, at: Date.now() });
    return { job, ...reaches };
  }

  async job(task, job, { start = 0, stop, signal } = {}) {
    const known = this.#jobs.get(job);
    if (!known || known.task !== task.id)
      throw new No(
        `There is no job "${job}". Running: ${
          [...this.#jobs]
            .filter(([, entry]) => entry.task === task.id)
            .map(([id]) => id)
            .join(", ") || "none"
        }.`,
      );
    const { output } = await this.exec(
      task,
      known.lane,
      known.id,
      `${stop ? `kill -- -$(cat /tmp/jobs/${job}.pid) 2>/dev/null; sleep 0.3; ` : ""}kill -0 $(cat /tmp/jobs/${job}.pid) 2>/dev/null && echo RUNNING || echo DONE; wc -c < /tmp/jobs/${job}.log; tail -c +${Math.max(0, Number(start) || 0) + 1} /tmp/jobs/${job}.log | tail -c 20000`,
      { signal, isPeek: true },
    );
    const [state, size, ...rest] = output.split("\n");
    if (state !== "RUNNING") this.#machines.get(known.box)?.busy.delete(job);
    return {
      running: state === "RUNNING",
      size: Number(size),
      text: rest.join("\n"),
      command: known.command,
      seconds: Math.round((Date.now() - known.at) / 1000),
    };
  }

  /**
   * Installs packages in a task's container. This runs as root, and only root is online during
   * the installation.
   */
  async add(task, lane, id, packages, signal) {
    const wrong = packages.find((name) => !PACKAGE.test(name));
    if (!packages.length || wrong !== undefined)
      throw new No(wrong === undefined ? "Say which packages." : `"${wrong}" is not a package name.`);
    await this.engine();
    const name = await this.#box(task, lane, id);
    const box = this.#machines.get(name);
    const command = INSTALL[this.#definition(id).manager](packages.map(quote).join(" "), "--no-remove");
    return this.#inTurn(box, async () => {
      await this.#setLock(name, box, task, "");
      box.lock = undefined; // forces the rules to be set again below
      await this.#found.own?.link(name, true);
      try {
        await this.#must(
          [
            "exec",
            name,
            "sh",
            "-c",
            "set -e; for u in 0 $(id -u _apt 2>/dev/null); do iptables -I OUTPUT 1 -m owner --uid-owner $u -j ACCEPT; done; cat /etc/resolv.open > /etc/resolv.conf",
          ],
          "The machine did not answer",
        );
        return await this.#must(
          [
            "exec",
            name,
            "sh",
            "-c",
            `${command} > /tmp/install.log 2>&1; code=$?; tail -5 /tmp/install.log; exit $code`,
          ],
          "They could not be installed",
          { timeout: 900_000, signal },
        );
      } finally {
        await this.#setLock(name, box, task, "");
      }
    });
  }

  /** The command for opening a shell in a machine yourself. */
  async shellCommand(id, cwd) {
    const engine = await this.engine();
    if (!engine || !(await this.#isReady(id))) throw new No("Set this machine up first.");
    if (engine.own) return engine.own.shell(`manyrein/${id}:latest`);
    const shell = id === "alpine" ? "/bin/sh" : "/bin/bash";
    if (windows) {
      const args = ["run", "--rm", "-it", "--entrypoint", shell, `manyrein/${id}:latest`];
      return `& ${[engine.program, ...engine.args, ...args].map((arg) => `'${arg.replaceAll("'", "''")}'`).join(" ")}`;
    }
    return `${quote(engine.program)} run --rm -it -v ${quote(cwd)}:/work -w /work --entrypoint ${shell} ${quote(`manyrein/${id}:latest`)}`;
  }

  /** Removes the containers of a deleted task. */
  async forget(task) {
    for (const [name, box] of this.#machines) if (box.task === task.id) await this.#end(name);
  }

  /** Removes all containers when the app closes, and stops the engine if we started it. */
  close() {
    const names = [...this.#machines.keys()];
    for (const box of this.#machines.values()) this.#leave(box);
    this.#machines.clear();
    this.#qemu.close();
    if (this.#found?.own) return;
    const end = (file, args) =>
      spawn(file, args, { detached: true, stdio: "ignore", env: cleanEnv(process.env) })
        .on("error", () => {})
        .unref();
    if (!this.#found) {
      // Linux was not used this time, but our engine may still be running after an earlier crash.
      if (this.#hasApple && fs.existsSync(this.#program))
        end("/bin/sh", [
          "-c",
          '"$0" system status | grep -qF "$1" && "$0" system stop',
          this.#program,
          path.join(this.dir, "data"),
        ]);
      return;
    }
    const { program, args = [] } = this.#found;
    // Everything in one shell command, because this process exits before it could start a second
    // one.
    if (this.#ours)
      end("/bin/sh", ["-c", '[ $# -gt 0 ] && "$0" rm -f "$@"; "$0" system stop', program, ...names]);
    else if (names.length) end(program, [...args, "rm", "-f", ...names]);
  }
}
