/* Frontmatter in Live Preview (RFC live-preview § 3.3): a `---` block opening the note is YAML, not markdown. It is kept out
   of the markdown parse altogether, so nothing inside it becomes a heading, a rule or any other markup (a `# comment` line,
   or the last line above the closing `---`, which markdown reads as a heading underline). Off the cursor it shows as one
   chip per top-level property, every one of them (Reading caps at 8); the cursor entering it shows the raw YAML. */
import { Language, LanguageSupport } from '@codemirror/language';
import { WidgetType } from '@codemirror/view';
import { Parser } from '@lezer/common';
import { tags as t } from '@lezer/highlight';

/** Where the line closing a frontmatter block ends in `text` (which opens with `---\n`), or -1. The closing line is exactly
    `---`; in a `text` that is only the start of the note (`complete` false) a `---` at its very end is not yet known to be one. */
function closingEnd(text, complete) {
  for (let i = text.indexOf('\n---', 3); i >= 0; i = text.indexOf('\n---', i + 1)) {
    const end = i + 4;
    if (end < text.length ? text.charCodeAt(end) === 10 : complete) return end;
  }
  return -1;
}

const KEY = /^(?!-\s|-$)([^\s#:][^:]*?)[ \t]*:(?:[ \t]+(.*?))?[ \t]*$/;

/** The block and its top-level properties, each with `at`, the offset of its key's line. */
export function readFrontmatter(text) {
  if (!text.startsWith('---\n')) return null;
  const to = closingEnd(text, true);
  if (to < 0) return null;
  const props = [];
  let prop = null, nested = [];
  const close = () => {
    if (!prop) return;
    while (nested.length && !nested[nested.length - 1].trim()) nested.pop();
    while (nested.length && !nested[0].trim()) nested.shift();
    const cut = Math.min(...nested.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)[0].length));
    const rest = nested.map((l) => l.slice(Math.min(cut, /^[ \t]*/.exec(l)[0].length))).join('\n');
    props.push({ key: prop.key, value: [prop.value, rest].filter(Boolean).join('\n'), at: prop.at });
    prop = null; nested = [];
  };
  for (let at = 4; at < to - 3;) {
    const nl = text.indexOf('\n', at);
    const line = text.slice(at, nl);
    const m = KEY.exec(line);
    if (m) { close(); prop = { key: m[1], value: (m[2] ?? '').trim(), at }; }
    else if (prop && !line.startsWith('#')) nested.push(line);   // a nested value's lines; a comment at the top level is no one's
    at = nl + 1;
  }
  close();
  return { from: 0, to, props };
}

/** The frontmatter block opening `text`: only at offset 0 (`---`, a newline, … a newline and `---`), with every top-level
    key; a nested value is its raw text, less the indentation its lines share. `to` is the end of the closing `---`. */
export function frontmatterRange(text) {
  const fm = readFrontmatter(text);
  return fm && { from: fm.from, to: fm.to, props: fm.props.map(({ key, value }) => ({ key, value })) };
}

/** The same end for the parser's input, read in growing pieces: the closing line is usually near the top. */
function frontmatterEnd(input) {
  if (input.length < 7 || input.read(0, 4) !== '---\n') return -1;
  for (let size = 2048; ; size *= 2) {
    const end = Math.min(size, input.length);
    const to = closingEnd(input.read(0, end), end === input.length);
    if (to >= 0 || end === input.length) return to;
  }
}

/** The Lezer markdown extension: a leading frontmatter block is one `Frontmatter` node with nothing parsed inside it. */
export const frontmatterBlock = {
  defineNodes: [{ name: 'Frontmatter', block: true, style: t.monospace }],
  parseBlock: [{
    name: 'Frontmatter',
    before: 'HorizontalRule',
    parse(cx, line) {
      if (cx.lineStart !== 0 || line.text !== '---') return false;
      const to = frontmatterEnd(cx.input);
      if (to < 0) return false;
      while (cx.lineStart + line.text.length < to && cx.nextLine()) { /* the YAML lines */ }
      cx.nextLine();   // past the closing ---
      cx.addElement(cx.elt('Frontmatter', 0, to));
      return true;
    },
  }],
};

/* Whether the note opens with frontmatter depends on a line that can be far below the first, and an incremental parse
   reuses the blocks before an edit: typing a closing `---` under an opening one would leave the old rule and paragraphs
   in place. When the block's extent differs from what the previous parse found, the head is parsed again. */
class FrontmatterAware extends Parser {
  constructor(inner) { super(); this.inner = inner; }
  createParse(input, fragments, ranges) {
    const first = fragments[0];
    if (first && first.from === 0) {
      const top = first.tree.topNode.firstChild;
      const was = top && top.name === 'Frontmatter' ? top.to - first.offset : -1;
      if (was !== frontmatterEnd(input)) fragments = fragments.slice(1);
    }
    return this.inner.createParse(input, fragments, ranges);
  }
}

/** `support` (markdown with `frontmatterBlock`) with a parser that re-reads the note's head when its frontmatter changes. */
export function frontmatterAware(support) {
  const lang = support.language;
  return new LanguageSupport(new Language(lang.data, new FrontmatterAware(lang.parser), [], lang.name), support.support);
}

/** The chips frontmatter shows as off the cursor. A click on one puts the cursor on its key's line (blocks.mjs). */
export class PropsWidget extends WidgetType {
  constructor(props, src) { super(); this.props = props; this.src = src; }
  eq(other) { return other.src === this.src; }
  toDOM() {
    const box = document.createElement('div');
    box.className = 'cm-lp-block cm-lp-props';
    for (const p of this.props) {
      const chip = document.createElement('span');
      chip.className = 'cm-lp-prop';
      chip.dataset.at = String(p.at);
      chip.textContent = p.value ? `${p.key}: ${p.value}` : `${p.key}:`;
      box.appendChild(chip);
    }
    return box;
  }
  ignoreEvent() { return false; }   // blocks.mjs takes the press
}
