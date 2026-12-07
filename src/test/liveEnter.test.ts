/**
 * Enter, Backspace and Tab in Live Preview's lists and tables (RFC live-preview § 3.4), as Obsidian has them: Enter
 * continues a list item, a task (unchecked) or a quote, and ends the list on an item holding only its marker; Backspace
 * right after a marker removes it. In a table (raw while the cursor is in it) Enter adds an empty row below, or ends the
 * table on an empty last row, and Tab and ⇧Tab move between cells, Tab in the last cell adding a row. Shift+Enter stays a
 * plain line break everywhere. Each is one undo step, and a read-only note takes none of them.
 *
 * The keys are run as the view runs them: the editor's keymap bindings in order, until one handles the key. Every state is
 * parsed to its end first (settled), as a view's parse loop leaves it on screen: a first parse that a loaded machine cut
 * short made a test flaky before. `‸` marks the caret in a note and in what a key leaves.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { importEsm } from './helpers/esm';

const cm = (pkg: string) => importEsm(`node_modules/@codemirror/${pkg}/dist/index.js`);
const load = async () => ({
  lang: await cm('language'),
  view: await cm('view'),
  cmd: await cm('commands'),
  md: await cm('lang-markdown'),
  live: await importEsm('editor/live/index.mjs'),
  ext: await importEsm('editor/live/external.mjs'),
});
type Env = Awaited<ReturnType<typeof load>>;

const CARET = '‸';
/** `s` with its whole document parsed (a state with no view parses only what fits its first 20 ms). */
const settled = (env: Env, s: any) => { env.lang.ensureSyntaxTree(s, s.doc.length, 5000); return s.update({}).state; };
/** The editor's state for `src`, the caret where `‸` is. */
const at = (env: Env, src: string, opts?: unknown) => {
  const pos = src.indexOf(CARET);
  assert.ok(pos >= 0, `no caret in ${JSON.stringify(src)}`);
  return settled(env, env.live.liveState(src.replace(CARET, ''), opts).update({ selection: { anchor: pos } }).state);
};
/** The text of `s` with `‸` at its caret. */
const show = (s: any) => {
  const { from, to, head } = s.selection.main;
  assert.equal(from, to, 'a caret, not a selection');
  return s.doc.sliceString(0, head) + CARET + s.doc.sliceString(head);
};
/** `key` run as the view runs it: the bindings for it in the order the editor's keymaps give them, until one handles it.
    `Shift-<key>` runs a binding's `shift` command. Whether one handled it, the state after, and what it dispatched. */
const runKey = (env: Env, s: any, key: string) => {
  const shift = key.startsWith('Shift-'), name = shift ? key.slice(6) : key;
  const trs: any[] = [];
  let out = s;
  const target = { state: s, dispatch: (tr: any) => { trs.push(tr); out = tr.state; } };
  for (const b of s.facet(env.view.keymap).flat()) {
    const run = shift ? b.shift : b.run;
    if (b.key === name && run && run(target)) return { handled: true, state: out, trs };
  }
  return { handled: false, state: s, trs };
};
/** `src` after `key`, shown with its caret. */
const after = (env: Env, src: string, key: string, opts?: unknown) => show(runKey(env, at(env, src, opts), key).state);
/** `command` (undo, redo) run on `s`; `s` itself when it does nothing. */
const step = (s: any, command: any) => { let out = s; command({ state: s, dispatch: (tr: any) => { out = tr.state; } }); return out; };

