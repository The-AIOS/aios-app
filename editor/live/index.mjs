/* Live Preview editor: bundled by scripts/build-editor.mjs into renderer/vendor/cm-live.js as `window.AiosLive`.
   RFC live-preview § 4.2: the editor holds the note's markdown text and only decorates it. There is no serialisation step:
   what is saved is the text, exactly as typed, through the viewer's own save chain (§ 4.1). */
import { EditorState } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, drawSelection, keymap } from '@codemirror/view';
import { deleteCharBackwardStrict, history, historyKeymap, insertNewline, redo, standardKeymap, undo } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { deleteMarkupBackward, insertNewlineContinueMarkupCommand, markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { html } from '@codemirror/lang-html';
import { activeLinesOf, hiddenRanges } from './hide.mjs';
import { TaskWidget, taskClicks } from './tasks.mjs';
import { OutsideFeed, operatorEdited } from './external.mjs';
import { wikiLinks } from './wikilink.mjs';
import { frontmatterAware, frontmatterBlock } from './frontmatter.mjs';
import { codeLanguage, liveBlocks } from './blocks.mjs';
import { nextCell, previousCell, tableEnter } from './tables.mjs';
import { codeColours } from './code.mjs';
import { linkClicks, linkSpans } from './links.mjs';
import { liveTheme, setextPlain } from './theme.mjs';
import { changeMarks, changeNav } from './gutter.mjs';
import { clearFind as clearFindSpec, findMarks, findStep } from './find.mjs';

export const version = '0';

class BulletWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const dot = document.createElement('span');
    dot.className = 'cm-lp-bullet';
    dot.textContent = '•';
    return dot;
  }
  ignoreEvent() { return false; }   // a click on it places the cursor, as on text
}
const hidden = Decoration.replace({});
const bullet = Decoration.replace({ widget: new BulletWidget() });
const linkText = Decoration.mark({ class: 'cm-lp-link' });   // what a click opens (links.mjs)

/* Only what is on screen is walked. Unfocused, no line is the cursor's, so every line shows rendered. */
function decorations(view) {
  const { state } = view;
  const active = view.hasFocus ? activeLinesOf(state) : new Set();
  const out = [];
  for (const r of hiddenRanges(state, active, view.visibleRanges)) {
    if (r.kind === 'list') out.push(bullet.range(r.from, r.to));
    else if (r.kind === 'task') out.push(Decoration.replace({ widget: new TaskWidget(/[xX]/.test(state.doc.sliceString(r.to - 2, r.to - 1)), state.readOnly) }).range(r.from, r.to));
    else out.push(hidden.range(r.from, r.to));
  }
  for (const l of linkSpans(state, active, view.visibleRanges)) out.push(linkText.range(l.from, l.to));
  return Decoration.set(out, true);
}

const livePreview = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = decorations(view); }
  update(u) {
    if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = decorations(u.view);
  }
}, { decorations: (p) => p.decorations });

/* Tab writes two spaces where the cursor is, over a selection, as Source's Tab does (Shift-Tab too: Source checks only the key),
   except in a table, where Tab and Shift-Tab move between cells (tables.mjs). A read-only note leaves Tab to the browser, so
   the focus moves on, as Source's locked editor does. */
const insertTwoSpaces = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  dispatch(state.update(state.replaceSelection('  '), { scrollIntoView: true, userEvent: 'input' }));
  return true;
};

/** `command`, except on a read-only note, where it does nothing and leaves the key to the next binding. */
const writable = (command) => (target) => !target.state.readOnly && command(target);

/* Lists as in Obsidian (§ 3.4): in a list item, a task or a quote, Enter continues it (the same bullet and indentation, the
   next number, a task unchecked), and on an item holding only its marker it removes the marker and ends the list. Backspace
   right after a marker removes it. Both are CodeMirror's own markdown commands, bound here rather than through markdown()'s
   keymap (addKeymap: false below) so that a read-only note takes neither. With nonTightLists: false, Enter on an empty
   second item ends the list, where the stock command would turn the list loose and keep the marker. */
