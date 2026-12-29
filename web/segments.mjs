// When models get a tool pack: always, on demand, or never.
import { customTip, html } from "./ui.mjs";

export const SETTINGS = {
  always: ["Always", "In front of the model in every step."],
  needed: [
    "When needed",
    "The model looks it up by itself when it needs it. That keeps every step small and cheap.",
  ],
  off: ["Off", "Models cannot use it."],
};

/** Three options side by side. `usual` applies while nothing is chosen. */
export function Segments({ value, usual, onPick, label }) {
  const now = value ?? usual;
  return html`
    <span class=${`segments ${value ? "" : "usual"}`} role="radiogroup" aria-label=${label}>
      ${Object.entries(SETTINGS).map(([id, [name, text]]) => html`
        <button
          type="button"
          key=${id}
          role="radio"
          aria-checked=${now === id}
          onClick=${() => onPick(value === id ? undefined : id)}
          ...${customTip(name, `${text}${usual === id ? " This is the usual setting." : ""}`)}
        >${name}</button>
      `)}
    </span>
  `;
}

export const without = (map = {}, id, value) => {
  const next = { ...map, [id]: value };
  if (!value) delete next[id];
  return next;
};
