// Model output is untrusted, so it is rendered as elements, never as HTML. Images are shown
// as links: loading one would let a page or a prompt leak data through its address.
import { calm, html, memo, tip, useEffect, useRef, useState } from "./ui.mjs";

const INLINE =
  /(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)|!?\[([^\]\n]{0,500})\]\(<?([^()\s>]*(?:\([^()]*\)[^()\s>]*)*)>?(?:\s+"[^"]*")?\)|\*\*([\s\S]+?)\*\*|\*([^*\s](?:[^*\n]*[^*\s])?)\*|(?<!\w)_([^_\n]+?)_(?!\w)|~~([\s\S]+?)~~|(https?:\/\/[^\s<>()\]]*[^\s<>()\].,;:!?'"])/g;

export function inline(text) {
  const out = [];
  let end = 0;
  for (const match of text.matchAll(INLINE)) {
    const [all, , code, label, href, bold, italic, italic2, struck, url] = match;
    out.push(text.slice(end, match.index));
    end = match.index + all.length;
    if (code !== undefined) out.push(html`<code>${code.trim()}</code>`);
    else if (url || /^(https?|mailto):/i.test(href ?? "")) {
      const to = url ?? href;
      out.push(
        html`
          <a href=${to} title=${to} target="_blank" rel="noopener noreferrer">
            ${label ? inline(label) : to}
          </a>
        `,
      );
    } else if (href !== undefined) out.push(html`<code title=${href}>${label || href}</code>`);
    else if (bold) out.push(html`<strong>${inline(bold)}</strong>`);
    else if (italic || italic2) out.push(html`<em>${inline(italic || italic2)}</em>`);
    else if (struck) out.push(html`<s>${inline(struck)}</s>`);
  }
  out.push(text.slice(end));
  return out;
}

const FENCE = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
/**
 * The separator below a table header: |---|:-:|. Checked cell by cell, because a single
 * regex for it is slow on a line full of blanks.
 */
const isRule = (line = "") =>
  /^[|:\s-]+$/.test(line) &&
  line.includes("-") &&
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .every((cell) => /^:?-+:?$/.test(cell.trim()));
const starts = (line) =>
  FENCE.test(line) || ITEM.test(line) || RULE.test(line) || /^\s*(>|#{1,6}\s)/.test(line);
const cells = (row) =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));

