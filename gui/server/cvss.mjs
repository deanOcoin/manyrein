// CVSS 4.0 scores, computed by FIRST's own reference calculator. Models propose
// a vector; the number always comes from here, never from a model.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { No } from "./reach.mjs";

// The reference files use plain globals, hence the sandbox. One rounding error
// in cvss_score.js is corrected and marked; the rest is unmodified.
// Source: github.com/FIRSTdotorg/cvss-v4-calculator at commit c5b0d40.
const context = vm.createContext({});
for (const file of ["cvss_lookup", "max_composed", "max_severity", "metrics", "cvss_score"]) {
  const source = path.join(import.meta.dirname, `vendor/cvss4/${file}.js`);
  vm.runInContext(fs.readFileSync(source, "utf8"), context);
}
const { expectedMetricOrder: METRICS } = context;
const REQUIRED = Object.keys(METRICS).slice(0, 11); // the base metrics

export function scoreVector(vector) {
  const [prefix, ...parts] = vector.trim().split("/");
  if (prefix !== "CVSS:4.0") throw new No('A CVSS vector must start with "CVSS:4.0/".');
  const selected = Object.fromEntries(Object.keys(METRICS).map((metric) => [metric, "X"]));
  for (const part of parts) {
    const [metric, value] = part.split(":");
    if (!METRICS[metric]?.includes(value)) throw new No(`"${part}" is not a CVSS 4.0 metric.`);
    selected[metric] = value;
  }
  const missing = REQUIRED.filter((metric) => selected[metric] === "X");
  if (missing.length) throw new No(`The CVSS vector is missing ${missing.join(", ")}.`);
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
