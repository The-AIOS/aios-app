/* Live Preview editor: bundled by scripts/build-editor.mjs into renderer/vendor/cm-live.js as `window.AiosLive`.
   RFC live-preview § 4.2: the editor holds the note's markdown text and only decorates it. There is no serialisation step:
   what is saved is the text, exactly as typed, through the viewer's own save chain (§ 4.1). */
import { ChangeSet, EditorState, RangeSetBuilder } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, drawSelection, keymap } from '@codemirror/view';
import { deleteCharBackwardStrict, history, historyKeymap, insertNewline, standardKeymap } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { activeLinesOf, hiddenRanges } from './hide.mjs';
import { TaskWidget, taskClicks } from './tasks.mjs';
import { ExternalQueue, fromOutside, heldChanges, outsideSpec, outsideUpdate } from './external.mjs';
import { liveTheme } from './theme.mjs';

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

/* Only what is on screen is walked. Unfocused, no line is the cursor's, so every line shows rendered. */
function decorations(view) {
  const { state } = view;
  const active = view.hasFocus ? activeLinesOf(state) : new Set();
  const b = new RangeSetBuilder();
  for (const r of hiddenRanges(state, active, view.visibleRanges)) {
    if (r.kind === 'list') b.add(r.from, r.to, bullet);
    else if (r.kind === 'task') b.add(r.from, r.to, Decoration.replace({ widget: new TaskWidget(/[xX]/.test(state.doc.sliceString(r.to - 2, r.to - 1)), state.readOnly) }));
    else b.add(r.from, r.to, hidden);
  }
  return b.finish();
}

const livePreview = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = decorations(view); }
  update(u) {
    if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = decorations(u.view);
  }
}, { decorations: (p) => p.decorations });

/* Keys write what they say, as Source's textarea does: Enter is a line break and Backspace one character. CodeMirror's own
   Enter adds indentation and drops a blank line's spaces, its Backspace deletes a whole indent unit, and the markdown keymap
   continues list markup: all text the operator did not type (§ 4.2). ⌥↑/⌥↓ stay free; in Source they step through changes. */
const keys = (save) => keymap.of([
  { key: 'Mod-s', run: () => { save(); return true; }, preventDefault: true },
  { key: 'Enter', run: insertNewline, shift: insertNewline },
  { key: 'Backspace', run: deleteCharBackwardStrict, shift: deleteCharBackwardStrict, preventDefault: true },
  { mac: 'Ctrl-h', run: deleteCharBackwardStrict },
  ...historyKeymap,
  ...standardKeymap,
]);

/** Everything the editor's state is built with, minus the viewer's hooks. Pasting a URL stays a paste (no link is made). */
function liveExtensions({ readOnly = false, save = () => {} } = {}) {
  return [
    markdown({ base: markdownLanguage, addKeymap: false, pasteURLAsLink: false }),
    history(),
    drawSelection(),
    EditorView.lineWrapping,
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
    keys(save),
    livePreview,
    taskClicks,
    liveTheme,
  ];
}

/** The editor's state for `text`, as `create` builds it (tests drive it without a DOM). */
export function liveState(text, opts) {
  return EditorState.create({ doc: text, extensions: liveExtensions(opts) });
}

/**
 * The Live Preview editor in `opts.parent`, holding `opts.text` (LF: the viewer passes `toEditor(file.content)`).
 * `onInput(text)` after every edit the operator makes (never for an outside change), `onSave(text)` on ⌘S, `onBlur(text)`
 * when it loses focus; none of them for a read-only note. `onOpenLink(target, kind)` is declared for link clicks.
 * The handle gives the viewer what Source's editor does: `value()`, `replaceText(text)`, plus `focus()`, `hasFocus()` and
 * `destroy()`. Creating it dispatches nothing.
 */
export function create(opts) {
  const readOnly = opts.readOnly === true;
  /* An outside change that arrives while an IME composition is open waits for it to end (§ 4.1). `held.base` is the text it
     was offered against and `held.typed` what the operator changed since, so it lands past what they composed, and
     `value()` already includes it: what the viewer saves meanwhile never drops it. */
  const queue = new ExternalQueue();
  let held = null;
  let poll = null;
  let view = null;
  const value = () => (held ? heldChanges(held.base, queue.held, held.typed).apply(view.state.doc) : view.state.doc).toString();
  const unhold = () => { held = null; if (poll) { clearInterval(poll); poll = null; } };
  const land = () => {
    if (!held || view.compositionStarted) return;
    const changes = heldChanges(held.base, queue.flush(), held.typed);
    unhold();
    view.dispatch(outsideSpec(changes));
  };
  const hooks = [
    EditorView.updateListener.of((u) => {
      if (!u.docChanged) return;
      if (held) for (const tr of u.transactions) if (tr.docChanged) held.typed = held.typed.compose(tr.changes);
      if (!readOnly && u.transactions.some((tr) => tr.docChanged && !tr.annotation(fromOutside))) opts.onInput(value());
    }),
    EditorView.domEventHandlers({ blur: () => { if (!readOnly) opts.onBlur(value()); } }),
  ];
  const save = () => { if (!readOnly) opts.onSave(value()); };
  view = new EditorView({ parent: opts.parent, state: EditorState.create({ doc: opts.text, extensions: [liveExtensions({ readOnly, save }), hooks] }) });
  return {
    value,
    /** The text from disk now: applied as the smallest change, out of the undo history, after any open composition. */
    replaceText(text) {
      const now = queue.offer(text, view.compositionStarted);
      if (now === null) {
        held = { base: view.state.doc, typed: ChangeSet.empty(view.state.doc.length) };
        if (!poll) poll = setInterval(land, 100);
        return;
      }
      unhold();
      const spec = outsideUpdate(view.state, now);
      if (spec) view.dispatch(spec);
    },
    focus: () => view.focus(),
    hasFocus: () => view.hasFocus,
    destroy() { unhold(); view.destroy(); },
  };
}
