/* Link clicks in Live Preview (RFC live-preview § 3.3): off the cursor's lines a link shows as its text, and a plain click
   on it opens it, the way Reading does, through the viewer's `onOpenLink` (renderer/app.js resolves a note and opens a web
   page). The click never reaches the editor: the cursor does not move and nothing is dispatched (§ 4.3). On the cursor's
   line the markdown shows raw, and a click there edits it like any text. */
import { EditorView } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { RAW, activeLinesOf } from './hide.mjs';
import { wikiShown, wikiTarget } from './wikilink.mjs';

/**
 * The clickable links in `ranges`, in document order: `{ from, to, target, kind }`, where [from, to) is the text that shows
 * as the link, and kind is 'wiki' (target: the note's name) or 'url' (target: the address as written). Inline links
 * `[text](url)`, autolinks `<url>`, bare URLs and wikilinks; nothing on a line in `activeLines`, nothing inside a construct
 * shown raw.
 */
export function linkSpans(state, activeLines, ranges = [{ from: 0, to: state.doc.length }]) {
  const { doc } = state;
  const out = [];
  const add = (from, to, target, kind) => {
    if (from >= to || !target) return;
    const line = doc.lineAt(from).number;
    if (line !== doc.lineAt(to).number || activeLines.has(line)) return;
    out.push({ from, to, target, kind });
  };
  const tree = syntaxTree(state);
  for (const r of ranges) {
    tree.iterate({
      from: r.from,
      to: r.to,
      enter(ref) {
        const name = ref.name;
        if (RAW.has(name)) return false;
        if (name === 'WikiLink') {
          const raw = doc.sliceString(ref.from, ref.to);
          const [a, b] = wikiShown(raw);
          add(ref.from + a, ref.from + b, wikiTarget(raw).target, 'wiki');
          return false;
        }
        if (name === 'Link') {
          const marks = ref.node.getChildren('LinkMark'), url = ref.node.getChild('URL');
          if (url && marks.length >= 3 && marks[1].from > marks[0].to) add(marks[0].to, marks[1].from, address(doc, url), 'url');
          return false;
        }
        if (name === 'Autolink') {
          const url = ref.node.getChild('URL');
          if (url) add(url.from, url.to, address(doc, url), 'url');
          return false;
        }
        if (name === 'URL') add(ref.from, ref.to, address(doc, ref), 'url');   // a bare one: a link's own are handled above
        return undefined;
      },
    });
  }
  out.sort((x, y) => x.from - y.from);
  return out.filter((x, i) => i === 0 || x.from >= out[i - 1].to);   // the walks of two ranges can meet on one node
}

/** A link's address as written, without the angle brackets `[x](<a b>)` allows. */
function address(doc, url) {
  return doc.sliceString(url.from, url.to).replace(/^<(.*)>$/, '$1');
}

/** The link whose shown text holds `pos`, or null. */
export function linkAt(state, pos) {
  const line = state.doc.lineAt(pos);
  return linkSpans(state, new Set(), [{ from: line.from, to: line.to }]).find((s) => s.from <= pos && pos < s.to) ?? null;
}

/** The press handler: a plain left press on a link's text (`.cm-lp-link`, index.mjs) opens it through `open(target, kind)`
    and is kept from the editor; the second press of a double click opens nothing more. Anything else is the editor's. */
export function linkHandlers(open) {
  return {
    mousedown(e, view) {
      const target = e.target;
      const mark = target && typeof target.closest === 'function' ? target.closest('.cm-lp-link') : null;
      if (!mark || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
      const pos = view.posAtDOM(mark);
      if (view.hasFocus && activeLinesOf(view.state).has(view.state.doc.lineAt(pos).number)) return false;   // raw there: a click edits
      const hit = linkAt(view.state, pos);
      if (!hit) return false;
      e.preventDefault();
      if (!(e.detail > 1)) open(hit.target, hit.kind);
      return true;
    },
  };
}

/** The editor extension for `linkHandlers(open)`. */
export const linkClicks = (open) => EditorView.domEventHandlers(linkHandlers(open));
