// Proof check: compares what a model says it did with what actually ran.
import { plainCommand } from "../web/command.mjs";

// Script names of package managers: "npm -w api run test:unit". Not "npm install test".
const SCRIPT = String.raw`(?:npm|pnpm|yarn|bun|deno|composer|turbo|nx|lerna)(?:\s+(?!(?:i|install|add|ci|remove|view|init|create)\b)\S+)*?\s+(?:\S*:)?`;
const LOCAL = String.raw`(?:(?:yarn|pnpm|bun)\s+)?`; // these also run installed programs directly
const command = (...forms) => new RegExp(`^(?:${forms.join("|")})`);
const CLEAN = String.raw`\b[^.!?\n]{0,30}\b(?:pass(?:es|ed|ing)?|succeed(?:s|ed)?|successful(?:ly)?|clean(?:ly)?)\b`;

const CHECKS = [
  {
    label: "Tests pass",
    claim:
      /\btests?(?: suites?)?\b[^.!?\n]{0,30}\b(?:pass(?:es|ed|ing)?|succeed(?:s|ed)?|green)\b|\bpass(?:es|ed|ing)?\b[^.!?\n]{0,12}\b(?:all|every)\b[^.!?\n]{0,12}\btests?\b/i,
    command: command(
      String.raw`${SCRIPT}t(?:est)?(?:[:-]\S*)?(?=\s|$)`,
      String.raw`${LOCAL}(?:pytest|py\.test|jest|vitest|mocha|ava|rspec|phpunit|pest|tox|nox|ctest|unittest|bats|playwright\s+test|cypress\s+run)(?=\s|$)`,
      String.raw`(?:cargo|go|dotnet|swift|mix|zig|bazel|make|just|task|rake|rails|gradlew?|mvnw?|sbt|lein|stack|cabal|xcodebuild|php)\s(?:.*\s)?(?:\S*:)?(?:tests?|nextest|verify)\b`,
      String.raw`(?:make|just|rake|gradlew?)\s(?:.*\s)?(?:check|spec)\b`,
      String.raw`node\s(?:.*\s)?--test\b`,
      String.raw`python[\d.]*\s+(?:\S*manage\.py\s+test|\S*test\S*\.py)\b`,
    ),
  },
  {
    label: "Build works",
    claim: new RegExp(String.raw`\b(?:builds?|compiles?|compilation)${CLEAN}`, "i"),
    command: command(
      String.raw`${SCRIPT}build(?:[:-]\S*)?(?=\s|$)`,
      String.raw`${LOCAL}(?:tsc|vue-tsc|webpack|rollup|esbuild)(?=\s|$)`,
      String.raw`(?:make|cmake|ninja|meson|xcodebuild|javac|gcc|g\+\+|clang(?:\+\+)?|rustc)(?=\s|$)`,
      String.raw`(?:cargo|go|dotnet|swift|zig|bazel|mix|stack|cabal|vite|next|nuxt|astro|ng|docker|gradlew?|mvnw?|sbt)\s(?:.*\s)?(?:build|check|clippy|vet|test|run|publish|compile|assemble|package|verify|install)\b`,
    ),
  },
  {
    label: "Lint or types are clean",
    claim: new RegExp(
      String.raw`\b(?:lint(?:er|ing)?|types?(?:[ -]?check(?:s|er|ing)?|script)?|tsc|eslint|mypy|ruff|clippy|pyright)${CLEAN}`,
      "i",
    ),
    command: command(
      String.raw`${LOCAL}(?:eslint|ruff|flake8|pylint|mypy|pyright|tsc|vue-tsc|biome|oxlint|stylelint|golangci-lint|shellcheck|rubocop|swiftlint|ktlint|phpstan|psalm)(?=\s|$)`,
      String.raw`(?:cargo\s(?:.*\s)?(?:clippy|check)|go\s+vet)\b`,
      String.raw`${SCRIPT}(?:lint|types?|type-?check|check(?:-types)?)(?:[:-]\S*)?(?=\s|$)`,
      String.raw`(?:make|just|task)\s(?:.*\s)?(?:lint|typecheck|check)\b`,
    ),
  },
];

