/* Blocks in Live Preview (RFC live-preview § 3.3): what spans lines. Off the cursor's lines a table shows as one rendered
   table, frontmatter as its property chips, and a fenced code block loses its fence lines while its body stays editable
   text, highlighted for the languages below. The cursor entering a table, frontmatter or a fenced block shows all of its
   markup raw, so no line the cursor can reach or edit is hidden. The text is never changed: these are decorations over it
   (§ 4.2).
   CodeMirror takes block-level decorations (widgets, and whole lines hidden) only from the state, so they live in a field
   here; the inline hiding stays in index.mjs's view plugin. A fence line is hidden whole, its line break kept, so the
   body's lines stay lines of their own. */
import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import { StreamLanguage, syntaxTree } from '@codemirror/language';
import { javascriptLanguage, jsxLanguage, tsxLanguage, typescriptLanguage } from '@codemirror/lang-javascript';
import { jsonLanguage } from '@codemirror/lang-json';
import { pythonLanguage } from '@codemirror/lang-python';
import { cssLanguage } from '@codemirror/lang-css';
import { htmlLanguage } from '@codemirror/lang-html';
import { yamlLanguage } from '@codemirror/lang-yaml';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { activeLinesOf } from './hide.mjs';
import { PropsWidget, readFrontmatter } from './frontmatter.mjs';

/* The languages a fence's info string names. Only their parsers are used (markdown's `codeLanguages` takes nothing else from
   them), so none of their editing helpers, such as JSX's or HTML's tag closing, is ever installed (§ 4.2). */
const shellLanguage = StreamLanguage.define(shell);
const CODE = new Map([
  ['js', javascriptLanguage], ['javascript', javascriptLanguage], ['ts', typescriptLanguage], ['typescript', typescriptLanguage],
  ['jsx', jsxLanguage], ['tsx', tsxLanguage], ['json', jsonLanguage], ['python', pythonLanguage], ['py', pythonLanguage],
  ['css', cssLanguage], ['html', htmlLanguage], ['yaml', yamlLanguage], ['yml', yamlLanguage],
  ['shell', shellLanguage], ['sh', shellLanguage], ['bash', shellLanguage], ['zsh', shellLanguage],
]);

/** The language a fence's info word names (any case), or null: its body is then plain monospace text. */
export function codeLanguage(info) {
  return CODE.get(String(info).toLowerCase()) ?? null;
}

/** Lists are walked into, since a table or a code block can sit in an item; every other block is not. A blockquote is not
    rendered yet, so a table or a fence inside one stays exactly as written (§ 4.4). */
const CONTAINERS = new Set(['Document', 'BulletList', 'OrderedList', 'ListItem']);
const blank = (s) => /^[ \t]*$/.test(s);

/**
 * The multi-line pieces to render, in document order: `{ from, to, kind }` with kind 'frontmatter' (plus `props`, `src`)
 * or 'table' (plus `model`, `src`), each covering whole lines and only when no line of it is in `activeLines`;
 * 'fence' (a whole fence line, only when no line of its block is in `activeLines`); and 'code' (every line of a fenced
 * block).
 */
export function blockRanges(state, activeLines) {
  const { doc } = state;
  const out = [];
  const touched = (from, to) => {
    for (let n = doc.lineAt(from).number, last = doc.lineAt(to).number; n <= last; n++) if (activeLines.has(n)) return true;
    return false;
  };
  syntaxTree(state).iterate({
    enter(ref) {
      if (CONTAINERS.has(ref.name)) return true;
      if (ref.name === 'Frontmatter' && !touched(ref.from, ref.to)) {
        const src = doc.sliceString(ref.from, ref.to);
        const fm = readFrontmatter(src);
        if (fm) out.push({ from: ref.from, to: ref.to, kind: 'frontmatter', props: fm.props, src });
      } else if (ref.name === 'Table') {
        const first = doc.lineAt(ref.from), last = doc.lineAt(ref.to);
        if (blank(doc.sliceString(first.from, ref.from)) && ref.to === last.to && !touched(first.from, last.to)) {
          out.push({ from: first.from, to: last.to, kind: 'table', model: tableModel(doc, ref.node, first.from), src: doc.sliceString(first.from, last.to) });
        }
      } else if (ref.name === 'FencedCode') fenced(doc, ref.node, touched, out);
      return false;
    },
  });
  return out.sort((a, b) => a.from - b.from);
}

/** A fenced block's lines are code; its fence lines hide while no cursor line is in the block. With one there, both show:
    Backspace at the start of the body, Delete at its end and Up or Down all reach a fence, so the fence must be in view.
    A block with no line between its fences, or a fence sharing its line with other markup (a list marker), is not rendered
    at all: all of it stays raw (§ 4.4). */
function fenced(doc, node, touched, out) {
  const marks = node.getChildren('CodeMark');
  const closeMark = marks.length > 1 ? marks[marks.length - 1] : null;
  const open = doc.lineAt(node.from);
  const close = closeMark ? doc.lineAt(closeMark.from) : null;
  const last = close ?? doc.lineAt(node.to);
  const body = (close ? close.number : last.number + 1) - open.number - 1;
  if (body < 1 || !blank(doc.sliceString(open.from, node.from)) || (close && !blank(doc.sliceString(close.from, closeMark.from)))) return;
  out.push({ from: open.from, to: last.to, kind: 'code' });
  if (touched(open.from, last.to)) return;
  out.push({ from: open.from, to: open.to, kind: 'fence' });
  if (close) out.push({ from: close.from, to: close.to, kind: 'fence' });
}

