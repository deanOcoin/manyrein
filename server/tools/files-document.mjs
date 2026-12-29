// Extracts the text of office documents, web pages and e-mails, and lists what is risky in
// them: macros, links that load something, hidden parts.
import { createHash } from "node:crypto";
import { No } from "../reach.mjs";
import { decodeBytes } from "./charset.mjs";
import {
  count,
  decodeText,
  inMemory,
  isText,
  line,
  lines,
  many,
  sizeText,
  some,
  textAt,
  trimLines,
  untilZeros,
} from "./files-bytes.mjs";
import { extensionOf, kindOf } from "./files-kinds.mjs";
import { describeOle, macroText, packedObject, readMacros, readOle } from "./files-ole.mjs";
import { readPdf } from "./files-pdf.mjs";
import { attribute, textOf, xmlTokens } from "./files-xml.mjs";
import { readZip, zipBytes } from "./files-zip.mjs";

const MOST = 5_000_000; // max. characters of text
const PART = 48 << 20; // max. bytes of one part of a document
const LIST = 8 << 20; // max. bytes of a part that only lists others
const FACTS = 1 << 20; // max. bytes of a part that only has metadata
const TOGETHER = 200 << 20; // max. bytes of all parts together after decompression
const MOST_LINKS = 5000;
const PAGE_TEXT = 10_000; // max. characters per answer

/** A Set with a maximum size, because a file can contain a million links. */
class Few extends Set {
  constructor(most) {
    super();
    this.most = most;
  }

  add(value) {
    return this.size < this.most ? super.add(value) : this;
  }
}
const newLinks = () => new Few(MOST_LINKS);
const newRisks = () => new Few(200);

const has = (value) => value !== undefined && value !== "";
const tidy = (text) =>
  trimLines(lines(text).replace(/ \|[ \t]*(?=\n|$)/g, ""))
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** Collects text in pieces, up to a limit. */
function collector() {
  const parts = [];
  let [size, breaks] = [0, 2];
  return {
    add(text) {
      if (size > MOST || !text) return;
      parts.push(text);
      size += text.length;
      breaks = 0;
    },
    /** Starts a new line, or with 2 a new paragraph, unless one has just started. */
    newLine(wanted = 1) {
      for (; breaks < wanted; breaks++) parts.push("\n");
    },
    get isNew() {
      return breaks > 0;
    },
    get isFull() {
      return size > MOST;
    },
    text: () => parts.join(""),
  };
}

// -------------------------------------------------------- new Office files

