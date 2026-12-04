/* An outside change (an agent's write, or the merge a save brought back) arriving in the Live Preview editor.
   RFC live-preview § 4.3: it lands as the smallest change, so CodeMirror maps the caret and selection through it and they
   stay on their text, and it stays out of the operator's undo history. § 4.1: nothing is applied under an IME composition.
   Pure: no DOM. */
import { Annotation, ChangeSet, EditorSelection, Transaction } from '@codemirror/state';

/** Above this many cells the line diff is not attempted (the same bound as src/core/saveMerge.ts). */
const DIFF_CELLS_MAX = 4_000_000;

/** The hunks that turn `a` into `b`: lines [start, end) of `a` become `lines`. The shape of saveMerge.ts's `hunks`. */
function hunks(a, b) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const x = a.slice(pre, a.length - suf);
  const y = b.slice(pre, b.length - suf);
  if (!x.length && !y.length) return [];
  if (!x.length || !y.length) return [{ start: pre, end: pre + x.length, lines: y }];
  if (x.length * y.length > DIFF_CELLS_MAX) return null;
  const n = x.length, m = y.length;
  const L = [];
  for (let i = 0; i <= n; i++) L.push(new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0, j = 0, cur = null;
  const flush = () => { if (cur) { out.push(cur); cur = null; } };
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) { flush(); i++; j++; continue; }
    if (!cur) cur = { start: pre + i, end: pre + i, lines: [] };
    if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) { cur.lines.push(y[j]); j++; }
    else { i++; cur.end = pre + i; }
  }
  flush();
  return out;
}

const isHigh = (c) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c) => c >= 0xdc00 && c <= 0xdfff;

/** `from`'s text `was` becomes `now`, trimmed to what differs, never splitting a surrogate pair. */
function trimmed(from, was, now) {
  const max = Math.min(was.length, now.length);
  let p = 0;
  while (p < max && was.charCodeAt(p) === now.charCodeAt(p)) p++;
  if (p > 0 && isHigh(was.charCodeAt(p - 1))) p--;
  let s = 0;
  while (s < max - p && was.charCodeAt(was.length - 1 - s) === now.charCodeAt(now.length - 1 - s)) s++;
  if (s > 0 && isLow(was.charCodeAt(was.length - s))) s--;
  return { from: from + p, to: from + was.length - s, insert: now.slice(p, now.length - s) };
}

/**
 * The changes that turn `oldText` into `newText`, one per hunk of a line diff, each trimmed to its own common prefix and
 * suffix: a caret on a line no hunk touches maps through unmoved, and one on a changed line keeps its column when the
 * change is elsewhere on it. Too big to diff: one span, trimmed the same way.
 */
export function externalChanges(oldText, newText) {
  if (oldText === newText) return [];
  const a = oldText.split('\n'), b = newText.split('\n');
  const hs = hunks(a, b);
  if (!hs) return [trimmed(0, oldText, newText)];
  const off = [0];   // where each old line starts; off[a.length] is one past the end
  for (let k = 0; k < a.length; k++) off.push(off[k] + a[k].length + 1);
  const out = [];
  for (const { start, end, lines } of hs) {
    let c;
    if (start === end) {   // lines added: after the end of the line above, so a caret at either edge of a line stays on it
      c = start > 0 ? { from: off[start] - 1, to: off[start] - 1, insert: '\n' + lines.join('\n') } : { from: 0, to: 0, insert: lines.join('\n') + '\n' };
    } else if (!lines.length) {   // lines removed, with one line break next to them
      c = end < a.length ? { from: off[start], to: off[end], insert: '' } : { from: Math.max(0, off[start] - 1), to: oldText.length, insert: '' };
    } else {
      c = { from: off[start], to: off[end] - 1, insert: lines.join('\n') };
    }
    c = trimmed(c.from, oldText.slice(c.from, c.to), c.insert);
    if (c.from !== c.to || c.insert) out.push(c);
  }
  return out;
}

/** Marks a transaction as an outside change: the editor does not report it as the operator's input. */
export const fromOutside = Annotation.define();

/* Lines added at the very top go in at 0, where a caret at the start of the first line also sits, and CodeMirror keeps a
   caret before text inserted at it: that caret would end up on the new lines. It goes past them instead, staying on its line.
   Null when no caret needs it (then CodeMirror maps the selection as usual). */
