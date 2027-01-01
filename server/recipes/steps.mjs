// The supplied examples are ordinary editable graphs. All model assignments
// inherit the task model unless the user chooses a different one on the canvas.
import { draw } from "../../web/flow-presets.mjs";

export const model = (prompt, more) => ({ kind: "model", prompt, ...more });
export const reader = (prompt, more) => model(prompt, { talk: "new", files: "read", ...more });

export const recipe = (id, group, name, about, steps, lines, { tip, example }) => ({
  ...draw({ id, name, about }, steps, lines),
  group,
  tip,
  example,
});
