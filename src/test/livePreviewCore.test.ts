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
const load = async () => {
  const lang = await cm('language');
  const live = await importEsm('editor/live/index.mjs');
  return {
    st: await cm('state'),
    view: await cm('view'),
    cmd: await cm('commands'),
    md: await cm('lang-markdown'),
    lang,
    /* liveState as the tests read it: its whole document parsed (settled, below), so no test reads ranges or decorations
       from a first parse that the machine's load cut short. */
    live: { ...live, liveState: (doc: string, opts?: unknown) => settled(lang, live.liveState(doc, opts)) },
    hide: await importEsm('editor/live/hide.mjs'),
    ext: await importEsm('editor/live/external.mjs'),
    tasks: await importEsm('editor/live/tasks.mjs'),
  };
};
/** What renders beyond inline markup (§ 3.3): wikilinks, frontmatter, tables, fenced code, and link clicks. */
const loadBlocks = async () => ({
  ...(await load()),
  js: await cm('lang-javascript'),
  html: await cm('lang-html'),
  hl: await importEsm('node_modules/@lezer/highlight/dist/index.js'),
  wiki: await importEsm('editor/live/wikilink.mjs'),
  fm: await importEsm('editor/live/frontmatter.mjs'),
  blocks: await importEsm('editor/live/blocks.mjs'),
  links: await importEsm('editor/live/links.mjs'),
});

/** The whole syntax tree of `s`, parsed to the end (a state with no view parses only its start on creation). */
const fullTree = (lang: any, s: any) => lang.ensureSyntaxTree(s, s.doc.length, 5000);
/** `s` with its whole document parsed, as a view's parse loop leaves it on screen. A state built without a view parses only
    what fits in CodeMirror's 20 ms budget (on creation and after each change), which on a loaded machine can stop after the
    first lines; syntaxTree(state) and the block field keep that tree, so ranges read from it came back short. fullTree
    finishes the parse in place, and the next transaction carries the whole tree into the state and the block field. */
const settled = (lang: any, s: any) => { fullTree(lang, s); return s.update({}).state; };
/** The node names in [from, to] of `s`'s tree, outermost first. */
const namesIn = (lang: any, s: any, from: number, to: number) => {
  const out: string[] = [];
  fullTree(lang, s).iterate({ from, to, enter: (n: { name: string }) => { out.push(n.name); } });
  return out;
};
/** The decorations the editor's state provides itself (the block field: widgets, fences, code lines), as { from, to, spec }.
    The inline ones come from a view plugin, which a state alone does not run. */
const blockDecos = (view: any, s: any) => {
  const out: Array<{ from: number; to: number; spec: any }> = [];
  for (const set of s.facet(view.EditorView.decorations)) {
    if (typeof set === 'function') continue;
    set.between(0, s.doc.length, (from: number, to: number, d: any) => { out.push({ from, to, spec: d.spec }); });
  }
  return out.sort((a, b) => a.from - b.from || a.to - b.to);
};
/** The text each replacing decoration of the block field covers (fences, widgets), in document order. */
const replaced = (view: any, s: any) => blockDecos(view, s).filter((d) => d.from < d.to).map((d) => s.doc.sliceString(d.from, d.to));
/** The state with the cursor at `pos` and the editor focused: the cursor's lines then show raw. */
const focusedAt = (blocks: any, s: any, pos: number) => s.update({ selection: { anchor: pos }, effects: blocks.focusEffect.of(true) }).state;
/** A plain left click on `target` (a stand-in for a DOM element), recording whether its default was prevented. */
const press = (target: unknown, mods: Record<string, unknown> = {}) => {
  const e: any = { button: 0, detail: 1, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods, target, prevented: false };
  e.preventDefault = () => { e.prevented = true; };
  return e;
};
/** A view as the click handlers see it: its state, focus, the position a DOM node maps to, and every dispatch. */
const clickView = (s: any, at: number, hasFocus = false) => {
  const v: any = { state: s, hasFocus, dispatched: [] as any[], focused: 0 };
  v.posAtDOM = () => at;
  v.focus = () => { v.focused++; };
  v.dispatch = (spec: any) => { v.dispatched.push(spec); };
  return v;
};
/** A stand-in for a DOM element: `closest(selector)` answers from `map` ('self' is the element itself). */
const elem = (map: Record<string, unknown>, dataset: Record<string, string> = {}) => {
  const n: any = { dataset };
  n.closest = (sel: string) => (sel in map ? (map[sel] === 'self' ? n : map[sel]) : null);
  return n;
};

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

test('a first parse cut short by a loaded machine: ranges read once the state is settled are whole', async () => {
  const { lang, hide } = await load();
  const editor = await importEsm('editor/live/index.mjs');   // the editor's own liveState, not load()'s settled one
  const doc = '- a\n  - b\n    * c\n1. d\n- [ ] e\n1. [x] f\n\nend';
  const clock = Date.now;
  let t = clock();
  Date.now = () => (t += 1000);   // each clock read a second later: CodeMirror's 20 ms parse budget runs out at once
  let s: any;
  try { s = editor.liveState(doc); } finally { Date.now = clock; }
  const tasks = (st: any) => texts(doc, hide.hiddenRanges(st, new Set([8])).filter((x: { kind: string }) => x.kind === 'task'));
  assert.ok(lang.syntaxTree(s).length < doc.length, 'the first tree stops short of the end, as it did under load');
  assert.deepEqual(tasks(s), [], 'negative control: read from that tree, the tasks are missing (the flaky failure)');
  assert.deepEqual(tasks(settled(lang, s)), ['- [ ]', '[x]'], 'settled, they are all there');
});

