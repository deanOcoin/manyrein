// The app's server, in its own process, so that heavy work never makes the window stutter.
import { EventEmitter } from "node:events";
import { launch, runningCopy } from "../server/launch.mjs";
import { wire } from "./wire.mjs";

const { parentPort } = process;
const events = new EventEmitter().setMaxListeners(0); // events from the window process, such as those of the models' browser
let running;

const { call } = wire(
  {
    on: (hear) => parentPort.on("message", ({ data }) => hear(data)),
    post: (message) => parentPort.postMessage(message),
  },
  {
    /**
     * `env`: variables of the login shell. They arrive as a message, because other programs can
     * read the environment a process is started with.
     */
    async start(env) {
      Object.assign(process.env, env);
      const already = await runningCopy();
      if (already) return { already };
      running = await launch({
        shell: { call, events },
        tell: (text, share) => call("progress", text, share),
      });
      return { url: running.url, urlOnce: running.urlOnce };
    },
    async event(name, data) {
      events.emit(name, data);
    },
    async stop() {
      running?.close();
      setImmediate(() => process.exit(0));
    },
  },
);