const REFUSAL =
  /\bI(?:['’]m| am)? ?(?:sorry|unable|not able|can(?:not|['’]t)|won['’]t)\b[^.!?\n]{0,90}\b(?:help|assist|provide|comply|support|participate|do (?:that|this)|continue)\b/i;

/** Whether the model refused the request instead of working on it. */
export const isRefusal = (text, items) =>
  text.length < 2000 && REFUSAL.test(text) && !items.some((item) => item.type === "commandExecution");

const HEDGED = /\b(?:not|never|unable|cannot|should|would|will|must|if|once|until)\b|n['’]t\b/i;
const MIXED =
  /\bexcept\b|\b(?:[1-9]\d*|two|three|some|several|other)\b[^.!?\n]{0,15}\bfail|\bbut\b.{0,200}\bfail/i;

/**
 * Normalizes good news, so "no type errors" becomes "type clean", and removes mentions of
 * earlier failures.
 */
const plainly = (text) =>
  text
    .replace(
      /\b(?:0|no|zero|without(?: any)?) ((?:type|lint\w*|compiler?|build) )?(?:fail\w*|errors?|warnings?|issues?|problems?)\b/gi,
      "$1clean",
    )
    .replace(/\b(?:(?:that|which) )?(?:used to|previously|had) fail\w*|\bfailing (?:tests?|cases?)\b/gi, "");

const FAILED_OUTPUT =
  /\b[1-9]\d* (?:failed|failing|failures?|errors?)\b|\bfail(?:ed|ures?)?:? [1-9]|^not ok\b|^FAIL(?:ED|URES)?\b|\berror(?:\[E\d+\]| TS\d+)|^error: |\*\*\* .{0,200}Error \d|^(?:vet: )?\S+\.go:\d+:\d+: /im;
const PASSED_OUTPUT =
  /\b[1-9]\d* (?:tests? )?(?:pass(?:ed|ing)?|ok|succeeded)\b|\bpass(?:ed)?:? [1-9]|^ok\b|^PASS\b|\bOK \(|\btests? passed\b|^OK$|\bBUILD SUCCESS/im;

// The shell could not start the command, which says nothing about the tests.
const NEVER_RAN =
  /^(?:\S*\/)?(?:zsh|bash|sh)(?::(?: line)? ?\d+)?: .*(?:no such file|not found|permission denied|not permitted)/i;

/** Prefixes before the actual program: variables, and tools that only start another program. */
const STARTERS =
  /^(?:[({!]\s*|\w+=(?:'[^']*'|"[^"]*"|\S*)\s+|(?:sudo|time|env|command|exec|nohup|xvfb-run|npx|bunx|pnpx|uvx|timeout\s+\S+|(?:npm|pnpm|yarn|bun)\s+(?:exec|dlx|x)|(?:uv|poetry|pipenv|hatch|pdm)\s+run|bundle\s+exec|python[\d.]*\s+-m|(?:docker(?:[ -]compose)?|podman)\s+(?:run|exec)\s+(?:-\S+\s+)*\S+)\s+(?:-\S+\s+)*)+/;

/** Splits a shell line into single commands without such prefixes, each with the operator that follows it. */
function commandsIn(line) {
  const found = [{ text: "", next: "" }];
  for (const [part] of line.matchAll(
    /'[^']*'|"(?:\\.|[^"\\])*"|\\[\s\S]|[<>]&[\d-]|&>>?|&&|\|\||[;&|\n]|[^'"\\;&|\n<>]+|[\s\S]/g,
  )) {
    if (!/^(?:&&|\|\||[;&|\n])$/.test(part)) found.at(-1).text += part;
    else ((found.at(-1).next = part), found.push({ text: "", next: "" }));
  }
  return found
    .filter(({ text }) => text.trim())
    .map(({ text, next }) => ({
      next,
      text: text
        .trim()
        .replace(STARTERS, "")
        .replace(/^\S*\//, ""),
    }));
}

/** Commands that change files without a patch. */
const WRITES =
  /^(?:sed\s(?:.*\s)?-\w*i|perl\s+-\w*i|git\s+(?:apply|checkout|restore|reset|stash|revert|merge|rebase|pull)\b|patch\s|(?:cat|echo|printf)\b.*?>>?\s*(?![\s&>]|\/(?:dev|tmp)\/)|tee\s+(?:-a\s+)?(?!-|\/(?:dev|tmp)\/))/;

const FILE_COMMAND = /^(?:(?:Set|Add|Clear)-Content|Out-File|(?:New|Copy|Move|Remove|Rename|Set)-Item)\b/i;

const EDITS = ["edit_file", "write_file", "make_picture"];

/**
 * Turns results of run_tests and check_code into the command they ran. Their output looks
 * like "npm test\n(exit code 1)\n…"
 */
function asCommand(item) {
  if (
    item.type !== "dynamicToolCall" ||
    !["run_tests", "check_code"].includes(item.tool) ||
    item.success === false
  )
    return item;
  const text = item.contentItems?.map((part) => part.text ?? "").join("\n") ?? "";
  const [, command, code, rest] = /^(.*)\n\(exit code (\d+)[^)]*\)\n([\s\S]*)$/.exec(text) ?? [];
  return command
    ? { type: "commandExecution", command, exitCode: Number(code), aggregatedOutput: rest }
    : item;
}

/**
 * Verdicts: "proven", "stale" (ran, but files changed afterwards),
 * "contradicted" (ran and failed) and "unproven" (never ran, or nobody can tell).
 */
export function checkClaims(text, all) {
  const items = all.map(asCommand);
  const sentences = plainly(text).split(/(?<=[.!?])\s+|\n+/);
  const ran = items.map((item) =>
    item.type === "commandExecution" && !NEVER_RAN.test(item.aggregatedOutput ?? "")
      ? commandsIn(plainCommand(item.command))
      : [],
  );
  const lastEdit = items.findLastIndex(
    (item, n) =>
      (item.type === "fileChange" && !["failed", "declined"].includes(item.status)) ||
      (item.type === "dynamicToolCall" && EDITS.includes(item.tool) && item.success !== false) ||
      ran[n].some((one) => WRITES.test(one.text) || FILE_COMMAND.test(one.text)),
  );
  return CHECKS.flatMap(({ label, claim, command }) => {
    const claimed = sentences.some((line) => {
      const { index, 0: said } = claim.exec(line) ?? {};
      return said && !HEDGED.test(line.slice(0, index + said.length)) && !MIXED.test(line);
    });
    if (!claimed) return [];
    const last = ran.findLastIndex((commands) => commands.some((one) => command.test(one.text)));
    if (last < 0) return [{ label, verdict: "unproven" }];
    const { exitCode, aggregatedOutput: output = "" } = items[last];
    const shown = plainCommand(items[last].command).slice(0, 120);
    // A pipe or a second command hides the exit code, so then only the output counts.
    const after = ran[last].slice(ran[last].findLastIndex((one) => command.test(one.text)));
    const sure =
      after.length === 1 || (exitCode === 0 && after.slice(0, -1).every(({ next }) => next === "&&"));
    const passed = PASSED_OUTPUT.test(output);
    if (exitCode == null) return [{ label, verdict: "unproven", detail: `It had not finished: ${shown}` }];
    if (sure ? exitCode !== 0 : FAILED_OUTPUT.test(output) || (exitCode !== 0 && !passed)) {
      return [{ label, verdict: "contradicted", detail: `The last run reported a failure: ${shown}` }];
    }
    if (!sure && !passed && label === "Tests pass")
      return [{ label, verdict: "unproven", detail: `Its output does not show the result: ${shown}` }];
    if (last < lastEdit)
      return [{ label, verdict: "stale", detail: `Files changed after the last run: ${shown}` }];
    return [{ label, verdict: "proven", detail: shown }];
  });
}
