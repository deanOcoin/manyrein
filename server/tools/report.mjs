// Findings of an engagement: recording them with evidence, and reading what others found.
import { No } from "../reach.mjs";
import { scoreVector } from "../cvss.mjs";
import { readWeakness } from "../cwe.mjs";

const text = (description) => ({ type: "string", description });

export default {
  id: "report",
  name: "Findings",
  icon: "flag",
  about: "Records security issues with proof, and shows every model on the job what is already known.",
  when: ({ engagement }) => (engagement ? "always" : "off"),
  tools: [
    {
      id: "report_finding",
      name: "Record a finding",
      about:
        "Files a security issue. It is refused unless its evidence was really printed here, and the app replays its proof by itself.",
      description:
        "Record one suspected security issue. The evidence must be output you saw here, quoted exactly. Add a proof whenever one command can show the issue: the app runs it again itself and compares the output. Report each issue once; to correct an unverified one, use the same title and target.",
      input: {
        title: text("Short and specific, for example: SQL injection in /search q parameter"),
        target: text("Host, URL, or file:line"),
        description: text("What is wrong and why"),
        steps: text("Exact numbered steps or commands that reproduce it"),
        evidence: text("The output that shows it, copied exactly"),
        proof_command: text("One shell command that shows the issue"),
        proof_shows: text(
          "One short piece of its output that is there only because of the issue. Copied exactly, nothing added",
        ),
        control_command: text("The same command without the attack, as a normal user would do it"),
        control_shows: text("One short piece of its normal output. Copied exactly, nothing added"),
        impact: text("What an attacker gains"),
        remediation: text("The specific fix"),
        cvss_vector: text(
          "CVSS 4.0 base vector, for example CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:N/VA:N/SC:N/SI:N/SA:N. Score what you showed, not the worst case. The app calculates the number.",
        ),
        cwe: text("For example CWE-89"),
      },
      required: [
        "title",
        "target",
        "description",
        "steps",
        "evidence",
        "impact",
        "remediation",
        "cvss_vector",
      ],
      reach: "none",
      only: ({ task }) => Boolean(task.engagementId),
      run: (args, { app, task, lane }) => app.security.addFinding(task, lane, args),
    },
    {
      id: "list_findings",
      name: "Read the findings",
      about:
        "Shows what was already found in this engagement, so nobody reports it twice and small issues can be combined into a bigger one.",
      description:
        "List the findings recorded in this engagement with their status. Read it before you report, and to see whether issues can be chained.",
      input: {
        status: {
          type: "string",
          enum: ["unverified", "confirmed", "rejected", "fixed"],
          description: "Only these",
        },
      },
      reach: "none",
      only: ({ task }) => Boolean(task.engagementId),
      run({ status }, { app, task }) {
        const found = app.security
          .findings()
          .filter(
            (finding) => finding.engagementId === task.engagementId && (!status || finding.status === status),
          );
        if (!found.length) return "Nothing is recorded yet.";
        return found
          .map(
            ({ severity, score, title, target, status: now, cwe, steps }) =>
              `- [${now}] ${severity} ${score}: ${title}\n  ${target}${cwe ? `, ${cwe}` : ""}\n  ${steps.replace(/\s+/g, " ").slice(0, 300)}`,
          )
          .join("\n");
      },
    },
    {
      id: "score_severity",
      name: "Score the severity",
      about:
        "Calculates a CVSS 4.0 score with the official calculator and looks up what kind of weakness it is.",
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
    },
  ],
};
