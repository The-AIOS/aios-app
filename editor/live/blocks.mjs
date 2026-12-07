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

/** Whether `table` (a Table node) stands on lines of its own, with only indentation before it: the tables Live Preview
    renders, and whose keys tables.mjs takes. A table in a quote or after a list marker stays plain text (§ 4.4). */
export function onOwnLines(doc, table) {
  return blank(doc.sliceString(doc.lineAt(table.from).from, table.from)) && table.to === doc.lineAt(table.to).to;
}

/**
 * The multi-line pieces to render, in document order: `{ from, to, kind }` with kind 'frontmatter' (plus `props`, `src`)
 * or 'table' (plus `model`, `src`), each covering whole lines and only when no line of it is in `activeLines`;
 * 'fence' (a whole fence line, only when no line of its block is in `activeLines`); and 'code' (every line of a fenced
 * block). Only the blocks in `from`..`to` (the whole note by default) are walked.
 */
export function blockRanges(state, activeLines, from = 0, to = state.doc.length) {
  const { doc } = state;
  const out = [];
  const touched = (from, to) => {
    for (let n = doc.lineAt(from).number, last = doc.lineAt(to).number; n <= last; n++) if (activeLines.has(n)) return true;
    return false;
  };
  syntaxTree(state).iterate({
    from,
    to,
    enter(ref) {
      if (CONTAINERS.has(ref.name)) return true;
      if (ref.name === 'Frontmatter' && !touched(ref.from, ref.to)) {
        const src = doc.sliceString(ref.from, ref.to);
        const fm = readFrontmatter(src);
        if (fm) out.push({ from: ref.from, to: ref.to, kind: 'frontmatter', props: fm.props, src });
      } else if (ref.name === 'Table' && onOwnLines(doc, ref)) {
        const first = doc.lineAt(ref.from), last = doc.lineAt(ref.to);
        if (!touched(first.from, last.to)) {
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

/** The decorations for `ranges` (blockRanges' pieces), and the fenced blocks among them rendered as code. */
function rendered(doc, ranges) {
  const out = [], code = [];
  for (const r of ranges) {
    if (r.kind === 'fence') out.push(fenceLine.range(r.from, r.to));
    else if (r.kind === 'code') {
      code.push({ from: r.from, to: r.to });
      for (let n = doc.lineAt(r.from).number, last = doc.lineAt(r.to).number; n <= last; n++) out.push(codeLine.range(doc.line(n).from));
    } else {
      const widget = r.kind === 'table' ? new TableWidget(r.model, r.src) : new PropsWidget(r.props, r.src);
      out.push(Decoration.replace({ widget, block: true }).range(r.from, r.to));
    }
  }
  return { out, code };
}

/** The field's value from scratch: the decorations, and the fenced blocks rendered as code (code.mjs colours those and
    nothing else). */
export function decorate(state, focused) {
  const { out, code } = rendered(state.doc, blockRanges(state, focused ? activeLinesOf(state) : new Set()));
  return { focused, decorations: Decoration.set(out, true), code };
}

const sameLines = (a, b) => a.size === b.size && [...a].every((n) => b.has(n));

/* THE FIELD IS KEPT UP TO DATE, NOT REBUILT. A keystroke used to rebuild every block of the note: the whole syntax tree
   walked, every table off the cursor modelled again, every fence's lines decorated again, and a brand-new set that
   CodeMirror then compared with the old one in full. On a long note that was most of a keystroke's time. Now the old value
   is mapped through the change and only the stretch of the note that can differ is built again; everything else keeps its
   decorations, so the new set shares the old one's unchanged parts and the comparison skips them. The stretch is found from
   the top-level blocks of the old and the new tree (liveBlocks.test.ts checks the result against a full rebuild after
   random edits). */

/** The first top-level block of `top` (a tree's root node) that ends at or after `pos`, and the last that starts at or
    before it; the first that starts after `pos`, and the last that ends before it. Null for none. */
const endsFrom = (top, pos) => top.childAfter(pos - 1);
const startsUpTo = (top, pos) => top.childBefore(pos + 1);
const startsAfter = (top, pos) => { let n = top.childAfter(pos); while (n && n.from <= pos) n = n.nextSibling; return n; };
const endsBefore = (top, pos) => { let n = top.childBefore(pos); while (n && n.to >= pos) n = n.prevSibling; return n; };

/**
 * The stretch `[a, b]` of `tr.state`'s text, in whole lines and whole top-level blocks, outside which its blocks are the
 * blocks of `tr.startState` moved by the change: the changed text and the `seeds`, widened until every top-level block of
 * either tree touching it is inside it (a change can turn the paragraph above it into a table, or open a fence that runs
 * on below: the block that changed touches the change, in one tree or the other). Then the blocks just outside it, before
 * and after, must be the same block in both trees, or it widens again: a guard, since a block can only differ if the parse
 * differed across the stretch's edge, and no random edit in liveBlocks.test.ts has needed it. Null when the trees differ
 * with no text changed and nothing tells where, or the guard cannot widen (rebuild everything then).
 */
function stretch(tr, seeds) {
  const { doc } = tr.state, { changes } = tr;
  const tree = syntaxTree(tr.state), old = syntaxTree(tr.startState);
  const top = tree.topNode, oldTop = old.topNode, back = changes.invertedDesc;
  let a = doc.length, b = 0;
  /* Held inside the text, so the stretch only ever grows, within bounds: the loop below always ends. */
  const take = (from, to) => { a = Math.max(0, Math.min(a, from)); b = Math.min(doc.length, Math.max(b, to)); };
  changes.iterChangedRanges((_fa, _ta, fb, tb) => take(fb, tb), true);
  for (const [from, to] of seeds) take(from, to);
  const oldEnd = changes.mapPos(old.length, 1);
  if (tree.length !== oldEnd) take(Math.min(tree.length, oldEnd), Math.max(tree.length, oldEnd));
  if (a > b) {
    if (tree === old) return [0, -1];   // nothing to build again
    return null;
  }
  const map = (n) => (n ? { type: n.type.id, from: changes.mapPos(n.from, -1), to: changes.mapPos(n.to, 1) } : null);
  const same = (n, o) => (!n && !o) || (!!n && !!o && n.type.id === o.type && n.from === o.from && n.to === o.to);
  for (let grew = true; grew;) {
    const was = [a, b];
    a = doc.lineAt(a).from;
    b = doc.lineAt(b).to;
    const n0 = endsFrom(top, a), n1 = startsUpTo(top, b);
    if (n0 && n0.from <= b) take(n0.from, n0.to);
    if (n1 && n1.to >= a) take(n1.from, n1.to);
    const oa = back.mapPos(a, -1), ob = back.mapPos(b, 1);
    const o0 = endsFrom(oldTop, oa), o1 = startsUpTo(oldTop, ob);
    if (o0 && o0.from <= ob) { const m = map(o0); take(m.from, m.to); }
    if (o1 && o1.to >= oa) { const m = map(o1); take(m.from, m.to); }
    if (a !== was[0] || b !== was[1]) continue;
    const next = startsAfter(top, b), oldNext = map(startsAfter(oldTop, back.mapPos(b, 1)));
    const prev = endsBefore(top, a), oldPrev = map(endsBefore(oldTop, back.mapPos(a, -1)));
    if (same(next, oldNext) && same(prev, oldPrev)) grew = false;
    else {
      for (const n of [next, oldNext, prev, oldPrev]) if (n) take(n.from, n.to);
      if (a === was[0] && b === was[1]) return null;   // the blocks around it differ and taking them in moved nothing: rebuild
    }
  }
  return [a, b];
}

/** The line ranges of `lines` (1-based numbers) in `doc`, as `[from, to]` pairs. */
const lineSpans = (doc, lines) => [...lines].map((n) => { const l = doc.line(n); return [l.from, l.to]; });

/** The field's value after `tr`: the old one moved through the change, with the stretch that can differ built again. */
function redecorate(value, tr, focused) {
  const { state, startState, changes } = tr;
  const was = value.focused ? activeLinesOf(startState) : new Set();
  const now = focused ? activeLinesOf(state) : new Set();
  /* The lines the cursor was and is on: a block on one of them shows raw, so a block on either may change. */
  const seeds = sameLines(was, now) && !tr.docChanged ? [] : [
    ...lineSpans(startState.doc, was).map(([f, t]) => [changes.mapPos(f, -1), changes.mapPos(t, 1)]),
    ...lineSpans(state.doc, now),
  ];
  const span = stretch(tr, seeds);
  if (!span) return decorate(state, focused);
  const [a, b] = span;
  if (a > b) return focused === value.focused ? value : { ...value, focused };
  const { out, code } = rendered(state.doc, blockRanges(state, now, a, b));
  const kept = (from, to) => to < a || from > b;
  const decorations = value.decorations.map(changes).update({ filter: kept, filterFrom: a, filterTo: b, add: out, sort: true });
  const moved = value.code.map((r) => ({ from: changes.mapPos(r.from, -1), to: changes.mapPos(r.to, 1) })).filter((r) => kept(r.from, r.to));
  return { focused, decorations, code: moved.concat(code).sort((x, y) => x.from - y.from) };
}

const blocks = StateField.define({
  create: (state) => decorate(state, false),
  update(value, tr) {
    let focused = value.focused;
    for (const e of tr.effects) if (e.is(focusEffect)) focused = e.value;
    const moved = tr.selection && focused && !sameLines(activeLinesOf(tr.startState), activeLinesOf(tr.state));
    if (!tr.docChanged && focused === value.focused && !moved && syntaxTree(tr.startState) === syntaxTree(tr.state)) return value;
    return redecorate(value, tr, focused);
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
});

/** The field's value in `state`, or null without the field: `{ focused, decorations, code }` (tests compare it with
    `decorate`). */
export function blocksValue(state) {
  return state.field(blocks, false) ?? null;
}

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
