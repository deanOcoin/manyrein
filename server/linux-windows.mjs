// Linux on Windows. Alpine runs with the app's own QEMU. Other distributions
// appear when Docker or Podman is running. All use the same project copies.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LinuxDocker, MACHINES as DOCKER } from "./linux-docker.mjs";
import { SIZE, install, program } from "./linux-qemu.mjs";
import { ALPINE, packages, prepare } from "./linux-windows-alpine.mjs";
import { Work, quote, worker } from "./linux-windows-files.mjs";
import { Machine, options } from "./linux-windows-vm.mjs";
import { checkpointsOf } from "./policy.mjs";
import { No } from "./reach.mjs";

export const MACHINES = [ALPINE, ...DOCKER];
const ps = (arg) => "'" + arg.replaceAll("'", "''") + "'";
const token = () => randomBytes(8).toString("hex");
const readOnly = (task, lane) => task.access === "look" || Boolean(lane.readOnly) || task.locked?.length > 0;
const definition = (id) => {
  const found = MACHINES.find((machine) => machine.id === id);
  if (!found) throw new No(`There is no Linux machine "${id}".`);
  return found;
};

export class Linux {
  #app;
  #docker;
  #alpine;
  #work;
  #last = { builtIn: "available", machines: [{ ...ALPINE, ready: false }], size: SIZE };
  #preparing;
  #boxes = new Map();
  #jobs = new Map();

  constructor(app) {
    this.#app = app;
    this.dir = app.store.path("linux");
    this.#alpine = path.join(this.dir, "alpine");
    this.#docker = new LinuxDocker(app);
  }

