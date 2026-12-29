// Decodes text in any encoding. Some versions of Node (24.3 for one) do not map the bytes
// where windows-1252 has printable characters and Latin-1 has control codes: the euro sign,
// long dashes and curly quotes. Many old documents use windows-1252.
const WESTERN =
  "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";

/** Like `new TextDecoder(label).decode(bytes)`. Throws for an unknown label. */
export function decodeBytes(bytes, label = "utf-8") {
  const decoder = new TextDecoder(label);
  const text = decoder.decode(bytes);
  return decoder.encoding === "windows-1252"
    ? text.replace(/[\x80-\x9f]/g, (c) => WESTERN[c.charCodeAt(0) - 0x80])
    : text;
}
