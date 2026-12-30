// The commands and the Tools page use the same list of systems.
export const { Linux, MACHINES } =
  process.platform === "win32" ? await import("./linux-windows.mjs") : await import("./linux.mjs");
