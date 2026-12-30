// The Windows sandbox needs a one-time setup on computers without native process
// isolation. Only start it when the user asks. Windows asks for an administrator then.
const settingUp = new WeakMap();

export async function sandboxReady(engine) {
  if (process.platform !== "win32") return true;
  const { status } = await engine.call("windowsSandbox/readiness");
  return status === "ready";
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
    if (!success || !(await sandboxReady(engine))) {
      throw new Error(error || "Windows could not set up the sandbox. Try again.");
    }
    return true;
  } finally {
    clearTimeout(timer);
    engine.off("notification", done);
    engine.off("exit", stopped);
  }
}
