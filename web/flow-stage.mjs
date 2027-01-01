// Draws a flow and handles panning and zooming. The steps are DOM elements, so their text
// stays sharp and works with screen readers. The lines and the grid share one canvas.
// Positions are never measured, a frame is drawn in one go, and nothing is drawn while
// nothing moves. What shows that a step is running is animated by the compositor alone.
import {
  GRID,
  WIDTH,
  boundsOf,
  distanceTo,
  heightOf,
  lengthOf,
  middleOf,
  outPort,
  routesOf,
  untouched,
} from "./flow-layout.mjs";
import { calm } from "./ui.mjs";

const [CLOSEST, FARTHEST] = [2, 0.18];
const READABLE = 0.79; // smaller than this, the text of a step is hard to read
const FAR = [0.48, 0.54]; // below the first zoom, cards only show their names, until above the second
const FRICTION = 0.93;
const ROUND = 10; // radius of the corners of a line
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** The line through some corner points, with round corners, a little short of its arrowhead. */
function pathOf(points) {
  const path = new Path2D();
  const [first] = points;
  const [before, end] = points.slice(-2);
  const size = Math.hypot(end.x - before.x, end.y - before.y) || 1;
  const last = {
    x: end.x - ((end.x - before.x) / size) * Math.min(6, size),
    y: end.y - ((end.y - before.y) / size) * Math.min(6, size),
  };
  path.moveTo(first.x, first.y);
  for (let n = 1; n < points.length - 1; n++) {
    const [a, b, c] = [points[n - 1], points[n], points[n + 1]];
    const room = Math.min(Math.hypot(a.x - b.x, a.y - b.y), Math.hypot(b.x - c.x, b.y - c.y)) / 2;
    path.arcTo(b.x, b.y, c.x, c.y, Math.min(ROUND, room));
  }
  path.lineTo(last.x, last.y);
  return path;
}

export class Stage {
  view = { x: 0, y: 0, k: 1 };
  places = new Map(); // step id -> current position, which differs from the flow during a movement
  chosenLine; // an edge
  hoverLine;
  loose; // the edge being dragged: { from, out, x, y }
  guides = [];
  #root;
  #canvas;
  #pull; // the line that is being pulled out of a step, on top of everything
  #world;
  #flow = { nodes: [], edges: [] };
  #byId = new Map();
  #states = new Map(); // step id -> "running", "waiting", "done" or "failed", during and after a run
  #trail = { used: new Set(), now: new Set() }; // the lines that the run has taken, see trailOf()
  #routes = new Map(); // edge -> its corner points
  #frameBounds; // stable across panning, zooming and minimap repaints
  #paths = new Map(); // edge -> Path2D
  #sparks = new Map(); // edge -> the dot that runs along it
  #elements = new Map(); // step id -> DOM element
  #size = { width: 0, height: 0 };
  #frame = 0;
  #goal; // the view to animate to
  #speed; // of the view after the background was dragged and released
  #travel; // steps moving to new positions: { from, to, at, routes }
  #colors;
  #dots; // the pattern of the background
  #quiet;
  #isFar = false;
  #isYours = false; // the user has moved the view
  #held = new Set(); // steps that the user is dragging
  #onDraw;
  #ends = [];
  #isSeen = true;
  #forget;

