// Suggests models based on current prices and scores. A fixed list of names would be out of
// date within a month.
import { state } from "./store.mjs";

export const isUsable = (model) => model.plan || state.hosts.find((host) => host.id === model.host)?.usable;
export const readyModels = () => state.models.filter(isUsable);
// Prefer models that can take actions, but let a text-only host handle writing steps.
const preferred = () => {
  const available = readyModels();
  const agents = available.filter(model => model.tools !== false);
  return agents.length ? agents : available;
};

/** Estimated cost of a typical agent step: mostly cached input, some new input, little output. */
export const load = ({ price, plan }) =>
  plan ? 0 : price ? (price.cached ?? price.in) * 8 + price.in * 2 + price.out : Infinity;
const maker = ({ id }) => (id.includes("/") ? id.split("/")[0] : id.split("-")[0]).toLowerCase();
const coding = ({ scores, security }) => scores?.coding ?? (security ? 28 : 12);
const cyber = (model) => model.scores?.cyber ?? (model.security ? 55 : 0);
const isKnownGood = ({ slug }) => state.toolbox[slug]?.exec_command?.ok;
const isKnownBad = ({ slug }) => state.toolbox[slug]?.exec_command?.ok === false;

/** Score minus a penalty for the price: 1.5 points for every doubling. */
export const worth = (model, { security } = {}) =>
  (security ? cyber(model) + coding(model) / 4 : coding(model)) -
  1.5 * Math.log2(Math.max(0.2, Math.min(load(model), 1000))) +
  (isKnownGood(model) ? 1.5 : isKnownBad(model) ? -20 : 0);

const best = (list, value) =>
  list.filter((model) => !isKnownBad(model)).toSorted((a, b) => value(b) - value(a) || load(a) - load(b))[0];

/** -> [{ id, name, about, model }], a short list to pick from instead of searching through hundreds */
export function suggestions() {
  const ready = preferred();
  const rated = ready.filter((model) => model.scores?.coding || model.plan);
  const list = [
    [
      "value",
      "Good value",
      "The strongest model that stays affordable for everyday work.",
      best(
        rated.filter((model) => load(model) <= 16),
        (model) => coding(model) + (isKnownGood(model) ? 1 : 0),
      ),
    ],
    ["best", "Strongest", "The highest score for agent work, whatever it costs.", best(rated, coding)],
    [
      "cheap",
      "Cheapest that is good",
      "Costs next to nothing and still does solid work.",
      best(
        rated.filter((model) => load(model) <= 1.5 && coding(model) >= 30),
        coding,
      ),
    ],
    [
      "security",
      "Security",
      "The best at finding and proving flaws, among those that take such work.",
      best(
        ready.filter((model) => cyber(model) >= 50 && load(model) <= 30 && model.tested?.security !== false),
        (model) => cyber(model) + coding(model) / 4 + (isKnownGood(model) ? 3 : 0),
      ),
    ],
  ];
  return list
    .filter(([, , , model]) => model)
    .map(([id, name, about, model]) => ({ id, name, about, model }));
}

/** Picks a default from the models that are ready to use. */
export function suggestModel() {
  const ready = preferred();
  return (
    ready.find((model) => state.settings.favorites?.includes(model.slug)) ??
    suggestions()[0]?.model ??
    ready.find((model) => /gpt-|claude-|kimi-|glm-|deepseek-/.test(model.id)) ??
    ready[0]
  );
}

/**
 * Fills every empty role with a model, so that a mode works with one click. Prefers another
 * maker, because models from the same maker share blind spots, and never picks one that
 * costs far more than the main model. `fresh`: also replaces roles that are already set.
 */
export function fillRoles(modeId, models, { fresh = false } = {}) {
  const mode = state.modes.find((entry) => entry.id === modeId);
  const roles = mode?.roles ?? [];
  const filled = fresh
    ? {
        ...models,
        ...Object.fromEntries(roles.filter((role) => role.id !== "main").map((role) => [role.id, undefined])),
      }
    : { ...models };
  const main = state.models.find((model) => model.slug === models.main);
  const limit = main?.price ? load(main) * 1.6 : Infinity;
  const fair = preferred().filter((model) => load(model) <= limit || model.slug === main?.slug);
  for (const role of roles) {
    if (filled[role.id] || role.optional || role.id === "stronger") continue;
    const used = roles.map((other) => fair.find((model) => model.slug === filled[other.id])).filter(Boolean); // ignores roles of other modes
    const value = (model) =>
      (role.id === "helper"
        ? coding(model) - load(model) * 3
        : mode.security
          ? cyber(model) + coding(model) / 4
          : coding(model)) +
      (used.some((other) => other.slug === model.slug)
        ? -100
        : used.some((other) => maker(other) === maker(model))
          ? -8
          : 0) +
      (mode.security && model.tested?.security === false ? -200 : 0) +
      (state.settings.favorites?.includes(model.slug) ? 8 : 0) +
      (isKnownGood(model) ? 2 : 0);
    filled[role.id] = best(fair, value)?.slug ?? models.main;
  }
  return filled;
}
