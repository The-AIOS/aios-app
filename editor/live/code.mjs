/* Colours for code (RFC live-preview § 3.3): the tokens of a fenced block Live Preview renders (blocks.mjs) take the
   .hljs hues Source and the chat view colour code with (Reading leaves code uncoloured), and nothing else does. Inline
   HTML, HTML blocks, HTML comments and link titles carry the same syntax tags (a tag name, an attribute, a string, a
   comment), but they are not rendered yet, so they look exactly as in Source: uncoloured (§ 4.4). So this is a
   highlighter of its own, run over those blocks only, not a global style. */
import { Decoration, ViewPlugin } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { highlightTree, tagHighlighter, tags as t } from '@lezer/highlight';
import { renderedCode } from './blocks.mjs';

/** Each code token's class, coloured in theme.mjs through theme.css's --code-* tokens (the .hljs hues). */
export const codePalette = tagHighlighter([
  { tag: t.comment, class: 'cm-lp-c-comment' },
  { tag: [t.keyword, t.bool, t.null, t.self, t.tagName], class: 'cm-lp-c-keyword' },
  { tag: [t.string, t.attributeName, t.inserted], class: 'cm-lp-c-string' },
  { tag: [t.number, t.meta, t.standard(t.variableName)], class: 'cm-lp-c-number' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.typeName, t.className, t.namespace], class: 'cm-lp-c-title' },
  { tag: [t.regexp, t.special(t.variableName)], class: 'cm-lp-c-variable' },
  { tag: t.deleted, class: 'cm-lp-c-deletion' },
]);

/** The coloured tokens in `ranges`, `{ from, to, cls }` in document order: only inside the fenced blocks rendered as code. */
export function codeTokens(state, ranges = [{ from: 0, to: state.doc.length }]) {
  const tree = syntaxTree(state);
  const out = [];
  for (const block of renderedCode(state)) {
    for (const r of ranges) {
      const from = Math.max(block.from, r.from), to = Math.min(block.to, r.to);
      if (from < to) highlightTree(tree, codePalette, (a, b, cls) => { out.push({ from: a, to: b, cls }); }, from, to);
    }
  }
  return out.sort((x, y) => x.from - y.from);
}

const marks = new Map();
const markFor = (cls) => {
  let m = marks.get(cls);
  if (!m) marks.set(cls, (m = Decoration.mark({ class: cls })));
  return m;
};
const build = (view) => Decoration.set(codeTokens(view.state, view.visibleRanges).map((x) => markFor(x.cls).range(x.from, x.to)), true);

/** The editor extension: what is on screen of the rendered code blocks, coloured. */
export const codeColours = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = build(view); }
  update(u) {
    if (u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state) || renderedCode(u.startState) !== renderedCode(u.state)) {
      this.decorations = build(u.view);
    }
  }
}, { decorations: (v) => v.decorations });