  async status() {
    const installed = Boolean(program(this.dir));
    const ready = installed && fs.existsSync(path.join(this.#alpine, "image"));
    const docker = await this.#docker.status();
    this.#last = {
      engine: installed ? { kind: "qemu", name: "QEMU" } : undefined,
      builtIn: installed ? "installed" : "available",
      size: SIZE,
      docker: docker.engine,
      machines: [{ ...ALPINE, ready }, ...docker.machines],
    };
    return { ...this.#last, work: this.#work };
  }

  #patch(linux) {
    this.#app.emit("patch", { patch: { linux } });
  }

  #setup(id, work) {
    if (this.#preparing) {
      if (id === this.#work?.id) return this.#preparing;
      throw new No("Wait for Linux to finish setting up first.");
    }
    const tell = (text, share) => {
      this.#work = { id, text, share };
      this.#patch({ ...this.#last, work: this.#work });
    };
    tell("Getting ready");
    this.#preparing = Promise.resolve()
      .then(() => work(tell))
      .finally(async () => {
        this.#work = this.#preparing = undefined;
        this.#patch(await this.status());
      });
    return this.#preparing;
  }

  install() {
    return this.#setup("engine", async (tell) => {
      await install(this.dir, tell);
    });
  }

  prepare(id, wanted) {
    const machine = definition(id);
    if (
      wanted != null &&
      (!Array.isArray(wanted) || wanted.some((name) => !machine.sets.some((set) => set.id === name)))
    )
      throw new No("Choose groups of programs from the list for this machine.");
    return this.#setup(id, async (tell) => {
      if (id !== "alpine") return this.#docker.prepare(id, wanted, tell);
      const bin = await install(this.dir, tell);
      await this.#end((box) => box.id === id);
      await prepare(this.#alpine, bin, wanted, tell);
    });
  }

  async assertReady(id, leave) {
    const machine = definition(id);
    if (this.#preparing) await this.#preparing;
    const state = await this.status();
    const here = state.machines.find((entry) => entry.id === id);
    if (!here) throw new No("Start Docker or Podman first, or use Alpine instead.");
    if (here.ready) return;
    const engine =
      id === "alpine" && !state.engine ? `QEMU and 7-Zip (${Math.round(SIZE / 1e6)} MB) and ` : "";
    if (
      !(await leave({
        title: `May I set up ${machine.name}?`,
        detail: `This downloads ${engine}${machine.name} (${machine.size}). You can remove the machine on the Tools page.`,
        once: true,
      }))
    )
      throw new No("The user did not allow that. Use the tools that are there.");
    await this.prepare(id);
  }

  async remove(id) {
    definition(id);
    if (this.#preparing) throw new No("Wait for Linux to finish setting up first.");
    await this.#end((box) => box.id === id);
    if (id === "alpine") {
      for (const name of ["image", "new", "root.tar.gz", "vmlinuz"])
        fs.rmSync(path.join(this.#alpine, name), { force: true });
    } else await this.#docker.remove(id);
    this.#patch(await this.status());
  }

  async shellCommand(id) {
    definition(id);
    if (id !== "alpine") return this.#docker.shellCommand(id);
    const bin = program(this.dir);
    if (!bin || !fs.existsSync(path.join(this.#alpine, "image"))) throw new No("Set up Alpine first.");
    return "& " + [bin, ...options(this.#alpine, "image")].map(ps).join(" ");
  }

  #files(box) {
    const data = this.#app.store.dir;
    return new Work(box.cwd, [data, checkpointsOf(data)], box.readOnly);
  }

  async #start(box) {
    if (box.id !== "alpine") return this.#docker.start(box.id, box.readOnly);
    const bin = program(this.dir);
    if (!bin || !fs.existsSync(path.join(this.#alpine, "image"))) throw new No("Set up Alpine first.");
    const vm = new Machine(bin, this.#alpine, "image");
    box.vm = vm;
    await vm.must(box.readOnly ? "chmod 755 /work" : "chown worker /work");
    return vm;
  }

  // Each machine has one queue. Copying the result of one command back must
  // finish before another one can see the folder.
  #use(task, lane, id, work) {
    definition(id);
    if (!task.id || task.engagementId || !lane.cwd) throw new No("Choose a project folder first.");
    const look = readOnly(task, lane);
    const key = JSON.stringify([id, task.id, lane.cwd, look]);
    let box = this.#boxes.get(key);
    if (box?.vm?.stopped) {
      this.#drop(key, box);
      box = undefined;
    }
    if (!box) {
      box = { id, task: task.id, cwd: lane.cwd, readOnly: look };
      box.files = this.#files(box);
      this.#boxes.set(key, box);
      box.turn = this.#start(box)
        .then((vm) => {
          box.vm = vm;
          if (this.#boxes.get(key) !== box) vm.close();
        })
        .catch((error) => {
          this.#drop(key, box);
          throw error;
        });
    }
    const next = box.turn.then(() => {
      if (this.#boxes.get(key) !== box) throw new No("This Linux machine was closed.");
      if (box.readOnly !== readOnly(task, lane)) throw new No("The task's access changed. Try again.");
      return work(box);
    });
    box.turn = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  async exec(task, lane, id, command, { timeout = 120_000, signal, input } = {}) {
    return this.#use(task, lane, id, async ({ files, vm }) => {
      signal?.throwIfAborted();
      await files.send(vm);
      const seconds = Math.max(1, Math.min(1800, Math.ceil(timeout / 1000)));
      const script = `cd /work && timeout -k 3 ${seconds} sh -c ${quote(command)}`;
      const { code, bytes } = await vm.run(worker(script), Buffer.from(input ?? ""), {
        signal,
        timeout: seconds * 1000 + 15_000,
      });
      const restored = await files.receive(vm, () => !readOnly(task, lane));
      return { code, output: bytes.toString().trimEnd(), restored, refused: [], here: [] };
    });
  }

  begin(task, lane, id, command) {
    return this.#use(task, lane, id, async (box) => {
      await box.files.send(box.vm);
      const job = token();
      const file = `/tmp/${job}`;
      const run = `sh -c ${quote(command)}; echo "(exit code $?)"; touch ${file}.done`;
      const script = `cd /work || exit 1
setsid sh -c ${quote(run)} >${file}.log 2>&1 </dev/null &
echo $!`;
      const pid = (await box.vm.must(worker(script))).toString().trim();
      if (!/^\d+$/.test(pid)) throw new No("The Linux job did not start.");
      this.#jobs.set(job, { box, lane, command, pid, at: Date.now() });
      return { job, refused: [], here: [] };
    });
  }

  async job(task, job, { start, stop, signal } = {}) {
    const known = this.#jobs.get(job);
    if (!known || known.box.task !== task.id || known.box.readOnly !== readOnly(task, known.lane))
      throw new No(`There is no job "${job}" in this task.`);
    const { box, lane, command, at, pid } = known;
    return this.#use(task, lane, box.id, async (current) => {
      if (box !== current) throw new No("The Linux job ended.");
      const file = `/tmp/${job}`;
      const skip = Math.max(0, Math.trunc(Number(start)) || 0);
      const script = `${stop ? `if [ ! -e ${file}.done ]; then kill -KILL -- -${pid} 2>/dev/null; touch ${file}.done; fi` : ""}
if [ ! -e ${file}.done ] && kill -0 ${pid} 2>/dev/null; then echo RUNNING; else echo DONE; fi
wc -c <${file}.log
tail -c +${skip + 1} ${file}.log | tail -c 20000`;
      const bytes = await box.vm.must(worker(script), undefined, { signal });
      const [state, size, ...lines] = bytes.toString().split("\n");
      await box.files.receive(box.vm, () => !readOnly(task, lane));
      return {
        running: state === "RUNNING",
        size: Number(size),
        text: lines.join("\n"),
        command,
        seconds: Math.round((Date.now() - at) / 1000),
      };
    });
  }

  add(task, lane, id, names, signal) {
    return this.#use(task, lane, id, async (box) => {
      if (id === "alpine") return packages(box.vm, names, signal);
      const result = await this.#docker.add(box.vm, names, signal);
      this.#forgetJobs(box);
      box.files = this.#files(box);
      await box.files.send(box.vm);
      return result + "\nThe machine restarted. Temporary files and background jobs are gone.";
    });
  }

  #forgetJobs(box) {
    for (const [job, entry] of this.#jobs) if (entry.box === box) this.#jobs.delete(job);
  }

  #drop(key, box) {
    if (this.#boxes.get(key) === box) this.#boxes.delete(key);
    this.#forgetJobs(box);
    return box.vm?.close();
  }

  #end(when) {
    return Promise.all(
      [...this.#boxes].filter(([, box]) => when(box)).map(([key, box]) => this.#drop(key, box)),
    );
  }

  forget(task) {
    return this.#end((box) => box.task === task.id);
  }
  close() {
    this.#end(() => true).catch(() => {});
  }
}