/** A table as rows of `{ text, at }` (the cell's text as written, and its offset from `base`), with each column's alignment. */
function tableModel(doc, table, base) {
  const cell = (from, to) => {
    const raw = doc.sliceString(from, to);
    return { text: raw.trim(), at: from + (raw.length - raw.trimStart().length) - base };
  };
  const cellsOf = (row) => {
    const bars = row.getChildren('TableDelimiter');
    const cells = [];
    let start = row.from, i = 0;
    if (bars.length && bars[0].from === row.from) { start = bars[0].to; i = 1; }
    for (; i < bars.length; i++) { cells.push(cell(start, bars[i].from)); start = bars[i].to; }
    if (start < row.to) cells.push(cell(start, row.to));
    return cells;
  };
  const head = cellsOf(table.getChild('TableHeader'));
  const line = table.getChildren('TableDelimiter').find((d) => d.to - d.from > 1);
  const specs = line ? doc.sliceString(line.from, line.to).trim().replace(/^\||\|$/g, '').split('|').map((s) => s.trim()) : [];
  const aligns = head.map((_, i) => {
    const s = specs[i] ?? '';
    return s.startsWith(':') && s.endsWith(':') && s.length > 1 ? 'center' : s.startsWith(':') ? 'left' : s.endsWith(':') ? 'right' : null;
  });
  const rows = table.getChildren('TableRow').map((row) => {
    const cells = cellsOf(row).slice(0, head.length);
    while (cells.length < head.length) cells.push({ text: '', at: row.to - base });
    return cells;
  });
  return { head, aligns, rows };
}

/** A table off the cursor: its cells as text (never as markup), each knowing where its text is for a click. */
export class TableWidget extends WidgetType {
  constructor(model, src) { super(); this.model = model; this.src = src; }
  eq(other) { return other.src === this.src; }
  get estimatedHeight() { return (this.model.rows.length + 1) * 33; }
  toDOM() {
    const box = document.createElement('div');
    box.className = 'cm-lp-block cm-lp-table';
    const table = document.createElement('table');
    const row = (cells, tag) => {
      const tr = document.createElement('tr');
      cells.forEach((c, i) => {
        const td = document.createElement(tag);
        if (this.model.aligns[i]) td.style.textAlign = this.model.aligns[i];
        td.dataset.at = String(c.at);
        td.textContent = c.text;
        tr.appendChild(td);
      });
      return tr;
    };
    const head = document.createElement('thead');
    head.appendChild(row(this.model.head, 'th'));
    const body = document.createElement('tbody');
    for (const r of this.model.rows) body.appendChild(row(r, 'td'));
    table.append(head, body);
    box.appendChild(table);
    return box;
  }
  ignoreEvent() { return false; }   // the press is taken below
}

/** Whether the editor has focus: unfocused, no line is the cursor's, so everything shows rendered (as on opening). */
export const focusEffect = StateEffect.define();

const fenceLine = Decoration.replace({ block: true });
const codeLine = Decoration.line({ class: 'cm-lp-code' });

/** The field's value: the decorations, and the fenced blocks rendered as code (code.mjs colours those and nothing else). */
function decorate(state, focused) {
  const { doc } = state;
  const out = [], code = [];
  for (const r of blockRanges(state, focused ? activeLinesOf(state) : new Set())) {
    if (r.kind === 'fence') out.push(fenceLine.range(r.from, r.to));
    else if (r.kind === 'code') {
      code.push({ from: r.from, to: r.to });
      for (let n = doc.lineAt(r.from).number, last = doc.lineAt(r.to).number; n <= last; n++) out.push(codeLine.range(doc.line(n).from));
    } else {
      const widget = r.kind === 'table' ? new TableWidget(r.model, r.src) : new PropsWidget(r.props, r.src);
      out.push(Decoration.replace({ widget, block: true }).range(r.from, r.to));
    }
  }
  return { focused, decorations: Decoration.set(out, true), code };
}

const sameLines = (a, b) => a.size === b.size && [...a].every((n) => b.has(n));

const blocks = StateField.define({
  create: (state) => decorate(state, false),
  update(value, tr) {
    let focused = value.focused;
    for (const e of tr.effects) if (e.is(focusEffect)) focused = e.value;
    const moved = tr.selection && focused && !sameLines(activeLinesOf(tr.startState), activeLinesOf(tr.state));
    if (!tr.docChanged && focused === value.focused && !moved && syntaxTree(tr.startState) === syntaxTree(tr.state)) return value;
    return decorate(tr.state, focused);
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
});

/** The fenced blocks rendered as code, `{ from, to }` over whole lines, in document order; none without the field. */
export function renderedCode(state) {
  return state.field(blocks, false)?.code ?? [];
}

/** A plain press on a table or the chips puts the cursor in their source (the clicked cell's text, or the property's line),
    so the raw markdown appears. A selection only: the text is not changed. */
export const blockHandlers = {
  mousedown(e, view) {
    const target = e.target;
    const root = target && typeof target.closest === 'function' ? target.closest('.cm-lp-block') : null;
    if (!root || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
    e.preventDefault();
    const at = target.closest('[data-at]');
    const anchor = Math.min(view.posAtDOM(root) + (at ? Number(at.dataset.at) || 0 : 0), view.state.doc.length);
    view.focus();
    view.dispatch({ selection: { anchor } });
    return true;
  },
};

/** The field, the focus it follows, and the press on a rendered block. */
export const liveBlocks = [
  blocks,
  EditorView.focusChangeEffect.of((_state, focusing) => focusEffect.of(focusing)),
  EditorView.domEventHandlers(blockHandlers),
];
