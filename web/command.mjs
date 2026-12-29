// Commands as people read them. Used by the page and by the server's checks,
// so what you see, what is checked and what runs are the same text.

/** The command as the model wrote it, without the engine's shell wrapper. */
export function plainCommand(command = "") {
  const script = command.match(/^\S*sh -l?c ([\s\S]+)$/)?.[1];
  if (!script) return command;
  // The wrapper quotes the script piece by piece, in whatever style fits.
  return script.replace(
    /'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"|\\([\s\S])/g,
    (_, single, double, bare) => single ?? double?.replace(/\\(["$`\\])/g, "$1") ?? bare,
  );
}

/** Characters that reorder or hide text are spelled out, so what you read is what runs. */
export const visible = (text) =>
  text.replace(/[\p{Cc}\p{Cf}\p{DI}\u2028\u2029]/gu, (c) =>
    "\n\t".includes(c) ? c : `⟨U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}⟩`,
  );
