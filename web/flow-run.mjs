// What a run has done so far, step by step, for the graph and the small picture of it. No
// browser code in here.
// A run: { flow, steps: [{ node, status, ms, cost }], status, done, waits }

/**
 * Whether a step is a question that waits for the user. A race asks under its own name; its
 * other steps are the racers, the judge and the app's checks.
 */
export function isAsking(flow, { node: id, name, status }) {
  const node = status === "running" && flow?.nodes.find((entry) => entry.id === id);
  return Boolean(node) && (node.kind === "ask" || (node.kind === "race" && name === node.name));
}

/**
 * Sums up a run by step. `done`: steps that an earlier half of the run has finished. `waits`:
 * the step that waits for the user while the run is paused.
 * -> Map of step id to { status, ms, cost, times }
 */
export function liveOf({ flow, steps = [], status: now, done = [], waits } = {}) {
  const live = new Map();
  if (!flow) return live;
  const add = (id, status, { ms = 0, cost = 0, times = 1 } = {}) => {
    const known = live.get(id) ?? { ms: 0, cost: 0, times: 0 };
    live.set(id, {
      status: status === "running" || known.status !== "running" ? status : known.status,
      ms: known.ms + ms,
      cost: known.cost + cost,
      times: known.times + times,
    });
  };
  for (const id of [flow.nodes.find((node) => node.kind === "start")?.id, ...done]) add(id, "done");
  for (const step of steps) {
    if (!step.node) continue;
    const wasStopped = step.status === "running" && now !== "running";
    add(step.node, wasStopped ? "failed" : isAsking(flow, step) ? "waiting" : step.status, step);
  }
  if (waits && ["choosing", "planning"].includes(now))
    live.set(waits, { ...live.get(waits), status: "waiting" });
  return live;
}

/**
 * The lines that a run has taken: { used, now }, both sets of "from to". `now` are the ones into
 * steps that are working at the moment. A step that runs again was reached from what ran since
 * its last time, not from everything that leads to it.
 */
export function trailOf({ flow, steps = [], status, done = [] } = {}) {
  const [used, now] = [new Set(), new Set()];
  if (!flow) return { used, now };
  const start = flow.nodes.find((node) => node.kind === "start")?.id;
  const order = [start, ...done, ...steps.map((step) => step.node).filter(Boolean)];
  const working = new Set(
    status === "running"
      ? steps.filter((step) => step.status === "running" && !isAsking(flow, step)).map((step) => step.node)
      : [],
  );
  for (const { id } of flow.nodes) {
    const before = new Set(flow.edges.filter((edge) => edge.to === id).map((edge) => edge.from));
    let sources = new Set();
    let isIn = false; // the step is running, or was the last of these to run
    let last = [];
    for (const other of order) {
      if (other === id) {
        if (!isIn) (last = [...sources]).forEach((from) => used.add(`${from} ${id}`));
        isIn = true;
      } else if (before.has(other)) {
        if (isIn) sources = new Set();
        isIn = false;
        sources.add(other);
      }
    }
    if (working.has(id)) for (const from of last) now.add(`${from} ${id}`);
  }
  return { used, now };
}
