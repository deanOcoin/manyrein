// The enlarged view has an independent camera and a local preview level.
// No action here writes a preference, edits a workflow or starts a model.
import { EFFORTS } from "./levels.mjs";
import { sceneName } from "./sky.mjs";
import { createView } from "./space.mjs";
import { state } from "./store.mjs";
import { Icon, calm, customTip, html, useId, useLayoutEffect, useRef, useState } from "./ui.mjs";

const MIN_ZOOM = 0.6;
const MAX_ZOOM = 2.4;
const clamp = (n, low, high) => Math.max(low, Math.min(n, high));
const home = () => ({ yaw: 0, pitch: 0, zoom: 1 });

// All camera input is folded into one draw per frame. Keep frame-by-frame changes
// out of the component tree, including while dragging with pointer capture.
function attachCamera(dialog, stage, setZoom, setOrbit) {
  const view = createView(stage);
  let position = home();
  let shown = home();
  let slug;
  let level;
  let pointer;
  let automatic = false;
  let hovering = false;
  let manual = false;
  let arc = 0;
  let frame = 0;
  let last;
  let disposed = false;
  function request() {
    if (!disposed && !frame && !document.hidden && dialog.open) frame = requestAnimationFrame(draw);
  }
  function draw(time) {
    frame = 0;
    if (disposed || document.hidden || !dialog.open || !stage.clientWidth || !stage.clientHeight) return;
    const dt = Math.min(0.06, (time - (last ?? time)) / 1000);
    const drift = hovering && !pointer && !manual && !calm.matches;
    if (automatic) position.yaw += 0.18 * dt;
    if (drift) arc += dt;
    shown = drift
      ? {
          ...position,
          yaw: position.yaw + 0.32 * Math.sin(arc * 0.55),
          pitch: position.pitch + 0.085 * Math.sin(arc * 0.76),
        }
      : { ...position };
    view.render(slug, level, shown);
    if (automatic || drift) {
      last = time;
      request();
    } else last = undefined;
  }
  function stopDrift() {
    if (!manual) position = { ...shown, zoom: position.zoom };
    manual = true;
    if (automatic) {
      automatic = false;
      setOrbit(false);
    }
  }
  function reset() {
    stopDrift();
    position = shown = home();
    arc = 0;
    manual = hovering = false;
    setZoom(1);
    request();
  }
  function orbit() {
    const start = !automatic;
    stopDrift();
    automatic = start;
    setOrbit(start);
    request();
  }
  function turn(x, y) {
    stopDrift();
    position.yaw += x;
    position.pitch = clamp(position.pitch + y, -1.35, 1.35);
    request();
  }
  function magnify(factor) {
    position.zoom = clamp(position.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    // Disabling the focused button normally sends focus to the document body.
    // Move it to the view first so arrows and reset keep working at either end.
    if ((position.zoom === MAX_ZOOM && document.activeElement?.matches(".observatory-zoom-in")) ||
        (position.zoom === MIN_ZOOM && document.activeElement?.matches(".observatory-zoom-out"))) {
      stage.focus({ preventScroll: true });
    }
    setZoom(position.zoom);
    request();
  }
  function wheel(event) {
    if (event.metaKey || event.altKey || !event.deltaY) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1;
    const delta = -event.deltaY * unit * (event.ctrlKey ? 0.012 : 0.002);
    magnify(Math.exp(clamp(delta, -0.4, 0.4)));
  }
  function keys(event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const step = event.shiftKey ? 0.32 : 0.11;
    switch (event.key) {
      case "ArrowLeft":
        turn(-step, 0);
        break;
      case "ArrowRight":
        turn(step, 0);
        break;
      case "ArrowUp":
        turn(0, step);
        break;
      case "ArrowDown":
        turn(0, -step);
        break;
      case "+":
      case "=":
        magnify(1.2);
        break;
      case "-":
      case "_":
        magnify(1 / 1.2);
        break;
      case "Home":
      case "0":
        reset();
        break;
      default:
        return; // Escape, Tab and native button activation stay native.
    }
    event.preventDefault();
    event.stopPropagation();
  }
  function enter(event) {
    if (event.pointerType === "touch" || pointer || automatic) return;
    manual = false;
    hovering = true;
    arc = 0;
    request();
  }
  function leave() {
    hovering = false;
    request();
  }
  function down(event) {
    if (pointer || !event.isPrimary || event.button !== 0) return;
    stage.focus({ preventScroll: true });
    stage.setPointerCapture(event.pointerId);
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    stage.classList.add("dragging");
    stopDrift();
    request();
  }
  function move(event) {
    if (pointer?.id !== event.pointerId) return;
    turn((event.clientX - pointer.x) * 0.006, (pointer.y - event.clientY) * 0.006);
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  }
  function up(event) {
    if (!pointer || (event && event.pointerId !== pointer.id)) return;
    const { id } = pointer;
    pointer = undefined;
    if (stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
    stage.classList.remove("dragging");
  }
  function visibility() {
    cancelAnimationFrame(frame);
    frame = 0;
    last = undefined;
    if (document.hidden) {
      hovering = false;
      up();
    } else request();
  }
  const lifetime = new AbortController();
  const options = { signal: lifetime.signal };
  dialog.addEventListener("keydown", keys, options);
  stage.addEventListener("wheel", wheel, { ...options, passive: false });
  stage.addEventListener("pointerenter", enter, options);
  stage.addEventListener("pointerleave", leave, options);
  stage.addEventListener("pointerdown", down, options);
  stage.addEventListener("pointermove", move, options);
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"])
    stage.addEventListener(name, up, options);
  document.addEventListener("visibilitychange", visibility, options);
  calm.addEventListener("change", request, options);
  const size = new ResizeObserver(request);
  size.observe(stage);
  return {
    orbit,
    reset,
    magnify,
    show(model, effort) {
      slug = model;
      level = effort;
      request();
    },
    dispose() {
      disposed = true;
      lifetime.abort();
      size.disconnect();
      up();
      cancelAnimationFrame(frame);
      view.dispose();
    },
  };
}

export function Observatory({ slug, effort, onClose }) {
  const [level, choose] = useState(Object.hasOwn(EFFORTS, effort) ? effort : "high");
  const [zoom, setZoom] = useState(1);
  const [auto, setOrbit] = useState(false);
  const dialog = useRef();
  const stage = useRef();
  const camera = useRef();
  const help = useId();
  const model = state.models.find((item) => item.slug === slug)?.name ?? slug?.split("/").at(-1);
  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    const controls = attachCamera(element, stage.current, setZoom, setOrbit);
    camera.current = controls;
    return () => {
      controls.dispose();
      element.close();
    };
  }, []);
  useLayoutEffect(() => camera.current.show(slug, level), [slug, level]);
  return html`
    <dialog class="observatory" ref=${dialog} aria-label="3D preview" closedby="any" onClose=${onClose}>
      <div class="observatory-stage" ref=${stage} tabindex="0" autofocus role="group"
        aria-label="3D view" aria-describedby=${help}></div>
      <header>
        <div aria-live="polite" aria-atomic="true">
          <h2 class="observatory-title">${sceneName(slug, level)}</h2>
          <div class="observatory-caption">
            ${model && html`<span class="clip">${model}</span>`}
            <span class="observatory-badge">Preview only</span>
          </div>
        </div>
        <button type="button" class="observatory-close" aria-label="Close preview"
          ...${customTip("Close preview", "Press Escape to return to your task.")}
          onClick=${() => dialog.current.close()}>
          <${Icon} name="close" size=${19} />
        </button>
      </header>
      <footer>
        <div class="observatory-levels" role="group" aria-label="Preview reasoning level">
          ${Object.entries(EFFORTS).map(
            ([id, name]) => html`
            <button type="button" key=${id} data-effort=${id} aria-pressed=${level === id}
              onClick=${() => choose(id)}>
              <span class="observatory-mark" aria-hidden="true"></span>${name}
            </button>
          `,
          )}
        </div>
        <div class="observatory-tools" role="group" aria-label="Camera controls">
          <button type="button" class="observatory-orbit" aria-pressed=${auto}
            ...${customTip("Auto orbit", "Turn the view continuously. Drag or use the arrow keys to take over.")}
            onClick=${() => camera.current.orbit()}>
            <${Icon} name="globe" size=${16} />Auto orbit
          </button>
          <div class="observatory-zoom">
            <button type="button" aria-label="Zoom out" class="observatory-zoom-out" disabled=${zoom <= MIN_ZOOM}
              onClick=${() => camera.current.magnify(1 / 1.2)}><${Icon} name="minus" /></button>
            <output aria-label="Zoom">${Math.round(zoom * 100)}%</output>
            <button type="button" aria-label="Zoom in" class="observatory-zoom-in" disabled=${zoom >= MAX_ZOOM}
              onClick=${() => camera.current.magnify(1.2)}><${Icon} name="plus" /></button>
          </div>
          <button type="button" class="observatory-reset" aria-label="Reset view" onClick=${() => camera.current.reset()}
            ...${customTip("Reset view", "Restore the original angle and zoom. You can also press 0.")}>
            <${Icon} name="fit" size=${16} />
          </button>
        </div>
        <p id=${help} class="observatory-help">Drag or use the arrow keys to orbit · Scroll or press + and − to zoom</p>
      </footer>
    </dialog>
  `;
}
