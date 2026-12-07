/**
 * Enter, Backspace and Tab in Live Preview's lists (RFC live-preview § 3.4), as Obsidian has them: Enter continues a list
 * item, a task (unchecked) or a quote, and ends the list on an item holding only its marker; Backspace right after a marker
 * removes it; Shift+Enter stays a plain line break. Each is one undo step, and a read-only note takes none of them.
 *
 * The keys are run as the view runs them: the editor's keymap bindings in order, until one handles the key. Every state is
 * parsed to its end first (settled), as a view's parse loop leaves it on screen: a first parse that a loaded machine cut
 * short made a test flaky before. `‸` marks the caret in a note and in what a key leaves.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
