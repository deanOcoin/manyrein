// Shared building blocks for every screen.
import { Component, h } from "./vendor/preact.mjs";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "./vendor/hooks.mjs";
import htm from "./vendor/htm.mjs";
import { place, tip } from "./tips.mjs";

export const html = htm.bind(h);
export * from "./vendor/hooks.mjs";
export { render } from "./vendor/preact.mjs";
export { customTip, quietTip, tip } from "./tips.mjs";

/** Renders a component again only if `same(before, now)` is false. */
export function memo(Part, same) {
  return class extends Component {
    shouldComponentUpdate(next) {
      return !same(this.props, next);
    }
    render(props) {
      return h(Part, props);
    }
  };
}
/**
 * Error boundary: an error stays in one part of the page, and the user can try again.
 * `onError` can remove what failed to render.
 */
export class Guard extends Component {
  componentDidCatch(error) {
    console.error(error);
    if (this.props.onError) return this.props.onError(error);
    this.setState({ error });
  }
  render({ children }, { error }) {
    if (!error) return children;
    return html`
      <div class="notice bad guard" role="alert">
        <${Icon} name="alert" />
        <div>
          <span>This part of the page stopped working: ${error.message}</span>
          <button type="button" class="button" onClick=${() => this.setState({ error: undefined })}>
            Try again
          </button>
        </div>
      </div>
    `;
  }
}

export const calm = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)") ?? { matches: false };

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
  alert:
    "M12 9v4m0 4h.01M10.3 4.2L2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z",
  shield: "M12 3l7.5 3v5.5c0 4.6-3.1 8-7.5 9.5-4.4-1.5-7.5-4.9-7.5-9.5V6z",
  coin: "M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM14.8 9.2c-.5-.9-1.5-1.4-2.8-1.4-1.6 0-2.8.8-2.8 2s1 1.8 2.8 2.1c1.9.3 3 .9 3 2.2s-1.3 2.1-3 2.1c-1.4 0-2.5-.6-3-1.6M12 6v12",
  file: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5",
  terminal: "M5 7l5 5-5 5M12 17h7",
  gear: "M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  globe:
    "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z",
  folder:
    "M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z",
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
  wrench:
    "M20 6.500l-3 3-2.500-2.500 3-3a5 5 0 0 0-6.600 6.200L4.500 16.600a2 2 0 0 0 2.900 2.900l6.400-6.400A5 5 0 0 0 20 6.500z",
  window: "M4 5h16v14H4zM4 9h16M7 7h.01M9.5 7h.01",
  screen: "M3.5 5h17v11.500h-17zM9 20h6M12 16.500V20",
  box: "M12 3l8 4.200v9.600L12 21l-8-4.200V7.200zM4 7.200l8 4.300 8-4.300M12 11.500V21",
  graph: "M4 5h5v5H4zM15 4h5v5h-5zM15 15h5v5h-5zM9 7.500h3.500v10H15M12.500 6.500H15",
  export: "M12 15V4M7.500 8L12 3.500 16.500 8M5 14v5.500h14V14",
  import: "M12 4v11M7.500 10.500L12 15l4.500-4.500M5 14v5.500h14V14",
  play: "M8 5.500v13l10.500-6.500z",
  undo: "M9 6L4.500 10.500 9 15M5 10.500h9a5 5 0 0 1 0 10h-2",
  redo: "M15 6l4.500 4.500L15 15M19 10.500h-9a5 5 0 0 0 0 10h2",
  fit: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  tidy: "M4 6h7M4 12h12M4 18h9M18 6h2M20 12h.01M17 18h3",
  copies: "M8.500 8.500H20V20H8.500zM15.500 8.500V4H4v11.500h4.500",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7.500V12l3 2",
  hand: "M8 12V6.500a1.500 1.500 0 0 1 3 0V11M11 11V4.800a1.500 1.500 0 0 1 3 0V11M14 11V6.500a1.500 1.500 0 0 1 3 0v7.500c0 4-2.300 7-5.800 7-2.700 0-4.200-1.300-5.500-3.700L4.200 14c-.9-1.700 1-3 2.300-1.700L8 14",
  sidebar: "M4 5h16v14H4zM9.500 5v14",
  book: "M5 4.500h10.500A3.500 3.500 0 0 1 19 8v12H8.500A3.500 3.500 0 0 1 5 16.500zM8.500 8.500H15M8.500 12H15",
  bolt: "M13 3L5 13.500h6L10.500 21 19 10.500h-6z",
  more: "M6 12h.01M12 12h.01M18 12h.01",
  note: "M5 4h14v11l-5 5H5zM14 20v-5h5",
  linux: "M4 5h16v14H4zM7.500 9.500l3 2.500-3 2.500M12.500 15h4",
};