test('Enter continues a list item: its bullet and indentation, the next number, an unchecked task, a quote', async () => {
  const env = await load();
  for (const [src, want, what] of [
    ['- a‸', '- a\n- ‸', 'a bullet'],
    ['* a‸', '* a\n* ‸', 'a * bullet keeps its *'],
    ['+ a‸', '+ a\n+ ‸', 'a + bullet keeps its +'],
    ['- a\n  - b‸', '- a\n  - b\n  - ‸', 'a nested bullet keeps its indentation'],
    ['1. x‸', '1. x\n2. ‸', 'a numbered item: the next number'],
    ['1) x‸', '1) x\n2) ‸', 'a numbered item with a parenthesis'],
    ['1. x‸\n2. y', '1. x\n2. ‸\n3. y', 'the items after it are renumbered'],
    ['- [ ] t‸', '- [ ] t\n- [ ] ‸', 'a task'],
    ['- [x] t‸', '- [x] t\n- [ ] ‸', 'a ticked task continues unchecked'],
    ['> q‸', '> q\n> ‸', 'a quote'],
    ['- a‸b', '- a\n- ‸b', 'mid-item: the rest of the line moves into the new item'],
  ] as const) {
    assert.equal(after(env, src, 'Enter'), want, `${what}: Enter after ${JSON.stringify(src)}`);
  }
  const r = runKey(env, at(env, '- a‸'), 'Enter');
  assert.equal(env.ext.operatorEdited(r.trs, false), true, 'an edit like any keystroke: it autosaves');
  assert.equal(r.trs.length, 1, 'one transaction');
});

test('Enter on an item holding only its marker ends the list', async () => {
  const env = await load();
  for (const [src, want, what] of [
    ['- a\n- ‸', '- a\n‸', 'the marker goes and the line stays, blank, with the caret on it'],
    ['- a\n- [ ] ‸', '- a\n‸', 'an empty task'],
    ['1. a\n2. ‸', '1. a\n‸', 'an empty numbered item'],
    ['- ‸', '‸', 'a list of one empty item'],
    ['- a\n  - b\n  - ‸', '- a\n  - b\n- ‸', 'an empty nested item moves out a level, as CodeMirror does'],
  ] as const) {
    assert.equal(after(env, src, 'Enter'), want, `${what}: Enter after ${JSON.stringify(src)}`);
  }
  /* CodeMirror's command as it ships turns the second item of a tight list into a loose list instead, keeping the marker:
     the editor configures it with nonTightLists: false. */
  const stock = step(at(env, '- a\n- ‸'), env.md.insertNewlineContinueMarkup);
  assert.equal(show(stock), '- a\n\n- ‸', 'negative control: the stock command adds a blank line and keeps the marker');
});

test('Backspace right after a fresh marker removes it', async () => {
  const env = await load();
  let s = runKey(env, at(env, '- a‸'), 'Enter').state;
  assert.equal(show(s), '- a\n- ‸');
  s = runKey(env, settled(env, s), 'Backspace').state;
  assert.equal(show(s), '- a\n  ‸', 'a later item\'s marker becomes indentation, as CodeMirror does: the line continues the item above');
  s = runKey(env, settled(env, s), 'Backspace').state;
  assert.equal(show(s), '- a\n‸', 'a second Backspace removes the indentation');
  for (const [src, want] of [['- ‸', '‸'], ['- [ ] ‸', '‸'], ['1. ‸', '‸'], ['> ‸', '‸'], ['- a\n- [ ] ‸', '- a\n      ‸']] as const) {
    assert.equal(after(env, src, 'Backspace'), want, `Backspace after ${JSON.stringify(src)}`);
  }
});

/* What RFC § 3.4 says of the edges, held to the code: a loose list, spaces before the caret, an empty quote line, the
   indentation a task's marker leaves, and the line after a table ended in a list item. */
