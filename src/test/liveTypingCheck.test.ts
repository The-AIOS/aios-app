/** The Live Preview typing budget's note and verdict (src/main/liveTypingCheck.ts): the note has the shape the budget is
    stated for, each place types where it says, and the verdict fails each way a keystroke can be too slow or misplaced. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  typingNote, median, percentile, typingProblems, TYPING_INSERTS, TYPING_MEDIAN_MS, TYPING_P95_MS, TYPING_NOTE_BYTES, typingBudget, TYPING_PLACES,
  LONG_LINE_CHARS, TABLE_ROWS,
} from '../main/liveTypingCheck';

const lineAt = (text: string, at: number): string => text.slice(text.lastIndexOf('\n', at - 1) + 1, text.indexOf('\n', at));

test('the note is ~250 KB with one 20,000-character line and a 300-row table, opening on frontmatter', () => {
  const { text } = typingNote();
  const bytes = Buffer.byteLength(text, 'utf8');
  assert.ok(Math.abs(bytes - TYPING_NOTE_BYTES) < 400, `${bytes} bytes`);
  assert.equal(bytes, text.length, 'ASCII only: offsets are bytes too');
  assert.ok(text.startsWith('---\ntitle: Typing budget\n'), 'frontmatter first');
  const lines = text.split('\n');
  assert.deepEqual(lines.filter((l) => l.length > 1000).map((l) => l.length), [LONG_LINE_CHARS], 'exactly one long line, exactly 20,000 characters');
  assert.equal(lines.filter((l) => /^\| row \d+ \|/.test(l)).length, TABLE_ROWS, 'the table\'s rows');
  assert.ok(text.endsWith('The last line of the note.\n'));
  assert.equal(typingNote().text, text, 'the same note every run');
});

test('each place types where it says: after the frontmatter, mid long line, at the end of a mid-table cell\'s text', () => {
  const { text, at } = typingNote();
  assert.equal(text.slice(at.top - 4, at.top), '---\n', 'the first line after the frontmatter');
  assert.ok(lineAt(text, at.top).startsWith('The first line of the note'));
  const long = lineAt(text, at['long line']);
  assert.equal(long.length, LONG_LINE_CHARS);
  assert.equal(at['long line'] - text.indexOf(long), LONG_LINE_CHARS / 2, 'its middle');
  assert.ok(text.slice(0, at['long line']).length > 80_000, 'not on screen when the note opens');
  const row = lineAt(text, at.table);
  assert.equal(row, `| row ${TABLE_ROWS / 2} | owner ${(TABLE_ROWS / 2) % 7} | done | a note about row ${TABLE_ROWS / 2} |`);
  assert.equal(text.slice(at.table - `row ${TABLE_ROWS / 2}`.length, at.table + 2), `row ${TABLE_ROWS / 2} |`, 'right after the cell\'s text');
  assert.ok(at.top < at['long line'] && at['long line'] < at.table, 'in document order, as the gate types them');
});

test('median and p95: the middle value (or the two middle ones\' mean) and the nearest rank', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.ok(Number.isNaN(median([])));
  const hundred = Array.from({ length: 100 }, (_, i) => 100 - i);   // 100 … 1, unsorted on purpose
  assert.equal(percentile(hundred, 95), 95);
  assert.equal(percentile(Array.from({ length: 200 }, (_, i) => i + 1), 95), 190);
  assert.equal(percentile([7], 95), 7);
  assert.equal(percentile([1, 2], 50), 1);
  assert.ok(Number.isNaN(percentile([], 95)));
  const xs = [5, 1, 4];
  median(xs); percentile(xs, 95);
  assert.deepEqual(xs, [5, 1, 4], 'the samples are not reordered');
});

const fast = (): number[] => Array.from({ length: TYPING_INSERTS }, () => 1);

test('a place inside the budget, with every caret right, has no problem', () => {
  assert.deepEqual(typingProblems('top', fast(), []), []);
  const edge = fast().map((_, i) => (i <= TYPING_INSERTS / 2 ? TYPING_MEDIAN_MS : 1));   // the median exactly at the budget
  assert.equal(median(edge), TYPING_MEDIAN_MS);
  assert.deepEqual(typingProblems('top', edge, []), [], 'at the budget is inside it');
});

test('a median over 8 ms fails, and so does a p95 over 16 ms with a fast median', () => {
  const slow = fast().map(() => TYPING_MEDIAN_MS + 0.5);
  assert.deepEqual(typingProblems('table', slow, []), [`table: median ${(TYPING_MEDIAN_MS + 0.5).toFixed(2)} ms is over ${TYPING_MEDIAN_MS} ms`]);
  const spiky = fast().map((x, i) => (i % 10 === 0 ? TYPING_P95_MS + 4 : x));   // one keystroke in ten: over the p95
  assert.deepEqual(typingProblems('table', spiky, []), [`table: p95 ${(TYPING_P95_MS + 4).toFixed(2)} ms is over ${TYPING_P95_MS} ms`]);
  const rare = fast().map((x, i) => (i % 25 === 0 ? 50 : x));   // one in twenty-five: under the 95th percentile
  assert.deepEqual(typingProblems('table', rare, []), []);
});

test('a caret off its character, or keystrokes missing, fail; NaN never passes', () => {
  assert.deepEqual(typingProblems('table', fast(), [{ i: 3, head: 10, want: 13 }, { i: 4, head: 11, want: 14 }]),
    ['table: the caret was not after the character just typed 2 time(s), first at keystroke 3 (at 10, not 13)']);
  assert.deepEqual(typingProblems('top', fast().slice(1), []), [`top: ${TYPING_INSERTS - 1} keystrokes timed of ${TYPING_INSERTS}`]);
  const none = typingProblems('top', [], []);
  assert.equal(none.length, 3, none.join('; '));
});

test('each place has its budget: the 20,000-character line a 12 ms median, the others 8 ms, every p95 16 ms', () => {
  assert.deepEqual(TYPING_PLACES.map((p) => [p, typingBudget(p).medianMs, typingBudget(p).p95Ms]),
    [['top', 8, 16], ['long line', 12, 16], ['table', 8, 16]]);
});

test('a long-line median of 9 ms passes; 12.5 ms fails', () => {
  assert.deepEqual(typingProblems('long line', fast().map(() => 9), []), []);
  assert.deepEqual(typingProblems('long line', fast().map(() => 12), []), [], 'at its budget is inside it');
  assert.deepEqual(typingProblems('long line', fast().map(() => 12.5), []), ['long line: median 12.50 ms is over 12 ms']);
});

test('a median of 8.5 ms still fails at the top and in the table', () => {
  assert.deepEqual(typingProblems('top', fast().map(() => 8.5), []), ['top: median 8.50 ms is over 8 ms']);
  assert.deepEqual(typingProblems('table', fast().map(() => 8.5), []), ['table: median 8.50 ms is over 8 ms']);
});

test('a p95 of 17 ms fails at every place, the long line included', () => {
  const spiky = fast().map((x, i) => (i % 10 === 0 ? 17 : x));
  for (const place of TYPING_PLACES) assert.deepEqual(typingProblems(place, spiky, []), [`${place}: p95 17.00 ms is over 16 ms`]);
});