const continueMarkup = writable(insertNewlineContinueMarkupCommand({ nonTightLists: false }));
const deleteMarker = writable(deleteMarkupBackward);
/* A plain line break: Enter off a table or a list, and Shift+Enter everywhere, the escape hatch out of either. A table
   takes Enter first (tables.mjs): a new row below, or the end of the table on an empty last row. */
const lineBreak = writable(insertNewline);

/* Everywhere else keys write what they say, as Source's textarea does: Enter is a line break, Backspace one character.
   CodeMirror's own Enter adds indentation and drops a blank line's spaces, and its Backspace deletes a whole indent unit:
   text the operator did not ask for (§ 4.2). ⌥↓/⌥↑ step through the uncommitted changes, as in Source, read-only or not:
   they write nothing. */
const keys = (save, step) => keymap.of([
  { key: 'Mod-s', run: () => { save(); return true; }, preventDefault: true },
  { key: 'Tab', run: nextCell, shift: previousCell },
  { key: 'Tab', run: insertTwoSpaces, shift: insertTwoSpaces },
  { key: 'Alt-ArrowDown', run: () => { step(1); return true; }, preventDefault: true },
  { key: 'Alt-ArrowUp', run: () => { step(-1); return true; }, preventDefault: true },
  { key: 'Enter', run: tableEnter, shift: lineBreak },
  { key: 'Enter', run: continueMarkup },
  { key: 'Enter', run: lineBreak },
  { key: 'Backspace', run: deleteMarker, shift: deleteCharBackwardStrict, preventDefault: true },
  { key: 'Backspace', run: deleteCharBackwardStrict },
  { mac: 'Ctrl-h', run: deleteCharBackwardStrict },
  ...historyKeymap,
  ...standardKeymap,
]);

/* HTML inside a note is parsed as markdown's default does, minus its closing-tag helper: typing `>` after `<div` would add
   `</div>`, text the operator did not type (§ 4.2). With it off, nothing in the editor adds text on input: no input handler,
   no transaction filter (livePreviewCore.test.ts pins both). */
const noteHtml = html({ matchClosingTags: false, autoCloseTags: false });

/* The note's markdown (§ 3.3): GFM, plus wikilinks, frontmatter kept out of the parse, and fenced code parsed in its
   language (blocks.mjs: only the parsers, so no language adds an input handler either). Pasting a URL stays a paste. Its
   keymap is left out: the two list commands it binds are in `keys` above, where a read-only note is checked. */
const noteMarkdown = frontmatterAware(markdown({
  base: markdownLanguage,
  extensions: [frontmatterBlock, wikiLinks, setextPlain],
  codeLanguages: codeLanguage,
  htmlTagLanguage: noteHtml,
  addKeymap: false,
  pasteURLAsLink: false,
}));

/* A file dropped from the desktop is declined: CodeMirror's own drop handler would read it and insert its whole text, and
   autosave would write that into the note (§ 4.2: the editor adds only what the operator types). Source's textarea takes no
   file drop either. Dropped text (the explorer drags a note's path as text/plain) still goes in. Runs before CodeMirror's. */
export function declineFileDrop(e) {
  if (!e.dataTransfer?.files?.length) return false;
  e.preventDefault();
  return true;
}
const fileDrops = EditorView.domEventHandlers({ drop: declineFileDrop });

/** Everything the editor's state is built with, minus the viewer's hooks. `step(dir)` is ⌥↓/⌥↑'s. */
function liveExtensions({ readOnly = false, save = () => {}, step = () => {} } = {}) {
  return [
    noteMarkdown,
    history(),
    drawSelection(),
    EditorView.lineWrapping,
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
    keys(save, step),
    fileDrops,
    livePreview,
    liveBlocks,
    codeColours,
    taskClicks,
    changeMarks,
    findMarks,
    liveTheme,
  ];
}

/* The editors open now, each with its view, so Edit › Undo/Redo can ask the one holding the focus (`focused()`). */
const open = new Map();

/** The Live Preview editor holding the page's keyboard focus, or null. By the page's own focus, not the window's: a click on
    the menu bar may take the window's focus away while the menu runs, and the editor is still the one the operator was in. */
export function focused() {
  for (const [ed, view] of open) if (view.root.activeElement === view.contentDOM) return ed;
  return null;
}

