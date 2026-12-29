// CVSS 4.0 scores, computed with FIRST's reference calculator. Models propose a vector; the
// score is always computed here, never taken from a model.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { No } from "./reach.mjs";

// The reference files define globals, so they run in a vm context. One rounding error in
// cvss_score.js is corrected and marked; the rest is unmodified.
// Source: github.com/FIRSTdotorg/cvss-v4-calculator at commit c5b0d40.
const context = vm.createContext({});
for (const file of ["cvss_lookup", "max_composed", "max_severity", "metrics", "cvss_score"]) {
  const source = path.join(import.meta.dirname, `vendor/cvss4/${file}.js`);
  vm.runInContext(fs.readFileSync(source, "utf8"), context);
}
const { expectedMetricOrder: METRICS } = context;
const REQUIRED = Object.keys(METRICS).slice(0, 11); // the base metrics

/** CVSS 3 metrics that many models still use, and what replaced them. */
const BEFORE = {
  "UI:R":
    "that was CVSS 3. Take UI:P if the victim only has to open a page or a link, UI:A if they have to do something unusual",
  S: "there is no scope any more. What happens to other systems goes into SC, SI and SA",
  C: "it is called VC now",
  I: "it is called VI now",
  A: "it is called VA now",
};

export function scoreVector(vector) {
  const [prefix, ...parts] = vector.trim().split("/");
  if (prefix !== "CVSS:4.0") throw new No('A CVSS vector must start with "CVSS:4.0/".');
  const selected = Object.fromEntries(Object.keys(METRICS).map((metric) => [metric, "X"]));
  const valuesOf = (metric) => METRICS[metric].filter((value) => value !== "X").join(", ");
  const wrong = [];
  for (const part of parts) {
    const [metric, value] = part.split(":");
    if (METRICS[metric]?.includes(value)) selected[metric] = value;
    else
      wrong.push(
        `"${part}" is not a CVSS 4.0 metric: ${BEFORE[part] ?? BEFORE[metric] ?? (METRICS[metric] ? `${metric} is one of ${valuesOf(metric)}` : "there is nothing of that name")}.`,
      );
  }
  const missing = REQUIRED.filter(
    (metric) => selected[metric] === "X" && !parts.some((part) => part.startsWith(`${metric}:`)),
  );
  if (missing.length)
    wrong.push(
      `The CVSS vector is missing ${missing.map((metric) => `${metric} (${valuesOf(metric)})`).join(", ")}.`,
    );
  if (wrong.length) throw new No(wrong.join(" ")); // report all errors at once, so one retry is enough
  const score = context.cvss_score(
    selected,
    context.cvssLookup_global,
    context.maxSeverity,
    context.macroVector(selected),
  );
  return { score, severity: severityOf(score) };
}

export const severityOf = (score) =>
  score >= 9 ? "critical" : score >= 7 ? "high" : score >= 4 ? "medium" : score > 0 ? "low" : "none";
