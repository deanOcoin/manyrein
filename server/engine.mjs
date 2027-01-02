// Drives the unmodified Codex engine: `codex-app-server` speaking
// newline-delimited JSON-RPC on stdio. Protocol:
// https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import { createInterface } from "node:readline";
import { commandEnv, moduleEnv, sandboxReady } from "./windows.mjs";

// Codex passes its whole environment to the commands a model runs, so remove everything that
// looks like a secret before the engine starts.
const SECRET_NAME =
  /KEY|TOKEN|SECRET|PASS|CREDENTIAL|AUTH|DSN|_PAT$|(?:DATABASE|DB|REDIS|MONGO\w*|POSTGRES\w*)_UR[IL]$|^(ANTHROPIC|CLAUDE|OPENAI|CODEX)_/i;
const MODULES = /^PSModulePath$/i;
const ANSWER_LIMIT = 60_000;

export const cleanEnv = (env) => ({
  ...Object.fromEntries(
    Object.entries(env).filter(([name]) => !SECRET_NAME.test(name) && !MODULES.test(name)),
  ),
  ...moduleEnv(env),
});

/**
 * Emits "notification" ({method, params}), "request" ({id, method, params};
 * answer with reply() or refuse()), and "exit" (reason).
 */
export class Engine extends EventEmitter {
  #child;
  #nextId = 1;
  #pending = new Map();
  #asked = new Map(); // our id for a request from the engine -> { child, id }; ids start at 0 again in a new process
  #questions = 0;
  #stderr = "";
  #ready;

  async start({ bin, home, env = {}, cwd = home }) {
    this.#ready = process.platform !== "win32";
    // Use the copy that comes with Windows. An unrelated program's own pwsh.exe can
    // be on PATH and need a newer version of Windows.
    const environment = { ...cleanEnv(process.env), ...env, CODEX_HOME: home };
    if (process.platform === "win32") {
      environment.CODEX_POWERSHELL_PATH = path.join(
        process.env.SystemRoot,
        "System32/WindowsPowerShell/v1.0/powershell.exe",
      );
      Object.assign(environment, commandEnv(home));
    }
    this.home = home;
    const child = spawn(bin, [], {
      cwd,
      env: environment,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.#child = child;
    child.stderr.on("data", (chunk) => {
      this.#stderr = (this.#stderr + chunk).slice(-4000);
    });
    createInterface({ input: child.stdout }).on("line", (line) => this.#receive(line, child));
    child.stdin.on("error", () => {}); // reported once, by "exit"
    const gone = (reason) => {
      if (this.#child !== child) return;
      this.#child = undefined;
      const error = new Error(`The Codex engine stopped (${reason}).`);
      for (const { reject } of this.#pending.values()) reject(error);
      this.#pending.clear();
      this.#asked.clear(); // nobody waits for these replies any more
      this.emit("exit", `${reason}\n${this.#stderr}`.trim());
    };
    child.on("error", (error) => gone(error.message));
    child.on("exit", (code, signal) => gone(signal ?? `exit code ${code}`));

    // Initialization has no task side effects. Discard a child that never became
    // ready before the app retries, including any late replies on its pipes.
    let info;
    try {
      info = await this.call("initialize", {
        clientInfo: { name: "manyrein", title: "Manyrein", version: "1.0.0" },
        // The full diff after every single edit is not needed; checkpoints show changes better.
        capabilities: { experimentalApi: true, optOutNotificationMethods: ["turn/diff/updated"] },
      });
    } catch (error) {
      if (this.#child === child) {
        this.#child = undefined;
        child.kill();
        const force = setTimeout(() => child.kill("SIGKILL"), 2000);
        force.unref();
        child.once("exit", () => clearTimeout(force));
      }
      throw error;
    }
    this.#send({ method: "initialized" });
    return info;
  }

  get running() {
    return Boolean(this.#child);
  }

  /**
   * Sends a request to the engine. It normally answers quickly, and long work reports through
   * notifications. `lasting` turns off the timeout for calls that return only when the work is
   * done. `isSetup` is only for the command that finishes the setup of the sandbox.
   */
  call(method, params = {}, { lasting, isSetup } = {}) {
    if (
      !this.#ready &&
      !isSetup &&
      /^(?:thread\/(?:start|resume|fork)|turn\/start|command\/exec)$/.test(method)
    ) {
      return sandboxReady(this).then((ready) => {
        if (!ready) throw new Error("Set up the Windows sandbox before you run a task.");
        this.#ready = true;
        return this.call(method, params, { lasting });
      });
    }
    if (method === "command/exec") params = { ...params, env: { ...commandEnv(this.home), ...params.env } };
    return new Promise((resolve, reject) => {
      if (!this.#child) return reject(new Error("The engine is not running."));
      const id = this.#nextId++;
      const timer =
        !lasting &&
        setTimeout(
          () => {
            this.#pending.delete(id);
            reject(
              Object.assign(
                new Error("The engine did not answer for a minute. Try again or restart Manyrein."),
                { code: "ENGINE_TIMEOUT", method },
              ),
            );
          },
          ANSWER_LIMIT + (params.timeoutMs ?? 0),
        ); // commands have their own timeout on top
      const settled = (finish) => (value) => (clearTimeout(timer), finish(value));
      this.#pending.set(id, { resolve: settled(resolve), reject: settled(reject) });
      this.#send({ id, method, params });
    });
  }

  reply(id, result) {
    this.#answer(id, { result });
  }

  refuse(id, message) {
    this.#answer(id, { error: { code: -32000, message } });
  }

  #answer(name, answer) {
    const { child, id } = this.#asked.get(name) ?? {};
    this.#asked.delete(name);
    if (child && child === this.#child) this.#send({ id, ...answer });
  }

  stop() {
    this.#child?.kill();
  }

  #send(message) {
    this.#child?.stdin.write(JSON.stringify(message) + "\n");
  }

  #receive(line, child) {
    if (child !== this.#child) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return; // not protocol traffic
    }
    if (message.method && message.id !== undefined) {
      const name = `q${++this.#questions}`;
      this.#asked.set(name, { child, id: message.id });
      return void this.emit("request", { ...message, id: name });
    }
    if (message.method) return void this.emit("notification", message);
    const waiting = this.#pending.get(message.id);
    if (!waiting) return;
    this.#pending.delete(message.id);
    if (message.error) {
      const error = new Error(message.error.message);
      error.data = message.error.data;
      waiting.reject(error);
    } else {
      waiting.resolve(message.result);
    }
  }
}