test('the edges RFC § 3.4 describes', async () => {
  const env = await load();
  const keys = (src: string, ...ks: string[]) => {
    let s = at(env, src);
    for (const k of ks) s = settled(env, runKey(env, s, k).state);
    return show(s);
  };
  assert.equal(keys('- a\n\n- b‸', 'Enter'), '- a\n\n- b\n\n- ‸', 'a loose list: a blank line before the new item');
  assert.equal(keys('- a  ‸', 'Enter'), '- a\n- ‸', 'the spaces just before the caret are dropped');
  assert.equal(keys('> q‸', 'Enter', 'Enter'), '> q\n>\n> ‸', 'an empty quote line: the first Enter continues the quote, leaving > above');
  assert.equal(keys('> q‸', 'Enter', 'Enter', 'Enter'), '> q\n\n‸', 'and the second ends it');
  assert.equal(keys('- a\n- [ ] ‸', 'Backspace'), '- a\n      ‸', 'a later task\'s marker turns into six spaces');
  assert.equal(keys('- a\n- [ ] ‸', 'Backspace', 'Backspace'), '- a\n  ‸', 'each further Backspace steps the indentation back');
  assert.equal(keys('- a\n- [ ] ‸', 'Backspace', 'Backspace', 'Backspace'), '- a\n‸', 'until it is gone');
  assert.equal(keys('- a\n  - ‸', 'Backspace', 'Backspace'), '- a\n‸', 'a nested first item: its marker, then its indentation');
  const inItem = '- item\n  | t | u |\n  |---|---|\n  | ‸ |  |';
  assert.equal(keys(inItem, 'Enter'), '- item\n  | t | u |\n  |---|---|\n  ‸', 'a table ended in a list item: the caret at the item\'s indentation');
  assert.equal(keys(inItem, 'Enter', 'Enter'), '- item\n  | t | u |\n  |---|---|\n  \n‸', 'a second Enter leaves that line holding only spaces');
  assert.equal(keys('- | t | u |\n  |---|---|\n  | 5 | 6 |‸', 'Enter'), '- | t | u |\n  |---|---|\n  | 5 | 6 |\n  ‸', 'a table after a list marker: the list\'s Enter');
});

test('Shift+Enter is a plain line break in a list', async () => {
  const env = await load();
  for (const src of ['- a‸', '- [ ] t‸', '1. x‸', '> q‸', '- ‸', '- a  ‸']) {
    const plain = src.replace(CARET, '\n' + CARET);
    assert.equal(after(env, src, 'Shift-Enter'), plain, `Shift+Enter after ${JSON.stringify(src)}: a line break, nothing else`);
  }
});

test('a read-only note: no key writes in a list', async () => {
  const env = await load();
  for (const src of ['- a‸', '- a\n- ‸', '- [ ] t‸', '1. x‸', '> q‸', 'plain‸']) {
    for (const key of ['Enter', 'Shift-Enter', 'Backspace', 'Shift-Backspace']) {
      const s = at(env, src, { readOnly: true });
      const r = runKey(env, s, key);
      assert.equal(r.trs.length, 0, `${key} after ${JSON.stringify(src)} dispatches nothing`);   // a count: a failing diff of transactions never ends
      assert.equal(show(r.state), src);
    }
  }
});

test('each Enter and Backspace in a list is one undo step back to the exact text and caret', async () => {
  const env = await load();
  const { cmd } = env;
  /* Typed, then Enter at once: the Enter is a step of its own, not joined to the typing before it. */
  const start = at(env, '- a‸');
  const typed = settled(env, start.update({ changes: { from: 3, insert: 'b' }, selection: { anchor: 4 }, userEvent: 'input.type' }).state);
  const entered = runKey(env, typed, 'Enter').state;
  assert.equal(show(entered), '- ab\n- ‸');
  const back = step(entered, cmd.undo);
  assert.equal(show(back), '- ab‸', 'one undo: the text and the caret as before the Enter');
  assert.equal(show(step(back, cmd.undo)), '- a‸', 'the next undo takes back the typing');
  for (const [src, key] of [['- a\n- ‸', 'Enter'], ['1. x‸\n2. y', 'Enter'], ['- a\n- ‸', 'Backspace'], ['- [ ] ‸', 'Backspace']] as const) {
    const done = runKey(env, at(env, src), key).state;
    assert.notEqual(show(done), src, `${key} after ${JSON.stringify(src)} changed something`);
    assert.equal(show(step(done, cmd.undo)), src, `${key} after ${JSON.stringify(src)}: one undo restores it exactly`);
  }
});

/** The lines (1-based) each table in `s` spans, as `[first, last]`, and the lines that are rows of one. */
const tablesIn = (env: Env, s: any) => {
  const spans: number[][] = [], rows: number[] = [];
  env.lang.ensureSyntaxTree(s, s.doc.length, 5000).iterate({
    enter: (n: any) => {
      if (n.name === 'Table') spans.push([s.doc.lineAt(n.from).number, s.doc.lineAt(n.to).number]);
      if (n.name === 'TableRow') rows.push(s.doc.lineAt(n.from).number);
    },
  });
  return { spans, rows };
};