  /** `onDraw` is called after every frame, for things that follow the view, such as the minimap. */
  constructor(root, { onDraw, onResize } = {}) {
    this.#root = root;
    this.#canvas = root.querySelector("canvas");
    this.#world = root.querySelector(".flow-world");
    this.#pull = root.querySelector(".flow-pull path");
    this.#onDraw = onDraw;
    const { width, height } = root.getBoundingClientRect();
    this.#size = { width, height };
    let isOpen = false; // the first call comes before anything can be seen
    const resized = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      const glide = isOpen && this.#size.width > 0;
      isOpen = true;
      if (width === this.#size.width && height === this.#size.height) return;
      this.#size = { width, height };
      if (!this.#isYours && width) this.home(glide); // show the flow until the user moves the view
      if (width && height) onResize?.(this);
      if (this.#isSeen) this.#step(performance.now()); // now, or the lines would be stretched for a frame
    });
    resized.observe(root);
    const colors = matchMedia("(prefers-color-scheme: dark)");
    const recolor = () => ((this.#colors = this.#dots = undefined), this.draw());
    const motion = () => {
      if (calm.matches) {
        this.#speed = undefined;
        if (this.#goal) {
          this.view = this.#goal;
          this.#goal = undefined;
        }
        if (this.#travel) this.#travel.at = -300;
        this.draw();
      }
      this.#spark();
    };
    calm.addEventListener?.("change", motion);
    colors.addEventListener("change", recolor);
    const themed = new MutationObserver(recolor);
    themed.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    // Do not draw while it is off screen.
    const seen = new IntersectionObserver(([entry]) => {
      this.#isSeen = entry.isIntersecting;
      if (this.#isSeen) this.draw();
    });
    seen.observe(root);
    // Moving the window to another screen can change the pixel ratio without changing the size.
    const denser = () => {
      const screen = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
      const redraw = () => ((this.#dots = undefined), this.draw(), denser());
      screen.addEventListener("change", redraw, { once: true });
      this.#forget = () => screen.removeEventListener("change", redraw);
    };
    denser();
    this.#ends.push(
      () => seen.disconnect(),
      () => this.#forget(),
      () => resized.disconnect(),
      () => colors.removeEventListener("change", recolor),
      () => calm.removeEventListener?.("change", motion),
      () => themed.disconnect(),
    );
  }

  close() {
    for (const end of this.#ends) end();
    for (const edge of this.#sparks.keys()) this.#putOut(edge);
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
    this.#byId = new Map(flow.nodes.map((node) => [node.id, node]));
    const goals = new Map(
      flow.nodes.map(({ id, x, y }) => [id, (this.#held.has(id) && before.get(id)) || { x, y }]),
    );
    this.#travel = undefined;
    this.places = goals;
    this.#route();
    if (!this.#isYours) this.home(true); // of where everything will be, not of where it is now
    if (glide && !calm.matches) {
      const from = new Map([...goals].map(([id, goal]) => [id, before.get(id) ?? goal]));
      this.#travel = { from, to: goals, at: performance.now(), routes: this.#routes };
      this.places = new Map(from);
      this.#route();
    }
    this.#place();
    this.draw();
  }

  /** What each step is doing, during and after a run, and which lines led there. */
  setStates(states, trail) {
    this.#states = states;
    this.#trail = trail;
    this.#spark();
    this.draw();
  }

  attach(id, element) {
    if (!element) return this.#elements.delete(id);
    this.#elements.set(id, element);
    const { x, y } = this.places.get(id) ?? { x: 0, y: 0 };
    element.style.transform = `translate(${x}px, ${y}px)`;
  }

  /** Gives steps that are about to be moved their own layer, so that nothing else has to be repainted. */
  lift(ids, isUp) {
    this.#isYours ||= isUp; // nothing else may move while somebody drags a step
    this.#held = new Set(isUp ? ids : []);
    for (const id of ids) {
      const element = this.#elements.get(id);
      if (element) element.style.willChange = isUp ? "transform" : "";
    }
  }

  /** Moves steps temporarily, without changing the flow. */
  move(places) {
    const before = new Map([...places.keys()].map((id) => [id, this.places.get(id)]));
    for (const [id, place] of places) this.places.set(id, place);
    const at = (from) => (id) => ({ ...this.#byId.get(id), ...from.get(id) });
    this.#place(places.keys());
    this.#route(untouched(this.#routes, new Set(places.keys()), at(before), at(places)));
    this.draw();
  }

  #place(ids = this.places.keys()) {
    for (const id of ids) {
      const { x, y } = this.places.get(id);
      const element = this.#elements.get(id);
      if (element) element.style.transform = `translate(${x}px, ${y}px)`;
    }
  }

  #route(kept) {
    this.#frameBounds = undefined;
    const before = this.#routes;
    this.#routes = routesOf({ nodes: this.#flow.nodes.map(this.at), edges: this.#flow.edges }, kept);
    const paths = new Map();
    for (const [edge, points] of this.#routes)
      paths.set(edge, before.get(edge) === points ? this.#paths.get(edge) : pathOf(points));
    this.#paths = paths;
    this.#spark();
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

  #show(next, glide) {
    this.#speed = undefined;
    if (glide && !calm.matches) this.#goal = next;
    else ((this.#goal = undefined), (this.view = next), this.#aim());
    this.#moving();
  }

  /** Zooms around the point `at`, which stays in place. */
  zoom(factor, at = { x: this.#size.width / 2, y: this.#size.height / 2 }, { glide = false } = {}) {
    const start = this.#goal ?? this.view;
    // A large graph can fit below the usual 18% minimum. Zoom back in from there
    // progressively, instead of jumping to a different point on the first wheel tick.
    const k = clamp(start.k * factor, Math.min(start.k, FARTHEST), CLOSEST);
    this.#show(
      { k, x: at.x - ((at.x - start.x) * k) / start.k, y: at.y - ((at.y - start.y) * k) / start.k },
      glide,
    );
  }

  /** Zoom buttons and keyboard shortcuts may be pressed while a zoom is still in flight. */
  resetZoom() {
    this.zoom(1 / (this.#goal ?? this.view).k, undefined, { glide: true });
  }

  /** The steps and everything their lines need. */
  #bounds() {
    if (this.#frameBounds) return this.#frameBounds;
    const { to, routes } = this.#travel ?? { to: this.places, routes: this.#routes };
    const box = boundsOf(this.#flow.nodes.map((node) => ({ ...node, ...to.get(node.id) })));
    if (!box) return undefined;
    const corners = [...routes.values()].flat();
    const left = Math.min(box.left, ...corners.map(({ x }) => x));
    const right = Math.max(box.left + box.width, ...corners.map(({ x }) => x));
    const bottom = Math.max(box.top + box.height, ...corners.map(({ y }) => y));
    this.#frameBounds = { left, top: box.top, width: right - left, height: bottom - box.top };
    return this.#frameBounds;
  }

  /** Fits the whole flow into the view. `least`: rather leaves out the end than gets smaller. */
  fit(glide = true, { least = 0.0001 } = {}) {
    const box = this.#bounds();
    const { width, height } = this.#size;
    if (!box || !width || !height) return;
    // Leave room for both toolbars, including in the minimum Mac window.
    const [top, bottom] = height < 340 ? [48, 58] : [60, 68];
    const [wide, high] = [Math.max(1, width - 64), Math.max(1, height - top - bottom)];
    const k = clamp(Math.min(wide / box.width, high / box.height), least, 1);
    const isWhole = box.height * k <= high + 1;
    this.#show(
      {
        k,
        x: (width - box.width * k) / 2 - box.left * k,
        y: (isWhole ? top + (high - box.height * k) / 2 : top) - box.top * k,
      },
      glide,
    );
  }

  /** The view to start with: the whole flow, or as much of it as can be read. */
  home(glide = false) {
    // Small workflows can fit above the controls even in a short window.
    // For long chains prefer readable steps and let the user zoom out.
    const compact = this.#size.height < 450 && this.#flow.nodes.length <= 4;
    this.fit(glide, { least: compact ? 0.5 : READABLE });
    this.#isYours = false;
  }

  get farOverview() {
    return this.view.k < FARTHEST;
  }

  /** The view as the user has set it, or undefined. Setting it brings that view back. */
  get kept() {
    return this.#isYours ? (this.#goal ?? this.view) : undefined;
  }
  set kept(view) {
    this.#show(view, false);
  }

  /** Whether some of the flow is outside the view. */
  get hides() {
    const box = this.#bounds();
    if (!box) return false;
    const [a, b] = [
      this.toScreen({ x: box.left, y: box.top }),
      this.toScreen({ x: box.left + box.width, y: box.top + box.height }),
    ];
    return a.x < -12 || a.y < -12 || b.x > this.#size.width + 12 || b.y > this.#size.height + 12;
  }

  /** Moves a step into view if it is not visible, and no further than that. */
  reveal(node) {
    if (!node) return;
    const isYours = this.#isYours;
    const view = this.#goal ?? this.view;
    const { x, y } = (this.#travel?.to ?? this.places).get(node.id) ?? node;
    const { width, height } = this.#size;
    if (view.k < FARTHEST) {
      // Recover a readable card when selecting a step from an overview of a very large graph.
      this.#show({
        k: READABLE,
        x: width / 2 - (x + WIDTH / 2) * READABLE,
        y: height / 2 - (y + heightOf(node) / 2) * READABLE,
      }, true);
      return;
    }
    const push = (from, to, low, high) =>
      from < low || to - from > high - low ? low - from : Math.min(0, high - to);
    const [left, top] = [x * view.k + view.x, y * view.k + view.y];
    const dx = push(left, left + WIDTH * view.k, 24, width - 24);
    const dy = push(top, top + heightOf(node) * view.k, 56, height - 68);
    if (!dx && !dy) return;
    this.#show({ ...view, x: view.x + dx, y: view.y + dy }, true);
    this.#isYours = isYours;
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
    if (again) this.#hold(); // still animating
    if (this.#travel) {
      const { from, to, at } = this.#travel;
      const t = Math.min(1, (now - at) / 300);
      const eased = 1 - (1 - t) ** 3;
      for (const [id, goal] of to) {
        const start = from.get(id);
        this.places.set(id, {
          x: start.x + (goal.x - start.x) * eased,
          y: start.y + (goal.y - start.y) * eased,
        });
      }
      if (t === 1) ((this.#travel = undefined), (this.places = new Map(to)));
      this.#place();
      this.#route();
      again = true;
    }
    this.#aim();
    const isFar = this.view.k < FAR[this.#isFar ? 1 : 0];
    if (this.#isFar !== isFar) this.#root.classList.toggle("far", (this.#isFar = isFar));
    this.#root.classList.toggle("distant", this.farOverview);
    this.#paint();
    this.#drawPull();
    this.#onDraw?.();
    if (again) this.draw();
  }

  #aim() {
    const { x, y, k } = this.view;
    this.#world.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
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

  /** Dots that run along the lines into the steps that are working now. */
  #spark() {
    const wanted = calm.matches
      ? []
      : this.#flow.edges.filter((edge) => this.#trail.now.has(`${edge.from} ${edge.to}`));
    for (const [edge, spark] of this.#sparks)
      if (!wanted.includes(edge) || spark.route !== this.#routes.get(edge)) this.#putOut(edge);
    for (const edge of wanted) {
      const route = this.#routes.get(edge);
      if (!route || this.#sparks.has(edge)) continue;
      const spark = Object.assign(document.createElement("i"), { className: "spark", route });
      const length = lengthOf(route) || 1;
      let gone = 0;
      const frames = route.map((point, n) => {
        if (n) gone += lengthOf([route[n - 1], point]);
        return { transform: `translate(${point.x}px, ${point.y}px)`, offset: Math.min(1, gone / length) };
      });
      this.#world.append(spark);
      spark.motion = spark.animate(frames, { duration: Math.max(900, length * 7), iterations: Infinity });
      this.#sparks.set(edge, spark);
    }
  }

  /** The animation has to be ended as well. It would go on without its element and keep the page busy. */
  #putOut(edge) {
    const spark = this.#sparks.get(edge);
    spark.motion.cancel();
    spark.remove();
    this.#sparks.delete(edge);
  }

  /** The middle of an edge, where its label goes. */
  middle(edge) {
    const points = this.#routes.get(edge);
    return points && middleOf(points);
  }

  /** The closest edge to a point in the flow, or undefined if none is within reach. */
  lineAt(point, reach = 9) {
    let best;
    let near = reach / this.view.k;
    for (const [edge, points] of this.#routes) {
      const distance = distanceTo(points, point);
      if (distance < near) [best, near] = [edge, distance];
    }
    return best;
  }

  /** The background as one pattern, so that it costs the same however many dots there are. */
  #grid(context, colors, ratio) {
    const SIZE = 48;
    if (!this.#dots) {
      const tile = new OffscreenCanvas(SIZE, SIZE);
      const pen = tile.getContext("2d");
      pen.fillStyle = colors["line-strong"];
      pen.globalAlpha = 0.28;
      pen.beginPath();
      pen.arc(SIZE / 2, SIZE / 2, 1.65, 0, Math.PI * 2);
      pen.fill();
      this.#dots = context.createPattern(tile, "repeat");
    }
    const { x, y, k } = this.view;
    let gap = GRID * 2 * k;
    while (gap < 17) gap *= 2;
    const scale = (gap * ratio) / SIZE;
    const from = (at) => ((at * ratio) % (gap * ratio)) - (gap * ratio) / 2;
    this.#dots.setTransform(new DOMMatrix([scale, 0, 0, scale, from(x), from(y)]));
    context.fillStyle = this.#dots;
    context.fillRect(0, 0, context.canvas.width, context.canvas.height);
  }

  #paint() {
    const context = this.#canvas.getContext("2d");
    const { width, height } = this.#size;
    const colors = this.#colors ?? this.#read();
    const { x, y, k } = this.view;
    const ratio = devicePixelRatio;
    const [wide, high] = [width * ratio, height * ratio].map(Math.round);
    if (this.#canvas.width !== wide || this.#canvas.height !== high)
      [this.#canvas.width, this.#canvas.height] = [wide, high];
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, wide, high);
    this.#grid(context, colors, ratio);
    context.setTransform(ratio * k, 0, 0, ratio * k, ratio * x, ratio * y);
    context.lineCap = "round";
    context.lineJoin = "round";
    const isOnTop = (edge) => edge === this.chosenLine || edge === this.hoverLine;
    const edges = [...this.#paths.keys()].sort((a, b) => isOnTop(a) - isOnTop(b));
    for (const edge of edges) {
      const isChosen = edge === this.chosenLine;
      const isUsed = this.#trail.used.has(`${edge.from} ${edge.to}`);
      const color =
        isChosen || isUsed
          ? colors.accent
          : edge === this.hoverLine
            ? colors.text
            : edge.out === "failed"
              ? colors.bad
              : colors["line-strong"];
      context.strokeStyle = context.fillStyle = color;
      context.lineWidth = isChosen ? 2.6 : isUsed ? 2.2 : 1.6;
      context.stroke(this.#paths.get(edge));
      this.#head(context, this.#routes.get(edge));
    }
    for (const edge of edges)
      if (edge.max)
        this.#badge(
          context,
          middleOf(this.#routes.get(edge)),
          `${edge.max}×`,
          edge === this.chosenLine ? colors.accent : colors.muted,
          colors,
        );
    if (this.guides.length) {
      context.strokeStyle = colors.accent;
      context.lineWidth = 1 / k;
      context.setLineDash([4 / k, 4 / k]);
      context.beginPath();
      for (const [a, b] of this.guides) (context.moveTo(a.x, a.y), context.lineTo(b.x, b.y));
      context.stroke();
      context.setLineDash([]);
    }
  }

  /** The line that is being pulled out of a step follows the pointer freely. */
  #drawPull() {
    const from = this.loose && this.#byId.get(this.loose.from);
    if (!this.#pull) return;
    if (!from) return void (this.#pull.getAttribute("d") && this.#pull.setAttribute("d", ""));
    const { k } = this.view;
    const a = this.toScreen(outPort(this.at(from), this.loose.out));
    const b = this.toScreen(this.loose);
    const pull = clamp(Math.abs(b.y - a.y) / 2, 26 * k, 110 * k);
    this.#pull.setAttribute(
      "d",
      `M${a.x} ${a.y}C${a.x} ${a.y + pull} ${b.x} ${b.y - pull} ${b.x} ${b.y - 3}` +
        `M${b.x - 5} ${b.y - 8}L${b.x} ${b.y - 1}L${b.x + 5} ${b.y - 8}`,
    );
  }

  #head(context, points) {
    const [before, { x, y }] = points.slice(-2);
    const size = Math.hypot(x - before.x, y - before.y) || 1;
    const [dx, dy] = [(x - before.x) / size, (y - before.y) / size];
    context.beginPath();
    context.moveTo(x - dx, y - dy);
    context.lineTo(x - dx * 9 - dy * 4.6, y - dy * 9 + dx * 4.6);
    context.lineTo(x - dx * 9 + dy * 4.6, y - dy * 9 - dx * 4.6);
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
    const box = this.#bounds();
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!box || !width) return;
    const ratio = devicePixelRatio;
    const wide = Math.round(width * ratio);
    const high = Math.round(height * ratio);
    if (canvas.width !== wide || canvas.height !== high) [canvas.width, canvas.height] = [wide, high];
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
        { running: colors.accent, waiting: colors.warn, done: colors.ok, failed: colors.bad }[
          this.#states.get(node.id)
        ] ?? colors["line-strong"];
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
    const [x1, y1, x2, y2] = [
      left + (-this.view.x / this.view.k) * k,
      top + (-this.view.y / this.view.k) * k,
      left + ((this.#size.width - this.view.x) / this.view.k) * k,
      top + ((this.#size.height - this.view.y) / this.view.k) * k,
    ];
    const [a, b, c, d] = [
      clamp(x1, 1, width - 4),
      clamp(y1, 1, height - 4),
      clamp(x2, 4, width - 1),
      clamp(y2, 4, height - 1),
    ];
    context.strokeStyle = colors.accent;
    context.lineWidth = 1.5;
    context.strokeRect(a, b, Math.max(3, c - a), Math.max(3, d - b));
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
    this.#goal = this.#speed = undefined;
    this.#moving();
  }
}

/** Handles wheel, trackpad and pinch. Returns a function that removes the listener. */
export function wheelMoves(root, stage) {
  const onWheel = (event) => {
    const picker = event.target.closest(".quick-add");
    if (picker && !event.target.closest(".quick-list")) {
      // Keep scrolling over the search field and the gaps, without moving the graph behind it.
      const list = picker.querySelector(".quick-list");
      const scale = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? list.clientHeight : 1;
      list.scrollBy({ top: event.deltaY * scale });
      event.preventDefault();
      return;
    }
    if (picker || event.target.closest(".flow-over")) return;
    event.preventDefault();
    const scale = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? root.clientHeight : 1;
    // Browsers report a pinch on a trackpad as a wheel event with Ctrl.
    if (event.ctrlKey || event.metaKey) {
      const { left, top } = root.getBoundingClientRect();
      stage.zoom(Math.exp(-clamp(event.deltaY * scale, -60, 60) * 0.011), {
        x: event.clientX - left,
        y: event.clientY - top,
      });
    } else
      stage.pan(
        -(event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX) * scale,
        event.shiftKey && !event.deltaX ? 0 : -event.deltaY * scale,
      );
  };
  root.addEventListener("wheel", onWheel, { passive: false });
  return () => root.removeEventListener("wheel", onWheel);
}
