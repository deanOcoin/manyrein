// Form fields for the arguments of a tool, generated from its schema.
import { customTip, html, useEffect, useRef, useState } from "./ui.mjs";

const LONG =
  /^(?:text|content|code|command|prompt|question|note|brief|body|description|request|script|rules)$/;
const isPlace = (value) => typeof value === "string" && value.includes("{{");
const nameOf = (name) => (name[0].toUpperCase() + name.slice(1)).replaceAll("_", " ");
const shown = (value) =>
  value == null ? "" : typeof value === "string" ? value : JSON.stringify(value, null, 2);

/**
 * Converts the text of a field to the type the tool expects. Text with {{…}} stays as it is,
 * a flow fills it in later.
 */
function read(text, { type, items }) {
  if (text === "") return undefined;
  if (isPlace(text)) return text;
  if (type === "integer" || type === "number") return Number(text);
  if (type === "array" && items?.type === "string") return text.split("\n").filter((line) => line.trim());
  if (type === "array" || type === "object") {
    try {
      return JSON.parse(text);
    } catch {
      return text; // the tool says what is wrong with it
    }
  }
  return text;
}

function Field({ name, schema, required, value, onChange, places }) {
  const { type, enum: options, description = "", items } = schema;
  const words = customTip(
    `${nameOf(name)}${required ? "" : " (optional)"}`,
    description || `A ${{ integer: "whole number", array: "list" }[type] ?? type}.`,
  );
  const isList = type === "array" && items?.type === "string";
  const given = isList && Array.isArray(value) ? value.join("\n") : shown(value);
  const [text, setText] = useState(given);
  // Typed text comes back as `value`. If something else does, for example after an undo, the
  // field has to be updated.
  const own = useRef(value);
  useEffect(() => {
    if (JSON.stringify(own.current) !== JSON.stringify(value)) setText(given);
    own.current = value;
  }, [value]);
  const label = html`<span>${nameOf(name)}${required ? "" : html` <span class="muted small">optional</span>`}</span>`;
  if (type === "boolean")
    return html`
      <label class="check" ...${words}>
        <input
          type="checkbox"
          checked=${value === true}
          onChange=${(event) => onChange(event.target.checked || undefined)}
        />
        <span>
          ${nameOf(name)}
          ${description && html`<br /><span class="muted small">${description}</span>`}
        </span>
      </label>
    `;
  if (options)
    return html`
      <label class="field" ...${words}>
        ${label}
        <select value=${value ?? ""} onChange=${(event) => onChange(event.target.value || undefined)}>
          <option value="">${required ? "Choose…" : "Usual"}</option>
          ${options.map((option) => html`<option key=${option} value=${option}>${option}</option>`)}
        </select>
      </label>
    `;
  const change = (event) => {
    setText(event.target.value);
    onChange((own.current = read(event.target.value, schema)));
  };
  const isLong = isList || type === "object" || type === "array" || LONG.test(name);
  return html`
    <label class="field" ...${words}>
      ${label}
      ${isLong
        ? html`
          <textarea
            class="mono"
            rows=${isList ? 2 : 3}
            placeholder=${isList ? "One per line" : type === "string" ? "" : "JSON"}
            value=${text}
            onInput=${change}
          ></textarea>
        `
        : html`
          <input
            class=${type === "string" ? "" : "num-field"}
            type=${type === "string" || places ? "text" : "number"}
            placeholder=${description.slice(0, 70)}
            value=${text}
            onInput=${change}
          />
        `}
    </label>
  `;
}

/** `places`: allows {{…}} in place of a value, as in a flow. */
export function Arguments({ tool, args, onChange, places }) {
  const names = Object.keys(tool.input ?? {});
  if (!names.length) return html`<p class="muted small">This tool needs nothing else.</p>`;
  const ordered = [...names].sort((a, b) => tool.required.includes(b) - tool.required.includes(a));
  const set = (name, value) => {
    const next = { ...args, [name]: value };
    if (value === undefined) delete next[name];
    onChange(next);
  };
  return ordered.map(
    (name) =>
      html`
        <${Field}
          key=${`${tool.id} ${name}`}
          name=${name}
          schema=${tool.input[name]}
          required=${tool.required.includes(name)}
          value=${args?.[name]}
          places=${places}
          onChange=${(value) => set(name, value)}
        />
      `,
  );
}
