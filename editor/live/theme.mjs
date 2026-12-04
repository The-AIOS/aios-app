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
  /* Links off the cursor's line: a click opens them (links.mjs), so they look it, whatever marks their text carries. */
  '.cm-lp-link, .cm-lp-link *': { color: 'var(--accent-ink)', cursor: 'pointer' },
  '.cm-lp-link:hover': { textDecoration: 'underline' },
  /* Inline code and raw frontmatter; inside a code block the line itself is already code-sized. */
  '.cm-lp-mono': { fontFamily: 'var(--mono)', fontSize: '.86em' },
  '.cm-line.cm-lp-code': { backgroundColor: 'var(--md-pre-bg)', fontFamily: 'var(--mono)', fontSize: '.86em', padding: '0 15px' },
  '.cm-lp-code .cm-lp-mono': { fontSize: '1em' },
  /* Tables and frontmatter chips (blocks.mjs, frontmatter.mjs), at Reading's measures (.mdview table, .mdprop). */
  '.cm-lp-table': { overflowX: 'auto', padding: '6px 0', cursor: 'text' },
  '.cm-lp-table table': { borderCollapse: 'collapse', width: '100%' },
  '.cm-lp-table th, .cm-lp-table td': { border: '1px solid var(--line-strong)', padding: '6px 11px', fontSize: '13px', lineHeight: '1.5', textAlign: 'left', whiteSpace: 'pre-wrap' },
  '.cm-lp-table th': { backgroundColor: 'var(--surface-2)' },
  '.cm-lp-props': { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '6px', padding: '0 0 14px', cursor: 'text' },
  '.cm-lp-prop': { backgroundColor: 'var(--surface-2)', border: '1px solid var(--line)', color: 'var(--subtle)', borderRadius: '6px',
                   padding: '2px 9px', fontSize: '11px', fontFamily: 'var(--mono)', lineHeight: '1.5', whiteSpace: 'pre-wrap' },
});

/* Headings at Reading's sizes; the markup shown on the cursor's line is quiet. Code in a fenced block takes the palette of
   Reading's highlighted code (the .hljs rules), through theme.css's --code-* tokens. */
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
  { tag: t.comment, color: 'var(--subtle)', fontStyle: 'italic' },
  { tag: [t.keyword, t.bool, t.null, t.self, t.tagName], color: 'var(--accent-ink)' },   // not t.atom: a task's raw [ ] is one
  { tag: [t.string, t.attributeName, t.inserted], color: 'var(--code-string)' },
  { tag: [t.number, t.meta, t.standard(t.variableName)], color: 'var(--code-number)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.typeName, t.className, t.namespace], color: 'var(--code-title)' },
  { tag: [t.regexp, t.special(t.variableName)], color: 'var(--code-variable)' },
  { tag: t.deleted, color: 'var(--code-deletion)' },
]);

export const liveTheme = [look, syntaxHighlighting(marks)];