function selectionThrough(selection, changes) {
  let top = false;
  changes.iterChanges((fromA, toA, _fromB, _toB, text) => {
    if (fromA === 0 && toA === 0 && text.length && text.sliceString(text.length - 1) === '\n') top = true;
  });
  if (!top || !selection.ranges.some((r) => r.empty && r.head === 0)) return null;
  return EditorSelection.create(selection.ranges.map((r) => (r.empty && r.head === 0 ? EditorSelection.cursor(changes.mapPos(0, 1)) : r.map(changes))), selection.mainIndex);
}

/** An outside change to `state` as a transaction: out of the undo history, marked as not typed, the carets kept on their lines. */
export function outsideSpec(state, changes) {
  const set = changes instanceof ChangeSet ? changes : state.changes(changes);
  const selection = selectionThrough(state.selection, set);
  return { changes: set, ...(selection ? { selection } : {}), annotations: [Transaction.addToHistory.of(false), fromOutside.of(true)] };
}

/** The transaction that shows `text` in the editor: the smallest changes from what it holds, or null when equal. */
export function outsideUpdate(state, text) {
  const changes = externalChanges(state.doc.toString(), text);
  return changes.length ? outsideSpec(state, changes) : null;
}

/** Whether these transactions hold an edit the operator made, which the viewer saves: never an outside change, never on a read-only note. */
export const operatorEdited = (transactions, readOnly) => !readOnly && transactions.some((tr) => tr.docChanged && !tr.annotation(fromOutside));

/**
 * A held change as changes to the editor's text now: `text` was offered when the editor held `base`, and `typed` is what
 * the operator changed since (a composition), so the held change is moved past it and what they typed is kept.
 */
export function heldChanges(base, text, typed) {
  return ChangeSet.of(externalChanges(base.toString(), text), base.length).map(typed);
}

/** While an IME composition is open, outside changes wait: the latest is held and applied when it ends. */
export class ExternalQueue {
  constructor() { this.held = null; }
  /** The text to apply now, or null when it is held because a composition is open. */
  offer(text, composing) {
    if (composing) { this.held = text; return null; }
    this.held = null;
    return text;
  }
  /** At composition end: the held text, once, or null. */
  flush() {
    const text = this.held;
    this.held = null;
    return text;
  }
}

/**
 * The outside changes of one editor (§ 4.1, § 4.3): shown at once as the smallest change, or, while an IME composition is
 * open, held and landed once it ends, past what was composed meanwhile. It reads only the view's `state`, `dispatch`,
 * `compositionStarted` and `destroyed`, so it runs without a DOM.
 */
export class OutsideFeed {
  constructor(view) {
    this.view = view;
    this.queue = new ExternalQueue();
    this.held = null;   // { base, typed }: the text a held change was offered against, and what the operator changed since
  }

  /** The editor's text with a held change in it: what the viewer saves meanwhile never drops it. */
  value() {
    const { doc } = this.view.state;
    return (this.held ? heldChanges(this.held.base, this.queue.held, this.held.typed).apply(doc) : doc).toString();
  }

  /** The changes of each transaction that changed the text: a held change moves past them. */
  typed(changes) {
    if (this.held) this.held.typed = this.held.typed.compose(changes);
  }

  /** Shows `text`. True when it is held for an open composition: the caller then calls `land()` until it returns true. */
  replace(text) {
    const { view } = this;
    const now = this.queue.offer(text, !view.destroyed && view.compositionStarted);   // a closed editor has no composition to wait for
    if (now === null) {
      this.held = { base: view.state.doc, typed: ChangeSet.empty(view.state.doc.length) };
      return true;
    }
    this.held = null;
    const spec = outsideUpdate(view.state, now);
    if (spec) view.dispatch(spec);
    return false;
  }

  /** Lands a held change once the composition has ended; with `force`, now (the editor is closing). True when nothing is held. */
  land(force = false) {
    if (!this.held) return true;
    if (!force && this.view.compositionStarted) return false;
    const changes = heldChanges(this.held.base, this.queue.flush(), this.held.typed);
    this.held = null;
    this.view.dispatch(outsideSpec(this.view.state, changes));
    return true;
  }
}
