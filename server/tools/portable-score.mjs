// The calculator and the CWE list also work without an engagement.
import { No } from "../reach.mjs";
import { scoreVector } from "../cvss.mjs";
import { readWeakness } from "../cwe.mjs";

export const text = (description) => ({ type: "string", description });

export default {
  id: "score_severity",
  name: "Score the severity",
  about: "Calculates a CVSS 4.0 score with the official calculator and looks up what kind of weakness it is.",
  description: "Calculate the CVSS 4.0 score of a vector, and look up a CWE number.",
  input: {
    vector: text("For example CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:N/VA:N/SC:N/SI:N/SA:N"),
    cwe: text("For example CWE-89"),
  },
  reach: "none",
  rare: true,
  sample: { vector: "CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N", cwe: "CWE-89" },
  expect: /9\.3.*critical[\s\S]*SQL/,
  run({ vector, cwe }) {
    if (!vector && !cwe) throw new No("Give a vector or a CWE number.");
    const lines = [];
    if (vector) {
      const { score, severity } = scoreVector(String(vector));
      lines.push(`CVSS 4.0: ${score}, ${severity}`);
    }
    if (cwe) {
      const { cwe: id, weakness, owasp } = readWeakness(String(cwe));
      lines.push(`${id}: ${weakness}${owasp ? `. OWASP ${owasp}` : ""}`);
    }
    return lines.join("\n");
  },
};
