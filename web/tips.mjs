// Rest the pointer on anything marked with a tip, or reach it with Tab, to read what it does.
// The card belongs to that one thing. It goes away with the pointer, lets clicks through, and
// never covers what it explains. To read one in peace, explain mode keeps it open.
import { WORDS } from "./words.mjs";

const REST = 420; // ms the pointer has to rest before the first card opens
const NEXT = 70; // the same while someone goes from one explanation to the next
const WARM = 500; // for this long after a card has closed

/** Attributes for any element: <button ...${tip("send")}>. */
export function tip(key, extra) {
  const [title, text] = WORDS[key];
  return customTip(title, extra ? `${text} ${extra}` : text);
}

/**
 * For explanations that depend on data, such as one particular model. `facts` is a short
 * line below the text.
 */
export const customTip = (title, text, facts) => ({
  "data-tip": text,
  "data-tip-title": title,
  "data-tip-facts": facts || undefined,
  "aria-description": facts ? `${text} ${facts}` : text, // read by screen readers without hover or focus
});

/** For controls that people work in, where a card would be in the way. Explain mode still shows it. */
export const quietTip = (key) => ({ ...tip(key), "data-tip-quiet": true });

let card;
let gone; // notices when the explained thing is taken off the page
let owner; // what the open card explains
let under; // what the pointer is on, if it has a tip
let used; // was clicked, so its card stays away until the pointer has left
let timer;
let closedAt = -Infinity;
let pointer = { x: 0, y: 0 };
let isIdle = true; // the pointer has not moved since it got here, or since the last click, key or scroll
let isPinned = false; // opened by a click in explain mode, stays until the next one
let byKeyboard = false;
let tabbed = false; // the page also moves the focus itself, which should not open a card

const clamp = (value, low, high) => Math.max(low, Math.min(value, high));

/** Puts a floating element next to its anchor and keeps it on screen. */
export function place(element, anchor, gap = 8) {
  const box = anchor.getBoundingClientRect();
  // At most as tall as the larger side, so it does not cover its anchor.
  element.style.maxHeight = `min(560px, calc(100dvh - 16px), ${Math.max(144, box.top - gap - 8, innerHeight - box.bottom - gap - 8)}px)`;
  const { offsetWidth: width, offsetHeight: height } = element;
  const below = box.bottom + gap + height <= innerHeight || box.top < height + gap;
  element.style.top = `${clamp(below ? box.bottom + gap : box.top - gap - height, 8, innerHeight - height - 8)}px`;
  element.style.left = `${clamp(box.left, 8, innerWidth - width - 8)}px`;
}

/** Entries of a list are explained beside it, so that the ones above and below stay readable. */
const LISTED = ".nav-item, .option, .choice, .run-step, .tool, .fnode";
const GAP = 8;

function placeCard(target) {
  const { offsetWidth: width, offsetHeight: height } = card;
  const box = target.getBoundingClientRect();
  const put = (left, top) => {
    card.style.left = `${Math.round(clamp(left, GAP, innerWidth - width - GAP))}px`;
    card.style.top = `${Math.round(clamp(top, GAP, innerHeight - height - GAP))}px`;
  };
  if (target.matches(LISTED)) {
    const list = (target.closest(".menu") ?? target).getBoundingClientRect();
    if (list.right + GAP + width <= innerWidth - GAP) return put(list.right + GAP, box.top);
    if (list.left - GAP - width >= GAP) return put(list.left - GAP - width, box.top);
  }
  const isTall = box.height > 150; // then its edges can be far from the pointer
  const [top, bottom] = isTall && !byKeyboard ? [pointer.y - 6, pointer.y + 14] : [box.top, box.bottom];
  const left = byKeyboard ? box.left : clamp(pointer.x - 28, box.left, Math.max(box.left, box.right - width));
  put(left, bottom + GAP + height <= innerHeight - GAP ? bottom + GAP : top - GAP - height);
}

