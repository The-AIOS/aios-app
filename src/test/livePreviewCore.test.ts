/**
 * Live Preview (RFC live-preview § 3, § 4.1 to § 4.3): a CodeMirror 6 editor that holds the note's markdown text and only
 * decorates it. These tests drive the editor's state in Node (EditorState and transactions, no DOM): the text survives
 * edits byte for byte, an outside change lands as the smallest change and stays out of the undo history, it waits while an
 * IME composition is open, markup is hidden only off the cursor's lines, and a checkbox click changes one character.
 * The viewer needs Electron, so its wiring is read from the source, each check paired with a negative control.
 *
 * CodeMirror is imported as ES modules from the same files the editor's own imports resolve to: the CommonJS builds are a
 * second copy of each package, and CodeMirror refuses state built from two copies.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { importEsm } from './helpers/esm';

const cm = (pkg: string) => importEsm(`node_modules/@codemirror/${pkg}/dist/index.js`);
const load = async () => ({
  st: await cm('state'),
  view: await cm('view'),
  cmd: await cm('commands'),
  md: await cm('lang-markdown'),
  live: await importEsm('editor/live/index.mjs'),
  hide: await importEsm('editor/live/hide.mjs'),
  ext: await importEsm('editor/live/external.mjs'),
  tasks: await importEsm('editor/live/tasks.mjs'),
});

/** The text the reader sees: the document with the hidden ranges taken out. */
const shown = (doc: string, ranges: Array<{ from: number; to: number }>) => {
  let out = '', at = 0;
  for (const r of ranges) { out += doc.slice(at, r.from); at = r.to; }
  return out + doc.slice(at);
};
const texts = (doc: string, ranges: Array<{ from: number; to: number }>) => ranges.map((r) => doc.slice(r.from, r.to));

const DAILY = [
  '---',
  'title: 2026-12-04',
  'tags: [daily]',
  'updated: 2026-12-04',
  '---',
  '',
  '# Friday 4 December',
  '',
  '## Plan',
  '- [ ] **Ship** the release notes  ',
  '- [x] Reply to the *design* thread',
  '  - [ ] nested follow-up with `code`',
  '1. numbered [link](https://example.com "title")',
  '',
  '> quoted line',
  '',
].join('\n');
const TABLE = '| Item | Owner | Done |\n|:-----|------:|:----:|\n| **one** |  ana  | [x] |\n| two | `bo` |   |\n';

test('round-trip: BOM, no final newline, emoji, trailing spaces', async () => {
  const { live } = await load();
  const fixtures = ['﻿# T\nline  \n🙂 x', DAILY, TABLE];
  for (const fx of fixtures) {
    const opened = live.liveState(fx);
    assert.equal(opened.doc.toString(), fx, 'opening changes nothing');
    for (const at of [0, 1, Math.floor(fx.length / 2), fx.length]) {
      const typed = opened.update({ changes: { from: at, insert: 'Z' }, userEvent: 'input.type' }).state;
      assert.notEqual(typed.doc.toString(), fx);
      const back = typed.update({ changes: { from: at, to: at + 1 }, userEvent: 'delete.backward' }).state;
      assert.equal(back.doc.toString(), fx, `insert then delete at ${at} of ${JSON.stringify(fx.slice(0, 12))}`);
    }
  }
});

