// Inventory of the packages a project uses, read from the lockfiles without running anything.
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { No, breather } from "../reach.mjs";
import { count, cutRows, placeOf } from "./code.mjs";
import { purlOf, readPackages } from "./lockfiles.mjs";

/** Yields to the event loop, and throws when the request was cancelled. */
export function pauser(signal) {
  const breathe = breather();
  return () => {
    signal?.throwIfAborted();
    return breathe();
  };
}

/** What the lockfiles did not tell, for the end of an answer. */
export const gapsOf = ({ loose, failed, without, inTests }) =>
  [
    failed.length && `Could not read: ${failed.slice(0, 8).join("; ")}.`,
    without.length &&
      `No lockfile for ${without.slice(0, 8).join(", ")}${without.length > 8 ? ` and ${without.length - 8} more` : ""}, so its versions are unknown.`,
    loose.length &&
      `Without an exact version, so not covered: ${loose.slice(0, 10).join(", ")}${loose.length > 10 ? ` and ${loose.length - 10} more` : ""}.`,
    inTests.length &&
      `Left out in test and example folders: ${inTests.slice(0, 3).join(", ")}${inTests.length > 3 ? ` and ${inTests.length - 3} more` : ""}. Name one as path to include it.`,
  ].filter(Boolean);

export const readLocks = (ctx, path) =>
  readPackages(ctx.folder, {
    place: String(path || "."),
    breathe: pauser(ctx.signal),
    signal: ctx.signal,
    isTest: (name) => ["test", "example", "vendored"].includes(placeOf(name)),
  });

const LARGEST_SBOM = 26_000; // max. characters that fit into one answer
const GENERATORS = {
  npm: "npm sbom --sbom-format cyclonedx",
  "crates.io": "cargo cyclonedx",
  PyPI: "cyclonedx-py environment",
  Go: "cyclonedx-gomod mod",
  Maven: "mvn org.cyclonedx:cyclonedx-maven-plugin:makeBom",
  NuGet: "dotnet CycloneDX",
  Packagist: "composer CycloneDX:make-sbom",
  RubyGems: "cyclonedx-ruby",
};

async function makeSbom(ctx, { path = ".", format = "cyclonedx" }) {
  if (!["cyclonedx", "list"].includes(format)) throw new No('The format is "cyclonedx" or "list".');
  const read = await readLocks(ctx, path);
  const parts = new Map();
  for (const entry of read.packages) {
    const purl = purlOf(entry);
    const first = parts.get(purl) ?? parts.set(purl, { ...entry, purl, needs: new Set() }).get(purl);
    first.dev &&= entry.dev;
    first.direct ||= entry.direct;
    for (const need of entry.needs)
      first.needs.add(
        purlOf({
          ecosystem: entry.ecosystem,
          name: need.slice(0, need.lastIndexOf("@")),
          version: need.slice(need.lastIndexOf("@") + 1),
        }),
      );
  }
  const gaps = gapsOf(read);
  if (!parts.size) return ["There are no lockfiles or package lists here.", ...gaps].join("\n");
  const all = [...parts.values()].sort((a, b) => (a.purl < b.purl ? -1 : 1));
  const sums = Object.entries(Object.groupBy(all, ({ ecosystem }) => ecosystem))
    .map(([ecosystem, list]) => `${ecosystem} ${list.length}`)
    .join(", ");
  if (format === "list")
    return [
      `${count(all.length, "package")} (${sums}) from ${read.files.map(({ name }) => name).join(", ")}`,
      cutRows(
        all.map(
          ({ ecosystem, name, version, direct, dev }) =>
            `${ecosystem} ${name} ${version}${direct ? " direct" : ""}${dev ? " dev" : ""}`,
        ),
        24_000,
      ),
      ...gaps,
    ].join("\n");
  const bom = {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    serialNumber: `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      tools: { components: [{ type: "application", name: "Manyrein" }] },
      component: { type: "application", name: basename(ctx.folder.root), "bom-ref": "root" },
    },
    components: all.map(({ name, version, purl, dev }) => ({
      type: "library",
      "bom-ref": purl,
      name,
      version,
      purl,
      ...(dev && { scope: "excluded" }),
    })), // "excluded" is the CycloneDX scope for development dependencies
    dependencies: [
      { ref: "root", dependsOn: all.filter(({ direct }) => direct).map(({ purl }) => purl) },
      ...all
        .filter(({ needs }) => needs.size)
        .map(({ purl, needs }) => ({ ref: purl, dependsOn: [...needs].filter((need) => parts.has(need)) })),
    ],
  };
  const text = JSON.stringify(bom);
  if (text.length <= LARGEST_SBOM) return text;
  const commands = [...new Set(all.map(({ ecosystem }) => GENERATORS[ecosystem]).filter(Boolean))];
  return [
    `${count(all.length, "package")} (${sums}). As CycloneDX that is ${Math.round(text.length / 1000)} kB, too much for one answer.`,
    `By file: ${read.files.map(({ name, count: own }) => `${name} ${own}`).join(", ")}.`,
    'Ask for one small lockfile as path and save the answer as sbom.json, or use format "list" for names and versions.',
    `For the whole project a generator writes the file itself: ${commands.slice(0, 3).join("; ")}; or syft dir:. -o cyclonedx-json.`,
    ...gaps,
  ].join("\n");
}

export const PLACE = { type: "string", description: "A file or folder of the project; all of it by default" };

export default {
  id: "make_sbom",
  name: "List all packages",
  about:
    "Writes the bill of materials of a project: every package with its version, in the common CycloneDX form or as a plain list.",
  description:
    "Bill of materials from the lockfiles, as CycloneDX 1.6 JSON or as a list. A small one comes back as text that you can save as sbom.json; for a large one it gives the numbers and says how to get the file. Works offline.",
  input: {
    path: PLACE,
    format: { type: "string", enum: ["cyclonedx", "list"], description: "cyclonedx by default" },
  },
  reach: "folder",
  rare: true,
  sample: { format: "list" },
  expect: /npm lodash 4\.17\.15/,
  run: (args, ctx) => makeSbom(ctx, args),
};