test('unknown constructs are untouched', async () => {
  const { live, hide } = await load();
  for (const doc of ['> [!note] x', '$$x$$', '> **quoted** and *it*', '![img](p.png)', '---\ntitle: x\n# comment\n---\n',
                     '![[x.png]]', '> [!note] see [[Note]]', '<div>\n[[Note]] **b**\n</div>', '[^1] and [^1]: note', '[[]] [[#h]]']) {
    assert.deepEqual(hide.hiddenRanges(live.liveState(doc), new Set()), [], JSON.stringify(doc));
  }
  const fm = '---\ntitle: **x**\n---\n**y**';
  assert.deepEqual(texts(fm, hide.hiddenRanges(live.liveState(fm), new Set())), ['**', '**'], 'frontmatter is not markdown; the body after it is');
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
  assert.match(bodyOf(v, "if (mode === 'live') {", 300), /const after = \(v\) => save\(v\)\.then\(/, 'saved through the one save() chain');

  const paint = bodyOf(v, 'function paint() {', 900);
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

/* A file dropped from the desktop would be read and inserted by CodeMirror's own drop handler, then autosaved. */
test('a file drop is declined; a text drop is left to the editor', async () => {
  const { live } = await load();
  const drop = (dataTransfer: unknown) => { const e = { dataTransfer, prevented: false, preventDefault() { e.prevented = true; } }; return { taken: live.declineFileDrop(e), prevented: e.prevented }; };
  assert.deepEqual(drop({ files: [{ name: 'other.md' }], getData: () => '' }), { taken: true, prevented: true }, 'a file: declined, the browser default stopped too');
  assert.deepEqual(drop({ files: [], getData: () => '/vault/note.md' }), { taken: false, prevented: false }, 'text (the explorer\'s path): inserted as before');
  assert.deepEqual(drop(null), { taken: false, prevented: false });
  const src = fs.readFileSync('editor/live/index.mjs', 'utf8');
  const wired = (x: string) => /const fileDrops = EditorView\.domEventHandlers\(\{ drop: declineFileDrop \}\);/.test(x) && /keys\(save, step\),\n\s*fileDrops,/.test(x.slice(x.indexOf('function liveExtensions(')));
  assert.ok(wired(src), 'every Live Preview editor carries it');
  assert.equal(wired(src.replace('    fileDrops,\n', '')), false, 'negative control');
});

/* Enter continues a list, a task or a quote, and Backspace right after a marker removes it (liveEnter.test.ts). Everywhere
   else the keys write what they say, as Source's textarea does; Shift+Enter does so everywhere, lists included. */
test('Shift+Enter is a plain line break, Enter off a list adds no indentation, and Backspace on ordinary text removes one character', async () => {
  const { st, view, md, cmd, live } = await load();
  /** The key run as the view runs it: the bindings for it in the order the editor's keymaps give them, until one handles it.
      `Shift-<key>` runs a binding's `shift` command. */
  const press = (s: any, key: string) => {
    const shift = key.startsWith('Shift-'), name = shift ? key.slice(6) : key;
    let out = s;
    const target = { state: s, dispatch: (tr: any) => { out = tr.state; } };
    for (const b of s.facet(view.keymap).flat()) {
      const run = shift ? b.shift : b.run;
      if (b.key === name && run && run(target)) return out.doc.toString();
    }
    return s.doc.toString();
  };
  const at = (doc: string, pos = doc.length, extensions?: unknown) =>
    (extensions ? st.EditorState.create({ doc, selection: { anchor: pos }, extensions }) : live.liveState(doc).update({ selection: { anchor: pos } }).state);
  for (const line of ['- a', '  - b', '1. x', '- [ ] t', '> q', '- ', '    code', 'trailing  ', '\t- tab']) {
    assert.equal(press(at(line), 'Shift-Enter'), line + '\n', `Shift+Enter after ${JSON.stringify(line)}: no list markup, no indentation, spaces kept`);
  }
  for (const line of ['    code', 'trailing  ', '\t- tab', '# Heading', '  indented text']) {
    assert.equal(press(at(line), 'Enter'), line + '\n', `Enter after ${JSON.stringify(line)}: not a list, so a line break, no indentation, spaces kept`);
  }
  assert.equal(press(at('ab', 1), 'Enter'), 'a\nb', 'mid-line: the line splits, nothing else');
  assert.equal(press(at('  x', 3, [md.markdown(), view.keymap.of(cmd.defaultKeymap)]), 'Enter'), '  x\n  ', 'negative control: the default Enter indents');
  for (const [doc, pos, want] of [['    x', 4, '   x'], ['ab', 2, 'a'], ['- a', 3, '- '], ['- [ ] t', 7, '- [ ] '], ['a\nb', 2, 'ab']] as const) {
    assert.equal(press(at(doc, pos), 'Backspace'), want, `Backspace at ${pos} of ${JSON.stringify(doc)}: one character`);
  }
  assert.equal(press(at('- ', 2), 'Shift-Backspace'), '-', 'Shift+Backspace stays one character, after a marker too');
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
  const create = index.slice(head, index.indexOf('  const handle = {', head));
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

/* ── What renders beyond inline markup (§ 3.3): wikilinks, frontmatter, tables, fenced code, and link clicks. ── */

test('wikiTarget parses the plain, |alias, #heading and combined forms', async () => {
  const { wiki, live, hide, lang } = await loadBlocks();
  assert.deepEqual(wiki.wikiTarget('[[Note]]'), { target: 'Note', heading: null, alias: null });
  assert.deepEqual(wiki.wikiTarget('[[Note|shown]]'), { target: 'Note', heading: null, alias: 'shown' });
  assert.deepEqual(wiki.wikiTarget('[[Note#Plan]]'), { target: 'Note', heading: 'Plan', alias: null });
  assert.deepEqual(wiki.wikiTarget('[[ Daily Note #Plan | today ]]'), { target: 'Daily Note', heading: 'Plan', alias: 'today' }, 'trimmed, as Reading trims');
  assert.deepEqual(wiki.wikiTarget('Daily Note#Plan|today'), { target: 'Daily Note', heading: 'Plan', alias: 'today' }, 'the inner text alone too');
  assert.deepEqual(wiki.wikiTarget('[[a|b#c]]'), { target: 'a', heading: null, alias: 'b#c' }, 'the first | ends the target, as in Reading');

  /* In the editor: one WikiLink node each, its brackets (and a target an alias replaces) hidden off the cursor's line. */
  const doc = '[[Note]] [[Note|shown]] [[Note#Plan]] [[a#h|al]]\nnext';
  const s = live.liveState(doc);
  assert.equal(namesIn(lang, s, 0, doc.indexOf('\n')).filter((n) => n === 'WikiLink').length, 4, 'four wikilinks');
  const off = hide.hiddenRanges(s, new Set([2]));
  assert.deepEqual(texts(doc, off), ['[[', ']]', '[[Note|', ']]', '[[', '#Plan]]', '[[a#h|', ']]']);
  assert.ok(off.every((r: { kind: string }) => r.kind === 'link'));
  assert.equal(shown(doc, off), 'Note shown Note al\nnext', 'each shows what Reading shows: the alias, else the target');
  assert.deepEqual(hide.hiddenRanges(s, new Set([1])), [], 'on the cursor line the markdown shows');
  for (const raw of ['![[x.png]]', '[[]]', '[[#h]]', '`[[code]]`']) {
    assert.ok(!namesIn(lang, live.liveState(raw), 0, raw.length).includes('WikiLink'), `${raw} is not a wikilink`);
  }
});

test('frontmatterRange finds every top-level key and rejects a --- not at offset 0', async () => {
  const { fm } = await loadBlocks();
  const head = ['---', 'a: 1', 'b: two words', 'c:', '  - x', '  - y', 'd: [p, q]', '# a comment', 'e: "quoted: colon"',
    'f: 6', 'g: 7', 'h: 8', 'i: 9', 'j:', '---'].join('\n');
  const r = fm.frontmatterRange(head + '\n# Body\n');
  assert.ok(r, 'found');
  assert.deepEqual([r.from, r.to], [0, head.length], 'from offset 0 to the end of the closing ---');
  assert.deepEqual(r.props.map((p: { key: string }) => p.key), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'], 'every top-level key, past Reading\'s 8');
  const value = (k: string) => r.props.find((p: { key: string }) => p.key === k).value;
  assert.equal(value('b'), 'two words');
  assert.equal(value('c'), '- x\n- y', 'a nested value is its raw text');
  assert.equal(value('d'), '[p, q]');
  assert.equal(value('e'), '"quoted: colon"', 'a value is never interpreted');
  assert.equal(value('j'), '');
  assert.deepEqual(Object.keys(r.props[0]).sort(), ['key', 'value']);
  assert.deepEqual(fm.frontmatterRange('---\n---'), { from: 0, to: 7, props: [] }, 'an empty block is one');
  assert.equal(fm.frontmatterRange('---\na: 1\n---')?.to, 12, 'closing at the end of the text');
  for (const text of ['\n---\na: 1\n---\n', 'x\n---\na: 1\n---\n', ' ---\na: 1\n---\n', '---\na: 1\n', '---\na: 1\n----\n', '--- \na: 1\n---\n', '---']) {
    assert.equal(fm.frontmatterRange(text), null, JSON.stringify(text));
  }
});

test('frontmatter is not parsed as markdown', async () => {
  const { st, live, md, fm, lang, hl, hide } = await loadBlocks();
  /* Its last line above the closing --- would be a setext heading, and a YAML comment an ATX heading. */
  const doc = '---\ntitle: x\n# a yaml comment\ntags: [daily]\n---\n# Body\ntext\n';
  const end = doc.indexOf('\n# Body');
  const s = live.liveState(doc);
  assert.deepEqual(namesIn(lang, s, 0, end), ['Document', 'Frontmatter'], 'one node, and nothing markdown inside it');
  assert.ok(namesIn(lang, s, end + 1, doc.length).includes('ATXHeading1'), 'the body after it is markdown');
  const h = hl.tagHighlighter([{ tag: hl.tags.heading, class: 'h' }, { tag: hl.tags.contentSeparator, class: 'rule' }]);
  const styledIn = (state: any) => {
    const out: string[] = [];
    hl.highlightTree(fullTree(lang, state), h, (from: number, _to: number, cls: string) => { if (from < end) out.push(cls); });
    return out;
  };
  assert.deepEqual(styledIn(s), [], 'no heading or rule styling inside it');
  assert.deepEqual(hide.hiddenRanges(s, new Set(), [{ from: 0, to: end }]), [], 'and nothing hidden');
  const stock = st.EditorState.create({ doc, extensions: md.markdown({ base: md.markdownLanguage }) });
  const without = namesIn(lang, stock, 0, end);
  assert.ok(without.includes('SetextHeading2') && without.includes('ATXHeading1'), 'negative control: plain markdown makes both headings');
  assert.ok(styledIn(stock).includes('h'), 'negative control: and styles them as headings');

  /* A closing --- typed far below an opening one, past blank lines, turns the top into frontmatter at once; deleting it
     turns it back. An incremental parse would otherwise keep the old blocks it can reuse. */
  const filler = Array.from({ length: 12 }, (_, i) => `paragraph ${i} with some words in it`).join('\n\n');
  const open = '---\ntitle: x\n\n# heading\n\n' + filler + '\n\nlast\n';
  const at = open.indexOf('last');
  const grow = (ext?: unknown) => {
    const before = ext ? st.EditorState.create({ doc: open, extensions: ext }) : live.liveState(open);
    fullTree(lang, before);
    const after = before.update({ changes: { from: at, insert: '---\n' } }).state;
    return { after, top: fullTree(lang, after).topNode.firstChild };
  };
  const { after: closed, top } = grow();
  assert.deepEqual([top.name, top.to], ['Frontmatter', at + 3], 'the frontmatter now reaches the new ---');
  const reopened = closed.update({ changes: { from: at, to: at + 4 } }).state;
  assert.equal(fullTree(lang, reopened).topNode.firstChild.name, 'HorizontalRule', 'and without it the top is a rule again');
  const stale = grow(md.markdown({ base: md.markdownLanguage, extensions: [fm.frontmatterBlock] })).top;
  assert.equal(stale.name, 'HorizontalRule', 'negative control: the block parser alone keeps the stale rule');
});

/* § 3.3: a construct not rendered yet shows as plain markdown. A setext heading's underline stays raw, so its text is not
   sized as a heading either. */
test('a setext heading shows plain: its underline raw and its text not styled as a heading', async () => {
  const { st, live, md, lang, hl, hide } = await loadBlocks();
  const h = hl.tagHighlighter([{ tag: hl.tags.heading, class: 'h' }]);
  const headed = (s: any, from: number, to: number) => {
    const out: string[] = [];
    hl.highlightTree(fullTree(lang, s), h, (a: number, b: number, cls: string) => { if (a < to && from < b) out.push(cls); });
    return out;
  };
  for (const doc of ['Title\n=====\n\ntext\n', 'Sub\n---\n\ntext\n', '**Bold** title\n===\n']) {
    const s = live.liveState(doc);
    const end = doc.indexOf('\n');
    assert.ok(namesIn(lang, s, 0, end).some((n) => /^SetextHeading[12]$/.test(n)), `${JSON.stringify(doc)} is a setext heading`);
    assert.deepEqual(headed(s, 0, end), [], `${JSON.stringify(doc)}: its text is not styled as a heading`);
    assert.deepEqual(hide.hiddenRanges(s, new Set()), [], `${JSON.stringify(doc)}: and nothing of it is hidden`);
    const stock = st.EditorState.create({ doc, extensions: md.markdown({ base: md.markdownLanguage }) });
    assert.ok(headed(stock, 0, end).includes('h'), 'negative control: plain markdown styles it as a heading');
  }
  const atx = live.liveState('# Title\n\ntext\n');
  assert.ok(headed(atx, 2, 7).includes('h'), 'an ATX heading is still a heading');
});

test('frontmatter shows every property as a chip until the cursor enters it', async () => {
  const { live, view, blocks, fm } = await loadBlocks();
  const s = live.liveState(DAILY);
  const end = DAILY.indexOf('\n\n# Friday');
  const [w] = blockDecos(view, s).filter((d) => d.spec.widget);
  assert.ok(w.spec.widget instanceof fm.PropsWidget, 'unfocused, as on opening: chips');
  assert.deepEqual([w.from, w.to, w.spec.block], [0, end, true]);
  assert.deepEqual(w.spec.widget.props.map((p: { key: string; value: string }) => `${p.key}: ${p.value}`), ['title: 2026-12-04', 'tags: [daily]', 'updated: 2026-12-04']);
  for (let n = 1; n <= 5; n++) {
    const on = focusedAt(blocks, s, s.doc.line(n).from);
    assert.equal(blockDecos(view, on).filter((d) => d.spec.widget instanceof fm.PropsWidget).length, 0, `the cursor on line ${n}: raw YAML`);
  }
  assert.equal(blockDecos(view, focusedAt(blocks, s, DAILY.indexOf('# Friday'))).filter((d) => d.spec.widget instanceof fm.PropsWidget).length, 1, 'elsewhere: chips');
  assert.equal(s.doc.toString(), DAILY, 'the text is untouched');
});

test('a table off the cursor becomes one widget and its source is untouched', async () => {
  const { live, view, blocks, hide, lang } = await loadBlocks();
  const doc = 'Before\n\n' + TABLE + '\nAfter\n';
  const from = doc.indexOf('| Item'), to = from + TABLE.length - 1;
  const s = focusedAt(blocks, live.liveState(doc), doc.length);
  const widgets = blockDecos(view, s).filter((d) => d.spec.widget);
  assert.equal(widgets.length, 1, 'one widget');
  const [w] = widgets;
  assert.deepEqual([w.from, w.to, w.spec.block], [from, to, true], 'a block covering the table\'s lines exactly');
  assert.ok(w.spec.widget instanceof blocks.TableWidget);
  const { head, aligns, rows } = w.spec.widget.model;
  assert.deepEqual(head.map((c: { text: string }) => c.text), ['Item', 'Owner', 'Done']);
  assert.deepEqual(aligns, ['left', 'right', 'center']);
  assert.deepEqual(rows.map((r: Array<{ text: string }>) => r.map((c) => c.text)), [['**one**', 'ana', '[x]'], ['two', '`bo`', '']], 'cell text as written, an empty cell kept');
  for (const c of [...head, ...rows.flat()]) assert.equal(doc.slice(from + c.at, from + c.at + c.text.length), c.text, 'each cell knows where its text is');
  assert.equal(s.doc.toString(), doc, 'its source is untouched');
  assert.deepEqual(hide.hiddenRanges(s, hide.activeLinesOf(s), [{ from, to }]), [], 'and nothing inside it is hidden inline');
  const typed = s.update({ changes: { from: 0, insert: 'Z' }, userEvent: 'input.type' }).state;
  const back = settled(lang, typed.update({ changes: { from: 0, to: 1 }, userEvent: 'delete.backward' }).state);
  assert.equal(back.doc.toString(), doc, 'an edit beside it undone leaves the text byte-identical');
  const [again] = blockDecos(view, back).filter((d) => d.spec.widget);
  assert.ok(again.spec.widget.eq(w.spec.widget), 'and the same table, so its DOM is kept');
  const src = ['editor/live/blocks.mjs', 'editor/live/frontmatter.mjs'].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const textOnly = (x: string) => !/innerHTML|insertAdjacentHTML|outerHTML/.test(x) && /\.textContent = /.test(x);
  assert.ok(textOnly(src), 'widget DOM holds note text as text, never as markup');
  assert.equal(textOnly(src + '\ncell.innerHTML = text;'), false, 'negative control');
});

test('a table with the cursor inside shows raw', async () => {
  const { live, view, blocks, hide } = await loadBlocks();
  const doc = 'Before\n\n' + TABLE + '\nAfter\n';
  const from = doc.indexOf('| Item'), to = from + TABLE.length - 1;
  const s = live.liveState(doc);
  const tables = (st: any) => blockDecos(view, st).filter((d) => d.spec.widget instanceof blocks.TableWidget).length;
  for (let n = s.doc.lineAt(from).number; n <= s.doc.lineAt(to).number; n++) {
    const on = focusedAt(blocks, s, s.doc.line(n).from + 1);
    assert.equal(tables(on), 0, `the cursor on table line ${n}: raw`);
    assert.deepEqual(hide.hiddenRanges(on, hide.activeLinesOf(on), [{ from, to }]), [], 'all of it, markup included');
  }
  assert.equal(tables(focusedAt(blocks, s, 2)), 1, 'the cursor elsewhere: the widget');
  assert.equal(tables(s.update({ selection: { anchor: from + 3 } }).state), 1, 'unfocused, with the cursor inside: the widget, as on opening');
  assert.equal(tables(s.update({ selection: { anchor: from - 2, head: from + 3 } , effects: blocks.focusEffect.of(true) }).state), 0, 'a selection reaching into it: raw');

  /* Clicking the widget puts the cursor in the clicked cell's source: a selection, never a change. */
  const [w] = blockDecos(view, s).filter((d) => d.spec.widget);
  const owner = w.spec.widget.model.head[1];
  const root = elem({ '.cm-lp-block': 'self' });
  const cell = elem({ '[data-at]': 'self', '.cm-lp-block': root }, { at: String(owner.at) });
  const v = clickView(s, from);
  const e = press(cell);
  assert.equal(blocks.blockHandlers.mousedown(e, v), true, 'handled');
  assert.equal(e.prevented, true);
  assert.equal(v.dispatched.length, 1, 'one dispatch');
  assert.equal(v.dispatched[0].changes, undefined, 'with no change');
  const after = s.update(v.dispatched[0]);
  assert.equal(after.docChanged, false);
  assert.equal(after.state.selection.main.head, from + owner.at, 'the cursor at the clicked cell\'s text');
  assert.equal(v.focused, 1, 'and the editor focused');
  assert.equal(tables(after.state.update({ effects: blocks.focusEffect.of(true) }).state), 0, 'so the raw table appears');
  assert.equal(blocks.blockHandlers.mousedown(press(elem({})), clickView(s, from)), false, 'a press anywhere else is the editor\'s');
});

test('a fenced block hides its fences off the block and keeps its body editable', async () => {
  const { live, view, blocks, lang } = await loadBlocks();
  const doc = 'Intro\n\n```js\nconst a = 1;\n```\n\nAfter';
  const open = doc.indexOf('```js'), body = doc.indexOf('const'), close = doc.lastIndexOf('```');
  const s = live.liveState(doc);
  const off = focusedAt(blocks, s, doc.length);
  assert.deepEqual(replaced(view, off), ['```js', '```'], 'the cursor off the block: both fence lines hidden');
  assert.deepEqual(replaced(view, focusedAt(blocks, s, open - 1)), ['```js', '```'], 'the line just above it is off the block too');
  const fences = blockDecos(view, off).filter((d) => d.from < d.to);
  for (const f of fences) {
    assert.equal(f.spec.block, true, 'each hidden as a whole line, so Home and End stay on the body\'s own lines');
    assert.deepEqual([off.doc.lineAt(f.from).from, off.doc.lineAt(f.to).to], [f.from, f.to]);
  }
  const visible = off.doc.toString().split('\n').filter((_l: string, i: number) => !fences.some((f) => off.doc.lineAt(f.from).number === i + 1));
  assert.deepEqual(visible, ['Intro', '', 'const a = 1;', '', 'After']);
  for (let p = body; p <= body + 'const a = 1;'.length; p++) {
    assert.ok(!fences.some((d) => d.from < p && p < d.to), `the body at ${p} is not covered`);
  }
  const lines = blockDecos(view, off).filter((d) => d.from === d.to && d.spec.class === 'cm-lp-code').map((d) => off.doc.lineAt(d.from).number);
  assert.deepEqual(lines, [3, 4, 5], 'every line of the block looks like code');
  assert.deepEqual(replaced(view, focusedAt(blocks, s, open + 2)), [], 'the cursor on the opening fence: both fences show');
  assert.deepEqual(replaced(view, focusedAt(blocks, s, close + 1)), [], 'and on the closing one');
  const inBody = focusedAt(blocks, s, body);
  assert.deepEqual(replaced(view, inBody), [], 'the cursor in the body: both fences show, so Up and Down reach them');
  assert.equal(blockDecos(view, inBody).filter((d) => d.spec.class === 'cm-lp-code').length, 3, 'and the block still looks like code');
  const typed = settled(lang, inBody.update({ changes: { from: body, insert: 'Z' }, selection: { anchor: body + 1 }, userEvent: 'input.type' }).state);
  assert.equal(typed.doc.sliceString(body, body + 6), 'Zconst', 'typing in the body edits it');
  assert.deepEqual(replaced(view, typed), [], 'with the fences still shown');
  const back = typed.update({ changes: { from: body, to: body + 1 }, userEvent: 'delete.backward' }).state;
  assert.equal(back.doc.toString(), doc, 'and deleting it leaves the text byte-identical');
  assert.notEqual(fullTree(lang, off).resolveInner(body + 1, 1).name, 'CodeText', 'the body is parsed as JavaScript, so it is highlighted');

  /* Raw: an empty block, a fence on a list item's line, a fence in a blockquote. */
  for (const raw of ['```\n```\n', '- ```js\n  x\n  ```\n', '> ```js\n> x\n> ```\n']) {
    assert.deepEqual(replaced(view, focusedAt(blocks, live.liveState('p\n\n' + raw), 0)), [], JSON.stringify(raw));
  }
});

test('Backspace at the start of a code body and Delete at its end edit a fence line that is in view', async () => {
  const { live, view, blocks } = await loadBlocks();
  /* Backspace at column 0 of the first body line joins it onto the opening fence (changing its language), and Delete at the
     end of the last body line pulls the closing fence up: each edits a fence line, so that line must not be hidden. */
  const doc = 'Intro\n\n```js\nconst a = 1;\n```\n\nAfter';
  const body = doc.indexOf('const'), end = body + 'const a = 1;'.length;
  /** The key run as the view runs it: the editor's bindings for it, in order, until one handles it. */
  const key = (s: any, name: string) => {
    let out = s;
    const target = { state: s, dispatch: (tr: any) => { out = tr.state; } };
    for (const b of s.facet(view.keymap).flat()) if (b.key === name && b.run && b.run(target)) break;
    return out;
  };
  /** The lines the block field hides (its replacing decorations), by number. */
  const hiddenLines = (s: any) => blockDecos(view, s).filter((d) => d.from < d.to).map((d) => s.doc.lineAt(d.from).number);
  const s = live.liveState(doc);
  assert.deepEqual(hiddenLines(focusedAt(blocks, s, doc.length)), [3, 5], 'negative control: off the block, both fence lines are hidden');

  const atStart = focusedAt(blocks, s, body);
  assert.deepEqual(hiddenLines(atStart), [], 'the cursor at column 0 of the first body line: no fence line hidden');
  const joined = key(atStart, 'Backspace');
  assert.equal(joined.doc.line(3).text, '```jsconst a = 1;', 'Backspace there edits the opening fence line, which was in view');
  assert.equal(joined.selection.main.head, joined.doc.line(3).from + 5, 'and the cursor stays on that line');

  const atEnd = focusedAt(blocks, s, end);
  assert.deepEqual(hiddenLines(atEnd), [], 'the cursor at the end of the last body line: no fence line hidden');
  const pulled = key(atEnd, 'Delete');
  assert.equal(pulled.doc.line(4).text, 'const a = 1;```', 'Delete there edits the closing fence line, which was in view');
});

test('code colours stay in fenced code: inline HTML, comments and link titles outside are uncoloured', async () => {
  const { st, live, lang, hl } = await loadBlocks();
  const code = await importEsm('editor/live/code.mjs');
  const outside = 'A <span class="x">y</span>, [l](https://e.com "title") and <!-- c -->\n\n<div class="b">\n</div>\n\n';
  const fences = '```html\n<span class="x">y</span> <!-- c -->\n```\n\n```js\nconst s = "title"; // c\n```\n';
  const doc = outside + fences;
  const s = live.liveState(doc);
  fullTree(lang, s);
  const split = outside.length;
  /** The classes given to each of `words` at or after `from` (before `to`), by a list of { from, to, cls }. */
  const classesOf = (toks: Array<{ from: number; to: number; cls: string }>, words: string[], from: number, to: number) =>
    words.map((w) => {
      const at = doc.indexOf(w, from);
      return [w, toks.filter((x) => x.from < at + w.length && at < x.to && at < to).map((x) => x.cls).join(' ')];
    });
  const words = ['span', 'class', '"title"', '<!-- c -->'];
  const toks = code.codeTokens(s);
  assert.ok(toks.length > 0 && toks.every((x: { from: number }) => x.from >= split), 'every code token is inside a fence');
  for (const [w, cls] of classesOf(toks, words, split, doc.length)) assert.match(cls, /cm-lp-c-/, `${w} in a fence is coloured`);
  assert.deepEqual(classesOf(toks, ['const', 'title', '// c'], doc.indexOf('```js'), doc.length).map(([, c]) => c),
    ['cm-lp-c-keyword', 'cm-lp-c-string', 'cm-lp-c-comment'], 'and so is JavaScript');
  for (const [w, cls] of classesOf(toks, words, 0, split)) assert.equal(cls, '', `${w} outside a fence: no code colour`);

  const unscoped: Array<{ from: number; to: number; cls: string }> = [];
  hl.highlightTree(fullTree(lang, s), code.codePalette, (from: number, to: number, cls: string) => { unscoped.push({ from, to, cls }); });
  for (const [w, cls] of classesOf(unscoped, words, 0, split)) assert.match(cls, /cm-lp-c-/, `negative control: unscoped, ${w} outside a fence is coloured`);

  /* And the editor's own style colours none of these tags, as before code blocks were rendered. */
  const t = hl.tags;
  for (const tag of [t.tagName, t.attributeName, t.string, t.comment, t.keyword, t.meta]) assert.equal(lang.highlightingFor(s, [tag]), null, `${tag} is not styled`);
  const global = st.EditorState.create({ doc, extensions: lang.syntaxHighlighting(lang.HighlightStyle.define([{ tag: t.tagName, color: 'red' }])) });
  assert.notEqual(lang.highlightingFor(global, [t.tagName]), null, 'negative control: a global style does colour a tag name');
  const src = fs.readFileSync('editor/live/index.mjs', 'utf8');
  const wired = (x: string) => /liveBlocks,\s*codeColours,/.test(x);
  assert.ok(wired(src), 'the scoped colours are part of the editor');
  assert.equal(wired(src.replace('codeColours,', '')), false, 'negative control');
});

test('an edit below unchanged frontmatter reuses the parse before it', async () => {
  const { live, lang } = await loadBlocks();
  /* RFC live-preview § 4.3: typing stays incremental. The frontmatter wrapper drops the reused head only when the block's
     extent changes; an edit far below leaves the head, frontmatter included, to be reused. */
  const wrapper = live.liveState('x').facet(lang.language).parser;
  const inner = wrapper.inner;
  const seen: Array<Array<[number, number]>> = [];
  const proto = Object.getPrototypeOf(inner);
  inner.createParse = function (this: unknown, input: unknown, fragments: Array<{ from: number; to: number }>, ranges: unknown) {
    seen.push(fragments.map((f) => [f.from, f.to]));
    return proto.createParse.call(this, input, fragments, ranges);
  };
  try {
    const body = Array.from({ length: 400 }, (_, i) => `paragraph ${i} with [[Link ${i}]] and **bold** words`).join('\n\n');
    const doc = '---\ntitle: x\ntags: [a]\n---\n# H\n\n' + body + '\n';
    /** The fragments the inner parser is handed for the first parse after inserting `text` at `at` of `note`. */
    const fragmentsAfter = (at: number, text: string, note = doc) => {
      const s = live.liveState(note);
      fullTree(lang, s);
      seen.length = 0;
      fullTree(lang, s.update({ changes: { from: at, insert: text } }).state);
      return seen[0];
    };
    const at = doc.length - 20;
    assert.deepEqual(fragmentsAfter(at, 'z')[0], [0, at], 'an edit far below: everything before it is reused');
    const unclosed = '---\ntitle: x\n\n' + body + '\n\nlast\n';
    const closing = fragmentsAfter(unclosed.indexOf('last'), '---\n', unclosed);
    assert.ok(closing.every(([from]) => from !== 0), 'a closing --- typed far below: the head is parsed again, now as frontmatter');

    wrapper.createParse = (input: unknown, fragments: unknown[], ranges: unknown) => inner.createParse(input, fragments.slice(1), ranges);
    try {
      assert.notEqual(fragmentsAfter(at, 'z')[0]?.[0], 0, 'negative control: a wrapper that always re-reads the head is caught');
    } finally { delete wrapper.createParse; }
  } finally { delete inner.createParse; }
});

test('fenced code is highlighted for the listed languages, plain monospace for any other', async () => {
  const { live, lang, blocks } = await loadBlocks();
  const samples: Array<[string, string]> = [
    ['js', 'let x = 1;'], ['javascript', 'let x = 1;'], ['ts', 'let x: number = 1;'], ['typescript', 'let x: number = 1;'],
    ['jsx', 'const a = <b>x</b>;'], ['tsx', 'const a: number = <b>x</b>;'], ['json', '{"a": 1}'], ['python', 'def f(): pass'],
    ['py', 'def f(): pass'], ['css', 'a { color: red }'], ['html', '<p class="x">y</p>'], ['yaml', 'a: 1'], ['yml', 'a: 1'],
    ['shell', 'echo "hi"'], ['sh', 'echo "hi"'], ['bash', 'echo "hi"'], ['zsh', 'echo "hi"'], ['JS', 'let x = 1;'],
  ];
  for (const [info, code] of samples) {
    assert.ok(blocks.codeLanguage(info), `${info} has a language`);
    const doc = '```' + info + '\n' + code + '\n```\n';
    const s = live.liveState(doc);
    const at = doc.indexOf(code) + 1;
    assert.notEqual(fullTree(lang, s).resolveInner(at, 1).name, 'CodeText', `${info}: parsed`);
  }
  for (const info of ['brainfuck', '', 'rust']) {
    const doc = '```' + info + '\nlet x = 1;\n```\n';
    assert.equal(blocks.codeLanguage(info), null, `${JSON.stringify(info)}: no language`);
    assert.equal(fullTree(lang, live.liveState(doc)).resolveInner(doc.indexOf('let') + 1, 1).name, 'CodeText', `${JSON.stringify(info)}: plain text`);
  }
});

test('with code languages loaded, nothing takes a keystroke over', async () => {
  const { st, view, live, js, html } = await loadBlocks();
  const doc = '```jsx\nconst a = <div\n```\n\n```html\n<p\n```\n\n```tsx\n<b\n```\n';
  for (const at of [doc.indexOf('<div') + 4, doc.indexOf('<p') + 2, doc.indexOf('<b') + 2]) {
    const s = live.liveState(doc).update({ selection: { anchor: at } }).state;
    assert.deepEqual(s.facet(view.EditorView.inputHandler), [], `no input handler with the cursor at ${at}`);
    for (const f of [st.EditorState.transactionFilter, st.EditorState.changeFilter, view.EditorView.clipboardInputFilter]) assert.deepEqual(s.facet(f), []);
  }
  const handlers = (ext: unknown) => st.EditorState.create({ doc: '<div', extensions: ext }).facet(view.EditorView.inputHandler).length;
  assert.equal(handlers(js.javascript({ jsx: true, typescript: true })), 1, 'negative control: javascript() with JSX closes tags as you type');
  assert.equal(handlers(html.html()), 1, 'negative control: so does html()');
});

test('wikilink click dispatches no change', async () => {
  const { live, links, hide } = await loadBlocks();
  const doc = 'See [[Daily Note#Plan|today]], [site](https://example.com "t"), <https://a.example> and https://b.example/x.\nsecond';
  const s = live.liveState(doc).update({ selection: { anchor: doc.length } }).state;
  const spans = links.linkSpans(s, new Set([2]));
  assert.deepEqual(spans.map((x: { from: number; to: number; target: string; kind: string }) => [doc.slice(x.from, x.to), x.target, x.kind]), [
    ['today', 'Daily Note', 'wiki'],
    ['site', 'https://example.com', 'url'],
    ['https://a.example', 'https://a.example', 'url'],
    ['https://b.example/x', 'https://b.example/x', 'url'],
  ], 'what is clickable is what shows as the link');
  for (const sp of spans) {
    const opened: unknown[] = [];
    const v = clickView(s, sp.from, true);
    const e = press(elem({ '.cm-lp-link': 'self' }));
    assert.equal(links.linkHandlers((t: string, k: string) => opened.push([t, k])).mousedown(e, v), true, `${sp.target}: handled`);
    assert.deepEqual(opened, [[sp.target, sp.kind]], 'opened through onOpenLink');
    assert.equal(e.prevented, true, 'the press never reaches the editor, so the cursor stays');
    assert.equal(v.dispatched.length, 0, 'nothing dispatched: no change, no selection');
    assert.equal(v.focused, 0);
  }
  /* The cursor already on the link's line: the markdown shows raw and a click edits it. */
  const onLine = s.update({ selection: { anchor: 2 } }).state;
  assert.deepEqual(links.linkSpans(onLine, hide.activeLinesOf(onLine)), [], 'nothing on the cursor\'s line is a link to click');
  const stale = (hasFocus: boolean) => {
    const opened: unknown[] = [];
    const handled = links.linkHandlers((t: string) => opened.push(t)).mousedown(press(elem({ '.cm-lp-link': 'self' })), clickView(onLine, spans[0].from, hasFocus));
    return { handled, opened };
  };
  assert.deepEqual(stale(true), { handled: false, opened: [] }, 'even a press on a link mark there is the editor\'s');
  assert.deepEqual(stale(false), { handled: true, opened: ['Daily Note'] }, 'negative control: unfocused, every line shows rendered, so it opens');
  for (const mods of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
    const opened: unknown[] = [];
    assert.equal(links.linkHandlers((t: string) => opened.push(t)).mousedown(press(elem({ '.cm-lp-link': 'self' }), mods), clickView(s, spans[0].from)), false, JSON.stringify(mods));
    assert.deepEqual(opened, [], 'only a plain click opens');
  }
  const twice: unknown[] = [];
  const dbl = press(elem({ '.cm-lp-link': 'self' }), { detail: 2 });
  assert.equal(links.linkHandlers((t: string) => twice.push(t)).mousedown(dbl, clickView(s, spans[0].from)), true);
  assert.deepEqual(twice, [], 'the second press of a double click opens nothing more');
  assert.equal(links.linkHandlers(() => {}).mousedown(press(elem({})), clickView(s, 0)), false, 'a press off any link is the editor\'s');
});

test('a link click in Live Preview opens the note or the page as Reading does', async () => {
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  const v = viewerSource(app);
  const live = bodyOf(v, "if (mode === 'live') {", 1800);
  const m = /onOpenLink: (async \(target, kind\) => \{[^\n]*[\s\S]*?\n {8}\}),/.exec(live);
  assert.ok(m, 'the live branch passes onOpenLink');
  const run = async (src: string, target: string, kind: string, hit: string | null = '/v/Daily Note.md') => {
    const calls: unknown[][] = [];
    const win = { glassShell: { resolveNote: async (n: string) => { calls.push(['resolve', n]); return hit; }, openExternal: async (u: string) => { calls.push(['external', u]); } } };
    const fn = new Function('window', 'openViewer', 'toast', 't', `return ${src};`)(win, (p: string) => { calls.push(['open', p]); },
      (msg: string) => { calls.push(['toast', msg]); }, (k: string, o: { name: string }) => `${k}:${o.name}`);
    await fn(target, kind);
    return calls;
  };
  const src = m![1];
  assert.deepEqual(await run(src, 'Daily Note', 'wiki'), [['resolve', 'Daily Note'], ['open', '/v/Daily Note.md']], 'a wikilink resolves and opens its note');
  assert.deepEqual(await run(src, 'Missing', 'wiki', null), [['resolve', 'Missing'], ['toast', 'viewer.noNote:Missing']], 'no such note: the toast Reading shows');
  assert.deepEqual(await run(src, 'https://example.com', 'url'), [['external', 'https://example.com']], 'a web link opens in the browser');
  assert.deepEqual(await run(src, 'HTTP://example.com', 'url'), [['external', 'HTTP://example.com']]);
  for (const other of ['javascript:alert(1)', 'file:///etc/passwd', 'mailto:a@b.c', 'other.md', 'www.example.com']) {
    assert.deepEqual(await run(src, other, 'url'), [], `${other}: nothing`);
  }
  const unguarded = src.replace(" && /^https?:/i.test(target)", '');
  assert.notEqual(unguarded, src);
  assert.deepEqual(await run(unguarded, 'javascript:alert(1)', 'url'), [['external', 'javascript:alert(1)']], 'negative control: without the scheme check it would open');
  /* The editor does not wait on onOpenLink, so a rejected lookup or open must be caught inside it, never left unhandled. */
  const failing = async (src: string, target: string, kind: string) => {
    const calls: unknown[][] = [];
    const win = { glassShell: { resolveNote: async () => { throw new Error('ipc gone'); }, openExternal: async () => { calls.push(['external']); throw new Error('ipc gone'); } } };
    const fn = new Function('window', 'openViewer', 'toast', 't', `return ${src};`)(win, () => { calls.push(['open']); },
      (msg: string) => { calls.push(['toast', msg]); }, (k: string, o: { name: string }) => `${k}:${o.name}`);
    const outcome = await fn(target, kind).then(() => 'resolved', () => 'rejected');
    await new Promise((r) => setImmediate(r));
    return { outcome, calls };
  };
  assert.deepEqual(await failing(src, 'Daily Note', 'wiki'), { outcome: 'resolved', calls: [['toast', 'viewer.noNote:Daily Note']] }, 'a failed lookup is caught: the note is not found');
  assert.deepEqual(await failing(src, 'https://example.com', 'url'), { outcome: 'resolved', calls: [['external']] }, 'a failed open is caught');
  assert.match(src, /openExternal\(target\)\.catch\(/, 'the open, which nothing awaits, carries its own catch');
  const uncaught = src.replace('resolveNote(target).catch(() => null)', 'resolveNote(target)');
  assert.notEqual(uncaught, src);
  assert.equal((await failing(uncaught, 'Daily Note', 'wiki')).outcome, 'rejected', 'negative control: without the catch the rejection escapes');
  const reading = bodyOf(v, "if (a.classList.contains('wikilink')) {", 300);
  assert.match(reading, /const hit = await window\.glassShell\.resolveNote\(a\.dataset\.target\);\s*if \(hit\) void openViewer\(hit\);\s*else toast\(t\('viewer\.noNote', \{ name: a\.dataset\.target \}\)\);/, 'the same three steps as Reading');

  const index = fs.readFileSync('editor/live/index.mjs', 'utf8');
  const head = index.indexOf('export function create(');
  const create = index.slice(head, index.indexOf('  const handle = {', head));
  const wired = (x: string) => /linkClicks\(\(target, kind\) => opts\.onOpenLink\?\.\(target, kind\)\)/.test(x);
  assert.ok(wired(create), 'the editor hands link clicks to onOpenLink');
  assert.equal(wired(create.replace('opts.onOpenLink?.(target, kind)', 'void 0')), false, 'negative control');
});

/* Parity with Source (§ 3.4): the change bars, the overview ruler and the ‹ › stepper (gutter.mjs), find (find.mjs), Tab,
   ⌥↑/⌥↓ and undo. Like the tests above, these drive the editor's state; the viewer's wiring is read from its source. */
const loadParity = async () => ({
  ...(await load()),
  gutter: await importEsm('editor/live/gutter.mjs'),
  find: await importEsm('editor/live/find.mjs'),
});
/** `key` run as the view runs it: the bindings for it, in the order the editor's keymaps give them, until one handles it.
    `Shift-<key>` runs a binding's `shift` command. Returns whether one handled it, the state after, and what it dispatched. */
const runKey = (viewMod: any, s: any, key: string) => {
  const shift = key.startsWith('Shift-'), name = shift ? key.slice(6) : key;
  const trs: any[] = [];
  let out = s;
  const target = { state: s, dispatch: (tr: any) => { trs.push(tr); out = tr.state; } };
  for (const b of s.facet(viewMod.keymap).flat()) {
    const run = shift ? b.shift : b.run;
    if (b.key === name && run && run(target)) return { handled: true, state: out, trs };
  }
  return { handled: false, state: s, trs };
};
/** The find highlights in `s`: each marked text with its class, in document order. */
const findMarks = (viewMod: any, s: any) => {
  const out: string[][] = [];
  for (const set of s.facet(viewMod.EditorView.decorations)) {
    if (typeof set === 'function') continue;
    set.between(0, s.doc.length, (from: number, to: number, d: any) => {
      if (/cm-lp-find/.test(d.spec.class || '')) out.push([s.doc.sliceString(from, to), d.spec.class]);
    });
  }
  return out;
};

test('find counts matches outside the viewport', async () => {
  const { st, live, find } = await loadParity();
  const lines = Array.from({ length: 5000 }, (_, i) => `line ${i + 1} of a long note`);
  lines[4899] = 'line 4900 holds the Needle';
  const s = live.liveState(lines.join('\n'));
  const r = find.findStep(s, 'needle', 0);
  assert.deepEqual({ count: r.count, index: r.index }, { count: 1, index: 0 }, 'the one match, 4,900 lines below where the note opens');
  const after = s.update(r.spec).state;
  const sel = after.selection.main;
  assert.equal(after.doc.lineAt(sel.from).number, 4900);
  assert.equal(after.sliceDoc(sel.from, sel.to), 'Needle', 'a real selection on the match, as Source puts in its textarea; case ignored, as the find bar does');
  assert.equal(after.doc.toString(), s.doc.toString(), 'finding changes no text');
  /* CodeMirror draws only the lines in view, so the DOM walk Reading and Source use would never reach line 4,900 (§ 3.4):
     find.mjs runs @codemirror/search's SearchCursor over the whole text instead. */
  const src = fs.readFileSync('editor/live/find.mjs', 'utf8');
  const wholeText = (x: string) => /new SearchCursor\(doc, q, 0, doc\.length,/.test(x) && !/visibleRanges|viewport|querySelector|textContent|createTreeWalker/.test(x);
  assert.ok(wholeText(src), 'find.mjs searches the whole text with SearchCursor, never the DOM or the viewport');
  assert.equal(wholeText(src + '\nview.visibleRanges'), false, 'negative control');
  const inView = st.Text.of(lines.slice(0, 80));   // more than a pane shows when the note opens
  assert.equal(find.matchesOf(inView, 'needle').length, 0, 'negative control: no match among the lines on screen');
});

test('find lands from the cursor, steps and wraps, and highlights every match', async () => {
  const { view, live, find } = await loadParity();
  const s0 = live.liveState('one cat\ntwo CAT\nthree cat\n').update({ selection: { anchor: 9 } }).state;   // the cursor on line 2
  const go = (s: any, q: string, dir: number) => { const r = find.findStep(s, q, dir); return { s: s.update(r.spec).state, count: r.count, index: r.index }; };
  let r = go(s0, 'cat', 0);
  assert.deepEqual([r.count, r.index], [3, 1], 'a new search lands on the first match at or after the cursor');
  assert.deepEqual(findMarks(view, r.s), [['cat', 'cm-lp-find'], ['CAT', 'cm-lp-find-cur'], ['cat', 'cm-lp-find']], 'every match marked, the current one apart');
  r = go(r.s, 'cat', 1); assert.equal(r.index, 2);
  r = go(r.s, 'cat', 1); assert.equal(r.index, 0, 'past the last: the first');
  r = go(r.s, 'cat', -1); assert.equal(r.index, 2, 'before the first: the last');
  assert.equal(go(r.s, 'cat', 0).index, 2, 'the same search again stays on its match');
  const typed = r.s.update({ changes: { from: 0, insert: 'cat ' }, userEvent: 'input.type' }).state;
  assert.equal(findMarks(view, typed).length, 4, 'typing while the bar is open: the highlights follow the text');
  const clear = find.clearFind(typed);
  assert.ok(clear, 'closing the bar clears them');
  assert.deepEqual(findMarks(view, typed.update(clear).state), []);
  assert.equal(find.clearFind(s0), null, 'nothing to clear: nothing to dispatch');
  const none = find.findStep(s0, 'dog', 0);
  assert.deepEqual([none.count, none.index], [0, -1]);
  assert.equal(s0.update(none.spec).state.selection.main.head, 9, 'no match: the cursor stays');
  const empty = find.findStep(r.s, '', 0);
  assert.deepEqual([empty.count, empty.index], [0, -1]);
  assert.deepEqual(findMarks(view, r.s.update(empty.spec).state), [], 'an empty query clears the highlights');
});

test('Tab inserts two spaces', async () => {
  const { st, view, cmd, live, ext } = await loadParity();
  const at = (doc: string, anchor: number, head = anchor, opts?: unknown) => live.liveState(doc, opts).update({ selection: { anchor, head } }).state;
  const tab = runKey(view, at('ab', 1), 'Tab');
  assert.ok(tab.handled);
  assert.equal(tab.state.doc.toString(), 'a  b', 'two spaces at the cursor, as Source\'s Tab writes');
  assert.equal(tab.state.selection.main.head, 3, 'and the cursor after them');
  assert.equal(ext.operatorEdited(tab.trs, false), true, 'an edit like any keystroke: it autosaves');
  assert.equal(runKey(view, at('a-b-c', 1, 4), 'Tab').state.doc.toString(), 'a  c', 'a selection is replaced, as in Source');
  assert.equal(runKey(view, at('ab', 1), 'Shift-Tab').state.doc.toString(), 'a  b', 'Shift-Tab too: Source\'s keydown checks only the key');
  const locked = runKey(view, at('ab', 1, 1, { readOnly: true }), 'Tab');
  assert.equal(locked.handled, false, 'a read-only note leaves Tab to the browser (the focus moves on), as Source does');
  assert.equal(locked.state.doc.toString(), 'ab');
  const stock = st.EditorState.create({ doc: 'ab', selection: { anchor: 1 }, extensions: view.keymap.of([{ key: 'Tab', run: cmd.insertTab }]) });
  assert.equal(runKey(view, stock, 'Tab').state.doc.toString(), 'a\tb', 'negative control: CodeMirror\'s own Tab writes a tab character');
});

test('stepChange wraps', async () => {
  const { live, gutter } = await loadParity();
  const doc = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n');
  /** The stepper over a view as it sees one; `pairs` is what git reports. Returns what the hooks heard and each step's line. */
  const run = async (pairs: number[][], steps: number[]) => {
    const v: any = { state: live.liveState(doc), destroyed: false, specs: [] as any[] };
    v.dispatch = (spec: any) => { v.specs.push(spec); v.state = v.state.update(spec).state; };
    const heard: string[] = [];
    const nav = gutter.changeNav(v, { dirtyLines: async () => pairs, onChanges: (n: number) => heard.push(`changes ${n}`), onStep: (i: number, n: number) => heard.push(`${i}/${n}`) });
    await nav.refresh();
    const lines: number[] = [];
    for (const dir of steps) {
      const before = v.specs.length;
      nav.step(dir);
      if (v.specs.length > before) lines.push(v.state.doc.lineAt(v.specs[v.specs.length - 1].effects.value.range.head).number);
    }
    return { heard, lines, v };
  };
  /* git reports the unstaged hunks and then the staged ones, so they arrive out of order: the stepper goes in file order. */
  const r = await run([[7, 8], [2, 2], [5, 5]], [1, 1, 1, 1, -1, -1]);
  assert.deepEqual(r.heard, ['changes 3', '1/3', '2/3', '3/3', '1/3', '3/3', '2/3'], 'past the last: the first; before the first: the last');
  assert.deepEqual(r.lines, [2, 5, 7, 2, 7, 5], 'each step scrolls to its hunk\'s first line');
  assert.equal(r.v.state.selection.main.head, 0, 'and leaves the cursor where it was, as Source does');
  assert.equal(r.v.state.doc.toString(), doc, 'stepping writes nothing');
  assert.deepEqual((await run([[7, 8], [2, 2], [5, 5]], [-1])).heard, ['changes 3', '3/3'], 'from no hunk, ⌥↑ lands on the last');
  assert.deepEqual((await run([], [1, -1])).heard, ['changes 0'], 'no changes: nothing to step to, nothing reported');
  for (const [cur, dir, n, want] of [[-1, 1, 3, 0], [-1, -1, 3, 2], [0, -1, 3, 2], [2, 1, 3, 0], [1, 1, 3, 2], [0, 1, 1, 0], [-1, 1, 0, -1]]) {
    assert.equal(gutter.nextChange(cur, dir, n), want, `nextChange(${cur}, ${dir}, ${n})`);
  }
});

test('⌥↓ and ⌥↑ step through changes', async () => {
  const { view, live } = await loadParity();
  for (const readOnly of [false, true]) {
    const calls: number[] = [];
    const s = live.liveState('a\nb\n', { readOnly, step: (dir: number) => calls.push(dir) });
    const down = runKey(view, s, 'Alt-ArrowDown'), up = runKey(view, s, 'Alt-ArrowUp');
    assert.ok(down.handled && up.handled, readOnly ? 'on a read-only note too' : 'the keymap takes them');
    assert.deepEqual(calls, [1, -1], 'stepChange(1) and stepChange(-1), as Source\'s keydown calls step(±1)');
    assert.deepEqual([...down.trs, ...up.trs], [], 'they write nothing');
  }
  /* The keys and the header's ‹ › are one path: the step the keymap is given is the handle's stepChange. */
  const index = fs.readFileSync('editor/live/index.mjs', 'utf8');
  const create = index.slice(index.indexOf('export function create('));
  const onePath = (x: string) => /const step = \(dir\) => nav\.step\(dir\);/.test(x) && /liveExtensions\(\{ readOnly, save, step \}\)/.test(x)
    && /stepChange: \(dir\) => nav\.step\(dir\),/.test(x);
  assert.ok(onePath(create));
  assert.equal(onePath(create.replace('stepChange: (dir) => nav.step(dir)', 'stepChange: () => {}')), false, 'negative control');
  assert.equal(onePath(create.replace('liveExtensions({ readOnly, save, step })', 'liveExtensions({ readOnly, save })')), false, 'negative control');
});

test('change bars mark the lines git reports, follow typing until the next read, and reach a widget', async () => {
  const { live, gutter } = await loadParity();
  let s = live.liveState(['# Title', 'a', 'b', 'c', 'd', 'e'].join('\n')).update({ effects: gutter.setChanges.of([[3, 4], [9, 12]]) }).state;
  const marked = (x: any) => Array.from({ length: x.doc.lines }, (_, i) => gutter.changedBetween(x, x.doc.line(i + 1).from, x.doc.line(i + 1).to));
  assert.deepEqual(marked(s), [false, false, true, true, false, true], 'lines 3 and 4; a hunk past the end marks the last line');
  assert.equal(gutter.changeCount(s), 2, 'the count Source shows: one per hunk git reports');
  s = s.update({ changes: { from: 0, insert: 'new\n' }, userEvent: 'input.type' }).state;
  assert.deepEqual(marked(s), [false, false, false, true, true, false, true], 'a line typed above a change: its bar moves with it until git is read again');
  /* A table, the frontmatter or a hidden fence is one block in the gutter: it carries a bar when any line under it changed. */
  assert.equal(gutter.changedBetween(s, s.doc.line(1).from, s.doc.line(4).to), true);
  assert.equal(gutter.changedBetween(s, s.doc.line(1).from, s.doc.line(3).to), false);
  const src = fs.readFileSync('editor/live/gutter.mjs', 'utf8');
  assert.match(src, /lineMarker: \(view, line\) => \(changedBetween\(view\.state, line\.from, line\.to\) \? bar : null\)/);
  assert.match(src, /widgetMarker: \(view, widget, block\) => \(changedBetween\(view\.state, block\.from, block\.to\) \? bar : null\)/);
  /* The ruler is Source's: each hunk at its proportional place in the whole file, and a click lands on the line there. */
  const n = s.doc.lines;
  assert.deepEqual(gutter.overviewMarks(s), [{ top: (4 - 1) / n * 100, height: Math.max(0.6, 2 / n * 100) }, { top: (7 - 1) / n * 100, height: Math.max(0.6, 1 / n * 100) }]);
  assert.deepEqual([0, 0.5, 1, 1.4, -0.2].map((f) => gutter.lineAtFraction(s.doc, f)), [1, 4, 7, 7, 1]);
  /* git read again: the new hunks replace the old. */
  assert.deepEqual(marked(s.update({ effects: gutter.setChanges.of([]) }).state), Array(7).fill(false));
});

test('undo and redo are the editor\'s history: the operator\'s edits, never an outside change', async () => {
  const { view, cmd, live, ext } = await loadParity();
  const step = (s: any, command: any) => { let out = s; command({ state: s, dispatch: (tr: any) => { out = tr.state; } }); return out; };
  let s = live.liveState('a\nb\n').update({ selection: { anchor: 1 } }).state;
  s = s.update({ changes: { from: 1, insert: 'Q' }, selection: { anchor: 2 }, userEvent: 'input.type' }).state;
  s = runKey(view, s, 'Tab').state;
  s = s.update(ext.outsideUpdate(s, s.doc.toString() + 'agent\n')).state;
  assert.equal(s.doc.toString(), 'aQ  \nb\nagent\n');
  s = step(s, cmd.undo);
  assert.equal(s.doc.toString(), 'aQ\nb\nagent\n', 'undo takes back the Tab and keeps the agent\'s line');
  s = step(s, cmd.undo);
  assert.equal(s.doc.toString(), 'a\nb\nagent\n', 'then the typing');
  assert.equal(step(s, cmd.redo).doc.toString(), 'aQ\nb\nagent\n', 'redo puts it back');
  const index = fs.readFileSync('editor/live/index.mjs', 'utf8');
  const create = index.slice(index.indexOf('export function create('));
  assert.match(create, /undo: \(\) => undo\(view\),/, 'the handle\'s undo is CodeMirror\'s, on this editor');
  assert.match(create, /redo: \(\) => redo\(view\),/);
  /* Edit › Undo asks the editor holding the page's focus (renderer/app.js `editUndo`): by the page's active element, which a
     click on the menu bar leaves in place, not the window's focus, which it may take away while the menu runs. */
  const focusedFn = bodyOf(index, 'export function focused() {', 200);
  const byPage = (x: string) => /view\.root\.activeElement === view\.contentDOM\) return ed;/.test(x);
  assert.ok(byPage(focusedFn), 'the editor whose text has the page\'s focus');
  assert.equal(byPage(focusedFn.replace('view.root.activeElement === view.contentDOM', 'view.hasFocus')), false, 'negative control');
  assert.doesNotMatch(focusedFn, /hasFocus/, 'not the window\'s focus');
  assert.match(create, /open\.set\(handle, view\);\s*return handle;/, 'every editor opened is one it can answer');
  assert.match(bodyOf(create, 'destroy() {', 200), /view\.destroy\(\);\s*open\.delete\(handle\);/, 'and a closed one never is');
});

test('a zoom change measures Live Preview\'s lines again, so the text and the change bars follow it', () => {
  /* --edzoom restyles the text without CodeMirror hearing of it; on a note shorter than the pane nothing else makes it measure
     its lines again (the smoke's live parity gate measured the bars staying at the old height). */
  const theme = fs.readFileSync('editor/live/theme.mjs', 'utf8');
  assert.match(theme, /export const liveTheme = \[look, syntaxHighlighting\(marks\), measures\.of\(swaps\[0\]\), followZoom\];/);
  const plugin = bodyOf(theme, 'const followZoom = ViewPlugin.fromClass(class {', 1200);
  assert.match(plugin, /this\.em\.style\.cssText = '[^']*width: 1em;[^']*'/, 'a box one em wide, which a zoom resizes');
  assert.match(plugin, /new ResizeObserver\(/);
  const remeasure = (x: string) => /if \(this\.width && w && w !== this\.width && !view\.destroyed\) view\.dispatch\(\{ effects: measures\.reconfigure\(swaps\[this\.swap \^= 1\]\) \}\);/.test(x);
  assert.ok(remeasure(plugin), 'a new width swaps the compartment: CodeMirror measures every line again');
  assert.equal(remeasure(plugin.replace('w !== this.width && ', '')), false, 'negative control: only when the width actually changed');
  assert.match(plugin, /destroy\(\) \{ this\.watch\?\.disconnect\(\); this\.em\.remove\(\); \}/, 'and closing the tab leaves nothing watching');
});

test('find, the change stepper and the change bars reach Live Preview in the viewer', () => {
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  const fn = (head: string) => { const m = new RegExp(`function ${head} \\{[\\s\\S]*?\\n\\}`).exec(app); assert.ok(m, `${head} exists`); return m![0]; };
  const host = fn('findHost\\(\\)');
  const cmFirst = (x: string) => { const c = x.indexOf('if (cm) return { cm };'), ta = x.indexOf("querySelector('.codeta')"); return c >= 0 && ta > c; };
  assert.ok(cmFirst(host), 'findHost answers { cm } for a Live Preview pane, ahead of the .codeta check');
  assert.equal(cmFirst(host.replace('if (cm) return { cm };', '')), false, 'negative control');
  assert.match(host, /const cm = p\.liveEditor\?\.\(\);/);
  assert.match(fn('runFind\\(q\\)'), /if \(h\.cm\) \{ showCmFind\(h\.cm\.find\(q, 0\)\); return; \}/, 'runFind asks CodeMirror, not the DOM');
  assert.match(fn('stepFind\\(delta\\)'), /if \(FIND\.cm\) \{ showCmFind\(FIND\.cm\.find\(FIND\.q, delta\)\); return; \}/);
  assert.match(fn('clearFindHighlights\\(\\)'), /FIND\.cm\?\.clearFind\(\);/, 'closing the bar or a new search clears its highlights');
  assert.match(fn('paintFindCount\\(\\)'), /const n = FIND\.cm \? FIND\.n : FIND\.hits\.length;/);
  /* A mode switch with the bar open destroys the editor find was stepping: the bar lets go of it and searches the new view. */
  const paintHead = bodyOf(viewerSource(app), '  function paint() {', 700);
  const letsGo = (x: string) => /if \(FIND\.cm && FIND\.cm === editorRef\) \{\s*FIND\.cm = null; FIND\.n = 0; FIND\.i = -1;/.test(x)
    && x.indexOf('FIND.cm = null') < x.indexOf('editorRef?.destroy?.()');
  assert.ok(letsGo(paintHead), 'paint() drops a find handle on the editor it is about to destroy, before destroying it');
  assert.equal(letsGo(paintHead.replace('FIND.cm = null; ', '')), false, 'negative control');
  assert.match(paintHead, /queueMicrotask\(\(\) => \{ if \(FIND\.q && document\.getElementById\('findBar'\)\) runFind\(FIND\.q\); \}\);/, 'and searches again once the pane is painted');

  const v = viewerSource(app);
  assert.match(v, /paneObj\.liveEditor = \(\) => \(mode === 'live' \? editorRef : null\);/, 'the pane tells find which editor is on screen');
  const live = bodyOf(v, "if (mode === 'live') {", 2400);
  assert.match(live, /const after = \(v\) => save\(v\)\.then\(\(\) => \{ try \{ editorRef\?\.refreshGutter\?\.\(\); \} catch \{ \/\* gone \*\/ \} \}\);/, 'after a save the bars re-read git, as Source\'s do');
  assert.match(live, /dirtyLines: \(\) => window\.glassShell\.dirtyLines\(file\.path\),/, 'from the git data Source reads, through the same call');
  const stepper = (x: string) => /\.\.\.changeStepper\(\(dir\) => editorRef\?\.stepChange\?\.\(dir\)\),/.test(x);
  assert.ok(stepper(live), 'the header\'s ‹ › drive the live handle');
  assert.equal(stepper(live.replace('editorRef?.stepChange?.(dir)', 'void dir')), false, 'negative control');
  assert.match(live, /editorRef\.refreshGutter\(\);/, 'and the bars are read when it opens, as buildCodeEditor does');
  assert.match(bodyOf(v, "if (mode === 'source') {", 1200), /\.\.\.changeStepper\(\(dir\) => editor\.stepChange\?\.\(dir\)\),/, 'Source\'s stepper is the same one');
  const stepperFn = bodyOf(v, 'function changeStepper(stepChange) {', 1400);
  assert.match(stepperFn, /onChanges: \(n\) => \{ chg\.hidden = n === 0; chgN\.textContent = t\(n === 1 \? 'viewer\.changes1' : 'viewer\.changes', \{ n \}\); \},/);
  assert.match(stepperFn, /onStep: \(i, n\) => \{ chgN\.textContent = i \+ '\/' \+ n; \},/);

  /* ⌘+ / ⌘− / ⌘⇧0 change --edzoom, and Live Preview's text and column follow it, as Reading's and Source's do. */
  const theme = fs.readFileSync('editor/live/theme.mjs', 'utf8');
  assert.match(theme, /'&': \{[^}]*fontSize: 'calc\(14\.5px \* var\(--edzoom\)\)'/);
  assert.match(theme, /'\.cm-content': \{ maxWidth: 'calc\(740px \* var\(--edzoom\) \+ 64px\)'/);
  assert.doesNotMatch(theme, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'the bars and the find marks take theme.css\'s colours too');
  assert.match(theme, /'\.cm-lp-find': \{ backgroundColor: 'var\(--find-hit\)' \}/);
  const css = fs.readFileSync('renderer/theme.css', 'utf8');
  assert.match(css, /::highlight\(aios-find\) \{ background: var\(--find-hit\); \}/, 'one colour for a match, over every surface');
});
