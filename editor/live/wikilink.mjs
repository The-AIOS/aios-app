/* Wikilinks in Live Preview (RFC live-preview § 3.3): `[[target]]`, `[[target|alias]]`, `[[target#heading]]` and the
   combined form parse as one `WikiLink` node, so the editor can hide their brackets off the cursor's line and open them
   on a click. What counts as a wikilink is what Reading's renderer turns into one (renderer/app.js, the `.wikilink`
   replacement): a target is required, the first `#` starts a heading and the first `|` an alias. An embed (`![[x]]`)
   is not one: it stays as written (§ 3.3, second wave). Pure: no DOM. */
import { tags as t } from '@lezer/highlight';

/** Reading's wikilink pattern, kept to one line (a range the editor hides never crosses a line break); matched in place. */
const WIKI = /\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|([^\]\n]+))?\]\]/y;

/** The parts of a wikilink, given as `[[…]]` or as its inner text: each trimmed, as Reading trims; null when absent. */
export function wikiTarget(raw) {
  const inner = raw.startsWith('[[') && raw.endsWith(']]') ? raw.slice(2, -2) : raw;
  const bar = inner.indexOf('|');
  const left = bar < 0 ? inner : inner.slice(0, bar);
  const hash = left.indexOf('#');
  const part = (s) => s.trim() || null;
  return {
    target: (hash < 0 ? left : left.slice(0, hash)).trim(),
    heading: hash < 0 ? null : part(left.slice(hash + 1)),
    alias: bar < 0 ? null : part(inner.slice(bar + 1)),
  };
}

/** Where the text Reading shows for the wikilink `raw` (`[[…]]`) sits in it, as [start, end]: the alias, else the target. */
export function wikiShown(raw) {
  const inner = raw.slice(2, -2);
  const bar = inner.indexOf('|');
  if (bar >= 0) return [2 + bar + 1, raw.length - 2];
  const hash = inner.indexOf('#');
  return [2, hash >= 0 ? 2 + hash : raw.length - 2];
}

/** The Lezer markdown extension: a `WikiLink` node (styled as a link) with a `WikiLinkMark` on each pair of brackets. */
export const wikiLinks = {
  defineNodes: [{ name: 'WikiLink', style: t.link }, { name: 'WikiLinkMark', style: t.processingInstruction }],
  parseInline: [{
    name: 'WikiLink',
    before: 'Link',
    parse(cx, next, pos) {
      if (next !== 91 /* [ */ || cx.char(pos + 1) !== 91 || cx.char(pos - 1) === 33 /* ! an embed */) return -1;
      WIKI.lastIndex = pos - cx.offset;
      const m = WIKI.exec(cx.text);
      if (!m) return -1;
      const end = pos + m[0].length;
      return cx.addElement(cx.elt('WikiLink', pos, end, [cx.elt('WikiLinkMark', pos, pos + 2), cx.elt('WikiLinkMark', end - 2, end)]));
    },
  }],
};
