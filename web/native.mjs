// Native features: folders, files and windows. Each has a fallback for the browser, so the
// page works in both.
import { attempt, toast } from "./store.mjs";

export const desktop = globalThis.desktop;
export const isMac = desktop ? desktop.platform === "darwin" : /mac/i.test(navigator.platform);
export const folderName = (cwd) => cwd.split(/[\\/]/).at(-1) || cwd;
/** Formats a shortcut for this platform. */
export const keys = (text) =>
  isMac ? text.replace("Mod+", "⌘").replace("Shift+", "⇧") : text.replace("Mod+", "Ctrl+");

export async function pickFolder() {
  if (desktop) return (await desktop.pickFolder()).folder;
  return (await attempt("pickFolder"))?.folder;
}

/** Saves a text as a file: with a save dialog in the desktop app, as a download in a browser. */
export async function saveFile(name, text, type = "application/json") {
  if (desktop) {
    const place = await desktop.saveFile(name, text);
    if (place) toast(`Saved as ${place.split(/[\\/]/).at(-1)}.`);
    return Boolean(place);
  }
  const link = document.createElement("a");
  link.href = `data:${type};charset=utf-8,${encodeURIComponent(text)}`;
  link.download = name;
  link.click();
  return true;
}

/** Lets the user choose a file. -> { name, text } or undefined */
export function openFile(accept) {
  if (desktop) return desktop.openSetup();
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement("input"), { type: "file", accept });
    input.addEventListener("change", async () => {
      const [file] = input.files;
      if (file?.size > 1_000_000) return (toast("That file is too large for a setup.", "bad"), resolve());
      resolve(file && { name: file.name, text: await file.text() });
    });
    input.addEventListener("cancel", () => resolve());
    input.click();
  });
}

export const fileName = (text) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "setup";
