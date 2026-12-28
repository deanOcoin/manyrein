// Proof check: compares what a model says it did with what actually ran.
import { plainCommand } from "../web/command.mjs";

const CHECKS = [
  {
    label: "Tests pass",
    claim:
      /\btests?(?: suites?)?\b[^.!?\n]{0,30}\b(?:pass(?:es|ed|ing)?|succeed(?:s|ed)?|green)\b/i,
    command:
      /\b(?:npm|pnpm|yarn|bun|deno)\s+(?:run\s+)?(?:-\S+\s+)*t(?:est)?\b|\b(?:pytest|jest|vitest|mocha|rspec|phpunit|tox|ctest|unittest|nextest)\b|\b(?:cargo|go|dotnet|swift|mix|gradlew?|mvn|make|just|rake|xcodebuild)\b[^\n|;&]*\btest|\bnode\b[^\n|;&]*--test\b/i,
  },
  {
    label: "Build works",
    claim:
      /\b(?:builds?|compiles?|compilation)\b[^.!?\n]{0,30}\b(?:pass(?:es|ed)?|succeed(?:s|ed)?|successful(?:ly)?|clean(?:ly)?|without errors)\b/i,
    command:
      /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build\b|\bcargo\s+(?:build|check)\b|\bgo\s+(?:build|vet)\b|\b(?:tsc|make|ninja|xcodebuild|webpack|javac|gcc|clang)\b|\b(?:vite|next|swift|docker)\s+build\b|\b(?:gradlew?|mvn)\b[^\n|;&]*\b(?:build|assemble|compile|package)\b/i,
  },
  {
    label: "Lint or types are clean",
    claim:
      /\b(?:lint(?:er|ing)?|type[ -]?check(?:s|er|ing)?)\b[^.!?\n]{0,30}\b(?:pass(?:es|ed)?|clean|succeed(?:s|ed)?|no (?:errors|warnings|issues))\b/i,
    command:
      /\b(?:eslint|ruff|flake8|pylint|clippy|mypy|pyright|tsc|biome|golangci-lint|shellcheck|rubocop)\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:lint|typecheck|type-check)\b/i,
  },
];

const REFUSAL = /\bI(?:['’]m| am)? ?(?:sorry|unable|not able|can(?:not|['’]t)|won['’]t)\b[^.!?\n]{0,90}\b(?:help|assist|provide|comply|support|participate|do (?:that|this)|continue)\b/i;

/** The model turned the work down instead of doing it. */
export const isRefusal = (text, items) => text.length < 2000 && REFUSAL.test(text) && !items.some((item) => item.type === "commandExecution");

const HEDGED = /\b(?:not|never|unable|cannot|without|fail(?:s|ed|ing)?|should|would|will|if|once|until|before)\b|n['’]t\b/i;

// An exit code of 0 proves nothing when the output was piped through `tail`.
const FAILED_OUTPUT =
  /\b[1-9]\d* (?:failed|failing|failures?|errors?)\b|^(?:#|ℹ) fail [1-9]|^not ok\b|^FAIL(?:ED)?\b|\berror\[E\d+\]/im;

// The shell could not even start it, which says nothing about the tests.
const NEVER_RAN = /^(?:\S*\/)?(?:zsh|bash|sh)(?::(?: line)? ?\d+)?: .*(?:no such file|not found|permission denied|not permitted)/i;

/**
 * Verdicts: "proven", "stale" (ran, but files changed afterwards),
 * "contradicted" (ran and failed) and "unproven" (never ran).
 */
export function checkClaims(text, items) {
  // "0 failures" and "no errors" support a claim; they do not weaken it.
  const plain = text.replace(/\b(?:0|no|zero) (?:fail\w*|errors?)\b/gi, "");
  const sentences = plain.split(/(?<=[.!?])\s+|\n+/);
  const lastEdit = items.findLastIndex((item) => item.type === "fileChange");
  return CHECKS.flatMap(({ label, claim, command }) => {
    if (!sentences.some((line) => claim.test(line) && !HEDGED.test(line))) return [];
    const ran = items.findLastIndex(
      (item) => item.type === "commandExecution" && command.test(item.command) && !NEVER_RAN.test(item.aggregatedOutput ?? ""),
    );
    if (ran < 0) {
      return [{ label, verdict: "unproven" }];
    }
    const { command: line, exitCode, aggregatedOutput } = items[ran];
    const shown = plainCommand(line).slice(0, 120);
    if (exitCode !== 0 || FAILED_OUTPUT.test(aggregatedOutput ?? "")) {
      return [{ label, verdict: "contradicted", detail: `The last run reported a failure: ${shown}` }];
    }
    if (ran < lastEdit) {
      return [{ label, verdict: "stale", detail: `Files changed after the last run: ${shown}` }];
    }
    return [{ label, verdict: "proven", detail: shown }];
  });
}
