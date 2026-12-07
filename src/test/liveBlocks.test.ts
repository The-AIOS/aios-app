/**
 * Live Preview's block field (editor/live/blocks.mjs: tables, frontmatter and fenced code) is kept up to date edit by edit
 * rather than rebuilt from the whole note on every keystroke. These tests hold it to the one thing that may not change:
 * after any edit it holds exactly the decorations, and the code blocks, that a rebuild from scratch gives. Random edits
 * (seeded, so a failure replays) go inside, before, after and across every kind of block, create and destroy blocks,
 * move the cursor, toggle the focus, and let the parse catch up on a note longer than its first parse.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importEsm } from './helpers/esm';

const cm = (pkg: string) => importEsm(`node_modules/@codemirror/${pkg}/dist/index.js`);
const load = async () => ({
  lang: await cm('language'),
  live: await importEsm('editor/live/index.mjs'),
  blocks: await importEsm('editor/live/blocks.mjs'),
  fm: await importEsm('editor/live/frontmatter.mjs'),
});

/** A seeded random number in [0, 1) (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every block the field renders, in more than one shape: a table, an indented one, one in a list item and one in a quote
    (shown raw), fences with a language, without one and in a list item, an HTML block, a line that a `===` below turns
    into a heading. Repeated past the 3,000 characters a state parses on creation, so the first tree stops short. */
const SECTION = [
  '# Heading', '', 'Para with **bold** and a [[Link]].', '',
  '| a | b |', '|---|---|', '| 1 | 2 |', '| 3 | 4 |', '',
  '  | indented | table |', '  |---|---|', '  | x | y |', '',
  '```js', 'const a = 1;', '```', '',
  '```unknown', 'plain', '```', '',
  '- item', '  | t | u |', '  |---|---|', '  | 5 | 6 |', '- item two', '  ```py', '  x = 1', '  ```', '',
  '> | q | r |', '> |---|---|', '> | 7 | 8 |', '',
  'Setext candidate', 'plain line', '',
  '<div>', 'html', '</div>', '',
  '1. one', '2. two', '',
].join('\n');
const NOTE = '---\ntitle: Blocks\ntags: [a, b]\n---\n' + Array.from({ length: 12 }, () => SECTION).join('\n');
const PIECES = ['x', ' ', '\n', '\n\n', '|', '| a | b |\n', '|---|---|\n', '| 9 |', '```\n', '```js\n', '~~~\n', '---\n',
  'title: t\n', '- ', '> ', '  ', '- [ ] ', '===\n', '<div>\n', '[[x]]', '**'];

/** A decoration set as comparable lines: range, class, block, and a widget's kind and what it shows. */
function flat(set: any, length: number): string[] {
  const out: string[] = [];
  set.between(0, length, (from: number, to: number, d: any) => {
    const w = d.spec.widget;
    out.push(`${from}-${to} ${d.spec.class ?? ''} ${d.spec.block ? 'block' : ''} ${w ? `${w.constructor.name} ${JSON.stringify(w.model ?? w.props)} ${JSON.stringify(w.src)}` : ''}`);
  });
  return out.sort();
}

test('after random edits, the block field holds exactly what a rebuild from scratch gives', async () => {
  const { lang, live, blocks } = await load();
  let steps = 0;
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const r = rng(seed);
    const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)];
    let s = live.liveState(NOTE);
    assert.ok(lang.syntaxTree(s).length < s.doc.length, 'the first tree stops short of the end, as in the App');
    for (let i = 0; i < 250; i++) {
      const len = s.doc.length;
      const pos = r() < 0.5 ? s.doc.line(1 + Math.floor(r() * s.doc.lines)).from : Math.floor(r() * (len + 1));
      const roll = r();
      let what: string;
      let spec: any;
      if (roll < 0.4) {
        const ins = pick(PIECES);
        spec = { changes: { from: pos, insert: ins }, selection: { anchor: pos + ins.length } };
        what = `insert ${JSON.stringify(ins)} at ${pos}`;
      } else if (roll < 0.65) {
        const to = Math.min(len, pos + Math.floor(r() * (r() < 0.2 ? 400 : 40)));
        spec = { changes: { from: pos, to } };
        what = `delete ${pos}-${to}`;
      } else if (roll < 0.78) {
        const to = Math.min(len, pos + Math.floor(r() * 30)), ins = pick(PIECES);
        spec = { changes: { from: pos, to, insert: ins } };
        what = `replace ${pos}-${to} with ${JSON.stringify(ins)}`;
      } else if (roll < 0.92) {
        const head = r() < 0.25 ? Math.min(len, pos + Math.floor(r() * 300)) : pos;
        spec = { selection: { anchor: pos, head }, effects: blocks.focusEffect.of(r() < 0.8) };
        what = `the cursor to ${pos}-${head}`;
      } else {
        lang.ensureSyntaxTree(s, s.doc.length, 5000);   // the parse catches up: the next transaction carries the longer tree
        spec = {};
        what = 'the parse catches up';
      }
      s = s.update(spec).state;
      const v = blocks.blocksValue(s);
      const full = blocks.decorate(s, v.focused);
      const where = `seed ${seed}, step ${i}: ${what}`;
      assert.deepEqual(flat(v.decorations, s.doc.length), flat(full.decorations, s.doc.length), where);
      assert.deepEqual(v.code, full.code, where);
      steps++;
    }
  }
  assert.equal(steps, 1500);
});

