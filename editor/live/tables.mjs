/* Table keys in Live Preview (RFC live-preview § 3.4), as in Obsidian. With the caret in a table, which then shows raw
   (blocks.mjs), Enter adds an empty row below the caret's row (below the delimiter row, from the header or the delimiter
   row) and puts the caret in its first cell; on an empty last row it removes the row instead, which ends the table. Tab
   moves to the start of the next cell's text and ⇧Tab to the previous cell's; Tab past the last cell adds a row. A new row
   has the header's column count and its pipes: `|  |  |`. Each key is one transaction, so one undo step; moving the caret
   writes nothing. A selection inside one table is kept: the keys act from its end (⇧Tab from its start), whichever way it
   was dragged. On a read-only note, off a table Live Preview renders, or for a selection reaching out of its table, a key is
   left to the next binding (index.mjs), which replaces a selection as anywhere else. */
import { ensureSyntaxTree } from '@codemirror/language';
import { onOwnLines } from './blocks.mjs';

const indentOf = (text) => /^[ \t]*/.exec(text)[0].length;

/** The cells of a table line, `{ from, to }` offsets into `text`, split at the pipes a backslash does not escape, as the
    parser splits a row; and whether the line has a leading pipe (before any cell's text) and a trailing one (ending it). */
export function cellsOf(text) {
  const pipes = [];
  for (let i = 0, esc = false; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 124 && !esc) pipes.push(i);
    esc = !esc && c === 92;
  }
  const start = indentOf(text), end = text.replace(/[ \t]+$/, '').length;
  const leading = pipes[0] === start;
  const trailing = pipes.length > (leading ? 1 : 0) && pipes[pipes.length - 1] === end - 1;
  const cells = [];
  let from = leading ? start + 1 : start;
  for (const p of leading ? pipes.slice(1) : pipes) { cells.push({ from, to: p }); from = p + 1; }
  if (!trailing) cells.push({ from, to: text.length });
  return { cells, leading, trailing };
}

/** Where the caret goes in a cell of `text`: at its text, or after its first space when it has none (`|  |` → `| ‸ |`). */
function caretIn(text, cell) {
  const width = cell.to - cell.from, lead = indentOf(text.slice(cell.from, cell.to));
  return cell.from + (lead < width ? lead : Math.min(1, width));
}

/** The table the line at `pos` is in, if Live Preview renders it: its header, delimiter and last lines, its indentation,
    and the header's column count and pipes. Null off one, or if the parse cannot reach the line below in time. A table in
    a fenced or indented code block is null too: the tree reaches into a block's language, and if that language were ever
    markdown, the table inside would be the block's text, not the note's. */
function tableAt(state, pos) {
  const { doc } = state;
  const line = doc.lineAt(pos), textAt = line.from + indentOf(line.text);
  if (textAt >= line.to) return null;   // a blank line is never a table's
  /* Parsed past the line below: whether this row is the table's last depends on that line. */
  const tree = ensureSyntaxTree(state, line.number < doc.lines ? doc.line(line.number + 1).to : doc.length, 50);
  if (!tree) return null;
  let table = null;
  for (let n = tree.resolveInner(textAt, 1); n; n = n.parent) {
    if (n.name === 'FencedCode' || n.name === 'CodeBlock') return null;   // above the table too: the walk goes to the top
    if (!table && n.name === 'Table') table = n;
  }
  if (!table || !onOwnLines(doc, table)) return null;
  const header = doc.lineAt(table.from);
  const { cells, leading, trailing } = cellsOf(header.text);
  return {
    header, delimiter: doc.line(header.number + 1), last: doc.lineAt(table.to),
    indent: doc.sliceString(header.from, table.from), columns: Math.max(1, cells.length), leading, trailing,
  };
}

/** The transaction adding an empty row after `line`, a line of table `t`, with the caret in the row's first cell. */
function addRow(state, t, line) {
  const row = (t.leading ? '|' : '') + Array.from({ length: t.columns }, () => '  ').join('|') + (t.trailing ? '|' : '');
  const at = line.to + state.lineBreak.length + t.indent.length + (t.leading ? 1 : 0) + 1;
  return state.update({ changes: { from: line.to, insert: state.lineBreak + t.indent + row }, selection: { anchor: at }, scrollIntoView: true, userEvent: 'input' });
}

/** The cells the caret visits, from the line numbered `n` towards the table's end (`dir` 1) or its header (-1), each with
    `from`, `to` and `at` (where the caret goes) in the document. The delimiter row has none. */
function* cellsFrom(state, t, n, dir) {
  for (; n >= t.header.number && n <= t.last.number; n += dir) {
    if (n === t.delimiter.number) continue;
    const line = state.doc.line(n);
    const cells = cellsOf(line.text).cells.map((c) => ({ from: line.from + c.from, to: line.from + c.to, at: line.from + caretIn(line.text, c) }));
    yield* dir > 0 ? cells : cells.reverse();
  }
}

/** Where a key acts, and its table: the caret, or for a selection with both ends in one table its end (`end` true: Enter
    and Tab) or its start (⇧Tab), so that the way it was dragged changes nothing. Null on a read-only note, off a table, or
    for a selection reaching out of its table: the key is left to the next binding then. */
function place(state, end) {
  if (state.readOnly) return null;
  const { from, to } = state.selection.main;
  const pos = end ? to : from;
  const t = tableAt(state, pos);
  if (!t) return null;
  if (from !== to && tableAt(state, end ? from : to)?.header.from !== t.header.from) return null;
  return { t, pos };
}

/** Enter in a table: a new row below the caret's (below the delimiter row from the header or the delimiter row); on an
    empty last row, the row removed and the caret left on its line, now after the table (its indentation kept). */
export const tableEnter = ({ state, dispatch }) => {
  const p = place(state, true);
  if (!p) return false;
  const { t } = p, line = state.doc.lineAt(p.pos);
  if (line.number > t.delimiter.number && line.number === t.last.number && /^[ \t|]*$/.test(line.text)) {
    const from = line.text.startsWith(t.indent) ? line.from + t.indent.length : line.from;
    dispatch(state.update({ changes: { from, to: line.to }, selection: { anchor: from }, scrollIntoView: true, userEvent: 'input' }));
    return true;
  }
  dispatch(addRow(state, t, line.number <= t.delimiter.number ? t.delimiter : line));
  return true;
};

/** Tab in a table: the caret to the next cell's text, or past the last cell a new row. */
export const nextCell = ({ state, dispatch }) => {
  const p = place(state, true);
  if (!p) return false;
  const { t, pos } = p;
  let next = null;
  for (const c of cellsFrom(state, t, state.doc.lineAt(pos).number, 1)) if (c.from > pos) { next = c; break; }
  dispatch(next ? state.update({ selection: { anchor: next.at }, scrollIntoView: true, userEvent: 'select' }) : addRow(state, t, t.last));
  return true;
};

/** ⇧Tab in a table: the caret to the previous cell's text; in the header's first cell it stays. */
export const previousCell = ({ state, dispatch }) => {
  const p = place(state, false);
  if (!p) return false;
  const { t, pos } = p;
  for (const c of cellsFrom(state, t, state.doc.lineAt(pos).number, -1)) {
    if (c.to < pos) { dispatch(state.update({ selection: { anchor: c.at }, scrollIntoView: true, userEvent: 'select' })); break; }
  }
  return true;
};
