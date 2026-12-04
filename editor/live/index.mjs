/* Live Preview editor: bundled by scripts/build-editor.mjs into renderer/vendor/cm-live.js as `window.AiosLive`.
   RFC live-preview § 4.2: the editor holds the note's markdown text and only decorates it. There is no serialisation step:
   what is saved is the text, exactly as typed, through the viewer's own save chain (§ 4.1). */
import { EditorState } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, drawSelection, keymap } from '@codemirror/view';
import { deleteCharBackwardStrict, history, historyKeymap, insertNewline, standardKeymap } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { html } from '@codemirror/lang-html';
import { activeLinesOf, hiddenRanges } from './hide.mjs';
import { TaskWidget, taskClicks } from './tasks.mjs';
import { OutsideFeed, operatorEdited } from './external.mjs';
import { wikiLinks } from './wikilink.mjs';
import { frontmatterAware, frontmatterBlock } from './frontmatter.mjs';
import { codeLanguage, liveBlocks } from './blocks.mjs';
import { codeColours } from './code.mjs';
import { linkClicks, linkSpans } from './links.mjs';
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

/* HTML inside a note is parsed as markdown's default does, minus its closing-tag helper: typing `>` after `<div` would add
   `</div>`, text the operator did not type (§ 4.2). With it off, nothing in the editor adds text on input: no input handler,
   no transaction filter (livePreviewCore.test.ts pins both). */
const noteHtml = html({ matchClosingTags: false, autoCloseTags: false });

/* The note's markdown (§ 3.3): GFM, plus wikilinks, frontmatter kept out of the parse, and fenced code parsed in its
   language (blocks.mjs: only the parsers, so no language adds an input handler either). Pasting a URL stays a paste. */
const noteMarkdown = frontmatterAware(markdown({
  base: markdownLanguage,
  extensions: [frontmatterBlock, wikiLinks],
  codeLanguages: codeLanguage,
  htmlTagLanguage: noteHtml,
  addKeymap: false,
  pasteURLAsLink: false,
}));

/** Everything the editor's state is built with, minus the viewer's hooks. */
function liveExtensions({ readOnly = false, save = () => {} } = {}) {
  return [
    noteMarkdown,
    history(),
    drawSelection(),
    EditorView.lineWrapping,
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
    keys(save),
    livePreview,
    liveBlocks,
    codeColours,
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
 * when it loses focus; none of them for a read-only note. `onOpenLink(target, kind)` on a plain click on a link off the
 * cursor's line: kind 'wiki' with the note's name, or 'url' with the address as written; the click neither moves the cursor
 * nor changes the text.
 * The handle gives the viewer what Source's editor does: `value()`, `replaceText(text)`, plus `focus()`, `hasFocus()` and
 * `destroy()`. Creating it dispatches nothing.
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
  const view = new EditorView({ parent: opts.parent, state: EditorState.create({ doc: opts.text, extensions: [liveExtensions({ readOnly, save }), hooks] }) });
  const feed = new OutsideFeed(view);   // outside changes: at once, or after an open composition (§ 4.1); value() includes a held one
  return {
    value: () => feed.value(),
    /** The text from disk now: applied as the smallest change, out of the undo history, after any open composition. */
    replaceText(text) {
      if (feed.replace(text) && !poll) poll = setInterval(() => { if (feed.land()) stop(); }, 100);
    },
    focus: () => view.focus(),
    hasFocus: () => view.hasFocus,
    /* Closing the tab: a change still held for a composition lands first, so the save still to come (it reads value()) keeps it. */
    destroy() {
      if (view.destroyed) return;
      stop();
      feed.land(true);
      view.destroy();
    },
  };
}
