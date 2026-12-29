// Hover, focus or tap anything marked with a tip to read what it does.
// The card follows WCAG 1.4.13: Esc dismisses it, the pointer can move onto it,
// and it stays until the pointer or focus leaves.
import { WORDS } from "./words.mjs";

const OPEN_DELAY = 350;
const CLOSE_DELAY = 120;

/** Attributes for any element: <button ...${tip("send")}>. */
export function tip(key, extra) {
  const [title, text] = WORDS[key];
  return customTip(title, extra ? `${text} ${extra}` : text);
}

/** For explanations that depend on data, such as one particular model. */
export const customTip = (title, text) => ({
  "data-tip": text,
  "data-tip-title": title,
  "aria-description": text, // read by screen readers without hover or focus
});

/** For controls that people work in, where a card would be in the way. Explain mode still shows it. */
export const quietTip = (key) => ({ ...tip(key), "data-tip-quiet": true });

let card;
let owner;
let timer;

/** Puts a floating element next to its anchor and keeps it on screen. */
export function place(element, anchor, gap = 8) {
  const box = anchor.getBoundingClientRect();
  // At most as tall as the larger side, so it does not cover its anchor.
  element.style.maxHeight = `min(560px, ${Math.max(240, box.top - gap - 8, innerHeight - box.bottom - gap - 8)}px)`;
  const { offsetWidth: width, offsetHeight: height } = element;
  const below = box.bottom + gap + height <= innerHeight || box.top < height + gap;
  // Show it beside list entries, so that the entries above and below stay reachable.
  const beside = anchor.matches(".nav-item") && box.right + gap + width <= innerWidth - 8;
  const top = beside ? box.top : below ? box.bottom + gap : box.top - gap - height;
  const left = beside ? box.right + gap : Math.min(Math.max(8, box.left), innerWidth - width - 8);
  element.style.top = `${Math.max(8, Math.min(top, innerHeight - height - 8))}px`;
  element.style.left = `${left}px`;
}

function show(target) {
  clearTimeout(timer);
  if (owner === target || !target.isConnected) return;
  hide();
  owner = target;
  const title = document.createElement("strong");
  title.textContent = target.dataset.tipTitle ?? "";
  const text = document.createElement("span");
  text.textContent = target.dataset.tip;
  card.replaceChildren(title, text);
  card.showPopover();
  place(card, target);
}

function hide() {
  clearTimeout(timer);
  if (!owner) return;
  owner = undefined;
  card.hidePopover();
}

const explaining = () => document.documentElement.classList.contains("explaining");

export function setExplaining(on) {
  document.documentElement.classList.toggle("explaining", on);
  if (!on) hide();
  document.dispatchEvent(new CustomEvent("explaining", { detail: on }));
}

export function startTips() {
  card = document.createElement("div");
  card.id = "tip-card";
  card.role = "tooltip";
  card.popover = "manual"; // top layer, so it is never hidden behind a dialog
  document.body.append(card);

  const tipped = (event) => {
    const target = event.target.closest?.("[data-tip]");
    return target?.dataset.tipQuiet && !explaining() ? undefined : target;
  };
  let tabbed = false; // the page also moves the focus itself, which should not open a card
  document.addEventListener("pointerdown", () => (tabbed = false), true);

  document.addEventListener("pointerover", (event) => {
    if (event.pointerType === "touch") return;
    if (card.contains(event.target)) return clearTimeout(timer);
    const target = tipped(event);
    if (!target) return; // keep the pending hide
    clearTimeout(timer);
    if (target === owner) return;
    timer = setTimeout(() => show(target), owner || explaining() ? 60 : OPEN_DELAY);
  });
  document.addEventListener("pointerout", (event) => {
    if (event.relatedTarget && card.contains(event.relatedTarget)) return;
    if (tipped(event)?.contains(event.relatedTarget)) return;
    clearTimeout(timer);
    timer = setTimeout(hide, CLOSE_DELAY);
  });
  document.addEventListener("focusin", (event) => {
    const target = tipped(event);
    if (target && tabbed) show(target);
  });
  document.addEventListener("focusout", hide);
  new MutationObserver(() => owner?.isConnected === false && hide()).observe(document.body, {
    childList: true,
    subtree: true,
  });
  // Only when the explained control itself moves, not while output streams in.
  document.addEventListener("scroll", (event) => owner && event.target.contains(owner) && hide(), true);

  // While explaining, a click or tap explains a control instead of using it.
  const intercept = (event) => {
    if (!explaining() || event.target.closest("[data-always-works]")) return;
    event.preventDefault();
    event.stopPropagation();
    const target = tipped(event);
    if (event.type === "click") target ? show(target) : hide();
  };
  for (const type of ["click", "mousedown", "submit"]) {
    document.addEventListener(type, intercept, true);
  }

  document.addEventListener(
    "keydown",
    (event) => {
      tabbed = event.key === "Tab";
      if (event.key !== "Escape") return;
      if (owner) {
        hide();
        event.stopPropagation(); // the first Esc closes only the explanation
      } else if (explaining()) setExplaining(false);
    },
    true,
  );
}