/**
 * Whether the pointer really moved. A list that changes under a resting mouse also fires
 * move events, and those must not select anything.
 */
export const isMoved = ({ movementX, movementY }) => Boolean(movementX || movementY);

export const Icon = ({ name, size = 16 }) => html`
  <svg width=${size} height=${size} viewBox="0 0 24 24" aria-hidden="true"><path d=${ICONS[name]} /></svg>
`;

/** A button with only an icon. Its accessible name comes from the tip. */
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
    ><${Icon} name=${icon} /></button>
  `;
}

function switchView(event) {
  if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
  const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
  if (!step && event.key !== "Home" && event.key !== "End") return;
  const items = [...event.currentTarget.querySelectorAll("button:enabled")];
  const current = items.indexOf(event.target);
  if (current < 0) return;
  event.preventDefault();
  const next = items.at(step ? (current + step) % items.length : event.key === "Home" ? 0 : -1);
  next.focus({ preventScroll: true });
  next.click();
  // Opening a different view mounts a fresh composer. Arrow keys should stay on the switch.
  requestAnimationFrame(() => {
    if (next.isConnected && document.activeElement.matches(".composer textarea")) {
      next.focus({ preventScroll: true });
    }
  });
}

/** Two views of the same thing, of which one is shown. `views` is [[id, icon, name, tip key]]. */
export const Switch = ({ views, value, onPick, label }) => html`
  <span class="segments switch-view" role="radiogroup" aria-label=${label} onKeyDown=${switchView}>
    ${views.map(([id, icon, name, words]) => html`
      <button
        type="button"
        key=${id}
        role="radio"
        tabindex=${value === id ? 0 : -1}
        aria-checked=${value === id}
        onClick=${() => value !== id && onPick(id)}
        ...${tip(words)}
      ><${Icon} name=${icon} size=${15} />${name}</button>
    `)}
  </span>
`;

/** Brings the sidebar back. Only visible while that is hidden. */
export const SidebarButton = () => html`
  <span class="sidebar-button">
    <${IconButton}
      icon="sidebar"
      tipKey="sidebar"
      onClick=${() => document.dispatchEvent(new Event("flip-sidebar"))}
    />
  </span>
