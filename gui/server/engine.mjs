// Drives the unmodified Codex engine: `codex-app-server` speaking
// newline-delimited JSON-RPC on stdio. Protocol: codex-rs/app-server/README.md
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { createInterface } from "node:readline";

// Codex hands its whole environment to commands the model runs, so anything
// secret-looking is dropped before the engine ever sees it.
const SECRET_NAME =
  /KEY|TOKEN|SECRET|PASS|CREDENTIAL|AUTH|DSN|_PAT$|(?:DATABASE|DB|REDIS|MONGO\w*|POSTGRES\w*)_UR[IL]$|^(ANTHROPIC|CLAUDE|OPENAI|CODEX)_/i;
const ANSWER_LIMIT = 60_000;

export const cleanEnv = (env) =>
  Object.fromEntries(
    Object.entries(env).filter(([name]) => !SECRET_NAME.test(name)),
  );

/**
 * Emits "notification" ({method, params}), "request" ({id, method, params};
 * answer with reply() or refuse()), and "exit" (reason).
 */
export class Engine extends EventEmitter {
  #child;
  #nextId = 1;
  #pending = new Map();
  #stderr = "";

  async start({ bin, home, env = {}, cwd = home }) {
    const child = spawn(bin, [], {
      cwd,
      env: { ...cleanEnv(process.env), ...env, CODEX_HOME: home },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.#child = child;
    child.stderr.on("data", (chunk) => {
      this.#stderr = (this.#stderr + chunk).slice(-4000);
    });
    createInterface({ input: child.stdout }).on("line", (line) =>
      this.#receive(line),
    );
    child.stdin.on("error", () => {}); // reported once, by "exit"
    const gone = (reason) => {
      if (this.#child !== child) return;
      this.#child = undefined;
      const error = new Error(`The Codex engine stopped (${reason}).`);
      for (const { reject } of this.#pending.values()) reject(error);
      this.#pending.clear();
      this.emit("exit", `${reason}\n${this.#stderr}`.trim());
    };
    child.on("error", (error) => gone(error.message));
    child.on("exit", (code, signal) => gone(signal ?? `exit code ${code}`));

    const info = await this.call("initialize", {
      clientInfo: { name: "manyrein", title: "Manyrein", version: "1.0.0" },
      // The whole diff after every single edit; checkpoints show changes better.
      capabilities: { experimentalApi: true, optOutNotificationMethods: ["turn/diff/updated"] },
    });
    this.#send({ method: "initialized" });
    return info;
  }

  get running() {
    return Boolean(this.#child);
  }

  /** Every call is answered quickly; long work reports through notifications. `lasting`: this one ends when it ends. */
  call(method, params = {}, { lasting } = {}) {
    return new Promise((resolve, reject) => {
      if (!this.#child) return reject(new Error("The engine is not running."));
      const id = this.#nextId++;
      const timer = !lasting && setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error("The engine did not answer for a minute. Try again; if that does not help, close the app with Ctrl+C and start it again."));
      }, ANSWER_LIMIT + (params.timeoutMs ?? 0)); // commands bring their own limit
      const settled = (finish) => (value) => (clearTimeout(timer), finish(value));
      this.#pending.set(id, { resolve: settled(resolve), reject: settled(reject) });
      this.#send({ id, method, params });
    });
  }

  reply(id, result) {
    this.#send({ id, result });
  }

  refuse(id, message) {
    this.#send({ id, error: { code: -32000, message } });
  }

  stop() {
    this.#child?.kill();
  }

  #send(message) {
    this.#child?.stdin.write(JSON.stringify(message) + "\n");
  }

  #receive(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return; // not protocol traffic
    }
    if (message.method) {
      this.emit(message.id === undefined ? "notification" : "request", message);
      return;
    }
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
