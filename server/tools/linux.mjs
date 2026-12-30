// Tools for programs that need Linux, in a machine inside the app. See server/linux.mjs.
import { MACHINES } from "../machines.mjs";
import { No, breather } from "../reach.mjs";

const windows = process.platform === "win32";
const reach = "linux";
const machine = {
  type: "string",
  enum: MACHINES.map(({ id }) => id),
  description: windows ? "alpine by default" : "kali by default in security work, otherwise ubuntu",
};
const LONGEST = 16_000;

const usual = ({ engagement }) => (windows ? "alpine" : engagement ? "kali" : "ubuntu");
const chosen = (context, id) => {
  if (id && !MACHINES.some((entry) => entry.id === id))
    throw new No(`There is no machine "${id}". There are: ${MACHINES.map((entry) => entry.id).join(", ")}.`);
  return id || usual(context);
};
/** Shortens long output. Most of what is kept is from the end, which usually says the most. */
const fit = (text) =>
  text.length <= LONGEST
    ? text
    : `${text.slice(0, LONGEST * 0.3)}\n\n… (${text.length - LONGEST} characters left out; write to a file and read parts of it) …\n\n${text.slice(-LONGEST * 0.7)}`;
/** Notes about hosts and ports the command could not reach, and about what was restored. */
const reached = ({ refused, here, restored = [] }) =>
  `${restored.map((what) => `\n(${what})`).join("")}${refused.length ? `\n(Not in scope, so unreachable: ${refused.slice(0, 8).join(", ")})` : ""}${here.length ? `\n(${here.map((port) => `127.0.0.1:${port}`).join(", ")} is what runs on the user's computer, not in this machine)` : ""}`;

export default {
  id: "linux",
  name: "Linux machines",
  icon: "box",
  about: windows
    ? "Run Linux programs in a machine of their own. Each task gets a copy of the project."
    : "Kali and other Linux systems inside the app, with their tools. A model gets its own copy with only the project folder in it, and in security work it reaches only the scope.",
  when: ({ engagement }) => (engagement ? "always" : "needed"),
  tools: [
    {
      id: "linux_run",
      name: "Run in Linux",
      about: windows
        ? "Runs a command in Linux. The first time, you are asked whether it may be set up."
        : "Runs a command in Kali, Ubuntu or another Linux. The first time, you are asked whether it may be set up.",
      description: windows
        ? "Run a shell command in a Linux machine. The project is at /work. Alpine runs offline. Use linux_install to add programs. With background: true it returns a job for linux_job."
        : "Run a shell command in an isolated Linux machine; the project folder is at /work. Kali has nmap, sqlmap, ffuf, nuclei, nikto, gobuster, sslscan, testssl, gitleaks and more, with word lists in /usr/share/dirb/wordlists; Ubuntu has compilers and languages. In an engagement only in-scope hosts that the command names are reachable, name lookups are off (use nmap -n -sT -Pn), and 127.0.0.1 is the machine itself, except for ports that the command names, such as 127.0.0.1:3000: if 127.0.0.1 is in scope, they lead to the user's computer. With background: true it returns a job for linux_job.",
      input: {
        command: { type: "string" },
        machine,
        seconds: { type: "integer", description: "Time limit, 120 by default, at most 1800" },
        background: { type: "boolean", description: "For commands that take a long time" },
      },
      required: ["command"],
      reach,
      shown: ({ command, machine: id }) => `${id ? `(${id}) ` : ""}${command}`,
      risky: ({ command }) => String(command),
      sample: { command: "cat /etc/os-release | head -2; id -un", machine: "alpine" }, // replaced by a machine that is already set up
      expect: /NAME=[\s\S]*worker/,
      async run({ command, machine: wanted, seconds = 120, background }, context) {
        const { app, task, lane, signal, leave } = context;
        const id = chosen(context, wanted);
        await app.linux.assertReady(id, leave);
        if (background) {
          const started = await app.linux.begin(task, lane, id, String(command));
          return `Started as job ${started.job}. Read it with linux_job.${reached(started)}`;
        }
        const limit = Math.min(1800, Math.max(1, Number(seconds) || 120));
        const { code, output, ...reaches } = await app.linux.exec(task, lane, id, String(command), {
          timeout: limit * 1000,
          signal,
        });
        return `${code === 124 || code === 137 ? `(stopped after ${limit} seconds)` : `(exit code ${code})`}${reached(reaches)}\n${fit(output) || "(no output)"}`;
      },
    },
    {
      id: "linux_job",
      name: "Look at a job",
      about: "Shows what something that runs in the background has printed, waits for it, or ends it.",
      description:
        "Read the output of a background job in Linux. wait: seconds to wait for it to finish or print more. stop: end it.",
      input: {
        job: { type: "string" },
        start: { type: "integer", description: "Byte to read on from" },
        wait: { type: "integer", description: "At most 300" },
        stop: { type: "boolean" },
      },
      required: ["job"],
      reach,
      rare: true,
      shown: ({ job, stop }) => `${job}${stop ? " (stop)" : ""}`,
      async run({ job, start = 0, wait = 0, stop }, { app, task, signal }) {
        const until = Date.now() + Math.min(300, Number(wait) || 0) * 1000;
        const breathe = breather(0);
        let now = await app.linux.job(task, String(job), { start, stop, signal });
        while (now.running && Date.now() < until) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          await breathe();
          signal?.throwIfAborted();
          now = await app.linux.job(task, String(job), { start, signal });
        }
        return `${now.running ? `Running for ${now.seconds} seconds` : "Finished"}: ${now.command.slice(0, 200)}\n${fit(now.text) || "(nothing printed yet)"}\n(read up to byte ${now.size})`;
      },
    },
    {
      id: "linux_install",
      name: "Install in Linux",
      about:
        "Adds programs to the task's Linux machine from its official packages. Leaves your computer's own programs alone.",
      description:
        "Install packages of the distribution in the task's Linux machine (apt, apk or dnf names). Do this instead of apt in linux_run, which has no rights for it.",
      input: { packages: { type: "array", items: { type: "string" } }, machine },
      required: ["packages"],
      reach,
      rare: true,
      shown: ({ packages }) => [packages].flat().join(" "),
      async run({ packages, machine: wanted }, context) {
        const { app, task, lane, signal, leave } = context;
        const id = chosen(context, wanted);
        await app.linux.assertReady(id, leave);
        const names = [packages]
          .flat()
          .map(String)
          .flatMap((name) => name.split(/[\s,]+/))
          .filter(Boolean)
          .slice(0, 40);
        const said = await app.linux.add(task, lane, id, names, signal);
        return `Installed ${names.join(", ")}.${said.trim() ? `\n${said.trim().slice(-600)}` : ""}`;
      },
    },
    {
      id: "linux_machines",
      name: "List the machines",
      about: "Shows which Linux systems there are, which are set up, and what they bring.",
      description: "List the Linux machines, whether each is set up, and the groups of programs it can have.",
      reach,
      rare: true,
      sample: {},
      expect: windows ? /alpine/ : /kali/,
      async run(_args, { app }) {
        const { engine, machines } = await app.linux.status();
        return `${engine ? `Engine: ${engine.name}${engine.problem ? ` (${engine.problem})` : ""}` : "No engine is set up yet. linux_run asks the user for it."}\n${machines.map(({ id, name, ready, about, sets }) => `- ${id}: ${name}, ${ready ? "ready" : "not set up"}. ${about}${sets.length ? ` ${sets.map((set) => `${set.name}${set.start ? "" : " (can be added)"}: ${set.packages}`).join("; ")}` : ""}`).join("\n")}`;
      },
    },
  ],
};
