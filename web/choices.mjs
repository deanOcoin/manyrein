// Which model for what, worked out from today's prices and scores rather than
// from a list of names that would be out of date next month.
import { state } from "./store.mjs";

export const isUsable = (model) => model.plan || state.hosts.find((host) => host.id === model.host)?.usable;
export const readyModels = () => state.models.filter((model) => model.tools !== false && isUsable(model));

/** What a typical stretch of agent work costs: mostly text that was read before, some new, a little written. */
export const load = ({ price, plan }) =>
  plan ? 0 : price ? (price.cached ?? price.in) * 8 + price.in * 2 + price.out : Infinity;
const maker = ({ id }) => (id.includes("/") ? id.split("/")[0] : id.split("-")[0]).toLowerCase();
const coding = ({ scores, security }) => scores?.coding ?? (security ? 28 : 12);
const cyber = (model) => model.scores?.cyber ?? (model.security ? 55 : 0);
const isKnownGood = ({ slug }) => state.toolbox[slug]?.exec_command?.ok;
const isKnownBad = ({ slug }) => state.toolbox[slug]?.exec_command?.ok === false;

/** Strength first, but every doubling of the price has to earn its place. */
export const worth = (model, { security } = {}) =>
  (security ? cyber(model) + coding(model) / 4 : coding(model)) -
  1.5 * Math.log2(Math.max(0.2, Math.min(load(model), 1000))) +
  (isKnownGood(model) ? 1.5 : isKnownBad(model) ? -20 : 0);

const best = (list, value) =>
  list.filter((model) => !isKnownBad(model)).toSorted((a, b) => value(b) - value(a) || load(a) - load(b))[0];

/** -> [{ id, name, about, model }], for one click instead of a search through hundreds */
export function suggestions() {
  const ready = readyModels();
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

/** A sensible first pick among models you can already pay for. */
export function suggestModel() {
  const ready = readyModels();
  return (
    ready.find((model) => state.settings.favorites?.includes(model.slug)) ??
    suggestions()[0]?.model ??
    ready.find((model) => /gpt-|claude-|kimi-|glm-|deepseek-/.test(model.id)) ??
    ready[0]
  );
}

/**
 * Gives every empty role a model, so a mode works with one click. Prefers
 * another maker, because a second model from elsewhere has other blind spots,
 * and never costs far more than your own choice. `fresh`: also replaces chosen ones.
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
  const fair = readyModels().filter((model) => load(model) <= limit || model.slug === main?.slug);
  for (const role of roles) {
    if (filled[role.id] || role.optional || role.id === "stronger") continue;
    const used = roles.map((other) => fair.find((model) => model.slug === filled[other.id])).filter(Boolean); // other modes' roles don't count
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