test('Enter in a table adds an empty row below the cursor\'s row, with the caret in its first cell', async () => {
  const env = await load();
  for (const [src, want, what] of [
    ['| a | b |\n|---|---|\n| 1‸ | 2 |\n| 3 | 4 |', '| a | b |\n|---|---|\n| 1 | 2 |\n| ‸ |  |\n| 3 | 4 |', 'mid-row'],
    ['| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | ‸4 |', '| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n| ‸ |  |', 'on the last row; the cell\'s text is not split'],
    ['| a‸ | b |\n|---|---|\n| 1 | 2 |', '| a | b |\n|---|---|\n| ‸ |  |\n| 1 | 2 |', 'on the header: below the delimiter row'],
    ['| a | b |\n|--‸-|---|\n| 1 | 2 |', '| a | b |\n|---|---|\n| ‸ |  |\n| 1 | 2 |', 'on the delimiter row: below it'],
    ['| a | b‸ |\n|---|---|', '| a | b |\n|---|---|\n| ‸ |  |', 'a table with no row yet'],
    ['| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3‸ |', '| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3 |\n| ‸ |  |  |', 'the header\'s column count'],
    ['| a \\| b | c |\n|---|---|\n| 1 | 2‸ |', '| a \\| b | c |\n|---|---|\n| 1 | 2 |\n| ‸ |  |', 'an escaped pipe is not a column'],
    ['| a | b |\n|---|---|\n| 1 | 2 | 3‸ |', '| a | b |\n|---|---|\n| 1 | 2 | 3 |\n| ‸ |  |', 'a row with an extra cell: still the header\'s count'],
    ['a | b\n--|--\n1 | 2‸', 'a | b\n--|--\n1 | 2\n ‸ |  ', 'no outer pipes, as the header has none'],
    ['| a | b\n|---|---\n| 1 | 2‸', '| a | b\n|---|---\n| 1 | 2\n| ‸ |  ', 'a leading pipe only'],
    ['- item\n  | t | u |\n  |---|---|\n  | 5 | 6‸ |', '- item\n  | t | u |\n  |---|---|\n  | 5 | 6 |\n  | ‸ |  |', 'a table in a list item keeps its indentation'],
    ['| a |\n|---|\n| 1‸ |\n\npara', '| a |\n|---|\n| 1 |\n| ‸ |\n\npara', 'a table above a paragraph'],
    ['| a |\n|---|\n| ‸ |\n| 1 |', '| a |\n|---|\n|  |\n| ‸ |\n| 1 |', 'an empty row that is not the last: a row below it too'],
  ] as const) {
    const r = runKey(env, at(env, src), 'Enter');
    assert.equal(show(r.state), want, `${what}: Enter in ${JSON.stringify(src)}`);
    assert.equal(r.trs.length, 1, `${what}: one transaction`);
    const { spans, rows } = tablesIn(env, r.state);
    const line = r.state.doc.lineAt(r.state.selection.main.head).number;
    assert.ok(rows.includes(line) && spans.some(([a, b]) => a < line && line <= b), `${what}: the new line is a row of the table`);
  }
  assert.equal(env.ext.operatorEdited(runKey(env, at(env, '| a |\n|---|\n| 1‸ |'), 'Enter').trs, false), true, 'an edit like any keystroke: it autosaves');
});

