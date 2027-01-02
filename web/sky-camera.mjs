import { createView } from "./space.mjs";
import { calm } from "./ui.mjs";

// Preview paths are periodic in seconds, independent of refresh rate. All
// start at the resting camera so crossing a row never jumps into mid-orbit.
function path(seconds, level) {
  const phase = (seconds * Math.PI) / (level === "max" ? 6 : 5);
  const arc = level === "max" ? 0.46 : 0.62;
  return {
    yaw: arc * Math.sin(phase),
    pitch: (level === "high" ? 0.125 : 0.2) * Math.sin(phase * 2),
    zoom: 1 + 0.035 * (1 - Math.cos(phase * 2)),
  };
}

// Share this controller between the four small rows, model info and Simple.
// A menu hover can also drive the larger preview. A drag always takes priority.
export function attachPreview(container, slug, level, preview) {
  const hero = container.closest(".start-title");
  const target =
    container.closest(".reason-scene, .model-card > header") ?? hero?.querySelector(".orbit-target");
  if (!target) return;
  const draggable = target.matches(".orbit-target");
  const view = createView(container);
  const lifetime = new AbortController();
  const opts = { signal: lifetime.signal };
  let frame, start, pointer;
  let hover = target.matches(":hover"),
    visible = true;
  let camera = {},
    origin = {};

  function request() {
    if (!frame && visible && !document.hidden) frame = requestAnimationFrame(paint);
  }
  function paint(now) {
    frame = 0;
    if (!visible || document.hidden || !container.isConnected) return;
    const animate = !calm.matches && !pointer && (hover || preview);
    if (animate) {
      start ??= now;
      const delta = path((now - start) / 1000, level);
      // Resume smoothly from a deliberate drag until the pointer leaves.
      camera = {
        yaw: delta.yaw + (origin.yaw || 0),
        pitch: Math.min(1.35, Math.max(-1.35, delta.pitch + (origin.pitch || 0))),
        zoom: delta.zoom + ((origin.zoom ?? 1) - 1) * Math.max(0, 1 - (now - start) / 600),
      };
    }
    view.render(slug, level, camera);
    if (animate) request();
  }
  function finish() {
    if (pointer && target.hasPointerCapture(pointer.id)) target.releasePointerCapture(pointer.id);
    pointer = undefined;
    target.classList.remove("dragging");
  }
  function reset() {
    finish();
    hover = false;
    camera = origin = {};
    start = undefined;
    cancelAnimationFrame(frame);
    frame = 0;
    request();
  }
  target.addEventListener(
    "pointerenter",
    (e) => {
      if (e.pointerType === "touch") return;
      hover = true;
      request();
    },
    opts,
  );
  target.addEventListener("pointerleave", reset, opts);
  if (draggable) {
    target.addEventListener(
      "pointerdown",
      (e) => {
        if (pointer || e.button !== 0 || !e.isPrimary) return;
        pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, camera };
        target.setPointerCapture(pointer.id);
      },
      opts,
    );
    target.addEventListener(
      "pointermove",
      (e) => {
        if (pointer?.id !== e.pointerId) return;
        const x = e.clientX - pointer.x,
          y = pointer.y - e.clientY;
        if (Math.hypot(x, y) < 4 && !target.classList.contains("dragging")) return;
        target.classList.add("dragging");
        const speed = 2.5 / Math.max(110, target.clientHeight);
        camera = {
          yaw: (pointer.camera.yaw || 0) + x * speed,
          pitch: Math.max(-1.35, Math.min(1.35, (pointer.camera.pitch || 0) - y * speed)),
          zoom: pointer.camera.zoom ?? 1,
        };
        request();
      },
      opts,
    );
    target.addEventListener(
      "pointerup",
      (e) => {
        if (e.pointerId !== pointer?.id) return;
        finish();
        origin = camera;
        start = undefined;
        request();
      },
      opts,
    );
    target.addEventListener(
      "keydown",
      (e) => {
        if (pointer || e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.key === "0") {
          e.preventDefault();
          reset();
          return;
        }
        const dx = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
        const dy = Number(e.key === "ArrowUp") - Number(e.key === "ArrowDown");
        if (!dx && !dy) return;
        e.preventDefault();
        // Hold the angle until the next pointer entry or a keyboard reset.
        hover = false;
        start = undefined;
        origin = camera = {
          yaw: (camera.yaw ?? 0) + dx * 0.16,
          pitch: Math.max(-1.35, Math.min(1.35, (camera.pitch ?? 0) + dy * 0.16)),
        };
        request();
      },
      opts,
    );
    target.addEventListener("blur", reset, opts);
    target.addEventListener(
      "lostpointercapture",
      (e) => {
        if (pointer?.id === e.pointerId) reset();
      },
      opts,
    );
    target.addEventListener("pointercancel", reset, opts);
  }
  document.addEventListener("visibilitychange", reset, opts);
  window.addEventListener("blur", reset, opts);
  calm.addEventListener("change", reset, opts);
  const size = new ResizeObserver(request);
  size.observe(container);
  const viewport = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) request();
    else reset();
  });
  viewport.observe(container);
  request();
  return () => {
    lifetime.abort();
    finish();
    size.disconnect();
    viewport.disconnect();
    cancelAnimationFrame(frame);
    view.dispose();
  };
}
