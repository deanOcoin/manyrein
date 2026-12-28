// Shared building blocks for every screen.
import { h } from "./vendor/preact.mjs";
import { useEffect, useRef, useState } from "./vendor/hooks.mjs";
import htm from "./vendor/htm.mjs";
import { place, tip } from "./tips.mjs";

export const html = htm.bind(h);
export * from "./vendor/hooks.mjs";
export { render } from "./vendor/preact.mjs";
export { customTip, quietTip, tip } from "./tips.mjs";

const ICONS = {
  plus: "M12 5v14M5 12h14",
  search: "M21 21l-4.3-4.3M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14z",
  send: "M12 19V5M6 11l6-6 6 6",
  stop: "M7 7h10v10H7z",
  minus: "M6 12h12",
  down: "M6 9l6 6 6-6",
  right: "M9 6l6 6-6 6",
  back: "M15 6l-6 6 6 6",
  check: "M5 12.5l4.5 4.5L19 7.5",
  close: "M6 6l12 12M18 6L6 18",
  alert: "M12 9v4m0 4h.01M10.3 4.2L2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z",
  shield: "M12 3l7.5 3v5.5c0 4.6-3.1 8-7.5 9.5-4.4-1.5-7.5-4.9-7.5-9.5V6z",
  coin: "M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM14.8 9.2c-.5-.9-1.5-1.4-2.8-1.4-1.6 0-2.8.8-2.8 2s1 1.8 2.8 2.1c1.9.3 3 .9 3 2.2s-1.3 2.1-3 2.1c-1.4 0-2.5-.6-3-1.6M12 6v12",
  file: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5",
  terminal: "M5 7l5 5-5 5M12 17h7",
  gear: "M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z",
  folder: "M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z",
  edit: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
  trash: "M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13",
  star: "M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z",
  help: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.3a2.6 2.6 0 0 1 5 .9c0 1.7-2.5 2.2-2.5 3.8M12 17.2h.01",
  chart: "M4 20V4M4 20h16M8.5 16v-5M13 16V7.5M17.5 16v-3",
  target: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h.01",
  steps: "M5 6h.01M5 12h.01M5 18h.01M9.5 6H20M9.5 12H20M9.5 18H20",
  layers: "M12 3.5l9 4.5-9 4.5L3 8zM3.5 12.5L12 17l8.5-4.5M3.5 16.5L12 21l8.5-4.5",
  swap: "M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4",
  flag: "M5 21V4M5 4.5h12l-2.5 4 2.5 4H5",
  image: "M4 5h16v14H4zM4 16l4.5-4.5 4 4 2.5-2.5L20 18M15.5 9.5h.01",
  sun: "M12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM12 2.5v2M12 19.5v2M4.5 12h-2M21.5 12h-2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4",
  moon: "M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z",
  refresh: "M20 11.5a8 8 0 1 0-2 5.8M20 5v6.5h-6.5",
  pin: "M9 4h6l-1 6 3.5 3.5h-11L10 10zM12 13.5V21",
};

export const Icon = ({ name, size = 16 }) => html`
  <svg width=${size} height=${size} viewBox="0 0 24 24" aria-hidden="true">
    <path d=${ICONS[name]} />
  </svg>
`;

/** An icon-only button. Its name comes from the tip, so it is never a mystery. */
export function IconButton({ icon, tipKey, onClick, class: extra = "", ...rest }) {
  const words = tip(tipKey);
  return html`
    <button
      type="button"
      class=${`icon-button ${extra}`}
      aria-label=${words["data-tip-title"]}
      onClick=${onClick}
      ...${words}
      ...${rest}
    >
      <${Icon} name=${icon} />
    </button>
  `;
}

/** A button that opens a panel next to itself. Esc or a click outside closes it. */
export function Menu({ label, children, class: extra = "", width = 340, ...rest }) {
  const button = useRef();
  const panel = useRef();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const fit = () => button.current && place(panel.current, button.current, 6); // it can be gone with its page
    fit();
    panel.current.querySelector("input, [aria-checked=true], button")?.focus({ preventScroll: true });
    const grown = new ResizeObserver(fit); // what is in it can still load
    grown.observe(panel.current);
    addEventListener("resize", fit);
    return () => (grown.disconnect(), removeEventListener("resize", fit));
  }, [open]);
  const close = () => panel.current.hidePopover();
  const onKeyDown = (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const items = [...panel.current.querySelectorAll("button:not(:disabled), input")];
    items.at((items.indexOf(document.activeElement) + step) % items.length)?.focus();
  };
  return html`
    <button
      type="button"
      ref=${button}
      class=${`menu-button ${extra}`}
      aria-expanded=${open}
      onClick=${() => panel.current.togglePopover()}
      ...${rest}
    >
      ${label}<${Icon} name="down" size=${13} />
    </button>
    <div
      ref=${panel}
      popover="auto"
      class="menu"
      onKeyDown=${onKeyDown}
      style=${{ width: `${width}px` }}
      onToggle=${(event) => setOpen(event.newState === "open")}
    >
      ${open && children(close)}
    </div>
  `;
}

/** Keeps what is being typed although the page is redrawn meanwhile; `onSave` gets it when you leave the field or press Enter. */
export function TextField({ value, onSave, ...rest }) {
  const [text, setText] = useState(value ?? "");
  useEffect(() => setText(value ?? ""), [value]);
  return html`<input value=${text} onInput=${(event) => setText(event.target.value)} onChange=${(event) => onSave(event.target.value.trim())} ...${rest} />`;
}

export function Dialog({ title, onClose, children, wide }) {
  const dialog = useRef();
  useEffect(() => dialog.current.showModal(), []);
  return html`
    <dialog
      ref=${dialog}
      class=${wide ? "wide" : ""}
      aria-label=${title}
      onClose=${onClose}
      closedby="any"
    >
      <div class="dialog-body">
        <header>
          <h2>${title}</h2>
          <${IconButton} icon="close" tipKey="close" onClick=${() => dialog.current.close()} />
        </header>
        ${children}
      </div>
    </dialog>
  `;
}

// ------------------------------------------------------------- formatting

export const money = (usd) =>
  usd == null ? "?" : usd === 0 ? "$0" : usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;

export const count = (n) =>
  n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n ?? 0}`;

export const duration = (ms) =>
  ms < 1000 ? `${Math.round(ms)} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;

export function ago(time) {
  const minutes = (Date.now() - time) / 60_000;
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${Math.floor(minutes)}m ago`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h ago`;
  return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