test('Enter on an empty last row removes it and ends the table', async () => {
  const env = await load();
  for (const [src, want, what] of [
    ['| a | b |\n|---|---|\n| 1 | 2 |\n| ‸ |  |', '| a | b |\n|---|---|\n| 1 | 2 |\n‸', 'the caret on a fresh line after the table'],
    ['| a | b |\n|---|---|\n|  |  ‸|', '| a | b |\n|---|---|\n‸', 'its only row, the caret anywhere in it'],
    ['| a | b |\n|---|---|\n| 1 | 2 |\n| ‸ |  |\n\nnext', '| a | b |\n|---|---|\n| 1 | 2 |\n‸\n\nnext', 'with a paragraph below'],
    ['a | b\n--|--\n1 | 2\n ‸ |  ', 'a | b\n--|--\n1 | 2\n‸', 'no outer pipes'],
    ['- item\n  | t | u |\n  |---|---|\n  | ‸ |  |', '- item\n  | t | u |\n  |---|---|\n  ‸', 'in a list item: the indentation stays, so the caret is in the item'],
  ] as const) {
    const r = runKey(env, at(env, src), 'Enter');
    assert.equal(show(r.state), want, `${what}: Enter in ${JSON.stringify(src)}`);
    const { spans } = tablesIn(env, r.state);
    const line = r.state.doc.lineAt(r.state.selection.main.head).number;
    assert.ok(spans.length === 1 && spans[0][1] === line - 1, `${what}: the table ends on the line above the caret`);
  }
  /* The way out of a table, as in Obsidian: Enter on the last row, then Enter again on the empty row it made. */
  let s = runKey(env, at(env, '| a |\n|---|\n| 1‸ |'), 'Enter').state;
  s = runKey(env, settled(env, s), 'Enter').state;
  assert.equal(show(s), '| a |\n|---|\n| 1 |\n‸');
});

test('Tab moves to the start of the next cell\'s text, ⇧Tab to the previous cell', async () => {
  const env = await load();
  const T = (body: string) => `| a | b |\n|---|---|\n${body}`;
  for (const [src, key, want, what] of [
    [T('| 1 | 2 |').replace('a ', 'a‸ '), 'Tab', T('| 1 | 2 |').replace('b', '‸b'), 'the next cell in the row'],
    ['| a | b‸ |\n|---|---|\n| 1 | 2 |', 'Tab', T('| ‸1 | 2 |'), 'from the header\'s last cell: the first row\'s first, past the delimiter row'],
    ['| a | b |\n|-‸--|---|\n| 1 | 2 |', 'Tab', T('| ‸1 | 2 |'), 'from the delimiter row: the first row\'s first cell'],
    [T('| fo‸o | bar |'), 'Tab', T('| foo | ‸bar |'), 'from the middle of a cell\'s text'],
    [T('| ‸ |  |'), 'Tab', T('|  | ‸ |'), 'into an empty cell: between its spaces'],
    [T('| 1 | 2 |\n|   x   | y |').replace('2 ', '2‸ '), 'Tab', T('| 1 | 2 |\n|   ‸x   | y |'), 'to the next row; past a cell\'s leading spaces'],
    ['a‸ | b\n--|--\n1 | 2', 'Tab', 'a | ‸b\n--|--\n1 | 2', 'no outer pipes'],
    [T('| 1 | ‸2 |'), 'Shift-Tab', T('| ‸1 | 2 |'), '⇧Tab: the previous cell'],
    [T('| ‸1 | 2 |'), 'Shift-Tab', '| a | ‸b |\n|---|---|\n| 1 | 2 |', '⇧Tab from a row\'s first cell: the last cell of the row above, past the delimiter row'],
    [T('| 1 | 2 |‸'), 'Shift-Tab', T('| 1 | ‸2 |'), '⇧Tab from after a row\'s last pipe: its last cell'],
    ['| ‸a | b |\n|---|---|', 'Shift-Tab', '| ‸a | b |\n|---|---|', '⇧Tab in the first cell: the caret stays'],
  ] as const) {
    const r = runKey(env, at(env, src), key);
    assert.ok(r.handled, `${what}: the table takes ${key}`);
    assert.equal(show(r.state), want, `${what}: ${key} in ${JSON.stringify(src)}`);
    assert.ok(r.trs.every((tr: any) => !tr.docChanged), `${what}: moving writes nothing`);
  }
});

