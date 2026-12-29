// What a real app can do and a web page cannot: folders, files, windows. In a
// browser every one of these has a stand-in, so the page works in both.
import { attempt, toast } from "./store.mjs";

export const desktop = globalThis.desktop;
export const isMac = /mac/i.test(desktop?.platform ?? navigator.platform);
/** How a shortcut is written on this computer. */
export const keys = (text) =>
  isMac ? text.replace("Mod+", "⌘").replace("Shift+", "⇧") : text.replace("Mod+", "Ctrl+");

export async function pickFolder() {
  if (desktop) return (await desktop.pickFolder()).folder;
  return (await attempt("pickFolder"))?.folder;
}

/** Saves a text as a file, where you want it. */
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

/** -> { name, text } of a file you choose, or undefined */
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
