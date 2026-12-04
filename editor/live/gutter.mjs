/* Uncommitted-change bars, the overview ruler and the ‹ › stepper in Live Preview: what Source's editor shows (RFC live-preview
   § 3.4), from the same git data (`glassShell.dirtyLines`: [first, last] line pairs, 1-based, the unstaged hunks and then the
   staged ones). The bars are a one-column CodeMirror gutter, so a table, the frontmatter or a fence shown as one block still
   carries a bar when a line under it changed; the ruler is Source's `.codeoverview` strip (renderer/theme.css). */
import { StateEffect, StateField } from '@codemirror/state';
import { EditorView, GutterMarker, ViewPlugin, gutter } from '@codemirror/view';

/** Git was read: the hunks as `[first, last]` line pairs, in any order. */
export const setChanges = StateEffect.define();

/** The hunks as text ranges, `{ from, to }` from the first line's start to the last line's end, in file order. Typing moves
    them with their text until git is read again (after the next save), as the text moves under Source's bars. */
const changeField = StateField.define({
  create: () => [],
  update(ranges, tr) {
    for (const e of tr.effects) if (e.is(setChanges)) return changeRanges(tr.state.doc, e.value);
    if (!tr.docChanged || !ranges.length) return ranges;
    return ranges.map((r) => ({ from: tr.changes.mapPos(r.from, -1), to: tr.changes.mapPos(r.to, 1) }));
  },
});

/** Git's line pairs as ranges of `doc`. A hunk past the end (git read a longer file) is kept on the last line rather than
    dropped: a missing bar reads as "no change here", the one wrong answer. */
function changeRanges(doc, pairs) {
  const line = (n) => doc.line(Math.min(doc.lines, Math.max(1, n)));
  return (Array.isArray(pairs) ? pairs : [])
    .filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .map(([a, b]) => ({ from: line(a).from, to: line(Math.max(a, b)).to }))
    .sort((x, y) => x.from - y.from);
}

/** How many hunks git reported: the count the header shows, as Source's does. */
export const changeCount = (state) => state.field(changeField, false)?.length ?? 0;

/** Whether any line from `from` to `to` is in a hunk. */
export function changedBetween(state, from, to) {
  for (const r of state.field(changeField, false) ?? []) {
    if (r.from > to) return false;
    if (r.to >= from) return true;
  }
  return false;
}

class ChangeBar extends GutterMarker {
  toDOM() {
    const bar = document.createElement('div');
    bar.className = 'cm-lp-chg';
    return bar;
  }
}
const bar = new ChangeBar();

const changeBars = gutter({
  class: 'cm-lp-changes',
  lineMarker: (view, line) => (changedBetween(view.state, line.from, line.to) ? bar : null),
  widgetMarker: (view, widget, block) => (changedBetween(view.state, block.from, block.to) ? bar : null),
  lineMarkerChange: (u) => u.startState.field(changeField) !== u.state.field(changeField),
});

/** Where each hunk sits on the ruler, in percent of its height: Source's arithmetic, by line over the whole file. */
export function overviewMarks(state) {
  const { doc } = state, n = doc.lines;
  return (state.field(changeField, false) ?? []).map((r) => {
    const from = doc.lineAt(r.from).number, to = doc.lineAt(r.to).number;
    return { top: (from - 1) / n * 100, height: Math.max(0.6, (to - from + 1) / n * 100) };
  });
}

/** The line a click at `fraction` of the ruler's height lands on, as in Source. */
export const lineAtFraction = (doc, fraction) => Math.min(doc.lines, Math.max(1, Math.round(fraction * doc.lines)));

/* The ruler answers "where are the changes?" without scrolling: the whole file's hunks on one strip at the right, and a click
   scrolls to that point of the file. The press keeps the editor's focus and cursor. */
const overview = ViewPlugin.fromClass(class {
  constructor(view) {
    this.view = view;
    this.dom = document.createElement('div');
    this.dom.className = 'codeoverview';
    this.dom.addEventListener('mousedown', (e) => e.preventDefault());
    this.dom.addEventListener('click', (e) => {
      const r = this.dom.getBoundingClientRect();
      const { doc } = this.view.state;
      const line = lineAtFraction(doc, (e.clientY - r.top) / Math.max(1, r.height));
      this.view.dispatch({ effects: EditorView.scrollIntoView(doc.line(line).from, { y: 'center' }) });
    });
    view.dom.appendChild(this.dom);
    this.paint();
  }
  update(u) {
    if (u.docChanged || u.startState.field(changeField) !== u.state.field(changeField)) this.paint();
  }
  paint() {
    this.dom.replaceChildren(...overviewMarks(this.view.state).map((m) => {
      const d = document.createElement('div');
      d.className = 'ovmark';
      d.style.top = m.top + '%';
      d.style.height = m.height + '%';
      return d;
    }));
  }
  destroy() { this.dom.remove(); }
});

/** The bars, the ruler and the state they read. */
export const changeMarks = [changeField, changeBars, overview];

/** The hunk the stepper lands on from `cursor` (-1: none yet) in direction `dir`: past the last is the first, before the first
    is the last; from none, ⌥↓ lands on the first and ⌥↑ on the last. -1 when there are none. */
export function nextChange(cursor, dir, n) {
  if (n <= 0) return -1;
  if (cursor < 0 || cursor >= n) return dir > 0 ? 0 : n - 1;
  return (cursor + dir + n) % n;
}

/**
 * Reading git and stepping through its hunks, for `view`: `refresh()` reads `hooks.dirtyLines()` and reports the count through
 * `hooks.onChanges(n)`; `step(dir)` scrolls the next hunk to the middle of the editor (the cursor stays, as in Source) and
 * reports `hooks.onStep(i, n)`, 1-based. Neither changes the text.
 */
export function changeNav(view, hooks) {
  let cursor = -1;
  return {
    async refresh() {
      let pairs = [];
      try { pairs = (await hooks.dirtyLines?.()) || []; } catch { pairs = []; }
      if (view.destroyed) return;
      view.dispatch({ effects: setChanges.of(pairs) });
      hooks.onChanges?.(changeCount(view.state));
    },
    step(dir) {
      const ranges = view.state.field(changeField, false) ?? [];
      if (!ranges.length) return;
      cursor = nextChange(cursor, dir, ranges.length);
      view.dispatch({ effects: EditorView.scrollIntoView(ranges[cursor].from, { y: 'center' }) });
      hooks.onStep?.(cursor + 1, ranges.length);
    },
  };
}
