// Model output is untrusted, so it is turned into elements, never into HTML.
// Images are shown as links: loading one would let a page or a prompt leak
// data through its address.
import { html, tip } from "./ui.mjs";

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
        html`<a href=${to} title=${to} target="_blank" rel="noopener noreferrer"
          >${label ? inline(label) : to}</a
        >`,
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
const TABLE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const starts = (line) =>
  FENCE.test(line) || ITEM.test(line) || RULE.test(line) || /^\s*(>|#{1,6}\s)/.test(line);
const cells = (row) =>
  row.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll("\\|", "|"));

export function markdown(text, depth = 0) {
  if (depth > 30) return [text]; // hostile nesting would overflow the stack and take the page down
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
      // The page already has its own top headings.
      out.push(html`<${`h${Math.min(6, heading[1].length + 2)}`}>${inline(heading[2])}<//>`);
      continue;
    }
    if (RULE.test(line)) {
      i++;
      out.push(html`<hr />`);
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quoted = take((next) => /^\s*>/.test(next));
      out.push(html`<blockquote>${markdown(quoted.map((l) => l.replace(/^\s*> ?/, "")).join("\n"), depth + 1)}</blockquote>`);
      continue;
    }
    if (line.includes("|") && TABLE.test(lines[i + 1] ?? "")) {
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
      out.push(list(take((next, n) => n === 0 || !next.trim() || /^\s/.test(next) || ITEM.test(next)), item, depth));
      continue;
    }
    const paragraph = take((next, n) => n === 0 || (next.trim() && !starts(next)));
    out.push(html`<p>${inline(paragraph.join("\n"))}</p>`);
  }
  return out;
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
      <div class="code-bar">
        <span>${lang || "text"}</span>
        <${CopyButton} text=${text} />
      </div>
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

export const Diff = ({ lines }) => html`
  <pre class="diff">${lines.map(
    (line) => html`<span class=${CLASS[line[0]] ?? ""}>${line || " "}</span>`,
  )}</pre>
`;
