/* How Live Preview looks: the Reading view's measures (`.mdview` in renderer/theme.css) inside the editor, so switching modes
   does not feel like another app (RFC live-preview § 5). Colours come only from theme.css's variables, so the dark and the
   light theme both follow. */
import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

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
});

/* Headings at Reading's sizes; the markup shown on the cursor's line is quiet. */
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
  { tag: t.monospace, fontFamily: 'var(--mono)', fontSize: '.86em' },
  { tag: [t.processingInstruction, t.contentSeparator], color: 'var(--faint)' },
  { tag: t.quote, color: 'var(--subtle)' },
]);

export const liveTheme = [look, syntaxHighlighting(marks)];
