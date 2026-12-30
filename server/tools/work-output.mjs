// Detects how a project is tested and checked, and shortens long output to what went wrong.
import path from "node:path";

const PYTHON = process.platform === "win32" ? "python" : "python3";

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const managerOf = (folder) => {
  const has = (name) => folder.has(name);
  return has("pnpm-lock.yaml")
    ? "pnpm"
    : has("yarn.lock")
      ? "yarn"
      : has("bun.lock") || has("bun.lockb")
        ? "bun"
        : "npm";
};

export function detectTests(folder) {
  const text = (name) => folder.textOr(name, "");
  const scripts = parse(text("package.json"))?.scripts ?? {};
  if (scripts.test && !/no test specified/.test(scripts.test)) return `${managerOf(folder)} test`;
  if (text("Cargo.toml")) return "cargo test";
  if (text("go.mod")) return "go test ./...";
  if (
    text("pyproject.toml") ||
    text("pytest.ini") ||
    text("setup.cfg") ||
    text("tox.ini") ||
    folder.isFolder("tests")
  )
    return text("uv.lock") ? "uv run pytest -q" : `${PYTHON} -m pytest -q`;
  if (text("Gemfile")) return folder.isFolder("spec") ? "bundle exec rspec" : "bundle exec rake test";
  if (text("composer.json")) return "vendor/bin/phpunit";
  if (text("pom.xml")) return "mvn -q test";
  if (text("build.gradle") || text("build.gradle.kts")) return "./gradlew test";
  if (text("mix.exs")) return "mix test";
  if (text("Package.swift")) return "swift test";
  if (/^test:/m.test(text("Makefile"))) return "make test";
  if (/^test:/m.test(text("justfile"))) return "just test";
  return undefined;
}

/**
 * -> [{ name, command, all, each, fits(file) }]: the checkers this project has.
 * `all`: it always checks everything, and the output is filtered afterwards.
 * `each`: it takes one file at a time.
 */
export function detectChecks(folder, files) {
  const has = (name) => folder.has(name);
  const bin = (name) => has(`node_modules/.bin/${name}`);
  const pack = parse(folder.textOr("package.json", "")) ?? {};
  const python = folder.textOr("pyproject.toml", "");
  const ending =
    (...list) =>
    (file) =>
      list.includes(path.extname(file));
  const js = ending(".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".mts", ".cts", ".vue", ".svelte");
  const py = ending(".py", ".pyi");
  const checks = [
    has("tsconfig.json") &&
      bin("tsc") && {
        name: "TypeScript",
        command: "node_modules/.bin/tsc --noEmit --pretty false",
        all: true,
        fits: js,
      },
    bin("biome") &&
      (has("biome.json") || has("biome.jsonc")) && {
        name: "Biome",
        command: "node_modules/.bin/biome check --colors=off --max-diagnostics=60",
        fits: js,
      },
    bin("eslint") && {
      name: "ESLint",
      command: `node_modules/.bin/eslint --no-color${files.length ? "" : " ."}`,
      fits: js,
    },
    (/\[tool\.ruff/.test(python) || has("ruff.toml") || has(".ruff.toml")) && {
      name: "Ruff",
      command: `ruff check --output-format=concise --no-fix${files.length ? "" : " ."}`,
      fits: py,
    },
    (/\[tool\.mypy/.test(python) || has("mypy.ini")) && {
      name: "mypy",
      command: `${PYTHON} -m mypy --no-color-output --no-error-summary${files.length ? "" : " ."}`,
      fits: py,
    },
    (/\[tool\.pyright/.test(python) || has("pyrightconfig.json")) && {
      name: "Pyright",
      command: "pyright",
      fits: py,
    },
    has("Cargo.toml") && {
      name: "cargo check",
      command: "cargo check --quiet --message-format=short --color=never",
      all: true,
      fits: ending(".rs"),
    },
    has("go.mod") && { name: "go vet", command: "go vet ./...", all: true, fits: ending(".go") },
  ]
    .filter(Boolean)
    .filter(({ fits }) => !files.length || files.some(fits));
  // For files that no checker of the project covers, at least check the syntax.
  const uncovered = (fits) =>
    files.some((file) => fits(file)) &&
    !checks.some((check) => files.some((file) => fits(file) && check.fits(file)));
  const plain = ending(".js", ".mjs", ".cjs");
  const syntax = [
    ["JavaScript", "node --check", plain],
    [
      "Python",
      `${PYTHON} -c 'import ast, sys; ast.parse(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1])'`,
      py,
    ],
    ["shell scripts", "bash -n", ending(".sh", ".bash")],
    ["PHP", "php -l", ending(".php")],
    ["Ruby", "ruby -c", ending(".rb")],
  ];
  for (const [name, command, fits] of syntax)
    if (uncovered(fits)) checks.push({ name: `Syntax of ${name}`, command, each: true, fits });
  return checks;
}

const PLAIN = /\x1b\[[0-9;?]{0,20}[A-Za-z]|\x1b\][^\x07]{0,300}\x07|\r(?!\n)/g;
const GOOD =
  /^\s*(?:✓|✔|√|ok\b|PASS(?:ED)?\b|\.+\s*$|\.+\s*\[\s*\d+%\]|test .{1,200} \.\.\. ok$|--- PASS|=== (?:RUN|CONT|PAUSE)|\[\s*OK\s*\])/;
const BAD =
  /\b(?:FAIL(?:ED|URE|URES|S)?|ERRORS?|panicked|Traceback|Exception|AssertionError|Expected|Received|expected|actual)\b|✗|✖|✕|●|^not ok\b|^E\s{2,}|error(?:\[E\d+\]|:| TS\d+)|^\s{0,12}at .{1,300}:\d+:\d+/;
const SUMMARY =
  /\b\d+ (?:passed|failed|failing|passing|skipped|errors?|tests?|failures?|pending|todo)\b|^(?:Tests?|Test Suites|Test Files|Snapshots|Time|Duration):?\s|^test result:|^ℹ (?:tests|pass|fail)|^(?:ok|FAIL|PASS)\s+\S+\s|^Ran \d+ tests|^OK\b|^FAILED \(|BUILD (?:SUCCESS|FAILURE)/;

/**
 * Keeps failures with a few lines around them, and the summary. Passing tests and progress
 * output add nothing to that.
 */
export function condense(output, exitCode, most = 110) {
  const lines = output
    .replace(PLAIN, "")
    .split("\n")
    .map((line) => line.trimEnd());
  const real = lines.filter((line) => line.trim());
  if (real.length <= 40) return real.join("\n") || "(no output)";
  const keep = new Set();
  const mark = (from, to) => {
    for (let i = Math.max(0, from); i <= Math.min(real.length - 1, to); i++) keep.add(i);
  };
  real.forEach((line, n) => {
    if (SUMMARY.test(line)) mark(n, n);
    else if (exitCode !== 0 && BAD.test(line) && !GOOD.test(line)) mark(n - 1, n + 4);
  });
  mark(real.length - 12, real.length - 1);
  const order = [...keep].sort((a, b) => a - b);
  // The first failures usually explain more than the last ones, but the result is at the end.
  const shown = order.length <= most ? order : [...order.slice(0, most - 25), ...order.slice(-25)];
  const out = [];
  let last = -1;
  for (const n of shown) {
    if (n > last + 1) out.push(`… (${n - last - 1} lines)`);
    out.push(real[n].slice(0, 400));
    last = n;
  }
  return out.join("\n");
}
