/* Which markdown syntax Live Preview hides (RFC live-preview § 3.1, § 3.3): on every line the cursor or selection is not on,
   the markup of headings, emphasis, strong, strikethrough, inline code, links and wikilinks is hidden, a bullet shows as
   `•` and a task's box as a checkbox. The text is never changed; these are ranges the editor decorates.
   A construct not handled yet shows exactly as written, everything inside it included (§ 3.3, § 4.4). Tables, frontmatter
   and fenced code are rendered as blocks (blocks.mjs); inside them nothing is hidden inline. Frontmatter is not markdown at
   all: the parser keeps it out (frontmatter.mjs), so nothing in it is ever a heading or a rule.
   Pure: no DOM. */
import { syntaxTree } from '@codemirror/language';
import { wikiShown } from './wikilink.mjs';

/** Not handled inline: shown raw, nothing inside them hidden. */
export const RAW = new Set(['Blockquote', 'Table', 'FencedCode', 'CodeBlock', 'HTMLBlock', 'CommentBlock', 'ProcessingInstructionBlock',
  'LinkReference', 'Image', 'SetextHeading1', 'SetextHeading2']);

/** The lines (1-based numbers) any selection range touches: their markup shows raw. */
export function activeLinesOf(state) {
  const lines = new Set();
  for (const r of state.selection.ranges) {
    const last = state.doc.lineAt(r.to).number;
    for (let n = state.doc.lineAt(r.from).number; n <= last; n++) lines.add(n);
  }
  return lines;
}

/**
 * The ranges to hide, in document order: `{ from, to, kind }` with kind 'heading' (`# ` and a closing ` #`), 'mark'
 * (emphasis, strong, strikethrough and inline-code markers), 'link' (`[` and `](url "title")` of an inline link; a
 * wikilink's brackets, and the target or heading its shown text leaves out), 'list'
 * (a bullet marker, shown as `•`; numbered markers stay) or 'task' (`- [ ]`, or `[ ]` after a number, shown as a checkbox).
 * Nothing on a line in `activeLines` (1-based numbers). Nested-list indentation is never hidden. Only `ranges` of the
 * document are walked (the editor passes what is on screen).
 */
export function hiddenRanges(state, activeLines, ranges = [{ from: 0, to: state.doc.length }]) {
  const { doc } = state;
  const out = [];
  const add = (from, to, kind) => {
    if (from >= to) return;
    const line = doc.lineAt(from).number;
    if (line !== doc.lineAt(to).number || activeLines.has(line)) return;   // never across a line break, never on an active line
    out.push({ from, to, kind });
  };
  const tree = syntaxTree(state);
  for (const r of ranges) {
    tree.iterate({
      from: r.from,
      to: r.to,
      enter(ref) {
        const name = ref.name;
        if (RAW.has(name)) return false;
        if (name === 'EmphasisMark' || name === 'StrikethroughMark') add(ref.from, ref.to, 'mark');
        else if (name === 'CodeMark') { if (ref.node.parent?.name === 'InlineCode') add(ref.from, ref.to, 'mark'); }
        else if (name === 'HeaderMark') heading(ref.node, doc, add);
        else if (name === 'Link') link(ref.node, add);
        else if (name === 'WikiLink') { wikiLink(ref.node, doc, add); return false; }
        else if (name === 'ListItem') listItem(ref.node, add);
      },
    });
  }
  out.sort((x, y) => x.from - y.from);
  return out.filter((x, i) => i === 0 || x.from >= out[i - 1].to);   // the walks of two ranges can meet on one node
}

/** `# ` before an ATX heading's text, and ` #…` after it when the heading closes with one. */
function heading(mark, doc, add) {
  const h = mark.parent;
  if (!h || !/^ATXHeading[1-6]$/.test(h.name)) return;
  if (h.firstChild && h.firstChild.from === mark.from) {
    const gap = /^[ \t]*/.exec(doc.sliceString(mark.to, h.to))[0].length;
    add(mark.from, mark.to + gap, 'heading');
  } else {
    const gap = /[ \t]*$/.exec(doc.sliceString(h.from, mark.from))[0].length;
    add(mark.from - gap, mark.to, 'heading');
  }
}

/** An inline link `[text](url)`: `[` and `](url "title")`. A reference, a bare `[x]` or `[[x]]` is not one: shown raw. */
function link(node, add) {
  const marks = node.getChildren('LinkMark');
  if (!node.getChild('URL') || marks.length < 3 || marks[1].from <= marks[0].to) return;   // no URL, or no text to show
  add(marks[0].from, marks[0].to, 'link');
  add(marks[1].from, node.to, 'link');
}

/** A wikilink shows what Reading shows, its alias or else its target: the rest of it is hidden. */
function wikiLink(node, doc, add) {
  const [a, b] = wikiShown(doc.sliceString(node.from, node.to));
  add(node.from, node.from + a, 'link');
  add(node.from + b, node.to, 'link');
}

/** A bullet's marker becomes `•`; a task's box (with its bullet) becomes a checkbox. Indentation is not part of either. */
function listItem(item, add) {
  const mark = item.firstChild;
  if (!mark || mark.name !== 'ListMark') return;
  const bullet = item.parent?.name === 'BulletList';
  const box = item.getChild('Task')?.firstChild;
  if (box && box.name === 'TaskMarker') add(bullet ? mark.from : box.from, box.to, 'task');
  else if (bullet) add(mark.from, mark.to, 'list');
}
