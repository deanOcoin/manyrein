// Commands in readable form. Used by the page and by the server's checks, so what is shown,
// what is checked and what runs are the same text.

/** The command as the model wrote it, without the engine's shell wrapper. */
export function plainCommand(command = "") {
  // The engine quotes the Windows program and the script separately. It uses the
  // same shell quoting for the script on both systems.
  const script =
    command.match(/^\S*sh -l?c ([\s\S]+)$/)?.[1] ??
    command.match(/^"[A-Z]:\\+Windows\\+System32\\+WindowsPowerShell\\+v1\.0\\+powershell\.exe" -NoProfile -Command ([\s\S]+)$/i)?.[1];
  if (!script) return command;
  // The wrapper quotes the script in pieces and mixes quoting styles.
  return script.replace(
    /'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"|\\([\s\S])/g,
    (_, single, double, bare) => single ?? double?.replace(/\\(["$`\\])/g, "$1") ?? bare,
  );
}

/** Replaces characters that reorder or hide text with their code, so that what you read is what runs. */
export const visible = (text) =>
  text.replace(/[\p{Cc}\p{Cf}\p{DI}\u2028\u2029]/gu, (c) =>
    "\n\t".includes(c) ? c : `⟨U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}⟩`,
  );