/* Line 1 is rarely picked above, so frontmatter is seldom created or destroyed there. Here every edit lands in the note's
   first lines, and a third of them type or remove the `---` that opens it (or the one that closes it). */
test('edits at the note\'s head create and destroy its frontmatter, and the block field still matches a rebuild', async () => {
  const { lang, live, blocks, fm } = await load();
  const HEAD = ['---\n', '---', '\n', 'title: t\n', 'x', ' ', '- ', '# ', '| a |\n', '```\n', '===\n'];
  const hasFm = (st: any) => fm.frontmatterRange(st.doc.toString()) !== null;
  let steps = 0, created = 0, destroyed = 0;
  for (const seed of [21, 22, 23, 24]) {
    const r = rng(seed);
    const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)];
    let s = live.liveState(NOTE);
    for (let i = 0; i < 200; i++) {
      const head = s.doc.line(Math.min(s.doc.lines, 8)).to;   // the first eight lines
      const pos = Math.floor(r() * (head + 1));
      const roll = r();
      let what: string;
      let spec: any;
      if (roll < 0.2) {
        spec = s.doc.sliceString(0, 4) === '---\n' ? { changes: { from: 0, to: 4 } } : { changes: { from: 0, insert: '---\n' } };
        what = spec.changes.insert ? 'type the opening ---' : 'remove the opening ---';
      } else if (roll < 0.33) {
        let close = 0;
        for (let n = 2; n <= Math.min(s.doc.lines, 8) && !close; n++) if (s.doc.line(n).text === '---') close = n;
        const line = s.doc.line(close || Math.min(s.doc.lines, 2 + Math.floor(r() * 4)));
        spec = close ? { changes: { from: line.from, to: Math.min(s.doc.length, line.to + 1) } } : { changes: { from: line.from, insert: '---\n' } };
        what = close ? `remove the closing --- on line ${close}` : `type a closing --- on line ${line.number}`;
      } else if (roll < 0.63) {
        const ins = pick(HEAD);
        spec = { changes: { from: pos, insert: ins }, selection: { anchor: pos + ins.length } };
        what = `insert ${JSON.stringify(ins)} at ${pos}`;
      } else if (roll < 0.8) {
        const to = Math.min(s.doc.length, pos + Math.floor(r() * 12));
        spec = { changes: { from: pos, to } };
        what = `delete ${pos}-${to}`;
      } else if (roll < 0.95) {
        spec = { selection: { anchor: pos }, effects: blocks.focusEffect.of(r() < 0.8) };
        what = `the cursor to ${pos}`;
      } else {
        lang.ensureSyntaxTree(s, s.doc.length, 5000);
        spec = {};
        what = 'the parse catches up';
      }
      const had = hasFm(s);
      s = s.update(spec).state;
      if (!had && hasFm(s)) created++;
      if (had && !hasFm(s)) destroyed++;
      const v = blocks.blocksValue(s);
      const full = blocks.decorate(s, v.focused);
      const where = `seed ${seed}, step ${i}: ${what}`;
      assert.deepEqual(flat(v.decorations, s.doc.length), flat(full.decorations, s.doc.length), where);
      assert.deepEqual(v.code, full.code, where);
      steps++;
    }
  }
  assert.equal(steps, 800);
  assert.ok(created >= 10 && destroyed >= 10, `frontmatter created ${created} times and destroyed ${destroyed} times`);
});

test('a keystroke away from a table keeps that table\'s widget, rather than a copy built again', async () => {
  const { lang, live, blocks } = await load();
  let s = live.liveState(NOTE);
  lang.ensureSyntaxTree(s, s.doc.length, 5000);
  s = s.update({ selection: { anchor: 0 }, effects: blocks.focusEffect.of(true) }).state;
  const widgets = (set: any, length: number): any[] => {
    const out: any[] = [];
    set.between(0, length, (_f: number, _t: number, d: any) => { if (d.spec.widget instanceof blocks.TableWidget) out.push(d.spec.widget); });
    return out;
  };
  const before = widgets(blocks.blocksValue(s).decorations, s.doc.length);
  assert.ok(before.length >= 12, `${before.length} tables rendered`);
  const at = NOTE.indexOf('Para with');
  const next = s.update({ changes: { from: at, insert: 'x' }, selection: { anchor: at + 1 } }).state;
  const after = widgets(blocks.blocksValue(next).decorations, next.doc.length);
  assert.equal(after.length, before.length);
  assert.ok(after.every((w, k) => w === before[k]), 'every table widget is the one it had');
  const rebuilt = widgets(blocks.decorate(next, true).decorations, next.doc.length);
  assert.ok(rebuilt.every((w, k) => w !== before[k] && w.eq(before[k])), 'negative control: a rebuild makes equal copies, not the same widgets');
});
