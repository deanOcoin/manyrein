// Draws a flow and handles panning and zooming. The steps are DOM elements, so their text
// stays sharp and works with screen readers. The edges and the grid share one canvas.
// Positions are never measured, a frame is drawn in one go, and nothing is drawn while
// nothing moves.
import {
  GRID,
  WIDTH,
  boundsOf,
  curveOf,
  distanceTo,
  heightOf,
  lineBetween,
  outPort,
  pointOn,
} from "./flow-layout.mjs";
import { calm } from "./ui.mjs";

const [CLOSEST, FARTHEST] = [2.2, 0.18];
const FRICTION = 0.93;
const FAR = 0.62; // below this zoom, cards only show their names, in large type
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

export class Stage {
  view = { x: 0, y: 0, k: 1 };
  places = new Map(); // step id -> current position, which differs from the flow during a movement
  states = new Map(); // step id -> "running", "done" or "failed", during a run
  chosenLine; // an edge
  hoverLine;
  loose; // the edge being dragged: { from, out, x, y }
  guides = [];
  #root;
  #canvas;
  #world;
  #flow = { nodes: [], edges: [] };
  #elements = new Map(); // step id -> DOM element
  #size = { width: 0, height: 0 };
  #frame = 0;
  #goal; // the view to animate to
  #speed; // of the view after the background was dragged and released
  #travel; // steps moving to new positions: { from, to, at }
  #colors;
  #quiet;
  #isFar = false;
  #isYours = false; // the user has moved the view
  #onDraw;
  #ends = [];
  #isSeen = true;
  #forget;