`;

/** The popover itself scrolls. Keep keyboard focus inside it without moving the page behind it. */
function menuItems(panel) {
  return [...panel.querySelectorAll("button:enabled, input:enabled, select:enabled, a[href]")].filter(
    (item) => !item.hasAttribute("data-menu-search") && item.checkVisibility() && item.closest(".menu") === panel,
  );
}

function focusItem(item, block = "nearest") {
  if (!item) return;
  item.focus({ preventScroll: true });
  item.scrollIntoView({ block, inline: "nearest", behavior: "instant", container: "nearest" });
}

/** The native popover target handles second click, Escape, light dismissal and return focus. */
export function Menu({
  label,
  children,
  class: extra = "",
  width = 340,
  panelClass = "",
  panelRole = "group",
  ...rest
}) {
  const id = useId();
  const button = useRef();
  const panel = useRef();
  const search = useRef();
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!open) return;
    const anchor = button.current;
    const menu = panel.current;
    const fit = () => {
      if (menu.matches(":popover-open") && anchor.isConnected) place(menu, anchor, 6);
    };
    fit();
    search.current = null;
    const items = menuItems(menu);
    const selected = items.find((item) => item.getAttribute("aria-checked") === "true");
    focusItem(selected ?? items[0], selected ? "center" : "nearest");

    const grown = new ResizeObserver(fit);
    grown.observe(menu);
    grown.observe(anchor);
    grown.observe(anchor.parentElement);
    const visible = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting && menu.matches(":popover-open")) menu.hidePopover();
    });
    visible.observe(anchor);
    const onScroll = (event) => {
      // Scrolling the popover or streaming a transcript elsewhere must never force a layout here.
      if (event.target.contains(anchor)) fit();
    };
    const onFocus = ({ target }) => {
      if (target !== anchor && !menu.contains(target) && menu.matches(":popover-open")) menu.hidePopover();
    };
    addEventListener("resize", fit);
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("focusin", onFocus);
    return () => {
      grown.disconnect();
      visible.disconnect();
      removeEventListener("resize", fit);
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("focusin", onFocus);
    };
  }, [open]);

  const close = () => panel.current?.hidePopover();
  const onTriggerKey = (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (!open) button.current.click();
    else focusItem(menuItems(panel.current).at(event.key === "ArrowUp" ? -1 : 0));
  };
  const onKeyDown = (event) => {
    const { key, target } = event;
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    // Tab exits a menu in one step. Panels with forms keep their natural tab order.
    if (key === "Tab" && panelRole === "menu") return close();
    // In particular, the custom spending cap is a numeric field with its own arrow keys.
    if (target.closest("input, select, textarea, [contenteditable]")) return;
    if(key === "/" && panel.current.querySelector("[data-menu-search]")){
      event.preventDefault();
      panel.current.querySelector("[data-menu-search]").focus({preventScroll:true});
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[key];
    const typing = key.length === 1 && key !== " ";
    if (!step && key !== "Home" && key !== "End" && !typing) return;
    const items = menuItems(panel.current);
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(target);
    if (typing) {
      // Consecutive letters narrow the match. Repeating a letter cycles through matching entries.
      const now = performance.now();
      const letter = key.toLowerCase();
      const previous = search.current;
      const prefix = previous && now - previous.at < 650 && previous.prefix !== letter
        ? previous.prefix + letter
        : letter;
      search.current = { prefix, at: now };
      const first = Math.max(0, index + (prefix.length === 1 ? 1 : 0));
      const order = [...items.slice(first), ...items.slice(0, first)];
      focusItem(order.find((item) => item.textContent.trim().toLowerCase().startsWith(prefix)));
      return;
    }
    search.current = null;
    focusItem(items.at(step ? (index + step) % items.length : key === "Home" ? 0 : -1));
  };
  return html`
    <button
      type="button"
      ref=${button}
      id=${id + "-trigger"}
      class=${`menu-button ${extra}`}
      aria-expanded=${open}
      aria-controls=${id}
      aria-haspopup=${panelRole === "menu" ? "menu" : undefined}
      popovertarget=${id}
      onKeyDown=${onTriggerKey}
      ...${rest}
    >${label}<${Icon} name="down" size=${13} /></button>
    <div
      ref=${panel}
      id=${id}
      role=${panelRole}
      aria-labelledby=${id + "-trigger"}
      popover="auto"
      class=${`menu ${panelClass}`}
      onKeyDown=${onKeyDown}
      style=${{ width: `${width}px` }}
      onToggle=${(event) => setOpen(event.newState === "open")}
    >${open && children(close)}</div>
  `;
}

/** Keeps the typed text while the page renders again. `onSave` is called on blur or Enter. */
export function TextField({ value, onSave, ...rest }) {
  const [text, setText] = useState(value ?? "");
  useEffect(() => setText(value ?? ""), [value]);
  const save = (event) => {
    const given = event.target.value.trim();
    if (onSave(given) === false) setText(value ?? ""); // the value was rejected
  };
  return html`
    <input value=${text} onInput=${(event) => setText(event.target.value)} onChange=${save} ...${rest} />
  `;
}

/** `keeps`: the dialog contains input, so a click outside must not close it. */
export function Dialog({ title, onClose, children, wide, keeps }) {
  const dialog = useRef();
  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close(); // closing it also returns the focus
  }, []);
  return html`
    <dialog
      ref=${dialog}
      class=${wide ? "wide" : ""}
      aria-label=${title}
      onClose=${(event) => {
        // close() during unmount queues a native event. By the time it
        // arrives another dialog may already own the same piece of state.
        if (event.currentTarget.isConnected) onClose?.(event);
      }}
      closedby=${keeps ? "closerequest" : "any"}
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
  ms < 1000
    ? `${Math.round(ms)} ms`
    : ms < 60_000
      ? `${(ms / 1000).toFixed(1)}s`
      : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;

export function ago(time) {
  const minutes = (Date.now() - time) / 60_000;
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${Math.floor(minutes)}m ago`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h ago`;
  return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
