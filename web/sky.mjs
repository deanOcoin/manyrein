// The scene is a local resource, never a URL derived from a provider response.
// Keep related models in one palette, with a different tint for each name.
export function skyFor(slug = "", effort) {
  const name = String(slug ?? "").toLowerCase();
  const family = /(?:^|[/: _-])(?:anthropic|claude)(?:$|[/: ._-])/.test(name) ? 2
    : /(?:^|[/: _-])(?:openai|chatgpt|gpt|o[134]|codex)(?:$|[/: ._-])/.test(name) ? 1 : 0;
  let seed = 0;
  for (const ch of name) seed = (seed * 31 + ch.codePointAt(0)) >>> 0;
  const tilt = (seed % 30) - 15;
  const tint = !name ? 0 : family ? (seed % 21) - 10 : (seed % 93) - 41;
  const index = ["low", "medium", "high", "max"].indexOf(effort);
  const level = index < 0 ? 2 : index;
  return {family, tint, tilt, level, src: "/skies/" + family + "-" + level + ".webp"};
}
