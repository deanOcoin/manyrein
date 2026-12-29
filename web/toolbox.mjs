// The engine's own tools, in plain words, and what decides whether a model gets
// them. The app's many other tools are in server/tools. No browser code in here:
// the server uses it too, and a test compares it with what really goes out.

/** What the engine calls it -> [name, what it is for]. */
export const TOOLS = {
  exec_command: [
    "Run commands",
    "Reads and searches files, runs tests and builds. Everything runs inside the sandbox.",
  ],
  write_stdin: [
    "Wait for slow commands",
    "Comes back to a command that is still running and reads the rest of what it prints.",
  ],
  apply_patch: ["Edit files", "Changes exact lines, so you can see every edit and undo it."],
  update_plan: ["Keep a plan", "Its to-do list for bigger jobs, shown in the conversation."],
  view_image: ["Look at pictures", "Opens screenshots and other pictures in the folder."],
};

/** GPT models on a ChatGPT plan call them from inside scripts, where waiting is not a tool of its own. */
export const basicTools = (model) => [
  "exec_command",
  ...(model.plan ? [] : ["write_stdin"]),
  "apply_patch",
  "update_plan",
  "view_image",
];

/** -> [{ id, off }]; `off` says why the model does not get that tool. */
export const toolsFor = ({ model }) =>
  basicTools(model).map((id) => ({
    id,
    off:
      id === "view_image" && !model.vision
        ? "The host does not list this model as able to see pictures."
        : undefined,
  }));

/** The engine's name for all tools of one tool server. */
export const serverId = (name) => `mcp__${name.replaceAll("-", "_")}`;