test('Tab in the last cell of the last row adds a row and moves into it', async () => {
  const env = await load();
  for (const [src, want, what] of [
    ['| a | b |\n|---|---|\n| 1 | 2‸ |', '| a | b |\n|---|---|\n| 1 | 2 |\n| ‸ |  |', 'the last cell'],
    ['| a | b |\n|---|---|\n| 1 | 2 |‸', '| a | b |\n|---|---|\n| 1 | 2 |\n| ‸ |  |', 'after its last pipe'],
    ['| a | b‸ |\n|---|---|', '| a | b |\n|---|---|\n| ‸ |  |', 'a table with no row yet'],
    ['| a |\n|---|\n| 1‸ |\n\npara', '| a |\n|---|\n| 1 |\n| ‸ |\n\npara', 'a table above a paragraph'],
  ] as const) {
    const r = runKey(env, at(env, src), 'Tab');
    assert.equal(show(r.state), want, `${what}: Tab in ${JSON.stringify(src)}`);
    assert.equal(r.trs.length, 1, `${what}: one transaction`);
  }
});

/** `doc` in the editor's state with [from, to] selected: dragged forwards (the head at `to`) or backwards. */
const selected = (env: Env, doc: string, from: number, to: number, back: boolean) =>
  settled(env, env.live.liveState(doc).update({ selection: back ? { anchor: to, head: from } : { anchor: from, head: to } }).state);

test('a selection in one table: Enter and Tab act from its end, ⇧Tab from its start, either way it was dragged, and keep its text', async () => {
  const env = await load();
  const doc = '| a | b |\n|---|---|\n| foo | bar |\n| baz | qux |';
  const at = (text: string) => doc.indexOf(text);
  for (const back of [false, true]) {
    const dir = back ? 'dragged backwards' : 'dragged forwards';
    const foo = selected(env, doc, at('foo'), at('foo') + 3, back);
    assert.equal(foo.sliceDoc(foo.selection.main.from, foo.selection.main.to), 'foo');
    assert.equal(show(runKey(env, foo, 'Enter').state), '| a | b |\n|---|---|\n| foo | bar |\n| ‸ |  |\n| baz | qux |', `${dir}, Enter: a row below, foo kept`);
    assert.equal(show(runKey(env, foo, 'Tab').state), '| a | b |\n|---|---|\n| foo | ‸bar |\n| baz | qux |', `${dir}, Tab: the next cell, foo kept`);
    assert.equal(show(runKey(env, foo, 'Shift-Tab').state), '| a | ‸b |\n|---|---|\n| foo | bar |\n| baz | qux |', `${dir}, ⇧Tab: the previous cell, foo kept`);
    const rows = selected(env, doc, at('bar'), at('baz') + 3, back);
    assert.equal(show(runKey(env, rows, 'Enter').state), doc + '\n| ‸ |  |', `${dir}, across two rows, Enter: a row below the last of them`);
    assert.equal(show(runKey(env, rows, 'Tab').state), '| a | b |\n|---|---|\n| foo | bar |\n| baz | ‸qux |', `${dir}, across two rows, Tab: the cell after its end`);
    assert.equal(show(runKey(env, rows, 'Shift-Tab').state), '| a | b |\n|---|---|\n| ‸foo | bar |\n| baz | qux |', `${dir}, across two rows, ⇧Tab: the cell before its start`);
  }
});

test('a selection reaching out of a table is replaced as anywhere else, either way it was dragged', async () => {
  const env = await load();
  const note = 'intro\n\n| a | b |\n|---|---|\n| foo | bar |\n\npara text';
  const two = '| a |\n|---|\n| 1 |\n\n| b |\n|---|\n| 2 |';
  for (const [doc, from, to, what] of [
    [note, note.indexOf('bar'), note.indexOf('para') + 4, 'from a cell into the paragraph below'],
    [note, note.indexOf('intro') + 2, note.indexOf('a |'), 'from the paragraph above into the header'],
    [two, two.indexOf('1'), two.indexOf('2'), 'from one table into another'],
  ] as const) {
    for (const back of [false, true]) {
      for (const [key, insert] of [['Enter', '\n'], ['Tab', '  '], ['Shift-Tab', '  ']] as const) {
        const want = doc.slice(0, from) + insert + CARET + doc.slice(to);
        assert.equal(show(runKey(env, selected(env, doc, from, to, back), key).state), want,
          `${what}, ${back ? 'dragged backwards' : 'dragged forwards'}: ${key} replaces the selection`);
      }
    }
  }
});