test('externalChanges keeps a caret on an untouched line', async () => {
  const { st, ext } = await load();
  for (const end of ['\n', '']) {
    const old = '- [ ] one\n- [ ] two\n- [ ] three' + end;
    const neu = '- [ ] one\n- [x] two\n- [ ] three' + end + (end ? '' : '\n') + '\n## Agent\nadded\n';
    const c1 = old.indexOf('one') + 3, c3 = old.indexOf('three') + 5;
    const at = (changes: unknown) => {
      const s = st.EditorState.create({
        doc: old,
        selection: st.EditorSelection.create([st.EditorSelection.cursor(c1), st.EditorSelection.cursor(c3)]),
        extensions: st.EditorState.allowMultipleSelections.of(true),
      });
      const next = s.update({ changes }).state;
      assert.equal(next.doc.toString(), neu);
      return next.selection.ranges.map((r: { head: number }) => r.head);
    };
    const [h1, h3] = at(ext.externalChanges(old, neu));
    assert.equal(neu.slice(h1 - 9, h1), '- [ ] one', `the caret after task one stays after it (${JSON.stringify(end)})`);
    assert.equal(neu.slice(h3 - 11, h3), '- [ ] three', `the caret after task three stays after it (${JSON.stringify(end)})`);
    const [w1] = at([{ from: 0, to: old.length, insert: neu }]);
    assert.notEqual(neu.slice(w1 - 9, w1), '- [ ] one', 'negative control: replacing the whole text loses the caret');
  }
});

test('externalChanges keeps the column on a one-line replacement', async () => {
  const { st, ext } = await load();
  const changes = ext.externalChanges('- [ ] a', '- [x] a');
  assert.deepEqual(changes, [{ from: 3, to: 4, insert: 'x' }], 'the one character that changed');
  const s = st.EditorState.create({ doc: '- [ ] a', selection: { anchor: 5 } });
  assert.equal(s.update({ changes }).state.selection.main.head, 5);
  const whole = s.update({ changes: { from: 0, to: 7, insert: '- [x] a' } }).state.selection.main.head;
  assert.notEqual(whole, 5, 'negative control: a whole-line replacement moves it');
  const big = 'x\n'.repeat(2100), other = 'y\n'.repeat(2100);   // 2,100 × 2,100 lines is past 4,000,000 cells
  const fallback = ext.externalChanges('head\n' + big + 'tail', 'head\n' + other + 'tail');
  assert.equal(fallback.length, 1, 'too big to diff: one span');
  assert.deepEqual([fallback[0].from, fallback[0].to], [5, 5 + big.length - 1], 'trimmed to the common prefix and suffix');
});

test('externalChanges turns any text into the new one exactly', async () => {
  const { st, ext } = await load();
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const atoms = ['a', 'b', '\n', '\n', '🙂', ' ', '- [ ] x', '﻿', '# h'];
  const gen = () => Array.from({ length: Math.floor(rnd() * 12) }, () => atoms[Math.floor(rnd() * atoms.length)]).join('');
  for (let i = 0; i < 3000; i++) {
    const a = gen(), b = rnd() < 0.5 ? gen() : a.replace('a', 'A') + (rnd() < 0.5 ? '\nz' : '');
    const changes = ext.externalChanges(a, b);
    assert.equal(st.EditorState.create({ doc: a }).update({ changes }).state.doc.toString(), b, `${JSON.stringify(a)} → ${JSON.stringify(b)}`);
    for (const c of changes) {
      const low = (p: number) => p > 0 && p < a.length && a.charCodeAt(p) >= 0xdc00 && a.charCodeAt(p) <= 0xdfff;
      assert.ok(!low(c.from) && !low(c.to), 'no change splits an emoji\'s surrogate pair');
    }
  }
});

test('external changes stay out of undo history', async () => {
  const { live, ext, cmd } = await load();
  const undo = (s: any) => { let out = s; cmd.undo({ state: s, dispatch: (tr: any) => { out = tr.state; } }); return out; };
  const typed = live.liveState('a\nb\n').update({ changes: { from: 1, insert: 'X' }, userEvent: 'input.type' }).state;
  const agent = 'aX\nb\nagent\n';
  const after = typed.update(ext.outsideUpdate(typed, agent)).state;
  assert.equal(after.doc.toString(), agent);
  assert.equal(undo(after).doc.toString(), 'a\nb\nagent\n', 'undo removes the typed X and keeps the outside change');
  assert.equal(ext.outsideUpdate(after, agent), null, 'the same text again is no change');
  const plain = typed.update({ changes: ext.externalChanges(typed.doc.toString(), agent) }).state;
  assert.equal(undo(plain).doc.toString(), 'aX\nb\n', 'negative control: without the annotation, undo takes the outside change back');
});

