// Names and descriptions of the access and effort levels, used wherever they are chosen or
// shown.
export const ACCESS = {
  look: { name: "Look only", icon: "eye", text: "Reads the folder. Cannot change anything or go online." },
  edit: {
    name: "Edit folder",
    icon: "edit",
    text: "Changes files in this folder only. No internet. Asks before anything wider.",
  },
  internet: {
    name: "Edit and internet",
    icon: "globe",
    text: "Also reaches public websites, for example to install packages. Your own local services stay blocked.",
  },
  full: {
    name: "Everything, ask me",
    icon: "alert",
    text: "No sandbox. Every command, program and website waits for your yes.",
  },
  bypass: {
    name: "Bypass permissions",
    icon: "bolt",
    text: "No sandbox and no questions: the model uses your computer as you do. Only for work you could undo, and best while you watch.",
  },
};
export const EFFORTS = { low: "Quick", medium: "Balanced", high: "Deep", max: "Maximum" };

const OFFERED = ["minimal", "low", "medium", "high", "xhigh", "max"];

/** The lowest effort level the model offers at or above the wanted one, else its highest. */
export function pickEffort(wanted = "high", offered = []) {
  if (!offered.length || offered.includes(wanted)) return offered.length ? wanted : undefined;
  const steps = OFFERED.filter((step) => offered.includes(step));
  return (
    steps.find((step) => OFFERED.indexOf(step) >= OFFERED.indexOf(wanted)) ?? steps.at(-1) ?? offered.at(-1)
  );
}
