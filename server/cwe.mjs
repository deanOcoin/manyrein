// Names and OWASP categories of weaknesses. Models propose a CWE number; its meaning is
// looked up here, so an invented number is rejected.
import fs from "node:fs";
import path from "node:path";
import { No } from "./reach.mjs";

const { names, owasp2025 } = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, "vendor/cwe/cwe-owasp.json"), "utf8"),
);
const OWASP = {
  A01: "Broken Access Control",
  A02: "Security Misconfiguration",
  A03: "Software Supply Chain Failures",
  A04: "Cryptographic Failures",
  A05: "Injection",
  A06: "Insecure Design",
  A07: "Authentication Failures",
  A08: "Software or Data Integrity Failures",
  A09: "Security Logging and Alerting Failures",
  A10: "Mishandling of Exceptional Conditions",
};

/** Numbers that are still in common use although they were removed, or were only ever categories. */
const SUCCESSORS = { 613: [1463, 1464], 264: [284], 255: [522], 310: [327], 16: [1188] };

/** Parses "CWE-89 (SQL injection)" -> { cwe, weakness, owasp } */
export function readWeakness(text) {
  const number = text.match(/\d+/)?.[0];
  if (!number) return { cwe: "" };
  if (!names[number]) {
    const next = SUCCESSORS[number];
    throw new No(
      next
        ? `CWE-${number} is retired. MITRE now points to ${next.map((other) => `CWE-${other} (${names[other]})`).join(" or ")}.`
        : `CWE-${number} does not exist or is retired. Use a current number, or leave it out.`,
    );
  }
  const [category] = owasp2025[number] ?? [];
  return {
    cwe: `CWE-${number}`,
    weakness: names[number],
    ...(category && { owasp: `${category}:2025 ${OWASP[category]}` }),
  };
}