test('the external queue holds a change until composition ends', async () => {
  const { st, ext } = await load();
  const q = new ext.ExternalQueue();
  assert.equal(q.offer('one', false), 'one', 'no composition: applied now');
  assert.equal(q.offer('two', true), null, 'composing: nothing is applied under it');
  assert.equal(q.offer('three', true), null, 'a later change replaces the held one');
  assert.equal(q.flush(), 'three', 'composition end: the latest');
  assert.equal(q.flush(), null, 'once');
  q.offer('four', true);
  assert.equal(q.offer('five', false), 'five', 'a newer change after the composition is applied now');
  assert.equal(q.flush(), null, 'and the held one is gone');
  /* What the operator composed meanwhile is kept: the held change lands on the text as it is now. */
  const base = st.Text.of(['a', 'b', '']);
  const composed = st.ChangeSet.of({ from: 1, insert: 'に' }, base.length);
  const landed = ext.heldChanges(base, 'a\nb\nagent\n', composed).apply(composed.apply(base)).toString();
  assert.equal(landed, 'aに\nb\nagent\n');
});

test('syntax is hidden off the cursor line and shown on it', async () => {
  const { live, hide } = await load();
  const doc = '**bold** and *it* ~~gone~~ `code` [link](http://x "t")\nsecond line';
  const s = live.liveState(doc);
  const off = hide.hiddenRanges(s, new Set([2]));
  assert.deepEqual(texts(doc, off), ['**', '**', '*', '*', '~~', '~~', '`', '`', '[', '](http://x "t")']);
  assert.ok(off.every((r: { kind: string }) => r.kind === 'mark' || r.kind === 'link'));
  assert.equal(shown(doc, off), 'bold and it gone code link\nsecond line');
  assert.deepEqual(hide.hiddenRanges(s, new Set([1])), [], 'on the cursor line everything shows');
  const onLine1 = s.update({ selection: { anchor: 3 } }).state;
  assert.deepEqual([...hide.activeLinesOf(onLine1)], [1], 'the cursor line is active');
  const across = s.update({ selection: { anchor: 3, head: doc.length } }).state;
  assert.deepEqual([...hide.activeLinesOf(across)], [1, 2], 'a selection makes every line it touches active');
  const inner = hide.hiddenRanges(s, new Set(), [{ from: doc.indexOf('second'), to: doc.length }]);
  assert.deepEqual(inner, [], 'only the given ranges are walked');
});

test('headings hide their # marker', async () => {
  const { live, hide } = await load();
  const doc = '# Title\n### Sub ###\n#hashtag\ntext';
  const r = hide.hiddenRanges(live.liveState(doc), new Set([4]));
  assert.deepEqual(texts(doc, r), ['# ', '### ', ' ###']);
  assert.ok(r.every((x: { kind: string }) => x.kind === 'heading'));
  assert.equal(shown(doc, r), 'Title\nSub\n#hashtag\ntext', 'a #hashtag is not a heading');
  assert.deepEqual(texts(doc, hide.hiddenRanges(live.liveState(doc), new Set([1]))), ['### ', ' ###'], 'the cursor line shows its #');
});

