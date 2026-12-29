import assert from "node:assert/strict";
import test from "node:test";
import { scoreVector } from "../server/cvss.mjs";

test("scores match published examples", () => {
  const examples = {
    "AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:H/SI:H/SA:H": [10, "critical"],
    "AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N": [9.3, "critical"],
    "AV:L/AC:L/AT:P/PR:L/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N": [7.3, "high"], // CVE-2022-41741
    "AV:N/AC:L/AT:P/PR:N/UI:P/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N": [7.7, "high"], // CVE-2020-3549
    "AV:N/AC:L/AT:N/PR:N/UI:P/VC:H/VI:L/VA:N/SC:H/SI:H/SA:H": [8.6, "high"], // 8.5 before the rounding fix
    "AV:N/AC:L/AT:N/PR:N/UI:N/VC:N/VI:N/VA:N/SC:N/SI:N/SA:N": [0, "none"],
  };
  for (const [vector, [score, severity]] of Object.entries(examples)) {
    assert.deepEqual(scoreVector(`CVSS:4.0/${vector}`), { score, severity }, vector);
  }
});

test("a vector a model made up is refused with a useful reason", () => {
  assert.throws(() => scoreVector("CVSS:3.1/AV:N/AC:L"), /CVSS:4.0/);
  assert.throws(() => scoreVector("CVSS:4.0/AV:Z"), /"AV:Z" is not/);
  assert.throws(() => scoreVector("CVSS:4.0/AV:N/AC:L"), /missing AT \(N, P\), PR \(N, L, H\)/);
  assert.throws(
    () => scoreVector("CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:R/S:U/VC:H/VI:N/VA:N/SC:N/SI:N/SA:N"),
    /"UI:R" is not[^]*UI:P if the victim[^]*"S:U" is not[^]*no scope any more/,
  ); // both errors at once
});