/** The CodeMirror view behind an open editor's handle, or null: for the smoke's typing budget, which times the view's own
    update from a dispatch. The viewer goes through the handle. */
export function viewOf(handle) {
  return open.get(handle) ?? null;
}

/** The editor's state for `text`, as `create` builds it (tests drive it without a DOM). */
export function liveState(text, opts) {
  return EditorState.create({ doc: text, extensions: liveExtensions(opts) });
}

/**
 * The Live Preview editor in `opts.parent`, holding `opts.text` (LF: the viewer passes `toEditor(file.content)`).
 * `onInput(text)` after every edit the operator makes (never for an outside change), `onSave(text)` on ⌘S, `onBlur(text)`
 * when it loses focus; none of them for a read-only note. `onOpenLink(target, kind)` on a plain click on a link off the
 * cursor's line: kind 'wiki' with the note's name, or 'url' with the address as written; the click neither moves the cursor
 * nor changes the text.
 * The handle gives the viewer what Source's editor does: `value()`, `replaceText(text)`, plus `focus()`, `hasFocus()` and
 * `destroy()`. Creating it dispatches nothing.
 * Parity with Source (§ 3.4): `refreshGutter()` reads `opts.dirtyLines()` (git's hunks, as Source's gutter reads them) into the
 * change bars and the ruler and reports `opts.onChanges(n)`; `stepChange(dir)` (also ⌥↓/⌥↑) scrolls to the next or previous
 * hunk and reports `opts.onStep(i, n)`; `find(q, dir)` returns `{ count, index }` (find.mjs) and `clearFind()` drops its
 * highlights; `undo()` and `redo()` are CodeMirror's history, which holds the operator's edits only. Until `destroy()`, the
 * editor is one `focused()` can answer.
 */
export function create(opts) {
  const readOnly = opts.readOnly === true;
  let poll = null;   // while an outside change is held for an open composition: lands it once the composition ends
  const stop = () => { if (poll) { clearInterval(poll); poll = null; } };
  const hooks = [
    EditorView.updateListener.of((u) => {
      if (!u.docChanged) return;
      for (const tr of u.transactions) if (tr.docChanged) feed.typed(tr.changes);
      if (operatorEdited(u.transactions, readOnly)) opts.onInput(feed.value());
    }),
    EditorView.domEventHandlers({ blur: () => { if (!readOnly) opts.onBlur(feed.value()); } }),
    linkClicks((target, kind) => opts.onOpenLink?.(target, kind)),
  ];
  const save = () => { if (!readOnly) opts.onSave(feed.value()); };
  const step = (dir) => nav.step(dir);
  const view = new EditorView({ parent: opts.parent, state: EditorState.create({ doc: opts.text, extensions: [liveExtensions({ readOnly, save, step }), hooks] }) });
  const feed = new OutsideFeed(view);   // outside changes: at once, or after an open composition (§ 4.1); value() includes a held one
  const nav = changeNav(view, opts);   // the change bars' git data and the stepper (gutter.mjs)
  const handle = {
    value: () => feed.value(),
    /** The text from disk now: applied as the smallest change, out of the undo history, after any open composition. */
    replaceText(text) {
      if (feed.replace(text) && !poll) poll = setInterval(() => { if (feed.land()) stop(); }, 100);
      void nav.refresh();   // the text moved under the bars: git again, as Source's replaceText does
    },
    focus: () => view.focus(),
    hasFocus: () => view.hasFocus,
    refreshGutter() { void nav.refresh(); },
    stepChange: (dir) => nav.step(dir),
    find(q, dir) {
      const r = findStep(view.state, q, dir);
      view.dispatch(r.spec);
      return { count: r.count, index: r.index };
    },
    clearFind() {
      const spec = clearFindSpec(view.state);
      if (spec) view.dispatch(spec);
    },
    undo: () => undo(view),
    redo: () => redo(view),
    /* Closing the tab: a change still held for a composition lands first, so the save still to come (it reads value()) keeps it. */
    destroy() {
      if (view.destroyed) return;
      stop();
      feed.land(true);
      view.destroy();
      open.delete(handle);
    },
  };
  open.set(handle, view);
  return handle;
}
