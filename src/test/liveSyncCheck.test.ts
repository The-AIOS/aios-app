/** The Live Preview safety gate's soak verdict (src/main/liveSyncCheck.ts): it passes a clean disk and names each way text is lost, doubled or fused. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { soakNote, soakWrite, soakProblems, soakEndLines, type EndTurn } from '../main/liveSyncCheck';

/** The disk a correct soak leaves: the writer's writes applied in order, `abc` typed on the middle line, `xyz` on `E:` (the
    first turn at the end) and `uvw` on a new last line, with no line break after it (a later turn at the end). */
function soak(writes: number) {
  const start = soakNote();
  let text = start;
  const ticked: number[] = [];
  for (let k = 1; k <= writes; k++) {
    const w = soakWrite(text, k);
    text = w.text;
    if (w.ticked !== null) ticked.push(w.ticked);
  }
  text = text.replace('\nM:\n', '\nM:abc\n').replace('\nE:\n', '\nE:xyz\n') + 'uvw';
  const ends: EndTurn[] = [{ startsOn: 'E:', text: 'xyz' }, { startsOn: '', text: 'uvw' }];
  return { start, text, ticked, typed: { middle: 'abc', ends }, writes };
}
const verdict = (s: ReturnType<typeof soak>, disk = s.text) => soakProblems(disk, s.typed, s.writes, s.ticked, s.start);

test('the soak note ends on the line the first turn at the end types on, with no line break after it', () => {
  const n = soakNote();
  assert.ok(n.endsWith('\n\nE:'));
  assert.equal(n.match(/^- \[ \] task \d+$/gm)?.length, 12);
  assert.match(n, /\n## Middle\n\nM:\n/);
});

test('the writer appends a block on lines of its own and ticks task k/3 by its number', () => {
  assert.deepEqual(soakWrite('E:abc', 1), { text: 'E:abc\n### Block 1\nbody 1\n', ticked: null });
  assert.deepEqual(soakWrite('- [ ] task 1\n- [ ] task 2\n', 3), { text: '- [x] task 1\n- [ ] task 2\n### Block 3\nbody 3\n', ticked: 1 });
  /* Task 1 open again (a save took its tick back): the sixth write ticks task 2, never task 1 a second time. */
  assert.deepEqual(soakWrite('- [ ] task 1\n- [ ] task 2\n', 6), { text: '- [ ] task 1\n- [x] task 2\n### Block 6\nbody 6\n', ticked: 2 });
});

test('a disk with every typed character, block and tick once passes', () => {
  const s = soak(28);
  assert.deepEqual(s.ticked, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(verdict(s), []);
  assert.deepEqual(verdict(s, s.text + '\n'), [], 'a final line break, there or not, is not a problem');
});

test('a tick the App\'s save took back between two writes is found, not ticked again', () => {
  const start = soakNote();
  let disk = start;
  const ticked: number[] = [];
  for (let k = 1; k <= 9; k++) {
    const w = soakWrite(disk, k);
    disk = w.text;
    if (w.ticked !== null) ticked.push(w.ticked);
    if (k === 4) disk = disk.replace('- [x] task 1', '- [ ] task 1');   // a merge loses the writer's first tick
  }
  disk = disk.replace('\nM:\n', '\nM:abc\n').replace('\nE:\n', '\nE:xyz\n');
  assert.deepEqual(ticked, [1, 2, 3]);
  const p = soakProblems(disk, { middle: 'abc', ends: [{ startsOn: 'E:', text: 'xyz' }] }, 9, ticked, start);
  assert.ok(p.includes('missing "- [x] task 1"'), p.join('; '));
});

test('a typed line run into the block after it is a fused line', () => {
  const s = soak(4);
  const p = verdict(s, s.text.replace('E:xyz\n### Block 1', 'E:xyz### Block 1'));
  assert.ok(p.some((x) => x.includes('not the note\'s own') && x.includes('E:xyz### Block 1')), p.join('; '));
  assert.ok(p.includes('missing "E:xyz"'));
});

test('the last typed line run into the block before it is a fused line', () => {
  const s = soak(4);
  const p = verdict(s, s.text.replace('body 4\nuvw', 'body 4uvw'));
  assert.ok(p.some((x) => x.includes('"body 4uvw"')) && p.includes('missing "uvw"') && p.includes('missing "body 4"'), p.join('; '));
});

test('two of the writer\'s lines run together are a fused line', () => {
  const s = soak(4);
  const p = verdict(s, s.text.replace('body 2\n### Block 3', 'body 2### Block 3'));
  assert.ok(p.some((x) => x.includes('"body 2### Block 3"')), p.join('; '));
});

test('a block merged twice is counted twice', () => {
  const s = soak(4);
  assert.deepEqual(verdict(s, s.text.replace('body 4\n', 'body 4\n### Block 2\nbody 2\n')), ['2 times "### Block 2"', '2 times "body 2"']);
});

test('a typed character lost, doubled or typed on another line is found', () => {
  const s = soak(4);
  assert.ok(verdict(s, s.text.replace('M:abc', 'M:ac')).includes('missing "M:abc"'));
  assert.ok(verdict(s, s.text.replace('M:abc', 'M:abbc')).includes('missing "M:abc"'));
  const moved = verdict(s, s.text.replace('E:xyz', 'E:xy').replace('body 1', 'body 1z'));
  assert.ok(moved.some((x) => x.includes('"body 1z"')) && moved.includes('missing "E:xyz"'), moved.join('; '));
  assert.ok(verdict(s, s.text.replace(/uvw$/, 'uv')).includes('missing "uvw"'));
});

test('a tick lost or a block lost is found', () => {
  const s = soak(6);
  assert.deepEqual(verdict(s, s.text.replace('- [x] task 1', '- [ ] task 1')), ['missing "- [x] task 1"', 'a line that is not the note\'s own (fused, or typed in the wrong place): "- [ ] task 1"']);
  assert.deepEqual(verdict(s, s.text.replace('### Block 5\nbody 5\n', '')), ['missing "### Block 5"', 'missing "body 5"']);
});

test('the turns at the end: a new line after a line break, the same line otherwise, and never another line', () => {
  assert.deepEqual(soakEndLines([{ startsOn: 'E:', text: 'ab' }, { startsOn: 'E:ab', text: 'cd' }, { startsOn: '', text: 'ef' }, { startsOn: 'ef', text: 'g' }]),
    { lines: ['E:abcd', 'efg'], problems: [] });
  assert.deepEqual(soakEndLines([{ startsOn: 'body 3', text: 'q' }]).problems, ['a turn at the end began on "body 3", not on a new last line or the operator\'s own']);
});

test('the lines typed at the end out of the order they were typed in are found', () => {
  const s = soak(4);
  const swapped = s.text.replace('E:xyz\n', 'uvw\n').replace(/uvw$/, 'E:xyz');
  assert.deepEqual(verdict(s, swapped), ['the lines typed at the end are not in the order they were typed']);
});

test('a line break dropped or doubled between two of the note\'s lines is found', () => {
  const s = soak(2);
  assert.deepEqual(verdict(s, s.text.replace('## Middle\n\nM:', '## Middle\nM:')), ['4 blank lines where the note had 5']);
  assert.deepEqual(verdict(s, s.text.replace('body 1\n', 'body 1\n\n')), ['6 blank lines where the note had 5']);
});
