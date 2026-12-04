/* Which markdown syntax Live Preview hides (RFC live-preview § 3.1, § 3.3): on every line the cursor or selection is not on,
   the markup of headings, emphasis, strong, strikethrough, inline code and links is hidden, a bullet shows as `•` and a
   task's box as a checkbox. The text is never changed; these are ranges the editor decorates.
   A construct not handled yet shows exactly as written, everything inside it included (§ 3.3, § 4.4).
   Pure: no DOM. */
import { syntaxTree } from '@codemirror/language';

/** Not handled yet: shown raw, nothing inside them hidden. */
const RAW = new Set(['Blockquote', 'Table', 'FencedCode', 'CodeBlock', 'HTMLBlock', 'CommentBlock', 'ProcessingInstructionBlock',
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

/* Frontmatter is not rendered yet, so it stays raw: the offset where a `---` block opening the note ends, else 0. Cached per
   document (documents are immutable), since every decoration pass asks. */
const fmEnds = new WeakMap();
function frontmatterEnd(doc) {
  let end = fmEnds.get(doc);
  if (end !== undefined) return end;
  end = 0;
  if (doc.lines > 1 && doc.line(1).text === '---') {
    for (let n = 2; n <= doc.lines; n++) if (doc.line(n).text === '---') { end = doc.line(n).to; break; }
  }
  fmEnds.set(doc, end);
  return end;
}

/**
 * The ranges to hide, in document order: `{ from, to, kind }` with kind 'heading' (`# ` and a closing ` #`), 'mark'
 * (emphasis, strong, strikethrough and inline-code markers), 'link' (`[` and `](url "title")` of an inline link), 'list'
 * (a bullet marker, shown as `•`; numbered markers stay) or 'task' (`- [ ]`, or `[ ]` after a number, shown as a checkbox).
 * Nothing on a line in `activeLines` (1-based numbers). Nested-list indentation is never hidden. Only `ranges` of the
 * document are walked (the editor passes what is on screen).
 */
export function hiddenRanges(state, activeLines, ranges = [{ from: 0, to: state.doc.length }]) {
  const { doc } = state;
  const raw = frontmatterEnd(doc);
  const out = [];
  const add = (from, to, kind) => {
    if (from >= to || from < raw) return;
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

/** A bullet's marker becomes `•`; a task's box (with its bullet) becomes a checkbox. Indentation is not part of either. */
function listItem(item, add) {
  const mark = item.firstChild;
  if (!mark || mark.name !== 'ListMark') return;
  const bullet = item.parent?.name === 'BulletList';
  const box = item.getChild('Task')?.firstChild;
  if (box && box.name === 'TaskMarker') add(bullet ? mark.from : box.from, box.to, 'task');
  else if (bullet) add(mark.from, mark.to, 'list');
}
