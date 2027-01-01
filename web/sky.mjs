// The scene is a local resource, never a URL derived from a provider response.
// Keep related models in one palette, with a different tint for each name.
export function skyFor(slug = "", effort) {
  const name = String(slug ?? "").toLowerCase();
  const family = /(?:^|[/: _-])(?:anthropic|claude)(?:$|[/: ._-])/.test(name)
    ? 2
    : /(?:^|[/: _-])(?:openai|chatgpt|gpt|o[134]|codex)(?:$|[/: ._-])/.test(name)
      ? 1
      : 0;
  let seed = 0;
  for (const ch of name) seed = (seed * 31 + ch.codePointAt(0)) >>> 0;
  const tilt = (seed % 30) - 15;
  const tint = !name ? 0 : family ? (seed % 21) - 10 : (seed % 93) - 41;
  const index = ["low", "medium", "high", "max"].indexOf(effort);
  const level = index < 0 ? 2 : index;
  // Spread adjacent model versions across the full range of orbital and
  // terrain parameters, even when only the last decimal digit changes.
  const variation = Math.imul(seed ^ (seed >>> 16), 0x9e3779b1) >>> 0;
  return {
    family,
    tint,
    tilt,
    level,
    seed: (variation >>> 8) / 16777216,
    src: "/skies/" + family + "-" + level + ".webp",
  };
}

const names = [
  ["Amethyst Shelf", "The Jade Twins", "Roseglass", "The Violet Tide"],
  ["Tidepool", "Glacier Transit", "Zephyr", "The Binary Spiral"],
  ["Cinder", "Saffron & Silk", "The Amber Giant", "Perihelion"],
];

export function sceneName(slug, effort) {
  const { family, level } = skyFor(slug, effort);
  return names[family][level];
}