/** Opens a zipped document and gives access to its parts by name. */
async function openPackage(source, pause) {
  const { entries } = await readZip(source, pause);
  const byName = new Map(entries.map((entry) => [entry.name.replace(/^\//, ""), entry]));
  let left = TOGETHER;
  const bytes = async (name, most = PART) => {
    await pause();
    const entry = byName.get(name);
    if (!entry) return undefined;
    const { bytes: found } = await zipBytes(source, entry, Math.min(most, Math.max(0, left)));
    left -= found.length;
    return found;
  };
  return {
    entries,
    names: [...byName.keys()],
    has: (name) => byName.has(name),
    bytes,
    xml: async (name, most) => decodeText((await bytes(name, most)) ?? Buffer.alloc(0)),
  };
}

/** Reads the relationships of a part: id -> { target, type, isOutside } */
function relations(xml) {
  const found = new Map();
  for (const token of xmlTokens(xml)) {
    if (token.tag !== "Relationship" || token.close) continue;
    const { Id, Target = "", Type = "", TargetMode } = token.attributes;
    found.set(Id, { target: Target, type: Type.split("/").at(-1), isOutside: TargetMode === "External" });
    if (found.size === 20_000) break;
  }
  return found;
}

/** The relationship id has a namespace prefix. A slide also has an id of its own without one. */
const linkId = (attributes) => Object.entries(attributes).find(([key]) => key.endsWith(":id"))?.[1];
const relationsOf = async (file, part) =>
  relations(await file.xml(part.replace(/([^/]+)$/, "_rels/$1.rels"), LIST));

/** The attributes of the first element with this name. */
function firstOf(xml, tag) {
  for (const token of xmlTokens(xml)) if (token.tag === tag && !token.close) return token.attributes;
  return undefined;
}
/** Links contain percent-encoded names. */
const plainPath = (name) => {
  try {
    return decodeURI(name);
  } catch {
    return name;
  }
};
const resolvePart = (base, target) =>
  target.startsWith("/") ? target.slice(1) : (URL.parse(target, `file:///${base}`)?.pathname ?? "").slice(1);

const LOADS = {
  __proto__: null,
  attachedTemplate: "It loads a template from elsewhere when it is opened, which can bring macros",
  oleObject: "It loads an object from elsewhere",
  frame: "It loads a frame from elsewhere",
  subDocument: "It loads a part of the document from elsewhere",
  image: "It loads a picture from elsewhere, which tells somebody that it was opened",
  externalLinkPath: "It takes values from another workbook",
  xlExternalLinkPath: "It takes values from another workbook",
  mailMergeSource: "It loads addresses from elsewhere",
  hyperlink: "",
};

/** Risks that all of the newer Office formats have in common. */
async function officeRisks(file, pause) {
  const [risks, links] = [newRisks(), newLinks()];
  for (const name of file.names.filter((one) => one.endsWith(".rels")).slice(0, 2000)) {
    for (const { target, type, isOutside } of relations(await file.xml(name, LIST)).values()) {
      if (!isOutside) continue;
      if (type === "hyperlink") links.add(line(target, 300));
      else
        risks.add(
          `${LOADS[type] ?? `It loads something from elsewhere (${line(type, 40)})`}: ${line(target, 300)}`,
        );
    }
    await pause();
  }
  const macroPart = file.names.find((name) => /vbaProject\.bin$/i.test(name));
  let macros;
  if (macroPart) {
    try {
      macros = readMacros(readOle(inMemory(await file.bytes(macroPart))));
    } catch (error) {
      if (!(error instanceof No)) throw error;
    }
    for (const lead of macros?.leads ?? [
      `It contains macros (${line(macroPart, 100)}), but they cannot be read.`,
    ])
      risks.add(lead);
  }
  for (const name of file.names
    .filter((one) => /\/embeddings\/.{1,200}\.bin$|oleObject\d{0,4}\.bin$/i.test(one))
    .slice(0, 20)) {
    try {
      const { kind, streams } = describeOle(inMemory(await file.bytes(name)));
      const inner = streams.find(({ path }) => /\x01Ole10Native$/.test(path));
      const about = inner && packedObject(inner.read(4096));
      risks.add(
        `An object is embedded: ${about?.name ? `the file ${about.name}` : `${line(name, 100)} (${kind})`}`,
      );
    } catch (error) {
      if (!(error instanceof No)) throw error;
      risks.add(`An object is embedded: ${line(name, 100)}`);
    }
  }
  const active = file.names.filter((name) => /\/activeX\//i.test(name)).length;
  if (active) risks.add(`It contains ActiveX controls (${many(active, "part")}).`);
  const menu = file.names.find((name) => /^customUI\//i.test(name));
  if (menu && /\bonLoad=/.test(await file.xml(menu, FACTS)))
    risks.add("It adds a menu that starts a macro when it is opened.");
  return { risks, links: [...links], macros };
}

async function officeFacts(file) {
  const [core, app] = [await file.xml("docProps/core.xml", FACTS), await file.xml("docProps/app.xml", FACTS)];
  const fact = (name, xml, tag) => {
    const value = xml.includes(`${tag}>`) ? line(textOf(xml, tag), 300) : "";
    return value && `${name}: ${value}`;
  };
  return [
    fact("Title", core, "title"),
    fact("Author", core, "creator"),
    fact("Last changed by", core, "lastModifiedBy"),
    fact("Created", core, "created"),
    fact("Changed", core, "modified"),
    fact("Comment", core, "description"),
    fact("Program", app, "Application"),
    fact("Company", app, "Company"),
    fact("Template", app, "Template"),
  ].filter(Boolean);
}

const DDE = /\bDDE(?:AUTO)?\b\s{0,10}["\\\w]/i;

/** Text of a Word part, with tables as rows. `fields` collects field codes such as HYPERLINK or DDE. */
async function wordText(xml, links, fields, pause) {
  const out = collector();
  let [inText, inField, skipping, cells, fieldText, steps, isHidden] = [false, false, 0, 0, "", 0, false];
  const targets = [];
  const seen = { hidden: 0, deleted: 0 };
  for (const token of xmlTokens(xml)) {
    if (++steps % 5000 === 0) await pause();
    if (out.isFull) break;
    const { text, tag, close, empty } = token;
    if (text !== undefined) {
      if (skipping) continue;
      if (inText) {
        out.add(text);
        if (isHidden) seen.hidden += text.length;
      } else if (inField) fieldText += text.slice(0, 2000);
      continue;
    }
    if (tag === "Fallback") skipping = Math.max(0, skipping + (close ? -1 : empty ? 0 : 1));
    if (skipping || !tag) continue;
    if (tag === "t") inText = !close && !empty;
    else if (tag === "delText" || tag === "delInstrText") {
      if (!empty) out.add(close ? "]" : "[deleted: ");
      inText = !close && !empty;
      if (inText) seen.deleted++;
    } else if (tag === "instrText") inField = !close && !empty;
    else if (tag === "fldChar" && !close) {
      const kind = attribute(token.attributes, "fldCharType");
      if (kind !== "begin" && fieldText.trim()) fields.push(line(fieldText, 500));
      fieldText = "";
    } else if (tag === "fldSimple" && !close)
      fields.push(line(attribute(token.attributes, "instr") ?? "", 500));
    else if (tag === "vanish" && !close)
      isHidden = attribute(token.attributes, "val") !== "0" && attribute(token.attributes, "val") !== "false";
    else if (tag === "r" && close) isHidden = false;
    else if (tag === "tab" && !close) out.add("\t");
    else if ((tag === "br" || tag === "cr") && !close) out.add("\n");
    else if (tag === "tc" && !empty) {
      cells += close ? -1 : 1;
      if (close) out.add("| "); // the end of the paragraph already added a space
    } else if (tag === "tr" && close) out.add("\n");
    else if (tag === "p" && close) out.add(cells > 0 ? " " : "\n");
    else if (tag === "pStyle" && !close) {
      const level = attribute(token.attributes, "val")?.match(
        /^(?:Heading|berschrift|Titre|Ttulo|Kop)\s?([1-6])$/i,
      )?.[1];
      if (level) out.add(`${"#".repeat(Number(level))} `);
    } else if (tag === "numPr" && close) out.add("- ");
    else if (tag === "hyperlink" && !empty) {
      if (close) {
        const target = targets.pop();
        if (target) out.add(` <${target}>`);
      } else if (targets.length < 100)
        targets.push(line(links.get(linkId(token.attributes))?.target ?? "", 300));
    } else if (tag === "blip" && !close) out.add("[picture]");
    else if ((tag === "footnoteReference" || tag === "endnoteReference") && !close)
      out.add(`[note ${attribute(token.attributes, "id")}]`);
    else if (
      (tag === "footnote" || tag === "endnote") &&
      !close &&
      Number(attribute(token.attributes, "id")) > 0
    )
      out.add(`[note ${attribute(token.attributes, "id")}] `);
    else if (tag === "comment" && !close)
      out.add(`${line(attribute(token.attributes, "author") ?? "?", 80)}: `);
  }
  return { text: tidy(out.text()), ...seen };
}

async function readWord(file, pause) {
  const { risks, links, macros } = await officeRisks(file, pause);
  const main = file.names.find((name) => /^word\/document\d{0,3}\.xml$/.test(name));
  const fields = [];
  const parts = [];
  const seen = { hidden: 0, deleted: 0 };
  let size = 0;
  const add = async (name, title) => {
    if (size > MOST) return;
    const { text, hidden, deleted } = await wordText(
      await file.xml(name),
      await relationsOf(file, name),
      fields,
      pause,
    );
    seen.hidden += hidden;
    seen.deleted += deleted;
    size += text.length;
    if (text) parts.push(title ? `--- ${title} ---\n${text}` : text);
  };
  await add(main);
  for (const [pattern, title] of [
    [/^word\/comments\.xml$/, "Comments"],
    [/^word\/footnotes\.xml$/, "Footnotes"],
    [/^word\/endnotes\.xml$/, "Endnotes"],
    [/^word\/header\d{1,3}\.xml$/, "Header"],
    [/^word\/footer\d{1,3}\.xml$/, "Footer"],
  ])
    for (const name of file.names.filter((one) => pattern.test(one)).slice(0, 50)) await add(name, title);
  for (const field of fields)
    if (DDE.test(field)) risks.add(`A field starts a program or takes data from one (DDE): ${field}`);
  for (const field of fields)
    if (/^\s*(?:INCLUDETEXT|INCLUDEPICTURE|IMPORT)\b/i.test(field))
      risks.add(`A field loads something from elsewhere: ${field}`);
  if (seen.hidden)
    risks.add(
      `${many(seen.hidden, "character is", "characters are")} formatted as hidden, so Word does not show them.`,
    );
  return {
    kind: "Word document",
    about: [
      ...(await officeFacts(file)),
      ...(seen.deleted ? ["It has tracked changes. Deleted text is marked with [deleted: …]."] : []),
    ],
    risks: [...risks],
    links,
    text: [...parts, macroText(macros)].filter(Boolean).join("\n\n"),
  };
}

// ---------------------------------------------------------------- tables

const column = (name) =>
  [...(name.match(/^[A-Z]{1,3}/)?.[0] ?? "")].reduce(
    (sum, letter) => sum * 26 + letter.charCodeAt(0) - 64,
    0,
  ) - 1;
const isDateFormat = (id, code = "") =>
  (id >= 14 && id <= 22) ||
  (id >= 27 && id <= 36) ||
  (id >= 45 && id <= 47) ||
  (id >= 50 && id <= 58) ||
  /[dmyhs]/i.test(code.replace(/"[^"]{0,100}"|\\.|\[(?!h|m|s)[^\]]{0,60}\]|General|Standard/gi, ""));

/** Excel counts days. Dates before 1900-03-01 are off by one, as in Excel itself. */
function dateOf(value, from1904) {
  const days = value + (from1904 ? 1462 : 0);
  const at = new Date(Math.round((days - 25_569) * 86_400) * 1000);
  if (!(days >= 0 && days < 2_958_466)) return String(value);
  const text = at.toISOString();
  return days < 1 ? text.slice(11, 19) : days % 1 ? text.slice(0, 19).replace("T", " ") : text.slice(0, 10);
}

async function readShared(xml, pause) {
  const found = [];
  let [text, inText, phonetic, steps] = ["", false, false, 0];
  for (const token of xmlTokens(xml)) {
    if (++steps % 5000 === 0) await pause();
    if (token.text !== undefined) {
      if (inText && !phonetic) text += token.text;
    } else if (token.tag === "t") inText = !token.close && !token.empty;
    else if (token.tag === "rPh") phonetic = !token.close;
    else if (token.tag === "si" && (token.close || token.empty)) {
      found.push(line(text, 2000));
      text = "";
      if (found.length > 2_000_000) break;
    }
  }
  return found;
}

async function dateStyles(xml, pause) {
  const [codes, styles] = [new Map(), []];
  let [inside, steps] = [false, 0];
  for (const token of xmlTokens(xml)) {
    if (++steps % 5000 === 0) await pause();
    if (token.tag === "numFmt" && !token.close)
      codes.set(Number(token.attributes.numFmtId), token.attributes.formatCode?.slice(0, 300));
    if (token.tag === "cellXfs") inside = !token.close;
    if (inside && token.tag === "xf" && !token.close)
      styles.push(
        isDateFormat(Number(token.attributes.numFmtId), codes.get(Number(token.attributes.numFmtId))),
      );
  }
  return styles;
}

const RISKY_FORMULA =
  /\b(?:HYPERLINK|WEBSERVICE|FILTERXML|IMPORT(?:XML|DATA|HTML|FEED|RANGE)|CALL|REGISTER(?:\.ID)?|EXEC|RTD|DDE)\s?\(|\bcmd\||\|'|powershell/i;

/** Converts one sheet to rows such as "12: a | b | c". -> { total, first, risky } for its formulas */
async function sheetText(xml, shared, isDate, from1904, out, pause) {
  const formulas = { total: 0, first: [], risky: [] };
  let [row, cells, cell, value, formula, inside, steps] = [0, [], undefined, "", "", "", 0];
  for (const token of xmlTokens(xml)) {
    if (++steps % 5000 === 0) await pause();
    if (out.isFull) break;
    const { text, tag, close, empty } = token;
    if (text !== undefined) {
      if (inside === "v" || inside === "t") value += text;
      if (inside === "f") formula += text;
    } else if (tag === "row") {
      if (!close) [row, cells] = [Number(token.attributes.r) || row + 1, []];
      if ((close || empty) && cells.some(has))
        out.add(`${row}: ${Array.from(cells, (one) => one ?? "").join(" | ")}\n`);
    } else if (tag === "c") {
      if (!close) {
        const { r = "", t, s } = token.attributes;
        [cell, value, formula] = [
          { at: r ? column(r) : cells.length, name: r, type: t, style: Number(s) },
          "",
          "",
        ];
      }
      if ((close || empty) && cell) {
        const plain =
          cell.type === "s"
            ? (shared[Number(value)] ?? "")
            : cell.type === "b"
              ? value === "1"
                ? "TRUE"
                : "FALSE"
              : !cell.type && isDate[cell.style] && value && Number.isFinite(+value)
                ? dateOf(+value, from1904)
                : value;
        if (cell.at >= 0 && cell.at < 1000 && cells[cell.at] === undefined)
          cells[cell.at] = line(plain || (formula && `=${formula}`), 1000);
        if (formula) {
          formulas.total++;
          if (formulas.first.length < 15)
            formulas.first.push(`${line(cell.name, 20)} =${line(formula, 300)}`);
          if (formulas.risky.length < 40 && RISKY_FORMULA.test(formula.slice(0, 10_000)))
            formulas.risky.push(`${line(cell.name, 20)} reaches outside: =${line(formula, 300)}`);
        }
        cell = undefined;
      }
    } else if (tag === "v" || tag === "f" || tag === "t") inside = close || empty ? "" : tag;
    else if (tag === "rPh" && !close) inside = "";
  }
  return formulas;
}

async function readWorkbook(file, pause) {
  const { risks, links, macros } = await officeRisks(file, pause);
  const about = await officeFacts(file);
  if (file.has("xl/workbook.bin"))
    return {
      kind: "Excel workbook (binary, XLSB)",
      about: [
        ...about,
        "The tables of this binary format cannot be read here. Convert it to XLSX in the sandbox.",
      ],
      risks: [...risks],
      links,
      text: macroText(macros),
    };
  const [book, targets] = [
    await file.xml("xl/workbook.xml", LIST),
    await relationsOf(file, "xl/workbook.xml"),
  ];
  const [sheets, names] = [[], []];
  let from1904 = false;
  let nameOpen;
  for (const token of xmlTokens(book)) {
    if (token.text !== undefined && nameOpen) nameOpen.value += token.text;
    if (token.close && token.tag === "definedName") nameOpen = undefined;
    if (!token.tag || token.close) continue;
    if (token.tag === "sheet")
      sheets.push({
        name: line(token.attributes.name ?? "?", 100),
        state: /hidden/i.exec(token.attributes.state ?? "") ? token.attributes.state : undefined,
        target: targets.get(linkId(token.attributes)),
      });
    if (token.tag === "workbookPr") from1904 = /^(?:1|true)$/.test(token.attributes.date1904 ?? "");
    if (token.tag === "definedName" && !token.empty)
      names.push((nameOpen = { name: token.attributes.name ?? "", value: "" }));
  }
  const shared = await readShared(
    await file.xml(file.names.find((name) => /^xl\/sharedStrings\.xml$/i.test(name)) ?? ""),
    pause,
  );
  const isDate = await dateStyles(await file.xml("xl/styles.xml"), pause);
  const out = collector();
  let formulas = 0;
  for (const { name, state, target } of sheets.slice(0, 500)) {
    if (!target) continue;
    const part = resolvePart("xl/workbook.xml", target.target);
    out.add(
      `--- Sheet ${name}${state ? ` (${state === "veryHidden" ? "hidden so that Excel does not offer to show it" : "hidden"})` : ""} ---\n`,
    );
    const { total, first, risky } = await sheetText(
      await file.xml(part),
      shared,
      isDate,
      from1904,
      out,
      pause,
    );
    formulas += total;
    for (const formula of risky) risks.add(`The formula in ${name}!${formula}`);
    if (/macrosheet/i.test(target.type) || /macrosheets\//i.test(part))
      risks.add(
        `The sheet "${name}" holds old Excel 4 macros${state ? " and is hidden" : ""}: ${[...first, ...(total > first.length ? [`… ${count(total - first.length)} more`] : [])].join("; ")}`,
      );
    out.add("\n");
  }
  for (const { name, value } of names)
    if (/auto_?(?:open|close)/i.test(name))
      risks.add(`The name ${line(name, 60)} starts something by itself: ${line(value, 200)}`);
  for (const name of file.names
    .filter((one) => /^xl\/externalLinks\/[^/]{1,60}\.xml$/.test(one))
    .slice(0, 50)) {
    const link = firstOf(await file.xml(name, LIST), "ddeLink");
    if (link)
      risks.add(
        `It starts a program or takes data from one (DDE): ${line(`${link.ddeService} | ${link.ddeTopic}`, 300)}`,
      );
  }
  const hidden = sheets.filter(({ state }) => state);
  if (hidden.length)
    risks.add(
      `${many(hidden.length, "sheet is", "sheets are")} hidden: ${some(
        hidden.map(({ name }) => name),
        10,
      ).join(", ")}`,
    );
  return {
    kind: "Excel workbook",
    about: [
      ...about,
      `${many(sheets.length, "sheet")}: ${some(
        sheets.map(({ name }) => name),
        20,
      ).join(", ")}${formulas ? `. ${many(formulas, "formula")}; the text shows their results` : ""}`,
    ],
    risks: [...risks],
    links,
    text: [tidy(out.text()), macroText(macros)].filter(Boolean).join("\n\n"),
  };
}

// ----------------------------------------------------------------- slides

async function slideText(xml, pause) {
  const out = collector();
  let [inText, skipping, steps] = [false, 0, 0];
  for (const { text, tag, close, empty } of xmlTokens(xml)) {
    if (++steps % 5000 === 0) await pause();
    if (out.isFull) break;
    if (text !== undefined) {
      if (inText && !skipping) out.add(text);
    } else if (tag === "Fallback") skipping = Math.max(0, skipping + (close ? -1 : empty ? 0 : 1));
    else if (tag === "t") inText = !close && !empty;
    else if (tag === "br") out.add("\n");
    else if (tag === "p" && close) out.add("\n");
    else if (tag === "tc" && close) out.add(" | ");
    else if (tag === "tr" && close) out.add("\n");
  }
  return tidy(out.text().replace(/\n \| /g, " | "));
}

async function readSlides(file, pause) {
  const { risks, links, macros } = await officeRisks(file, pause);
  const targets = await relationsOf(file, "ppt/presentation.xml");
  const order = [];
  for (const token of xmlTokens(await file.xml("ppt/presentation.xml", LIST))) {
    const target = token.tag === "sldId" && !token.close && targets.get(linkId(token.attributes))?.target;
    if (target && order.length < 20_000) order.push(resolvePart("ppt/presentation.xml", target));
  }
  const slides = order.length
    ? order
    : file.names
        .filter((name) => /^ppt\/slides\/slide\d{1,5}\.xml$/.test(name))
        .sort((a, b) => a.match(/\d+/) - b.match(/\d+/));
  const parts = [];
  let [hidden, size] = [0, 0];
  for (const [i, name] of slides.slice(0, 3000).entries()) {
    if (size > MOST) break;
    const xml = await file.xml(name);
    const isHidden = /<p:sld\b[^>]{0,2000}\bshow="0"/.test(xml.slice(0, 5000));
    if (isHidden) hidden++;
    const notes = [...(await relationsOf(file, name)).values()].find(({ type }) => type === "notesSlide");
    const said = notes
      ? (await slideText(await file.xml(resolvePart(name, notes.target)), pause))
          .replace(/^\d{1,4}$/gm, "")
          .trim()
      : "";
    size +=
      parts[
        parts.push(
          `--- Slide ${i + 1}${isHidden ? " (hidden)" : ""} ---\n${await slideText(xml, pause)}${said ? `\nNotes: ${said}` : ""}`,
        ) - 1
      ].length;
  }
  return {
    kind: "PowerPoint presentation",
    about: [
      ...(await officeFacts(file)),
      `${many(slides.length, "slide")}${hidden ? `, ${count(hidden)} hidden` : ""}`,
    ],
    risks: [...risks],
    links,
    text: [...parts, macroText(macros)].filter(Boolean).join("\n\n"),
  };
}

// ---------------------------------------------------- OpenDocument, EPUB

async function readOpenDocument(file, pause) {
  const [content, meta, manifest] = [
    await file.xml("content.xml"),
    await file.xml("meta.xml", FACTS),
    await file.xml("META-INF/manifest.xml", LIST),
  ];
  const kind = (await file.xml("mimetype")).match(/opendocument\.(\w{4,20})/)?.[1] ?? "document";
  if (/<manifest:encryption-data/.test(manifest))
    return {
      kind: `OpenDocument ${kind}`,
      about: [],
      risks: ["It is encrypted with a password. Nothing can be read without it."],
      links: [],
      text: "",
    };
  const out = collector();
  const [links, risks] = [newLinks(), newRisks()];
  let [depth, row, repeat, cell, rowRepeat, steps, rowNumber, slide, style] = [
    0,
    undefined,
    1,
    "",
    1,
    0,
    0,
    0,
    "",
  ];
  const isTable = kind === "spreadsheet";
  const [hiddenStyles, hiddenSheets] = [new Set(), []];
  const say = (text) => (row ? (cell += text) : out.add(text));
  for (const token of xmlTokens(content)) {
    if (++steps % 5000 === 0) await pause();
    if (out.isFull) break;
    const { text, full, close, empty } = token;
    if (text !== undefined) {
      if (depth > 0) say(text);
      continue;
    }
    if (full === "text:p" || full === "text:h") {
      if (!empty) depth += close ? -1 : 1;
      if (!close && full === "text:h" && !row)
        out.add(`${"#".repeat(Math.min(6, Number(token.attributes["text:outline-level"]) || 1))} `);
      if (close || empty) say(row ? " " : "\n");
    } else if (full === "text:tab" && !close) say("\t");
    else if (full === "text:line-break" && !close) say("\n");
    else if (full === "text:s" && !close)
      say(" ".repeat(Math.min(100, Number(token.attributes["text:c"]) || 1)));
    else if (full === "text:a" && !close) links.add(line(token.attributes["xlink:href"] ?? "", 300));
    else if (full === "style:style" && !close) style = token.attributes["style:name"];
    else if (full === "style:table-properties" && token.attributes["table:display"] === "false")
      hiddenStyles.add(style);
    else if (full === "draw:page" && !close) out.add(`\n--- Slide ${++slide} ---\n`);
    else if (full === "presentation:notes" && !close) out.add("Notes: ");
    else if (full === "text:page-number" && !empty) depth += close ? 1 : -1;
    else if (full === "table:table" && !close) {
      rowNumber = 0;
      const name = line(token.attributes["table:name"] ?? "?", 100);
      const isHidden = hiddenStyles.has(token.attributes["table:style-name"]);
      if (isHidden) hiddenSheets.push(name);
      if (isTable) out.add(`\n--- Sheet ${name}${isHidden ? " (hidden)" : ""} ---\n`);
    } else if (full === "table:table-row") {
      if (!close)
        [row, rowRepeat] = [[], Math.max(1, Number(token.attributes["table:number-rows-repeated"]) || 1)];
      if (close || empty) {
        const filled = (row ?? []).findLastIndex(has) + 1;
        rowNumber += rowRepeat;
        if (filled)
          out.add(`${isTable ? `${rowNumber - rowRepeat + 1}: ` : ""}${row.slice(0, filled).join(" | ")}\n`);
        row = undefined;
      }
    } else if ((full === "table:table-cell" || full === "table:covered-table-cell") && row) {
      if (!close)
        [cell, repeat] = ["", Math.min(1000, Number(token.attributes["table:number-columns-repeated"]) || 1)];
      const formula = !close && token.attributes["table:formula"];
      if (formula && RISKY_FORMULA.test(formula))
        risks.add(`A formula reaches outside: ${line(formula, 300)}`);
      if ((close || empty) && row.length < 1000) row.push(...Array(repeat).fill(line(cell, 1000)));
    } else if (full === "script:event-listener" && !close)
      risks.add(
        `Something starts by itself (${line(token.attributes["script:event-name"] ?? "?", 60)}): ${line(token.attributes["xlink:href"] ?? "", 200)}`,
      );
    else if (full === "draw:image" && !close && /^\w{2,10}:\/\//.test(token.attributes["xlink:href"] ?? ""))
      risks.add(`It loads a picture from elsewhere: ${line(token.attributes["xlink:href"], 300)}`);
  }
  if (hiddenSheets.length)
    risks.add(
      `${many(hiddenSheets.length, "sheet is", "sheets are")} hidden: ${some(hiddenSheets, 10).join(", ")}`,
    );
  const macros = file.names.filter(
    (name) =>
      /^(?:Basic|Scripts)\/.{1,200}\.(?:xml|py|js|bsh)$/.test(name) && !/script-l[bc]\.xml$/.test(name),
  );
  if (macros.length)
    risks.add(
      `It contains macros: ${some(
        macros.map((name) => line(name, 80)),
        10,
      ).join(", ")}`,
    );
  const codes = [];
  for (const name of macros.slice(0, 30))
    codes.push(
      `--- Macro ${line(name, 80)} ---\n${lines(name.endsWith(".xml") ? textOf(await file.xml(name, FACTS), "module") : await file.xml(name, FACTS))}`,
    );
  const facts = [
    ["Title", "title"],
    ["Author", "creator"],
    ["First author", "initial-creator"],
    ["Created", "creation-date"],
    ["Changed", "date"],
    ["Program", "generator"],
  ]
    .map(([name, tag]) => [name, meta.includes(`:${tag}>`) ? line(textOf(meta, tag), 200) : ""])
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}: ${value}`);
  return {
    kind: `OpenDocument ${kind}`,
    about: facts,
    risks: [...risks],
    links: [...links],
    text: [tidy(out.text()), ...codes].filter(Boolean).join("\n\n"),
  };
}

async function readBook(file, pause) {
  const root = firstOf(await file.xml("META-INF/container.xml", FACTS), "rootfile")?.["full-path"];
  if (!root) throw new No("This EPUB does not say where its text is.");
  const opf = await file.xml(root, LIST);
  const [items, order] = [new Map(), []];
  for (const token of xmlTokens(opf)) {
    if (token.tag === "item" && !token.close) items.set(token.attributes.id, token.attributes.href);
    if (token.tag === "itemref" && !token.close) order.push(token.attributes.idref);
  }
  const out = collector();
  const [links, risks] = [newLinks(), newRisks()];
  for (const id of order.slice(0, 5000)) {
    const href = items.get(id);
    if (!href || out.isFull) continue;
    const page = await readHtml(await file.xml(plainPath(resolvePart(root, href))), pause);
    out.add(`${page.text}\n\n`);
    for (const { href: target } of page.links) if (/^\w{2,10}:/.test(target)) links.add(target);
    if (page.scripts) risks.add("It contains scripts.");
    await pause();
  }
  const facts = [
    ["Title", "title"],
    ["Author", "creator"],
    ["Language", "language"],
    ["Publisher", "publisher"],
    ["Date", "date"],
  ]
    .map(([name, tag]) => [name, opf.includes(`:${tag}`) ? line(textOf(opf, tag), 200) : ""])
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}: ${value}`);
  return {
    kind: "EPUB book",
    about: [...facts, many(order.length, "chapter file")],
    risks: [...risks],
    links: [...links],
    text: tidy(out.text()),
  };
}

// ------------------------------------------------------------------ HTML

const BLOCK = new Set(
  "address article aside blockquote center dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol option p pre section table title tr ul".split(
    " ",
  ),
);

/** The visible text of a page, with its links, forms, scripts and frames. */
async function readHtml(html, pause) {
  const out = collector();
  let steps = 0;
  const found = { links: [], forms: [], scripts: 0, frames: [], refresh: "", hidden: 0 };
  let [skip, link] = ["", undefined];
  for (const token of xmlTokens(html)) {
    if (++steps % 5000 === 0) await pause();
    if (out.isFull) break;
    if (token.text !== undefined) {
      if (skip) continue;
      const text = token.text.replace(/[ \t\r\n\u00a0]+/g, " ");
      out.add(out.isNew ? text.trimStart() : text);
      if (link) link.text += text;
      continue;
    }
    if (!token.full) continue;
    const { close, empty } = token;
    const tag = token.full.toLowerCase();
    if (skip) {
      if (close && tag === skip) skip = "";
      continue;
    }
    if (tag === "script" && !close) found.scripts++;
    if (/^(?:script|style|noscript|template|svg|head)$/.test(tag) && !close && !empty && tag !== "head")
      skip = tag;
    else if (tag === "br") close || out.add("\n");
    else if (tag === "td" || tag === "th") close && out.add(" | ");
    else if (BLOCK.has(tag)) {
      out.newLine(/^(?:p|h[1-6]|table|ul|ol|blockquote)$/.test(tag) ? 2 : 1);
      if (!close && tag === "li") out.add("- ");
      if (!close && /^h[1-6]$/.test(tag)) out.add(`${"#".repeat(Number(tag[1]))} `);
    } else if (tag === "a") {
      if (close && link) {
        if (link.href && !link.href.startsWith("#") && found.links.length < MOST_LINKS)
          found.links.push({ href: link.href, text: line(link.text, 200) });
        link = undefined;
      } else if (!close) link = { href: line(token.attributes.href ?? "", 500), text: "" };
    } else if (tag === "img" && !close && token.attributes.alt)
      out.add(`[picture: ${line(token.attributes.alt, 200)}]`);
    else if (tag === "iframe" && !close && found.frames.length < 100)
      found.frames.push(line(token.attributes.src ?? "", 300));
    else if (tag === "meta" && /refresh/i.test(token.attributes["http-equiv"] ?? ""))
      found.refresh = line(token.attributes.content ?? "", 300);
    if (tag === "form" && !close && found.forms.length < 100)
      found.forms.push({ action: line(token.attributes.action ?? "", 300), password: false });
    if (tag === "input" && !close && /^password$/i.test(token.attributes.type ?? "") && found.forms.length)
      found.forms.at(-1).password = true;
  }
  return {
    ...found,
    text: tidy(
      out
        .text()
        .replace(/[ \t]{2,}/g, " ")
        .replace(/\n[ \t]+/g, "\n"),
    ),
  };
}

function pageRisks({ forms, scripts, frames, refresh }, html) {
  return [
    ...forms
      .map(({ action, password }) =>
        password
          ? `It asks for a password and sends it to: ${action || "an address set by a script"}`
          : /^\w{3,6}:/.test(action)
            ? `It sends a form to: ${action}`
            : undefined,
      )
      .filter(Boolean),
    ...(refresh ? [`It leads on by itself: ${refresh}`] : []),
    ...(frames.length ? [`It shows other pages inside: ${some(frames, 5).join(", ")}`] : []),
    ...(scripts &&
    /\b(?:unescape|atob|eval|fromCharCode|document\.write)\s?\(|\bmsSaveOrOpenBlob\b|\.download\b/.test(html)
      ? ["Its scripts unpack hidden content or offer a download, as smuggling pages do."]
      : []),
  ];
}

async function readPage(source, pause) {
  const html = decodeText(source.slice(0, Math.min(source.size, PART)));
  const page = await readHtml(html, pause);
  const title = /<title/i.test(html)
    ? line(textOf(html.replace(/<(\/?)title/gi, "<$1title"), "title"), 200)
    : "";
  return {
    kind: "HTML page",
    about: [...(title ? [`Title: ${title}`] : []), ...(page.scripts ? [many(page.scripts, "script")] : [])],
    risks: pageRisks(page, html),
    links: page.links.map(({ href }) => href),
    text: page.text,
  };
}

// ------------------------------------------------------------------- RTF

const SKIPPED = new Set(
  "fonttbl colortbl stylesheet pict themedata colorschememapping latentstyles datastore listtable listoverridetable rsidtbl xmlnstbl mmathPr generator filetbl revtbl info template nonshppict objname objalias".split(
    " ",
  ),
);
const SIGNS = {
  par: "\n",
  line: "\n",
  sect: "\n",
  page: "\n",
  row: "\n",
  cell: " | ",
  tab: "\t",
  emdash: "—",
  endash: "–",
  bullet: "•",
  lquote: "‘",
  rquote: "’",
  ldblquote: "“",
  rdblquote: "”",
  "~": " ",
  _: "-",
  emspace: " ",
  enspace: " ",
};

async function readRtf(source, pause) {
  const bytes = source.slice(0, Math.min(source.size, PART));
  const text = bytes.toString("latin1");
  const out = collector();
  const [fields, objects] = [[], []];
  let [label, pages] = ["windows-1252", 0];
  let state = { skip: false, into: "", unicode: 1 };
  const stack = [];
  const pattern =
    /([{}])|\\'([0-9a-fA-F]{2})|\\([a-zA-Z]{1,32})(-?\d{1,10})? ?|\\([^a-zA-Z])|([^\\{}\r\n]{1,4096})|[\r\n]+/y;
  let [replace, field, object, wasStar, isLoaded] = [0, "", "", false, false];
  const say = (piece) => {
    if (state.into === "field") field += piece.slice(0, 2000);
    else if (state.into === "object") object.length < 200_000 && (object += piece.replace(/\s+/g, ""));
    else if (!state.skip) out.add(piece);
  };
  for (let at = 0, steps = 0; at < text.length && !out.isFull; steps++) {
    if (steps % 5000 === 0) await pause();
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (!match) {
      at++;
      continue;
    }
    at = pattern.lastIndex;
    const [, brace, code, word, number, sign, plain] = match;
    if (brace === "{") {
      if (stack.length < 5000) stack.push(state);
      state = { ...state };
      wasStar = false;
    } else if (brace === "}") {
      const before = state;
      state = stack.pop() ?? state;
      if (before.into === "field" && state.into !== "field" && field.trim()) {
        if (fields.length < 10_000) fields.push(line(field, 500));
        field = "";
      }
      if (before.into === "object" && state.into !== "object" && object) {
        if (objects.length < 50) objects.push(object);
        object = "";
      }
    } else if (code) {
      if (replace > 0) replace--;
      else say(decodeBytes(Uint8Array.of(parseInt(code, 16)), label));
    } else if (word) {
      if (word === "u" && number) {
        say(String.fromCharCode(Number(number) & 0xffff));
        replace = state.unicode;
      } else if (word === "uc") state.unicode = Math.min(10, Math.max(0, Number(number) || 0));
      else if (word === "bin") at += Math.max(0, Number(number) || 0);
      else if (word === "ansicpg" && ++pages < 20) {
        try {
          label = new TextDecoder(`windows-${number}`).encoding;
        } catch {
          // Unknown code page: keep the current one, most letters are the same anyway.
        }
      } else if (word === "fldinst") state.into = "field";
      else if (word === "objdata") state.into = "object";
      else if (word === "objupdate" || word === "objautlink") isLoaded = true;
      else if (SKIPPED.has(word) || (wasStar && !/^(?:shppict|shpinst|shptxt)$/.test(word)))
        state.skip = true;
      else if (Object.hasOwn(SIGNS, word)) say(SIGNS[word]);
      wasStar = false;
    } else if (sign) {
      wasStar = sign === "*";
      if (sign === "\n" || sign === "\r") say("\n");
      else if ("\\{}".includes(sign)) say(sign);
      else if (SIGNS[sign]) say(SIGNS[sign]);
    } else if (plain) {
      const left = plain.slice(replace); // skip the fallback characters that follow a Unicode escape
      replace = Math.max(0, replace - plain.length);
      say(left);
    }
  }
  const risks = isLoaded ? ["An object in it is loaded as soon as the document is opened."] : [];
  for (const hexed of objects) {
    const data = Buffer.from(hexed.replace(/[^0-9a-fA-F]/g, "").slice(0, 200_000), "hex");
    const name = textAt(data, 12, 60, "latin1");
    const about = /^Package/i.test(name) && packedObject(data.subarray(data.indexOf("\x02\0", 20, "latin1")));
    risks.push(
      `An object is embedded: ${line(name, 60) || "of an unknown kind"}${about?.name ? `, the file ${about.name}` : ""}${/^equation/i.test(name) || data.includes("Equation Native", 0, "utf16le") ? ". Attacks have often used the old equation editor (CVE-2017-11882)" : /OLE2Link/i.test(name) ? ". It can load a document from elsewhere (CVE-2017-0199)" : ""}`,
    );
  }
  for (const one of fields.slice(0, 1000))
    if (DDE.test(one) || /^\s*INCLUDE/i.test(one))
      risks.push(`A field loads something or starts a program: ${one}`);
  const links = fields.map((one) => one.match(/HYPERLINK\s{1,5}"([^"]{1,1000})"/i)?.[1]).filter(Boolean);
  const facts = ["title", "author", "company", "operator"]
    .map((name) => [
      name,
      text.slice(0, 200_000).match(new RegExp(`\\{\\\\${name} ([^{}\\\\]{1,200})\\}`))?.[1],
    ])
    .filter(([, value]) => value)
    .map(([name, value]) => `${name[0].toUpperCase()}${name.slice(1)}: ${line(value, 200)}`);
  return { kind: "RTF document", about: facts, risks: [...new Set(risks)], links, text: tidy(out.text()) };
}

// ---------------------------------------------------------------- e-mail

const decodeWith = (label, bytes) => {
  try {
    return decodeBytes(bytes, label || "utf-8");
  } catch {
    return decodeText(bytes);
  }
};
const fromQuoted = (text) =>
  Buffer.from(
    trimLines(text)
      .replace(/=\n/g, "")
      .replace(/=([0-9a-fA-F]{2})/g, (_, code) => String.fromCharCode(parseInt(code, 16))),
    "latin1",
  );

/** "=?utf-8?B?…?=" in a header */
const decodeWords = (text) =>
  text
    .replace(/\?=\s{1,10}=\?/g, "?==?")
    .replace(/=\?([\w-]{1,40})(?:\*\w{1,10})?\?([bq])\?([^?\s]{0,2000})\?=/gi, (_, label, how, value) =>
      decodeWith(
        label,
        /b/i.test(how) ? Buffer.from(value, "base64") : fromQuoted(value.replaceAll("_", " ")),
      ),
    );

function splitMail(text) {
  const end = text.search(/\r?\n\r?\n/);
  const [head, body] =
    end < 0 ? [text, ""] : [text.slice(0, end), text.slice(end).replace(/^\r?\n\r?\n/, "")];
  const headers = [];
  for (const row of head
    .slice(0, 200_000)
    .replace(/\r?\n[ \t]+/g, " ")
    .split(/\r?\n/)) {
    const at = row.indexOf(":");
    if (at > 0 && at < 100) headers.push([row.slice(0, at).trim().toLowerCase(), row.slice(at + 1).trim()]);
  }
  const all = (name) =>
    headers
      .filter(([key]) => key === name)
      .map(([, value]) => decodeWords(Buffer.from(value, "latin1").toString("utf8")));
  return { headers, body, all, one: (name) => all(name)[0] ?? "" };
}

const parameter = (value, name) =>
  decodeWords(
    value
      .match(new RegExp(`\\b${name}\\*?=\\s{0,5}(?:"([^"]{0,500})"|([^\\s;]{1,500}))`, "i"))
      ?.slice(1)
      .find((one) => one !== undefined) ?? "",
  ).replace(/^utf-8'[\w-]{0,10}'/i, (all) => (all ? "" : all));

/** Lists the parts of a message, including those of nested messages. */
function mailParts(text, found = [], depth = 0) {
  const mail = splitMail(text);
  const type = mail.one("content-type") || "text/plain";
  const boundary = parameter(type, "boundary");
  if (/^multipart\//i.test(type) && boundary && depth < 20) {
    const pieces = mail.body.split(`--${boundary}`, 1000).slice(1);
    for (const piece of pieces)
      if (!piece.startsWith("--") && found.length < 1000)
        mailParts(piece.replace(/^[ \t]*\r?\n/, ""), found, depth + 1);
    return found;
  }
  const how = mail.one("content-transfer-encoding").toLowerCase();
  const bytes =
    how === "base64"
      ? Buffer.from(mail.body, "base64")
      : how === "quoted-printable"
        ? fromQuoted(mail.body)
        : Buffer.from(mail.body, "latin1");
  const disposition = mail.one("content-disposition");
  let name = parameter(disposition, "filename") || parameter(type, "name");
  if (/%[0-9a-f]{2}/i.test(name)) {
    try {
      name = decodeURIComponent(name);
    } catch {
      // Not percent-encoded after all.
    }
  }
  found.push({
    type: type.split(";")[0].trim().toLowerCase(),
    charset: parameter(type, "charset"),
    name: line(name, 200),
    isAttached: /^attachment/i.test(disposition) || Boolean(name),
    bytes,
  });
  return found;
}

const domainOf = (address) => address.match(/@([\w.-]{1,250})/)?.[1].toLowerCase() ?? "";
const hostOf = (address) => URL.parse(address)?.hostname ?? "";
const siteOf = (host) => host.split(".").slice(-2).join(".");
const PROGRAMS = new Set(
  "exe scr com bat cmd js jse vbs vbe wsf wsh hta lnk ps1 jar msi msp reg iso img vhd vhdx one chm cpl dll ocx pif application appref-ms url docm xlsm pptm xlam slk iqy".split(
    " ",
  ),
);

function mailRisks({ one, all }, pages, attachments) {
  const risks = [];
  const [from, reply, back] = [one("from"), one("reply-to"), one("return-path")];
  if (reply && domainOf(reply) !== domainOf(from))
    risks.push(`Answers go to another domain than the sender's: ${line(reply, 200)}`);
  if (back && domainOf(back) && siteOf(domainOf(back)) !== siteOf(domainOf(from)))
    risks.push(`The envelope sender is of another domain: ${line(back, 200)}`);
  const claimed = from.replace(/<[^>]{0,300}>\s*$/, "").match(/[\w.+-]{1,64}@[\w.-]{3,200}/)?.[0];
  if (claimed && domainOf(claimed) !== domainOf(from.slice(from.lastIndexOf("<"))))
    risks.push(`The name of the sender shows another address (${line(claimed, 100)}) than the real one.`);
  const results = [
    ...all("authentication-results"),
    ...all("received-spf"),
    ...all("arc-authentication-results"),
  ].join(" ; ");
  for (const [name, pattern] of [
    ["SPF", /\bspf=(fail|softfail|permerror|none)|^(fail|softfail)\b/i],
    ["DKIM", /\bdkim=(fail|permerror|none|temperror)/i],
    ["DMARC", /\bdmarc=(fail|none|permerror)/i],
  ]) {
    const result = results.match(pattern);
    if (result) risks.push(`${name} did not pass (${result[1] ?? result[2]}).`);
  }
  for (const page of pages) {
    for (const { href, text } of page.links) {
      const shown = text
        .match(/^(?:https?:\/\/)?((?:[\w-]{1,63}\.){1,5}[a-z]{2,20})(?:[/:?#]|$)/i)?.[1]
        .toLowerCase();
      if (shown && hostOf(href) && siteOf(shown) !== siteOf(hostOf(href)) && risks.length < 40)
        risks.push(`A link shows ${shown} but leads to ${line(href, 200)}`);
    }
    for (const form of page.forms)
      if (form.password)
        risks.push(`It asks for a password and sends it to ${form.action || "an address set by a script"}`);
  }
  for (const { name, kind } of attachments) {
    if (PROGRAMS.has(extensionOf(name)) || kind.group === "program")
      risks.push(`The attachment ${line(name || "without a name", 100)} can run code (${kind.name}).`);
  }
  return [...new Set(risks)];
}

const AUTH = /^(?:authentication-results|received-spf|dkim-signature|arc-authentication-results)$/;

async function readMail(text, pause, attached = []) {
  const mail = splitMail(text);
  const parts = mailParts(text);
  const bodies = parts
    .filter(({ type, isAttached }) => !isAttached && /^text\/(?:plain|html)$/.test(type))
    .map((part) => ({ ...part, said: decodeWith(part.charset, part.bytes) }));
  const pages = [];
  for (const { type, said } of bodies) if (type === "text/html") pages.push(await readHtml(said, pause));
  const plain = bodies
    .filter(({ type }) => type === "text/plain")
    .map(({ said }) => tidy(said))
    .filter(Boolean);
  const attachments = [
    ...parts.filter((part) => part.isAttached || !/^text\/(?:plain|html)$/.test(part.type)),
    ...attached,
  ]
    .filter(({ bytes }) => bytes.length)
    .map((part) => ({ ...part, kind: kindOf(inMemory(part.bytes, part.name)) }));
  const links = newLinks();
  for (const page of pages) for (const { href } of page.links) links.add(href);
  for (const said of plain)
    for (const [link] of said.matchAll(/https?:\/\/[^\s<>"')\]]{4,500}/g))
      if (links.add(link).size === MOST_LINKS) break;
  const shown = [
    "from",
    "to",
    "cc",
    "subject",
    "date",
    "reply-to",
    "return-path",
    "message-id",
    "x-mailer",
    "user-agent",
    "x-originating-ip",
  ].flatMap((name) =>
    mail
      .all(name)
      .slice(0, 3)
      .map((value) => `${name[0].toUpperCase()}${name.slice(1)}: ${line(value, 500)}`),
  );
  const path = mail
    .all("received")
    .map((value) => line(value, 250))
    .reverse();
  const checks = mail.headers
    .filter(([name]) => AUTH.test(name))
    .map(
      ([name, value]) =>
        `${name}: ${name === "dkim-signature" ? line(value.match(/\bd=[^;]{1,200}/)?.[0] ?? value, 200) : line(value, 400)}`,
    );
  return {
    kind: "E-mail",
    about: [
      ...shown,
      ...(checks.length
        ? ["Checks by the servers on the way:", ...some(checks, 8).map((check) => `  ${check}`)]
        : ["No results of SPF, DKIM or DMARC checks are in it"]),
      ...(path.length
        ? [
            `Way (${many(path.length, "server")}, the first one first; the sender can make up all but the last ones):`,
            ...some(path, 8).map((stop) => `  ${stop}`),
          ]
        : []),
      ...(attachments.length
        ? [
            `Attachments (${count(attachments.length)}):`,
            ...some(
              attachments.map(
                ({ name, type, bytes, kind }) =>
                  `  ${name || "(no name)"}, ${sizeText(bytes.length)}, ${kind.name} (sent as ${line(type, 60)}), SHA-256 ${createHash("sha256").update(bytes).digest("hex")}`,
              ),
              30,
            ),
          ]
        : []),
    ],
    risks: mailRisks(mail, pages, attachments),
    links: [...links],
    text: (plain.length ? plain : pages.map((page) => page.text)).join("\n\n").slice(0, MOST),
  };
}

/** Outlook stores each field of a message in a numbered stream. */
async function readOutlook(entries, pause) {
  const byPath = new Map(entries.map((entry) => [entry.path.toUpperCase(), entry]));
  let left = 100 << 20; // max. bytes of all fields, because many of them can point to the same place in the file
  const field = (name, most) => {
    const bytes = byPath.get(name.toUpperCase())?.read(Math.min(most, Math.max(0, left))) ?? Buffer.alloc(0);
    left -= bytes.length;
    return bytes;
  };
  const text = (id, folder = "") =>
    untilZeros(
      field(`${folder}__substg1.0_${id}001F`, 8 << 20).toString("utf16le") ||
        decodeText(field(`${folder}__substg1.0_${id}001E`, 8 << 20)),
    );
  const folders = entries
    .filter(({ path, isFolder }) => isFolder && /^__attach_version1\.0_#\w{8}$/i.test(path))
    .slice(0, 200);
  const attached = folders.map(({ path }) => ({
    type: text("370E", `${path}/`) || "unknown",
    name: line(text("3707", `${path}/`) || text("3704", `${path}/`), 200),
    isAttached: true,
    bytes: field(`${path}/__substg1.0_37010102`, 32 << 20),
  }));
  const head = text("007D")
    .trimEnd()
    .replace(/^content-(?:type|transfer-encoding):[^\n]*(?:\n[ \t][^\n]*)*\n?/gim, "");
  const own = [
    `From: ${text("0C1A")} <${text("5D01") || text("0C1F")}>`,
    `To: ${text("0E04")}`,
    `Subject: ${text("0037")}`,
  ]
    .map((row) => row.replace(/[\r\n]+/g, " "))
    .join("\r\n");
  const mail = await readMail(
    `${Buffer.from(head || own).toString("latin1")}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${Buffer.from(text("1000")).toString("latin1")}`,
    pause,
    attached,
  );
  return { ...mail, kind: "Outlook message" };
}

// ----------------------------------------------------------- plain text

/** Finds cells that a spreadsheet program would run as a formula. */
function csvFacts(text) {
  const rows = text.split("\n", 20_000);
  const head = rows[0] ?? "";
  let total = 0;
  for (let at = 0; at < text.length; at++) {
    const end = text.indexOf("\n", at);
    if (end !== at) total++; // empty lines are not counted
    at = end < 0 ? text.length : end;
  }
  const separator = [",", ";", "\t", "|"]
    .map((sign) => [head.split(sign).length, sign])
    .sort((a, b) => b[0] - a[0])[0];
  const risky = rows.flatMap((row, i) =>
    /(?:^|[,;\t|])\s?"?[=+@-](?![\d.,\s-])[^,;\t]{2,}/.test(row.slice(0, 5000)) &&
    /(?:^|[,;\t|])\s?"?(?:=|[+@-][A-Za-z]{2,30}[(|])/.test(row.slice(0, 5000))
      ? [i + 1]
      : [],
  );
  return {
    about: [
      `About ${many(total, "row")}, ${many(separator[0], "column")}, separated by ${{ ",": "commas", ";": "semicolons", "\t": "tabs", "|": "bars" }[separator[1]]}`,
    ],
    risks: risky.length
      ? [
          `${many(risky.length, "row begins", "rows begin")} a cell like a formula, which Excel would run: lines ${some(risky.map(String), 10).join(", ")}`,
        ]
      : [],
  };
}

function readPlain(source, name) {
  const text = lines(decodeText(source.slice(0, Math.min(source.size, PART))).replace(/^\ufeff/, ""));
  const isTable = /^(?:csv|tsv)$/.test(extensionOf(name));
  return {
    kind: isTable ? "Table (CSV)" : "Text",
    about: [],
    risks: [],
    links: [],
    ...(isTable ? csvFacts(text) : {}),
    text: text.slice(0, MOST),
  };
}

// --------------------------------------------------------------- choosing

/** -> { kind, about, risks, links, text } */
async function readDocument(source, pause) {
  const { name: kind } = kindOf(source);
  const extension = extensionOf(source.name);
  if (kind === "PDF document") return readPdf(source, pause);
  if (kind === "RTF document") return readRtf(source, pause);
  if (kind.startsWith("ZIP")) {
    const file = await openPackage(source, pause);
    const read = [
      [() => file.names.some((name) => /^word\/document\d{0,3}\.xml$/.test(name)), readWord],
      [() => file.names.some((name) => /^xl\/workbook\.(?:xml|bin)$/.test(name)), readWorkbook],
      [() => file.has("ppt/presentation.xml"), readSlides],
      [() => file.has("META-INF/container.xml"), readBook],
      [() => file.has("content.xml"), readOpenDocument],
    ].find(([fits]) => fits())?.[1];
    if (!read) throw new No("This is an archive, not a document. Use inspect_archive.");
    return read(file, pause);
  }
  if (kind.startsWith("Old Office")) {
    const { entries, kind: name, leads, macros, list } = describeOle(source);
    if (name.startsWith("Outlook")) return readOutlook(entries, pause);
    return {
      kind: name,
      about: [
        "The text of this old format cannot be read here. In the sandbox, convert it (textutil or LibreOffice), or use find_strings with encoding utf16.",
        `Parts of the file:\n${list.join("\n")}`,
      ],
      risks: leads,
      links: [],
      text: macroText(macros),
    };
  }
  if (kind === "e-mail" || extension === "eml")
    return readMail(source.slice(0, Math.min(source.size, 64 << 20)).toString("latin1"), pause);
  if (kind === "HTML page" || (/^(?:html?|xhtml|hta)$/.test(extension) && isText(source.slice(0, 4096))))
    return readPage(source, pause);
  if (isText(source.slice(0, 4096))) return readPlain(source, source.name);
  throw new No(`This is not a document that can be read here, but: ${kind}. Use inspect_file.`);
}

/** Returns one page of the text. The facts and risks come with the first page. */
export async function showDocument(source, start, pause, memory) {
  const key = `${source.name}:${source.size}:${createHash("sha1").update(source.slice(0, source.size)).digest("hex")}`;
  const kept = memory?.get("document");
  const found = kept?.key === key ? kept.found : await readDocument(source, pause);
  memory?.set("document", { key, found }); // so the next page of the same document needs no second parse
  const { kind, about, risks, links, text } = found;
  if (start && start >= text.length) throw new No(`The text ends at ${count(text.length)} characters.`);
  const end = Math.min(text.length, start + PAGE_TEXT);
  const more =
    end < text.length ? `\n\n… ${count(text.length - end)} more characters. Go on with start ${end}.` : "";
  if (start)
    return `Characters ${count(start)} to ${count(end)} of ${count(text.length)}:\n\n${text.slice(start, end)}${more}`;
  return [
    [`${line(source.name, 120)}: ${kind}, ${sizeText(source.size)}`, ...about].join("\n"),
    risks.length
      ? `Worth a look:\n${some(
          risks.map((risk) => `- ${risk}`),
          25,
        ).join("\n")}`
      : undefined,
    links.length
      ? `Links (${count(links.length)}${links.length === MOST_LINKS ? " or more" : ""}):\n${some(links, 25).join("\n")}`
      : undefined,
    text
      ? `Text (${count(text.length)} characters):\n\n${text.slice(0, end)}${more}`
      : "No text was found in it.",
  ]
    .filter(Boolean)
    .join("\n\n");
}