  /** `onDraw` is called after every frame, for things that follow the view, such as the minimap. */
  constructor(root, { onDraw } = {}) {
    this.#root = root;
    this.#canvas = root.querySelector("canvas");
    this.#world = root.querySelector(".flow-world");
    this.#onDraw = onDraw;
    const resized = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      this.#size = { width, height };
      if (!this.#isYours && width) this.fit(false); // show the whole flow until the user moves the view
      this.draw();
    });
    resized.observe(root);
    const colors = matchMedia("(prefers-color-scheme: dark)");
    const recolor = () => ((this.#colors = undefined), this.draw());
    colors.addEventListener("change", recolor);
    const themed = new MutationObserver(recolor);
    themed.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    // Do not draw a running flow while it is off screen.
    const seen = new IntersectionObserver(([entry]) => {
      this.#isSeen = entry.isIntersecting;
      if (this.#isSeen) this.draw();
    });
    seen.observe(root);
    // Moving the window to another screen can change the pixel ratio without changing the size.
    const denser = () => {
      const screen = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
      const redraw = () => (this.draw(), denser());
      screen.addEventListener("change", redraw, { once: true });
      this.#forget = () => screen.removeEventListener("change", redraw);
    };
    denser();
    this.#ends.push(
      () => seen.disconnect(),
      () => this.#forget(),
      () => resized.disconnect(),
      () => colors.removeEventListener("change", recolor),
      () => themed.disconnect(),
    );
  }

  close() {
    for (const end of this.#ends) end();
    cancelAnimationFrame(this.#frame);
    clearTimeout(this.#quiet);
  }

  // ------------------------------------------------------------ the flow

  get flow() {
    return this.#flow;
  }

  get size() {
    return this.#size;
  }

  /** `glide`: animates the steps to their new positions. */
  setFlow(flow, { glide = false } = {}) {
    const before = this.places;
    this.#flow = flow;
    const goals = new Map(flow.nodes.map(({ id, x, y }) => [id, { x, y }]));
    if (glide && !calm.matches) {
      this.#travel = {
        from: new Map([...goals].map(([id, goal]) => [id, before.get(id) ?? goal])),
        to: goals,
        at: performance.now(),
      };
      this.places = new Map(this.#travel.from);
    } else {
      this.#travel = undefined;
      this.places = goals;
    }
    this.#place();
    this.draw();
  }

  attach(id, element) {
    if (!element) return this.#elements.delete(id);
    this.#elements.set(id, element);
    const { x, y } = this.places.get(id) ?? { x: 0, y: 0 };
    element.style.transform = `translate(${x}px, ${y}px)`;
  }

  element(id) {
    return this.#elements.get(id);
  }

  /** Gives steps that are about to be moved their own layer, so that nothing else has to be repainted. */
  lift(ids, isUp) {
    for (const id of ids) {
      const element = this.#elements.get(id);
      if (element) element.style.willChange = isUp ? "transform" : "";
    }
  }

  /** Moves steps temporarily, without changing the flow. */
  move(places) {
    for (const [id, place] of places) this.places.set(id, place);
    this.#place(places.keys());
    this.draw();
  }

  #place(ids = this.places.keys()) {
    for (const id of ids) {
      const { x, y } = this.places.get(id);
      const element = this.#elements.get(id);
      if (element) element.style.transform = `translate(${x}px, ${y}px)`;
    }
  }

  /** The step at its current position. */
  at = (node) => ({ ...node, ...this.places.get(node.id) });

  // ------------------------------------------------------------- the view

  /** Converts a point on the screen to a point in the flow. toScreen() does the reverse. */
  toFlow({ clientX, clientY }) {
    const { left, top } = this.#root.getBoundingClientRect();
    return {
      x: (clientX - left - this.view.x) / this.view.k,
      y: (clientY - top - this.view.y) / this.view.k,
    };
  }
  toScreen({ x, y }) {
    return { x: x * this.view.k + this.view.x, y: y * this.view.k + this.view.y };
  }

  pan(dx, dy) {
    this.#goal = this.#speed = undefined;
    this.view = { ...this.view, x: this.view.x + dx, y: this.view.y + dy };
    this.#moving();
  }

  /** Keeps moving after the pointer is released, and slows down. */
  fling(vx, vy) {
    if (calm.matches || Math.hypot(vx, vy) < 1.5) return;
    this.#speed = { x: clamp(vx, -90, 90), y: clamp(vy, -90, 90) };
    this.#moving();
  }

  /** Zooms around the point `at`, which stays in place. */
  zoom(factor, at = { x: this.#size.width / 2, y: this.#size.height / 2 }, { glide = false } = {}) {
    const start = this.#goal ?? this.view;
    const k = clamp(start.k * factor, FARTHEST, CLOSEST);
    const next = {
      k,
      x: at.x - ((at.x - start.x) * k) / start.k,
      y: at.y - ((at.y - start.y) * k) / start.k,
    };
    this.#speed = undefined;
    if (glide && !calm.matches) this.#goal = next;
    else ((this.#goal = undefined), (this.view = next));
    this.#moving();
  }

  /** Fits the whole flow, or some of its steps, into the view. */
  fit(glide = true, nodes = this.#flow.nodes, { margin = 48, closest = 1 } = {}) {
    const box = boundsOf(nodes.map(this.at));
    const { width, height } = this.#size;
    if (!box || !width) return;
    const k = clamp(
      Math.min((width - margin * 2) / box.width, (height - margin * 2) / box.height),
      FARTHEST,
      closest,
    );
    const next = {
      k,
      x: (width - box.width * k) / 2 - box.left * k,
      y: (height - box.height * k) / 2 - box.top * k,
    };
    this.#speed = undefined;
    if (glide && !calm.matches) this.#goal = next;
    else ((this.#goal = undefined), (this.view = next));
    this.#moving();
    this.#isYours = nodes !== this.#flow.nodes;
  }

  /** Moves a step into view if it is not visible. */
  reveal(node) {
    const { x, y } = this.toScreen(this.at(node));
    const { width, height } = this.#size;
    const [w, h] = [WIDTH * this.view.k, heightOf(node) * this.view.k];
    if (x > 20 && y > 20 && x + w < width - 20 && y + h < height - 20) return;
    this.#goal = {
      ...this.view,
      x: this.view.x + (width - w) / 2 - x,
      y: this.view.y + (height - h) / 2 - y,
    };
    this.#moving();
  }

  /** Moves the text as a bitmap during a movement, and renders it sharp again right after. */
  #hold() {
    if (!this.#quiet) this.#world.style.willChange = "transform";
    clearTimeout(this.#quiet);
    this.#quiet = setTimeout(() => {
      this.#quiet = undefined;
      this.#world.style.willChange = "";
    }, 180);
  }

  #moving() {
    this.#isYours = true;
    this.#hold();
    this.draw();
  }

  // -------------------------------------------------------------- drawing

  draw() {
    if (!this.#isSeen) return;
    this.#frame ||= requestAnimationFrame((now) => {
      this.#frame = 0;
      this.#step(now);
    });
  }

  #step(now) {
    let again = false;
    if (this.#speed) {
      this.view = { ...this.view, x: this.view.x + this.#speed.x, y: this.view.y + this.#speed.y };
      this.#speed = { x: this.#speed.x * FRICTION, y: this.#speed.y * FRICTION };
      if (Math.hypot(this.#speed.x, this.#speed.y) < 0.2) this.#speed = undefined;
      again = true;
    }
    if (this.#goal) {
      const { x, y, k } = this.view;
      const goal = this.#goal;
      const near = Math.abs(goal.k - k) < 0.0015 && Math.hypot(goal.x - x, goal.y - y) < 0.4;
      this.view = near
        ? goal
        : { x: x + (goal.x - x) * 0.22, y: y + (goal.y - y) * 0.22, k: k + (goal.k - k) * 0.22 };
      if (near) this.#goal = undefined;
      again = true;
    }
    if (this.#travel) {
      const { from, to, at } = this.#travel;
      const t = Math.min(1, (now - at) / 340);
      const eased = 1 - (1 - t) ** 3;
      for (const [id, goal] of to) {
        const start = from.get(id);
        this.places.set(id, {
          x: start.x + (goal.x - start.x) * eased,
          y: start.y + (goal.y - start.y) * eased,
        });
      }
      this.#place();
      if (t === 1) this.#travel = undefined;
      again = true;
    }
    if (again && !this.#travel) this.#hold(); // still animating
    const { x, y, k } = this.view;
    this.#world.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
    if (this.#isFar !== k < FAR) this.#root.classList.toggle("far", (this.#isFar = k < FAR));
    const isAlive = this.#paint(now);
    this.#onDraw?.();
    if (again || (isAlive && !calm.matches)) this.draw();
  }

  #read() {
    const probe = document.createElement("i");
    this.#root.append(probe);
    const read = (name) => ((probe.style.color = `var(--${name})`), getComputedStyle(probe).color);
    this.#colors = Object.fromEntries(
      ["line", "line-strong", "muted", "text", "accent", "ok", "bad", "warn", "raised", "surface"].map(
        (name) => [name, read(name)],
      ),
    );
    probe.remove();
    return this.#colors;
  }

  /** The curve of an edge, from the current positions of its steps. */
  curve(edge) {
    const a = this.#flow.nodes.find((node) => node.id === edge.from);
    const b = this.#flow.nodes.find((node) => node.id === edge.to);
    return a && b ? lineBetween(this.at(a), edge.out, this.at(b)) : undefined;
  }

  /** The middle of an edge, where its label goes. */
  middle(edge) {
    const curve = this.curve(edge);
    return curve && (curve.length > 1 ? curve[0][3] : pointOn(curve[0], 0.5));
  }

  /** The closest edge to a point in the flow, or undefined if none is within reach. */
  lineAt(point, reach = 9) {
    let best;
    let near = reach / this.view.k;
    for (const edge of this.#flow.edges) {
      const curve = this.curve(edge);
      const distance = curve ? distanceTo(curve, point) : Infinity;
      if (distance < near) [best, near] = [edge, distance];
    }
    return best;
  }

  #paint(now) {
    const context = this.#canvas.getContext("2d");
    const { width, height } = this.#size;
    const colors = this.#colors ?? this.#read();
    const { x, y, k } = this.view;
    const ratio = devicePixelRatio;
    const [wide, high] = [width * ratio, height * ratio].map(Math.round);
    if (this.#canvas.width !== wide || this.#canvas.height !== high)
      [this.#canvas.width, this.#canvas.height] = [wide, high];
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    if (!this.#root.classList.contains("plain")) {
      let gap = GRID * 2 * k;
      while (gap < 18) gap *= 2;
      context.fillStyle = colors.line;
      const dot = clamp(k * 1.6, 1, 2);
      for (let left = ((x % gap) + gap) % gap; left < width; left += gap)
        for (let top = ((y % gap) + gap) % gap; top < height; top += gap)
          context.fillRect(left - dot / 2, top - dot / 2, dot, dot);
    }
    context.setTransform(ratio * k, 0, 0, ratio * k, ratio * x, ratio * y);
    context.lineCap = "round";
    context.lineJoin = "round";
    let isAlive = false;
    for (const edge of this.#flow.edges) {
      const curve = this.curve(edge);
      if (!curve) continue;
      const [start, end] = [this.states.get(edge.from), this.states.get(edge.to)];
      const isChosen = edge === this.chosenLine;
      const isUsed = start === "done" && ["done", "running", "failed"].includes(end);
      const isFlowing = start === "done" && end === "running";
      const color =
        isChosen || isUsed
          ? colors.accent
          : edge === this.hoverLine
            ? colors.text
            : edge.out === "failed"
              ? colors.bad
              : colors["line-strong"];
      this.#line(context, curve, color, isChosen ? 2.6 : isUsed ? 2.2 : 1.7, isFlowing ? now : undefined);
      isAlive ||= isFlowing;
      if (edge.max)
        this.#badge(
          context,
          curve.length > 1 ? curve[0][3] : pointOn(curve[0], 0.5),
          `${edge.max}×`,
          isChosen ? colors.accent : colors.muted,
          colors,
        );
    }
    if (this.loose) {
      const from = this.#flow.nodes.find((node) => node.id === this.loose.from);
      if (from)
        this.#line(context, curveOf(outPort(this.at(from), this.loose.out), this.loose), colors.accent, 2.2);
    }
    if (this.guides.length) {
      context.strokeStyle = colors.accent;
      context.lineWidth = 1 / k;
      context.setLineDash([4 / k, 4 / k]);
      context.beginPath();
      for (const [a, b] of this.guides) (context.moveTo(a.x, a.y), context.lineTo(b.x, b.y));
      context.stroke();
      context.setLineDash([]);
    }
    return isAlive;
  }

  #line(context, curve, color, width, now) {
    context.strokeStyle = context.fillStyle = color;
    context.lineWidth = width;
    context.beginPath();
    context.moveTo(curve[0][0].x, curve[0][0].y);
    for (const [, b, c, d] of curve)
      context.bezierCurveTo(b.x, b.y, c.x, c.y, d.x - (d === curve.at(-1)[3] ? 6 : 0), d.y);
    if (now !== undefined) (context.setLineDash([7, 7]), (context.lineDashOffset = -(now / 26) % 14));
    context.stroke();
    context.setLineDash([]);
    const { x, y } = curve.at(-1)[3];
    context.beginPath();
    context.moveTo(x - 9, y - 4.6);
    context.lineTo(x - 1, y);
    context.lineTo(x - 9, y + 4.6);
    context.closePath();
    context.fill();
  }

  #badge(context, { x, y }, text, color, colors) {
    context.font = '600 11px system-ui, -apple-system, "Segoe UI", sans-serif';
    context.textAlign = "center";
    context.textBaseline = "middle";
    const width = context.measureText(text).width + 14;
    context.beginPath();
    context.roundRect(x - width / 2, y - 10, width, 20, 10);
    context.fillStyle = colors.raised;
    context.fill();
    context.strokeStyle = color;
    context.lineWidth = 1.2;
    context.stroke();
    context.fillStyle = color;
    context.fillText(text, x, y + 0.5);
  }

  /** Draws the minimap: the whole flow, with a frame around the visible part. */
  map(canvas) {
    const box = boundsOf(this.#flow.nodes.map(this.at));
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!box || !width) return;
    const ratio = devicePixelRatio;
    if (canvas.width !== width * ratio) [canvas.width, canvas.height] = [width * ratio, height * ratio];
    const context = canvas.getContext("2d");
    const colors = this.#colors ?? this.#read();
    const k = Math.min((width - 16) / box.width, (height - 16) / box.height, 0.14);
    const [left, top] = [
      (width - box.width * k) / 2 - box.left * k,
      (height - box.height * k) / 2 - box.top * k,
    ];
    this.mapView = { k, left, top };
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    for (const node of this.#flow.nodes) {
      const { x, y } = this.at(node);
      context.fillStyle =
        { running: colors.accent, done: colors.ok, failed: colors.bad }[this.states.get(node.id)] ??
        colors["line-strong"];
      context.beginPath();
      context.roundRect(
        left + x * k,
        top + y * k,
        Math.max(3, WIDTH * k),
        Math.max(2, heightOf(node) * k),
        1.5,
      );
      context.fill();
    }
    const seen = {
      x: -this.view.x / this.view.k,
      y: -this.view.y / this.view.k,
      width: this.#size.width / this.view.k,
      height: this.#size.height / this.view.k,
    };
    context.strokeStyle = colors.accent;
    context.lineWidth = 1.5;
    context.strokeRect(
      clamp(left + seen.x * k, 1, width - 4),
      clamp(top + seen.y * k, 1, height - 4),
      clamp(seen.width * k, 3, width - 2),
      clamp(seen.height * k, 3, height - 2),
    );
  }

  /** Centers the view on a point of the minimap. */
  goTo({ x, y }) {
    if (!this.mapView) return;
    const { k, left, top } = this.mapView;
    const [fx, fy] = [(x - left) / k, (y - top) / k];
    this.view = {
      ...this.view,
      x: this.#size.width / 2 - fx * this.view.k,
      y: this.#size.height / 2 - fy * this.view.k,
    };
    this.#goal = undefined;
    this.#moving();
  }
}

/** Handles wheel, trackpad and pinch. Returns a function that removes the listener. */
export function wheelMoves(root, stage) {
  const onWheel = (event) => {
    if (event.target.closest(".quick-add, .flow-over")) return; // menus and buttons on top of the canvas
    event.preventDefault();
    const { left, top } = root.getBoundingClientRect();
    const scale = event.deltaMode === 1 ? 18 : 1;
    // Browsers report a pinch on a trackpad as a wheel event with Ctrl.
    if (event.ctrlKey || event.metaKey)
      stage.zoom(Math.exp(-clamp(event.deltaY * scale, -60, 60) * 0.011), {
        x: event.clientX - left,
        y: event.clientY - top,
      });
    else
      stage.pan(
        -(event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX) * scale,
        event.shiftKey && !event.deltaX ? 0 : -event.deltaY * scale,
      );
  };
  root.addEventListener("wheel", onWheel, { passive: false });
  return () => root.removeEventListener("wheel", onWheel);
}
