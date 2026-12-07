/* How Live Preview looks: the Reading view's measures (`.mdview` in renderer/theme.css) inside the editor, so switching modes
   does not feel like another app (RFC live-preview § 5). Colours come only from theme.css's variables, so the dark and the
   light theme both follow. */
import { Compartment } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { styleTags, tags as t } from '@lezer/highlight';

const look = EditorView.theme({
  '&': { height: '100%', color: 'var(--ink)', backgroundColor: 'transparent', fontSize: 'calc(14.5px * var(--edzoom))' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font)', lineHeight: '1.7' },
  '.cm-content': { maxWidth: 'calc(740px * var(--edzoom) + 64px)', margin: '0 auto', padding: '28px 32px 80px', caretColor: 'var(--accent)' },   // .mdview's 740px column; here the padding is inside the width
  '.cm-line': { padding: '0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
    { backgroundColor: 'color-mix(in srgb, var(--accent) 28%, transparent)' },
  '.cm-lp-bullet': { color: 'var(--subtle)' },
  '.cm-lp-task': { accentColor: 'var(--accent)', width: '14px', height: '14px', margin: '0 6px 0 0', verticalAlign: '-2px', cursor: 'pointer' },
  '.cm-lp-task:disabled': { cursor: 'not-allowed' },
  /* Links off the cursor's line: a click opens them (links.mjs), so they look it, whatever marks their text carries. */
  '.cm-lp-link, .cm-lp-link *': { color: 'var(--accent-ink)', cursor: 'pointer' },
  '.cm-lp-link:hover': { textDecoration: 'underline' },
  /* Inline code and raw frontmatter; inside a code block the line itself is already code-sized. */
  '.cm-lp-mono': { fontFamily: 'var(--mono)', fontSize: '.86em' },
  '.cm-line.cm-lp-code': { backgroundColor: 'var(--md-pre-bg)', fontFamily: 'var(--mono)', fontSize: '.86em', padding: '0 15px' },
  '.cm-lp-code .cm-lp-mono': { fontSize: '1em' },
  /* Code tokens in a rendered fenced block (code.mjs gives these classes there and nowhere else): Reading's .hljs hues. */
  '.cm-lp-c-comment': { color: 'var(--subtle)', fontStyle: 'italic' },
  '.cm-lp-c-keyword': { color: 'var(--accent-ink)' },
  '.cm-lp-c-string': { color: 'var(--code-string)' },
  '.cm-lp-c-number': { color: 'var(--code-number)' },
  '.cm-lp-c-title': { color: 'var(--code-title)' },
  '.cm-lp-c-variable': { color: 'var(--code-variable)' },
  '.cm-lp-c-deletion': { color: 'var(--code-deletion)' },
  /* Tables and frontmatter chips (blocks.mjs, frontmatter.mjs), at Reading's measures (.mdview table, .mdprop). */
  '.cm-lp-table': { overflowX: 'auto', padding: '6px 0', cursor: 'text' },
  '.cm-lp-table table': { borderCollapse: 'collapse', width: '100%' },
  '.cm-lp-table th, .cm-lp-table td': { border: '1px solid var(--line-strong)', padding: '6px 11px', fontSize: '13px', lineHeight: '1.5', textAlign: 'left', whiteSpace: 'pre-wrap' },
  '.cm-lp-table th': { backgroundColor: 'var(--surface-2)' },
  '.cm-lp-props': { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '6px', padding: '0 0 14px', cursor: 'text' },
  '.cm-lp-prop': { backgroundColor: 'var(--surface-2)', border: '1px solid var(--line)', color: 'var(--subtle)', borderRadius: '6px',
                   padding: '2px 9px', fontSize: '11px', fontFamily: 'var(--mono)', lineHeight: '1.5', whiteSpace: 'pre-wrap' },
  /* The uncommitted-change bars (gutter.mjs): Source's 3px column at the left edge (.dirtymark), and no other gutter chrome.
     The ruler at the right is Source's own .codeoverview. */
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none' },
  '.cm-lp-changes': { width: '3px' },
  '.cm-lp-chg': { width: '3px', height: '100%', borderRadius: '2px', backgroundColor: 'var(--accent)', opacity: '.85' },
  /* Find (find.mjs): the find bar's colours over Reading and Source (::highlight(aios-find) in theme.css). */
  '.cm-lp-find': { backgroundColor: 'var(--find-hit)' },
  '.cm-lp-find-cur': { backgroundColor: 'var(--find-cur)', color: 'var(--find-cur-ink)' },
});

/* A setext heading (text underlined with === or ---) is not rendered yet: hide.mjs leaves its underline raw, so its text is not
   sized as a heading either (§ 3.3: plain markdown, never half-rendered). The markdown parser tags it heading1 or heading2;
   this rule for the same nodes is added after it, so it wins, and nothing below styles plain content. */
export const setextPlain = { props: [styleTags({ 'SetextHeading1/... SetextHeading2/...': t.content })] };

/* Headings at Reading's sizes (ATX ones: setext ones stay plain, above); the markup shown on the cursor's line is quiet. No code colours here: a global style would
   colour inline HTML, comments and link titles too, which are not rendered yet (code.mjs colours fenced code only). */
const marks = HighlightStyle.define([
  { tag: t.heading1, fontSize: '1.65em', fontWeight: '700' },
  { tag: t.heading2, fontSize: '1.3em', fontWeight: '700' },
  { tag: t.heading3, fontSize: '1.17em', fontWeight: '700' },
  { tag: t.heading4, fontWeight: '700' },
  { tag: t.heading5, fontSize: '.83em', fontWeight: '700' },
  { tag: t.heading6, fontSize: '.67em', fontWeight: '700' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.link, color: 'var(--accent-ink)' },
  { tag: t.url, color: 'var(--subtle)' },
  { tag: t.monospace, class: 'cm-lp-mono' },
  { tag: [t.processingInstruction, t.contentSeparator], color: 'var(--faint)' },
  { tag: t.quote, color: 'var(--subtle)' },
]);

/* The editor zoom (⌘+ / ⌘− / ⌘⇧0 set --edzoom on the page) restyles the text without telling CodeMirror, which measures its
   lines again only when it is reconfigured or its own box changes size; on a note shorter than the pane neither happens, so
   its line heights, and the change bars drawn from them, kept the old size. A box one em wide beside the text resizes with
   it, and when it does, an empty theme swapped into a compartment is CodeMirror's public way to have the lines measured
   again. Nothing is dispatched until the size actually changes. */
const measures = new Compartment();
const swaps = [EditorView.theme({}), EditorView.theme({})];
const followZoom = ViewPlugin.fromClass(class {
  constructor(view) {
    this.em = document.createElement('div');
    this.em.setAttribute('aria-hidden', 'true');
    this.em.style.cssText = 'position: absolute; top: 0; left: 0; width: 1em; height: 0; visibility: hidden; pointer-events: none';
    view.dom.appendChild(this.em);
    this.width = 0;
    this.swap = 0;
    this.watch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
      const w = this.em.getBoundingClientRect().width;
      if (this.width && w && w !== this.width && !view.destroyed) view.dispatch({ effects: measures.reconfigure(swaps[this.swap ^= 1]) });
      if (w) this.width = w;
    }) : null;
    this.watch?.observe(this.em);
  }
  destroy() { this.watch?.disconnect(); this.em.remove(); }
});

export const liveTheme = [look, syntaxHighlighting(marks), measures.of(swaps[0]), followZoom];
