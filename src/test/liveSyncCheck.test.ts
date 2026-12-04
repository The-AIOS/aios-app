/** The Live Preview safety gate's soak verdict (src/main/liveSyncCheck.ts): it passes a clean disk and names each way text is lost, doubled or fused. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { soakNote, soakWrite, soakProblems } from '../main/liveSyncCheck';

/** The disk a correct soak leaves: the writer's writes applied in order, the typed text on its two lines. */
function soak(writes: number, typed = { middle: 'abc', end: 'xyz' }) {
  const start = soakNote();
  let text = start;
  const ticked: number[] = [];
  for (let k = 1; k <= writes; k++) {
    const w = soakWrite(text, k);
    text = w.text;
    if (w.ticked !== null) ticked.push(w.ticked);
  }
  text = text.replace('\nM:\n', `\nM:${typed.middle}\n`).replace('\nE:\n', `\nE:${typed.end}\n`);
  return { start, text, ticked, typed, writes };
}
const verdict = (s: ReturnType<typeof soak>, disk = s.text) => soakProblems(disk, s.typed, s.writes, s.ticked, s.start);

test('the soak note ends on the line the operator types at its end', () => {
  const n = soakNote();
  assert.ok(n.endsWith('\n\nE:\n'));
  assert.equal(n.match(/^- \[ \] task \d+$/gm)?.length, 12);
  assert.match(n, /\n## Middle\n\nM:\n/);
});

test('the writer appends a block on lines of its own and ticks the first open task every third write', () => {
  const a = soakWrite('E:abc', 1);
  assert.deepEqual(a, { text: 'E:abc\n### Block 1\nbody 1\n', ticked: null });
  const b = soakWrite('- [x] task 1\n- [ ] task 2\n- [ ] task 3\n', 3);
  assert.equal(b.ticked, 2);
  assert.equal(b.text, '- [x] task 1\n- [x] task 2\n- [ ] task 3\n### Block 3\nbody 3\n');
});

test('a disk with every typed character, block and tick once passes', () => {
  const s = soak(28);
  assert.equal(s.ticked.length, 9);
  assert.deepEqual(verdict(s), []);
});

test('a typed line run into the block after it is a fused line', () => {
  const s = soak(4);
  const p = verdict(s, s.text.replace('E:xyz\n### Block 1', 'E:xyz### Block 1'));
  assert.ok(p.some((x) => x.includes('not the note\'s own') && x.includes('E:xyz### Block 1')), p.join('; '));
  assert.ok(p.includes('missing "E:xyz"'));
});

test('two of the writer\'s lines run together are a fused line', () => {
  const s = soak(4);
  const p = verdict(s, s.text.replace('body 2\n### Block 3', 'body 2### Block 3'));
  assert.ok(p.some((x) => x.includes('"body 2### Block 3"')), p.join('; '));
});

test('a block merged twice is counted twice', () => {
  const s = soak(4);
  assert.deepEqual(verdict(s, s.text + '### Block 2\nbody 2\n'), ['2 times "### Block 2"', '2 times "body 2"']);
});

test('a typed character lost, doubled or typed on another line is found', () => {
  const s = soak(4);
  assert.ok(verdict(s, s.text.replace('M:abc', 'M:ac')).includes('missing "M:abc"'));
  assert.ok(verdict(s, s.text.replace('M:abc', 'M:abbc')).includes('missing "M:abc"'));
  const moved = verdict(s, s.text.replace('E:xyz', 'E:xy').replace('body 1', 'body 1z'));
  assert.ok(moved.some((x) => x.includes('"body 1z"')) && moved.includes('missing "E:xyz"'), moved.join('; '));
});

test('a tick lost or a block lost is found', () => {
  const s = soak(6);
  assert.deepEqual(verdict(s, s.text.replace('- [x] task 1', '- [ ] task 1')), ['missing "- [x] task 1"', 'a line that is not the note\'s own (fused, or typed in the wrong place): "- [ ] task 1"']);
  assert.deepEqual(verdict(s, s.text.replace('### Block 5\nbody 5\n', '')), ['missing "### Block 5"', 'missing "body 5"']);
});

test('a line break dropped or doubled between two of the note\'s lines is found', () => {
  const s = soak(2);
  assert.deepEqual(verdict(s, s.text.replace('## Middle\n\nM:', '## Middle\nM:')), ['5 blank lines where the note had 6']);
  assert.deepEqual(verdict(s, s.text.replace('body 1\n', 'body 1\n\n')), ['7 blank lines where the note had 6']);
});
