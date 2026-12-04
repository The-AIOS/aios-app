/* Task checkboxes in Live Preview (RFC live-preview § 3.3, § 5): a click toggles `[ ]` ↔ `[x]` in the text through an ordinary
   transaction, so it is undoable and saves like typing. It changes that one character and nothing else, and it never moves
   the cursor onto the task's line (§ 3.3: clickable, toggling the text; § 4.3: no cursor jumps). */
import { EditorView, WidgetType } from '@codemirror/view';

/** The box of a task item: indentation, a bullet or number, then `[`; the same items Reading's toggle counts. */
const TASK = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])\]/;

/** The transaction that ticks or unticks the task on the line starting at `lineFrom`: one character, ` ` ↔ `x`; null if none. */
export function toggleTask(state, lineFrom) {
  const line = state.doc.lineAt(lineFrom);
  const m = TASK.exec(line.text);
  if (!m) return null;
  const at = line.from + m[1].length;
  return { changes: { from: at, to: at + 1, insert: m[2] === ' ' ? 'x' : ' ' }, userEvent: 'input.toggle' };
}

/** The checkbox a task's box is shown as, off the cursor's lines. */
export class TaskWidget extends WidgetType {
  constructor(checked, readOnly) { super(); this.checked = checked; this.readOnly = readOnly; }
  eq(other) { return other.checked === this.checked && other.readOnly === this.readOnly; }
  toDOM() {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'cm-lp-task';
    box.checked = this.checked;
    box.disabled = this.readOnly;
    return box;
  }
  ignoreEvent() { return false; }   // the editor's handlers below take the click
}

/* The press toggles; neither it nor the click that follows reaches the editor's own handling, so the cursor stays where it was
   and the box's native toggle never runs (the transaction redraws it). */
export const taskClicks = EditorView.domEventHandlers({
  mousedown(e, view) {
    const box = e.target instanceof Element ? e.target.closest('.cm-lp-task') : null;
    if (!box) return false;
    e.preventDefault();
    if (view.state.readOnly) return true;
    const spec = toggleTask(view.state, view.state.doc.lineAt(view.posAtDOM(box)).from);
    if (spec) view.dispatch(spec);
    return true;
  },
  click(e) {
    if (!(e.target instanceof Element) || !e.target.closest('.cm-lp-task')) return false;
    e.preventDefault();
    return true;
  },
});