export function markdown(text, depth = 0) {
  if (depth > 30) return [text]; // hostile nesting would overflow the stack and crash the page
  const lines = text.split("\n");
  const out = [];
  let i = 0;
  const take = (keep) => {
    const from = i;
    while (i < lines.length && keep(lines[i], i - from)) i++;
    return lines.slice(from, i);
  };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = line.match(FENCE);
    if (fence) {
      i++;
      const body = take((next) => !next.trim().startsWith(fence[1]));
      i++;
      out.push(html`<${Code} lang=${fence[2]} text=${body.join("\n")} />`);
      continue;
    }
    const heading = line.match(/^\s*(#{1,6})\s+(.*?)\s*#*$/);
    if (heading) {
      i++;
      // The page has its own top headings, so these start at h3.
      out.push(html`<${`h${Math.min(6, heading[1].length + 2)}`}>${inline(heading[2])}</ />`);
      continue;
    }
    if (RULE.test(line)) {
      i++;
      out.push(html`<hr />`);
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quoted = take((next) => /^\s*>/.test(next));
      out.push(
        html`
          <blockquote>
            ${markdown(quoted.map((l) => l.replace(/^\s*> ?/, "")).join("\n"), depth + 1)}
          </blockquote>
        `,
      );
      continue;
    }
    if (line.includes("|") && isRule(lines[i + 1])) {
      const [head, , ...rows] = take((next, n) => n < 2 || (next.includes("|") && next.trim()));
      out.push(html`
        <div class="table-scroll">
          <table>
            <thead><tr>${cells(head).map((cell) => html`<th>${inline(cell)}</th>`)}</tr></thead>
            <tbody>
              ${rows.map((row) => html`<tr>${cells(row).map((cell) => html`<td>${inline(cell)}</td>`)}</tr>`)}
            </tbody>
          </table>
        </div>
      `);
      continue;
    }
    const item = line.match(ITEM);
    if (item) {
      out.push(
        list(
          take((next, n) => n === 0 || !next.trim() || /^\s/.test(next) || ITEM.test(next)),
          item,
          depth,
        ),
      );
      continue;
    }
    const paragraph = take((next, n) => n === 0 || (next.trim() && !starts(next)));
    out.push(html`<p>${inline(paragraph.join("\n"))}</p>`);
  }
  return out;
}

// ---------------------------------------------------------- growing texts

/**
 * Splits a text between independent blocks, so that a growing text only has to be parsed
 * again from its last split.
 */
export function cut(text) {
  const parts = [];
  let from = 0;
  let at = 0;
  let fence;
  let wasBlank = false;
  for (const line of text.split("\n")) {
    const mark = line.match(FENCE)?.[1];
    // Indented lines and list items can still belong to the list before them.
    if (wasBlank && !fence && line.trim() && !/^\s/.test(line) && !ITEM.test(line) && at > from) {
      parts.push(text.slice(from, at));
      from = at;
    }
    if (fence ? line.trim().startsWith(fence) : mark) fence = fence ? undefined : mark;
    wasBlank = !line.trim();
    at += line.length + 1;
  }
  parts.push(text.slice(from));
  return parts;
}

const Block = memo(
  ({ text }) => markdown(text),
  (a, b) => a.text === b.text,
);

/** A text of a model. While it is `live`, it appears evenly instead of in bursts. */
export function Prose({ text, live, class: extra = "" }) {
  const shown = useSteady(text, live);
  return html`
    <div class=${`prose ${extra}`}>
      ${cut(shown).map((part, n) => html`<${Block} key=${n} text=${part} />`)}
    </div>
  `;
}

/** Returns how much of a growing text to show now. It catches up fast, but never in one jump. */
function useSteady(text, live) {
  const [, redraw] = useState(0);
  const at = useRef(live && text.length < 400 ? 0 : text.length); // text that was already there is shown at once
  if (!live || calm.matches || at.current > text.length) at.current = text.length;
  useEffect(() => {
    if (at.current >= text.length) return;
    const frame = requestAnimationFrame(() => {
      at.current = Math.min(text.length, at.current + Math.max(2, Math.ceil((text.length - at.current) / 9)));
      redraw((n) => n + 1);
    });
    return () => cancelAnimationFrame(frame);
  });
  return at.current >= text.length ? text : text.slice(0, at.current);
}

function list(lines, [, indent, marker], depth) {
  const items = [];
  for (const line of lines) {
    const match = line.match(ITEM);
    if (match && match[1].length <= indent.length + 1) items.push([match[3]]);
    else items.at(-1).push(line.replace(new RegExp(`^\\s{0,${indent.length + marker.length + 1}}`), ""));
  }
  const body = items.map((parts) => {
    const [first, ...rest] = parts;
    const task = first.match(/^\[([ xX])\]\s+(.*)/);
    return html`
      <li class=${task ? "task" : ""}>
        ${task && html`<input type="checkbox" disabled checked=${task[1] !== " "} />`}
        ${inline(task ? task[2] : first)}
        ${rest.some((line) => line.trim()) && markdown(rest.join("\n"), depth + 1)}
      </li>
    `;
  });
  return /\d/.test(marker) ? html`<ol start=${parseInt(marker, 10)}>${body}</ol>` : html`<ul>${body}</ul>`;
}

export function Code({ lang, text }) {
  if (lang === "diff") return html`<${Diff} lines=${text.split("\n")} />`;
  return html`
    <div class="code">
      <div class="code-bar"><span>${lang || "text"}</span><${CopyButton} text=${text} /></div>
      <pre><code>${text}</code></pre>
    </div>
  `;
}

export function CopyButton({ text }) {
  const copy = (event) => {
    const button = event.currentTarget;
    navigator.clipboard.writeText(text).then(() => {
      button.textContent = "Copied";
      setTimeout(() => (button.textContent = "Copy"), 1200);
    });
  };
  return html`<button type="button" class="quiet" onClick=${copy} ...${tip("copyCode")}>Copy</button>`;
}

// ------------------------------------------------------------------ diffs

/** Splits a git-style diff into files with line counts. */
export function parseDiff(text) {
  return text
    .split(/^(?=diff --git )/m)
    .filter((part) => part.startsWith("diff --git "))
    .map((part) => {
      const lines = part.replace(/\n$/, "").split("\n");
      const from = lines.findIndex((line) => line.startsWith("@@"));
      const body = from < 0 ? [] : lines.slice(from);
      const kind = /^new file/m.test(part) ? "new" : /^deleted file/m.test(part) ? "deleted" : "";
      return {
        path: lines[0].match(/ b\/(.*)$/)?.[1] ?? lines[0],
        kind,
        lines: body,
        added: body.filter((line) => line[0] === "+").length,
        removed: body.filter((line) => line[0] === "-").length,
      };
    });
}

const CLASS = { "+": "added", "-": "removed", "@": "hunk" };

const DIFF_AT_ONCE = 500; // lines; tens of thousands would block the page for seconds

export function Diff({ lines }) {
  const [isWhole, setWhole] = useState(false);
  const shown = isWhole ? lines : lines.slice(0, DIFF_AT_ONCE);
  return html`
    <pre class="diff">
      ${shown.map((line) => html`<span class=${CLASS[line[0]] ?? ""}>${line || " "}</span>`)}
    </pre>
    ${shown.length < lines.length && html`
      <button type="button" class="quiet" onClick=${() => setWhole(true)}>
        Show the other ${(lines.length - shown.length).toLocaleString("en")} lines
      </button>
    `}
  `;
}
