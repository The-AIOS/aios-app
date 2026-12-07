/* Find in Live Preview, driven by the App's find bar (⌘F, renderer/app.js `runFind`/`stepFind`). Reading and Source walk the
   DOM's text, but CodeMirror draws only the lines in view, so a DOM walk would miss every match off screen (RFC live-preview
   § 3.4): here @codemirror/search's SearchCursor runs over the whole text. Case is ignored, as the find bar does elsewhere. A
   step selects the match, as Source puts a real selection in its textarea, so typing continues from it; every match is
   marked, the current one apart. Nothing here changes the text. */
import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { SearchCursor } from '@codemirror/search';

/** Every match of `q` in `doc`, as `{ from, to }`, in order; none for an empty query. */
export function matchesOf(doc, q) {
  const out = [];
  if (!q) return out;
  const cursor = new SearchCursor(doc, q, 0, doc.length, (s) => s.toLowerCase());
  for (cursor.next(); !cursor.done; cursor.next()) out.push({ from: cursor.value.from, to: cursor.value.to });
  return out;
}

/** The search on screen, `{ q, matches, cur }`, or null: no highlights. */
const setFind = StateEffect.define();

const findField = StateField.define({
  create: () => null,
  update(found, tr) {
    for (const e of tr.effects) if (e.is(setFind)) return e.value;
    if (!found || !tr.docChanged) return found;
    /* Typed while the bar is open: the highlights follow the text, the current one the match nearest its old place. */
    const at = found.cur >= 0 ? tr.changes.mapPos(found.matches[found.cur].from) : 0;
    const matches = matchesOf(tr.state.doc, found.q);
    return { q: found.q, matches, cur: found.cur >= 0 && matches.length ? landing(matches, at) : -1 };
  },
  provide: (f) => EditorView.decorations.from(f, (found) => (found ? marks(found) : Decoration.none)),
});

const hit = Decoration.mark({ class: 'cm-lp-find' });
const current = Decoration.mark({ class: 'cm-lp-find-cur' });
const marks = ({ matches, cur }) => Decoration.set(matches.map((m, i) => (i === cur ? current : hit).range(m.from, m.to)));

/** The first match at or after `at`, else the first. */
function landing(matches, at) {
  const i = matches.findIndex((m) => m.from >= at);
  return i < 0 ? 0 : i;
}

/** The find highlights, for the editor's extensions. */
export const findMarks = findField;

/**
 * Find `q` in `state` and step by `dir`: 0 for a search as typed (the first match at or after the cursor; the same search
 * stays on its match), 1 for the next, -1 for the previous, wrapping at both ends. Returns the transaction `spec` to dispatch
 * (the highlights, and the match selected and scrolled to the middle) with `count` and the 0-based `index` of the match on
 * screen, -1 for none. An empty query clears.
 */
export function findStep(state, q, dir) {
  const prev = state.field(findField, false);
  const same = !!prev && prev.q === q;
  const matches = same ? prev.matches : matchesOf(state.doc, q);
  const n = matches.length;
  if (!n) return { spec: { effects: setFind.of(q ? { q, matches, cur: -1 } : null) }, count: 0, index: -1 };
  const cur = same && prev.cur >= 0 ? (prev.cur + dir + n) % n : landing(matches, state.selection.main.from);
  const m = matches[cur];
  return {
    spec: {
      selection: { anchor: m.from, head: m.to },
      effects: [setFind.of({ q, matches, cur }), EditorView.scrollIntoView(m.from, { y: 'center' })],
      userEvent: 'select.search',
    },
    count: n,
    index: cur,
  };
}

/** The spec that clears the highlights, or null when there are none. */
export const clearFind = (state) => (state.field(findField, false) ? { effects: setFind.of(null) } : null);