/* Live Preview parses no fence's language as markdown today (blocks.mjs), but the tree reaches into a fence's language, so
   one that did would put a Table node inside the fence. A fence parsed as markdown here stands in for it. */
test('a table inside a code block never takes the table keys, even when the block is parsed as markdown', async () => {
  const env = await load();
  const st = await cm('state');
  const tables = await importEsm('editor/live/tables.mjs');
  const nested = env.md.markdown({ base: env.md.markdownLanguage, codeLanguages: (info: string) => (info === 'md' ? env.md.markdownLanguage : null) });
  const state = (src: string) => settled(env, st.EditorState.create({ doc: src.replace(CARET, ''), selection: { anchor: src.indexOf(CARET) }, extensions: nested }));
  const inFence = state('```md\n| a | b |\n|---|---|\n| 1 | 2‸ |\n```');
  const names: string[] = [];
  for (let n = env.lang.syntaxTree(inFence).resolveInner(inFence.selection.main.head, -1); n; n = n.parent) names.push(n.name);
  assert.ok(names.includes('Table') && names.includes('FencedCode'), `control: the tree has a table inside the fence (${names.join(' < ')})`);
  const run = (s: any, name: string) => { let n = 0; const handled = tables[name]({ state: s, dispatch: () => { n++; } }); return { handled, n }; };
  for (const name of ['tableEnter', 'nextCell', 'previousCell']) {
    assert.deepEqual(run(inFence, name), { handled: false, n: 0 }, `${name}: a table in a fence is the fence's text`);
    assert.equal(run(state('| a | b |\n|---|---|\n| 1 | 2‸ |'), name).handled, true, `negative control: ${name} takes the same table outside a fence`);
  }
  assert.deepEqual(run(state('    | a | b |\n    |---|---|\n    | 1 | 2‸ |'), 'tableEnter'), { handled: false, n: 0 }, 'an indented code block is not a table either');
  assert.match(fs.readFileSync('editor/live/tables.mjs', 'utf8'), /if \(n\.name === 'FencedCode' \|\| n\.name === 'CodeBlock'\) return null;/,
    'the walk from the caret up to the top rejects a code block above the table');
});

test('Tab outside a table still writes two spaces, and so does ⇧Tab; a table shown raw in a quote is not a table here', async () => {
  const env = await load();
  for (const key of ['Tab', 'Shift-Tab']) {
    assert.equal(after(env, 'x‸', key), 'x  ‸', `${key} on a plain line`);
    assert.equal(after(env, '| a |\n|---|\n| 1 |\n\nx‸', key), '| a |\n|---|\n| 1 |\n\nx  ‸', `${key} below a table`);
    assert.equal(after(env, '- a‸', key), '- a  ‸', `${key} in a list`);
  }
  /* Live Preview leaves a table in a quote as plain text (blocks.mjs), so its keys are the quote's. */
  const quoted = '> | q | r |\n> |---|---|\n> | 7 | 8 |‸';
  assert.equal(after(env, quoted, 'Tab'), quoted.replace('‸', '  ‸'), 'Tab: two spaces');
  assert.equal(after(env, quoted, 'Enter'), quoted.replace('‸', '\n> ‸'), 'Enter: the quote continues');
});

test('Shift+Enter is a plain line break in a table', async () => {
  const env = await load();
  for (const src of ['| a | b |\n|---|---|\n| 1‸ | 2 |', '| a‸ | b |\n|---|---|\n| 1 | 2 |', '| a | b |\n|---|---|\n| ‸ |  |']) {
    assert.equal(after(env, src, 'Shift-Enter'), src.replace(CARET, '\n' + CARET), `Shift+Enter in ${JSON.stringify(src)}: a line break, nothing else`);
  }
});