test('bullets become one list range and keep their indentation', async () => {
  const { live, hide } = await load();
  const doc = '- a\n  - b\n    * c\n1. d\n- [ ] e\n1. [x] f\n\nend';
  const r = hide.hiddenRanges(live.liveState(doc), new Set([8]));
  const lists = r.filter((x: { kind: string }) => x.kind === 'list');
  assert.deepEqual(texts(doc, lists), ['-', '-', '*'], 'one range per bullet, just its marker');
  assert.deepEqual(lists.map((x: { from: number }) => x.from), [0, 6, 14]);
  for (const x of r) assert.ok(!/^ /.test(doc.slice(x.from, x.to)), 'indentation is never hidden');
  const tasks = r.filter((x: { kind: string }) => x.kind === 'task');
  assert.deepEqual(texts(doc, tasks), ['- [ ]', '[x]'], 'a bullet task becomes its box; a numbered one keeps its number');
  assert.equal(shown(doc, r).split('\n')[3], '1. d', 'numbered markers stay');
});

test('unknown constructs are untouched', async () => {
  const { live, hide } = await load();
  for (const doc of ['> [!note] x', '$$x$$', '> **quoted** and *it*', '![img](p.png)', '---\ntitle: x\n# comment\n---\n']) {
    assert.deepEqual(hide.hiddenRanges(live.liveState(doc), new Set()), [], JSON.stringify(doc));
  }
  const fm = '---\ntitle: **x**\n---\n**y**';
  assert.deepEqual(texts(fm, hide.hiddenRanges(live.liveState(fm), new Set())), ['**', '**'], 'frontmatter stays raw; the body after it does not');
});

test('task toggle changes exactly one character', async () => {
  const { live, tasks } = await load();
  const doc = '- [ ] one\n- [x] two\n3. [X] three\nplain';
  const s = live.liveState(doc).update({ selection: { anchor: doc.length } }).state;
  const one = (lineNo: number, want: string) => {
    const line = s.doc.line(lineNo);
    const tr = s.update(tasks.toggleTask(s, line.from));
    const changes: Array<[number, number, string]> = [];
    tr.changes.iterChanges((fa: number, ta: number, _fb: number, _tb: number, ins: any) => changes.push([fa, ta, ins.toString()]));
    assert.equal(changes.length, 1, 'one change');
    assert.equal(changes[0][1] - changes[0][0], 1, 'of one character');
    assert.equal(changes[0][2], want);
    assert.equal(tr.state.selection.main.head, doc.length, 'the selection stays where it was');
    assert.notEqual(tr.state.doc.lineAt(tr.state.selection.main.head).number, lineNo, 'and not on the toggled line');
    return tr.state.doc.toString();
  };
  assert.equal(one(1, 'x'), '- [x] one\n- [x] two\n3. [X] three\nplain');
  assert.equal(one(2, ' '), '- [ ] one\n- [ ] two\n3. [X] three\nplain');
  assert.equal(one(3, ' '), '- [ ] one\n- [x] two\n3. [ ] three\nplain');
  assert.equal(tasks.toggleTask(s, s.doc.line(4).from), null, 'a line with no task: nothing');
});

/* The viewer: openViewer is the one save path (§ 4.1), so the Live branch is wired exactly like the Source branch. */
function viewerSource(app: string): string {
  const start = app.indexOf('async function openViewer(');
  assert.ok(start >= 0, 'openViewer exists');
  const end = app.indexOf('\n/* Vault-note sanitizer.', start);
  assert.ok(end > start, 'openViewer ends where the sanitizer begins');
  return app.slice(start, end);
}
const bodyOf = (src: string, head: string, len: number): string => {
  const i = src.indexOf(head);
  assert.ok(i >= 0, `${head} exists`);
  return src.slice(i, i + len);
};