const line = (tag, text) => Object.assign(document.createElement(tag), { textContent: text ?? "" });
function show(target) {
  clearTimeout(timer);
  if (!target.isConnected || owner === target) return;
  owner = target;
  const { tip: text, tipTitle, tipFacts } = target.dataset;
  card.replaceChildren(
    line("strong", tipTitle),
    line("span", text),
    ...(tipFacts ? [line("small", tipFacts)] : []),
  );
  card.showPopover();
  placeCard(target);
  gone.observe(document.body, { childList: true, subtree: true });
}

function hide() {
  clearTimeout(timer);
  isPinned = byKeyboard = false;
  if (!owner) return;
  owner = undefined;
  closedAt = performance.now();
  gone.disconnect();
  card.hidePopover();
}

const explaining = () => document.documentElement.classList.contains("explaining");

export function setExplaining(on) {
  document.documentElement.classList.toggle("explaining", on);
  if (!on) hide();
  document.dispatchEvent(new CustomEvent("explaining", { detail: on }));
}

function tipped({ target }) {
  const found = target.closest?.("[data-tip]");
  return found?.dataset.tipQuiet && !explaining() ? undefined : (found ?? undefined);
}

/** After a click, a key press or scrolling, nothing opens until the pointer moves again. */
function quiet() {
  isIdle = true;
  hide();
}

export function startTips() {
  card = document.createElement("div");
  card.id = "tip-card";
  card.role = "tooltip";
  card.popover = "manual"; // top layer, so it is never hidden behind a dialog
  document.body.append(card);
  gone = new MutationObserver(() => owner?.isConnected === false && hide());

  document.addEventListener("pointerover", (event) => {
    if (event.pointerType === "touch") return;
    const target = event.buttons ? undefined : tipped(event);
    if (target === under) return;
    under = target;
    used = undefined;
    isIdle = true;
    if (!isPinned) hide();
  });
  document.addEventListener("pointermove", (event) => {
    const { pointerType, clientX: x, clientY: y } = event;
    if (pointerType === "touch" || (x === pointer.x && y === pointer.y)) return; // the page moved, not the pointer
    pointer = { x, y };
    if (byKeyboard) hide();
    if (!isIdle) return;
    isIdle = false;
    if (!under || under === used || isPinned) return;
    const isNext = performance.now() - closedAt < WARM || explaining();
    timer = setTimeout(() => show(under), isNext ? NEXT : REST);
  });
  const leave = () => {
    under = used = undefined;
    if (!isPinned) hide();
  };
  document.documentElement.addEventListener("pointerleave", leave);
  addEventListener("blur", leave);
  document.addEventListener(
    "pointerdown",
    () => {
      tabbed = false;
      used = under;
      if (!explaining()) quiet();
    },
    true,
  );
  document.addEventListener("wheel", () => owner && !isPinned && quiet(), { capture: true, passive: true });
  // Only when the explained thing itself moves, not while output streams in elsewhere.
  document.addEventListener("scroll", (event) => owner && event.target.contains(owner) && quiet(), true);

  document.addEventListener("focusin", (event) => {
    const target = tabbed && tipped(event);
    if (!target) return;
    hide();
    // Dismissing a popover can briefly restore focus to its trigger during Tab.
    // Opening another popover synchronously then throws, and the final focus
    // may be on the next control. Use the same cancelable timer as pointer tips.
    timer = setTimeout(() => {
      if (!tabbed || document.activeElement !== event.target) return;
      byKeyboard = true;
      show(target);
    }, 0);
  });
  document.addEventListener("focusout", () => byKeyboard && hide());

  // While explaining, a click or tap explains a control instead of using it.
  const intercept = (event) => {
    if (!explaining() || event.target.closest("[data-always-works]")) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.type !== "click") return;
    const target = tipped(event);
    hide();
    if (!target) return;
    show(target);
    isPinned = true;
  };
  for (const type of ["click", "mousedown", "submit"]) {
    document.addEventListener(type, intercept, true);
  }

  document.addEventListener(
    "keydown",
    (event) => {
      tabbed = event.key === "Tab";
      if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
      const isAsked = isPinned || byKeyboard;
      if (!tabbed) quiet();
      if (event.key !== "Escape") return;
      // The first Esc closes only an explanation that somebody asked for.
      if (isAsked) (event.preventDefault(), event.stopPropagation());
      else if (explaining()) setExplaining(false);
    },
    true,
  );
}