test('a read-only note: no key writes or moves the caret in a table', async () => {
  const env = await load();
  for (const src of ['| a | b |\n|---|---|\n| 1‸ | 2 |', '| a | b |\n|---|---|\n| 1 | 2‸ |', '| a | b |\n|---|---|\n| ‸ |  |', '| a‸ | b |\n|---|---|']) {
    for (const key of ['Enter', 'Shift-Enter', 'Tab', 'Shift-Tab', 'Backspace']) {
      const r = runKey(env, at(env, src, { readOnly: true }), key);
      assert.equal(r.trs.length, 0, `${key} in ${JSON.stringify(src)} dispatches nothing`);
      assert.equal(show(r.state), src);
    }
    assert.equal(runKey(env, at(env, src, { readOnly: true }), 'Tab').handled, false, 'Tab is left to the browser, which moves the focus on');
  }
});

test('each Enter and Tab in a table is one undo step back to the exact text and caret', async () => {
  const env = await load();
  const { cmd } = env;
  for (const [src, key] of [
    ['| a | b |\n|---|---|\n| 1‸ | 2 |\n| 3 | 4 |', 'Enter'],
    ['| a‸ | b |\n|---|---|\n| 1 | 2 |', 'Enter'],
    ['| a | b |\n|---|---|\n| 1 | 2 |\n| ‸ |  |', 'Enter'],
    ['| a | b |\n|---|---|\n| 1 | 2‸ |', 'Tab'],
  ] as const) {
    const done = runKey(env, at(env, src), key).state;
    assert.notEqual(show(done), src, `${key} in ${JSON.stringify(src)} changed something`);
    assert.equal(show(step(done, cmd.undo)), src, `${key} in ${JSON.stringify(src)}: one undo restores it exactly`);
  }
  /* Typed in a cell, then Enter at once: the Enter is a step of its own. */
  const start = at(env, '| a |\n|---|\n| 1‸ |');
  const typed = settled(env, start.update({ changes: { from: 15, insert: '2' }, selection: { anchor: 16 }, userEvent: 'input.type' }).state);
  const entered = runKey(env, typed, 'Enter').state;
  assert.equal(show(entered), '| a |\n|---|\n| 12 |\n| ‸ |');
  const back = step(entered, cmd.undo);
  assert.equal(show(back), '| a |\n|---|\n| 12‸ |', 'one undo: the text and the caret as before the Enter');
  assert.equal(show(step(back, cmd.undo)), '| a |\n|---|\n| 1‸ |', 'the next undo takes back the typing');
  /* A Tab that only moves the caret writes nothing, so it is no undo step: undo takes back the edit before it. */
  const moved = runKey(env, settled(env, typed), 'Shift-Tab').state;
  assert.equal(show(moved), '| ‸a |\n|---|\n| 12 |');
  assert.equal(step(moved, cmd.undo).doc.toString(), '| a |\n|---|\n| 1 |', 'undo after a move: the typing');
});

/* IME composition (§ 4.3): CodeMirror holds every key binding back while a composition is open, so the keys above can
   only reach the text through the keymap: nothing here reads keydown itself or adds an input handler. */
test('the list and table keys are keymap bindings only', () => {
  const ok = (src: string) => !/keydown|inputHandler|domEventHandlers|transactionFilter|changeFilter/.test(src);
  const tables = fs.readFileSync('editor/live/tables.mjs', 'utf8');
  assert.ok(ok(tables), 'tables.mjs: commands only');
  assert.equal(ok(tables + '\nEditorView.domEventHandlers({ keydown() {} })'), false, 'negative control');
  const index = fs.readFileSync('editor/live/index.mjs', 'utf8');
  const keys = index.slice(index.indexOf('const keys = (save, step) => keymap.of(['), index.indexOf('/* HTML inside a note'));
  assert.match(keys, /\{ key: 'Tab', run: nextCell, shift: previousCell \},\n\s*\{ key: 'Tab', run: insertTwoSpaces, shift: insertTwoSpaces \},/, 'Tab: a cell first, two spaces off a table');
  assert.match(keys, /\{ key: 'Enter', run: tableEnter, shift: lineBreak \},\n\s*\{ key: 'Enter', run: continueMarkup \},\n\s*\{ key: 'Enter', run: lineBreak \},/, 'Enter: a table, then a list, then a line break; Shift+Enter a line break');
});