test('wiring', () => {
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  const v = viewerSource(app);

  const liveBranch = bodyOf(v, "if (mode === 'live') {", 900);
  const setsRef = (x: string) => /editorRef = window\.AiosLive\.create\(\{/.test(x);
  assert.ok(setsRef(liveBranch), 'the live branch makes its editor the viewer\'s editorRef');
  assert.equal(setsRef(liveBranch.replace('editorRef = window.AiosLive', 'const live = window.AiosLive')), false, 'negative control');
  const sharesHooks = (x: string) => /\.\.\.editHooks\(/.test(x);
  assert.ok(sharesHooks(liveBranch), 'with the same hooks as the source branch');
  assert.ok(sharesHooks(bodyOf(v, 'buildCodeEditor(toEditor(file.content)', 400)), 'which the source branch uses too');
  assert.equal(sharesHooks(liveBranch.replace('...editHooks(', '...otherHooks(')), false, 'negative control');
  assert.match(liveBranch, /text: toEditor\(file\.content\)/, 'the editor holds the text in LF, as Source does');
  assert.match(liveBranch, /readOnly: file\.editable === false/, 'a read-only note stays read-only here too');

  const hooks = bodyOf(v, 'const editHooks = (after) => ({', 600);
  const dirties = (x: string) => /onInput: \(v\) => \{ file\.content = v; setDirty\(true\);/.test(x);
  assert.ok(dirties(hooks), 'onInput keeps the text on screen and marks the note dirty (the lease)');
  assert.equal(dirties(hooks.replace('setDirty(true);', '')), false, 'negative control');
  assert.match(hooks, /saveTimer = setTimeout\(\(\) => \{ saveTimer = null; void after\(v\); \}, 700\)/, 'autosave 700 ms after typing stops');
  assert.match(hooks, /onSave: \(v\) => \{ if \(saveTimer\) clearTimeout\(saveTimer\); void after\(v\); \}/);
  assert.match(hooks, /onBlur: \(v\) => \{ if \(paneObj\.dirty\)/);
  assert.match(bodyOf(v, "if (mode === 'live') {", 300), /const after = \(v\) => save\(v\);/, 'saved through the one save() chain');

  const paint = bodyOf(v, 'function paint() {', 300);
  assert.match(paint, /editorRef\?\.destroy\?\.\(\);\s*editorRef = null;/, 'a repaint destroys the editor it replaces');
  assert.match(v, /paneObj\.dispose = \(\) => \{ editorRef\?\.destroy\?\.\(\); \};/);
  assert.match(app.slice(app.indexOf('function closePane('), app.indexOf('function closePane(') + 500), /if \(p\.dispose\) p\.dispose\(\);/, 'and so does closing the tab');

  /* Three buttons for a note, two for any other renderable file; the thumb is placed by data-pos. */
  const sw = bodyOf(v, 'if (renderable && editable) {', 2200);
  assert.match(sw, /const bR = mk\(t\('viewer\.rendered'\), 'rendered', 'eye'\);/);
  const liveOnlyForNotes = (x: string) => /const bL = MD_EXT\.test\(name\) \? mk\(t\('viewer\.live'\), 'live', '[a-zA-Z]+'\) : null;/.test(x);
  assert.ok(liveOnlyForNotes(sw), 'the Live button exists for markdown files only');
  assert.equal(liveOnlyForNotes(sw.replace('MD_EXT.test(name) ? ', 'true ? ')), false, 'negative control');
  assert.match(sw, /const bS = mk\(t\('viewer\.edit'\), 'source', 'design'\);/);
  assert.match(sw, /seg\.dataset\.pos = /, 'the viewer\'s thumb is placed by position');
  assert.doesNotMatch(sw, /seg\.dataset\.mode/, 'and no longer borrows Chat | Terminal\'s data-mode');
  const css = fs.readFileSync('renderer/theme.css', 'utf8');
  assert.match(css, /\.zview\.vview\[data-pos="1"\]::before \{ transform: translateX\(28px\); \}/);
  assert.match(css, /\.zview\.vview\[data-pos="2"\]::before \{ transform: translateX\(56px\); \}/);
  assert.match(css, /\.zview\[data-mode="terminal"\]::before \{ transform: translateX\(28px\); \}/, 'Chat | Terminal keeps its own');

  for (const loc of ['en', 'es', 'pt-br', 'el', 'fr']) {
    const bundle = JSON.parse(fs.readFileSync(`src/i18n/locales/${loc}.json`, 'utf8'));
    assert.equal(typeof bundle['viewer.live'], 'string', `${loc} has viewer.live`);
    assert.ok(bundle['viewer.live'].trim().length > 0, `${loc}'s viewer.live is not empty`);
  }
  assert.match(fs.readFileSync('renderer/i18n.js', 'utf8'), /"viewer\.live"/, 'the generated bundle carries it');

  const theme = fs.readFileSync('editor/live/theme.mjs', 'utf8');
  assert.doesNotMatch(theme, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'colours come only from theme.css variables');
  assert.match(theme, /var\(--ink\)/);
});

/* Typing writes what was typed (§ 4.2). Input handlers and transaction filters run only in a view, so a state-level round trip
   never meets them: these read the editor's state for them, and type through them the way the view does. */
test('typing adds only what was typed: no input handler, no filter that writes', async () => {
  const { st, view, md, live } = await load();
  const handlersOf = (s: any) => s.facet(view.EditorView.inputHandler);
  /** `text` typed at the end: each input handler may take it over, as in the view; if none does, it is inserted as it is. */
  const type = (s: any, text: string) => {
    const at = s.doc.length;
    const plain = () => s.update({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: 'input.type' });
    let out = s;
    const fake = { state: s, composing: false, dispatch: (...trs: any[]) => { for (const tr of trs.flat()) out = tr.state; } };
    for (const h of handlersOf(s)) if (h(fake, at, at, text, plain)) return out.doc.toString();
    return plain().state.doc.toString();
  };
  const s = live.liveState('<div').update({ selection: { anchor: 4 } }).state;
  assert.deepEqual(handlersOf(s), [], 'no input handler: nothing can take a keystroke over');
  assert.equal(type(s, '>'), '<div>', 'typing > after <div adds the > and nothing else');
  for (const [name, facet] of [['transactionFilter', st.EditorState.transactionFilter], ['changeFilter', st.EditorState.changeFilter],
                               ['clipboardInputFilter', view.EditorView.clipboardInputFilter]] as const) {
    assert.deepEqual(s.facet(facet), [], `no ${name}: no transaction or paste is rewritten`);
  }
  const stock = st.EditorState.create({ doc: '<div', selection: { anchor: 4 }, extensions: md.markdown() });
  assert.equal(handlersOf(stock).length, 1, 'negative control: markdown()\'s default HTML support has one');
  assert.equal(type(stock, '>'), '<div></div>', 'negative control: and it adds a closing tag nobody typed');
});

test('Enter is a plain line break and Backspace removes one character', async () => {
  const { st, view, md, cmd, live } = await load();
  /** The key run as the view runs it: the bindings for it in the order the editor's keymaps give them, until one handles it. */
  const press = (s: any, key: string) => {
    let out = s;
    const target = { state: s, dispatch: (tr: any) => { out = tr.state; } };
    for (const b of s.facet(view.keymap).flat()) if (b.key === key && b.run && b.run(target)) return out.doc.toString();
    return s.doc.toString();
  };
  const at = (doc: string, pos = doc.length, extensions?: unknown) =>
    (extensions ? st.EditorState.create({ doc, selection: { anchor: pos }, extensions }) : live.liveState(doc).update({ selection: { anchor: pos } }).state);
  for (const line of ['- a', '  - b', '1. x', '- [ ] t', '> q', '    code', 'trailing  ', '\t- tab']) {
    assert.equal(press(at(line), 'Enter'), line + '\n', `Enter after ${JSON.stringify(line)}: no list markup, no indentation, spaces kept`);
  }
  assert.equal(press(at('ab', 1), 'Enter'), 'a\nb', 'mid-line: the line splits, nothing else');
  assert.equal(press(at('- a', 3, [md.markdown(), view.keymap.of(cmd.defaultKeymap)]), 'Enter'), '- a\n- ', 'negative control: markdown()\'s keymap continues the list');
  for (const [doc, pos, want] of [['    x', 4, '   x'], ['ab', 2, 'a'], ['- [ ] ', 6, '- [ ]'], ['- ', 2, '-'], ['a\nb', 2, 'ab']] as const) {
    assert.equal(press(at(doc, pos), 'Backspace'), want, `Backspace at ${pos} of ${JSON.stringify(doc)}: one character`);
  }
  assert.equal(press(at('    x', 4, view.keymap.of(cmd.defaultKeymap)), 'Backspace'), '  x', 'negative control: the default Backspace deletes an indent unit');
});

test('the editor reports the operator\'s edits only: never an outside change, never on a read-only note', async () => {
  const { st, live, ext, tasks } = await load();
  const s = live.liveState('- [ ] a\nb\n');
  const typed = s.update({ changes: { from: 8, insert: 'X' }, userEvent: 'input.type' });
  const outside = s.update(ext.outsideUpdate(s, '- [ ] a\nb\nagent\n'));
  assert.equal(ext.operatorEdited([typed], false), true, 'typing is input');
  assert.equal(ext.operatorEdited([s.update(tasks.toggleTask(s, 0))], false), true, 'so is ticking a box');
  assert.equal(ext.operatorEdited([outside], false), false, 'an outside change is not');
  assert.equal(ext.operatorEdited([outside, typed], false), true, 'one typed change among them is');
  assert.equal(ext.operatorEdited([typed], true), false, 'a read-only note reports nothing');
  assert.equal(ext.operatorEdited([s.update({ selection: { anchor: 2 } })], false), false, 'moving the cursor is not an edit');
  const unmarked = s.update({ changes: outside.changes, annotations: st.Transaction.addToHistory.of(false) });
  assert.equal(ext.operatorEdited([unmarked], false), true, 'negative control: the outside mark is what tells them apart');
});

/** A view as OutsideFeed sees it: its state, dispatch, composition and whether it is closed. Like the editor's update listener,
    every change to the text is handed to the feed. */
function fakeView(st: any, doc: string) {
  const v: any = { state: st.EditorState.create({ doc }), compositionStarted: false, destroyed: false, dispatched: 0, feed: null };
  v.dispatch = (spec: any) => { const tr = v.state.update(spec); v.state = tr.state; v.dispatched++; if (tr.docChanged) v.feed?.typed(tr.changes); };
  return v;
}

test('a change held for a composition is saved with it, and lands when the editor closes', async () => {
  const { st, ext } = await load();
  const run = (dropOnClose: boolean) => {
    const v = fakeView(st, 'a\nb\n');
    const feed = (v.feed = new ext.OutsideFeed(v));
    assert.equal(v.dispatched, 0, 'making the feed dispatches nothing');
    v.compositionStarted = true;
    assert.equal(feed.replace('a\nb\nagent\n'), true, 'a composition is open: held');
    assert.equal(v.dispatched, 0, 'nothing is applied under it');
    v.dispatch({ changes: { from: 1, insert: 'に' } });   // the operator composes
    assert.equal(feed.value(), 'aに\nb\nagent\n', 'a save meanwhile has the agent\'s line and what was composed');
    assert.equal(feed.land(), false, 'still composing: still held');
    if (dropOnClose) feed.held = null;
    else assert.equal(feed.land(true), true, 'closing: it lands now');
    v.destroyed = true;
    return { v, feed };
  };
  const { v, feed } = run(false);
  assert.equal(v.state.doc.toString(), 'aに\nb\nagent\n', 'in the text itself, which the closed editor still holds');
  assert.equal(feed.value(), 'aに\nb\nagent\n', 'so the save still to come keeps it');
  assert.equal(feed.replace('aに\nb\nagent\nmerged\n'), false, 'a closed editor applies at once: no composition to wait for');
  assert.equal(v.state.doc.toString(), 'aに\nb\nagent\nmerged\n');
  assert.equal(run(true).feed.value(), 'aに\nb\n', 'negative control: dropped at close, the agent\'s line is gone from what is saved');

  const index = fs.readFileSync('editor/live/index.mjs', 'utf8');
  const destroy = bodyOf(index, 'destroy() {', 300);
  const landsFirst = (x: string) => { const l = x.indexOf('feed.land(true);'), d = x.indexOf('view.destroy();'); return l >= 0 && d > l; };
  assert.ok(landsFirst(destroy), 'the editor\'s destroy() lands a held change before it lets go of the view');
  assert.equal(landsFirst(destroy.replace('feed.land(true);', '')), false, 'negative control');
  const polls = (x: string) => /if \(feed\.replace\(text\) && !poll\) poll = setInterval\(/.test(x);
  assert.ok(polls(bodyOf(index, 'replaceText(text) {', 200)), 'the composition poll starts only for a held change');
  assert.equal(polls(bodyOf(index, 'replaceText(text) {', 200).replace('feed.replace(text) && ', '')), false, 'negative control');
});

test('creating the editor dispatches nothing, and only the operator\'s edits reach onInput', () => {
  const index = fs.readFileSync('editor/live/index.mjs', 'utf8');
  const head = index.indexOf('export function create(');
  const create = index.slice(head, index.indexOf('  return {', head));
  const quiet = (x: string) => !/\.dispatch\(/.test(x);
  assert.ok(quiet(create), 'building the state and the view dispatches nothing');
  assert.equal(quiet(create + 'view.dispatch({});'), false, 'negative control');
  assert.match(create, /EditorState\.create\(\{ doc: opts\.text, /, 'the state holds the viewer\'s text as given');
  const guarded = (x: string) => /if \(operatorEdited\(u\.transactions, readOnly\)\) opts\.onInput\(feed\.value\(\)\);/.test(x);
  assert.ok(guarded(create), 'onInput is called through the guard tested above');
  assert.equal(guarded(create.replace('if (operatorEdited(u.transactions, readOnly)) ', '')), false, 'negative control');
});

test('lines added at the top keep a caret at the start of the first line on its line', async () => {
  const { st, ext } = await load();
  const old = '# Title\nbody\n', neu = '---\ntags: [x]\n---\n# Title\nbody\n';
  const s = st.EditorState.create({
    doc: old,
    selection: st.EditorSelection.create([st.EditorSelection.cursor(0), st.EditorSelection.cursor(old.indexOf('body') + 2)]),
    extensions: st.EditorState.allowMultipleSelections.of(true),
  });
  const next = s.update(ext.outsideUpdate(s, neu)).state;
  assert.equal(next.doc.toString(), neu);
  const [h0, hb] = next.selection.ranges.map((r: { head: number }) => r.head);
  assert.equal(neu.slice(h0, h0 + 7), '# Title', 'the caret at the start of line 1 stays before its own text');
  assert.equal(neu.slice(hb - 2, hb + 2), 'body', 'a caret elsewhere maps as usual');
  assert.equal(s.update({ changes: ext.externalChanges(old, neu) }).state.selection.main.head, 0, 'negative control: CodeMirror\'s own mapping leaves it on the new first line');
  const v = fakeView(st, old);
  const feed = (v.feed = new ext.OutsideFeed(v));
  v.compositionStarted = true;
  feed.replace(neu);
  v.compositionStarted = false;
  assert.equal(feed.land(), true);
  assert.equal(neu.slice(v.state.selection.main.head, v.state.selection.main.head + 7), '# Title', 'the same when it lands after a composition');
  const one = st.EditorState.create({ doc: '- [ ] a', selection: { anchor: 0 } });
  assert.equal(one.update(ext.outsideUpdate(one, '- [x] a')).state.selection.main.head, 0, 'a change within the line leaves it alone');
});
