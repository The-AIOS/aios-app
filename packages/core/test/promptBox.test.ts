/** Claude Code's prompt box, read from a screen (#433). The App's page reads it with its own code: src/test/promptBoxPage.test.ts
 *  in the App runs both over the same screens. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPromptBox, boxHoldsMessage, type ScreenBuffer } from '../src/promptBox';

/** A screen from rows of text; what is between « and » is drawn dim. */
function screen(rows: string[]): ScreenBuffer {
  const lines = rows.map((r) => {
    let dim = false; const cells: Array<{ ch: string; dim: boolean }> = [];
    for (const ch of r) { if (ch === '«') dim = true; else if (ch === '»') dim = false; else cells.push({ ch, dim }); }
    return { length: cells.length, translateToString: () => cells.map((c) => c.ch).join('').replace(/\s+$/, ''),
      getCell: (x: number) => (cells[x] ? { getChars: () => cells[x].ch, isDim: () => cells[x].dim } : undefined) };
  });
  return { length: lines.length, getLine: (y) => lines[y] };
}
const RULE = '─'.repeat(60);
const box = (...rows: string[]): ScreenBuffer => screen(['⏺ ok', '', RULE, ...rows, RULE, '  ⏵⏵ auto mode on']);
const read = (b: ScreenBuffer) => readPromptBox(b, 50);

test('the box: empty, text, a grey suggestion, shell mode', () => {
  assert.deepEqual(read(box('❯ ')), { state: 'empty', text: '' });
  assert.deepEqual(read(box('❯ half a prompt')), { state: 'text', text: 'half a prompt' });
  assert.deepEqual(read(box('❯ «run the tests»')), { state: 'empty', text: '' });
  assert.deepEqual(read(box('❯ run« the tests»')), { state: 'text', text: 'run' }, 'typed text in front of a suggestion');
  assert.deepEqual(read(box('! ')), { state: 'text', text: '' }, 'shell mode is never an empty box');
  assert.deepEqual(read(box('! ls')), { state: 'text', text: 'ls' });
});

test('a box of any height, and only the live one', () => {
  for (const n of [1, 12, 13, 35]) {
    const rows = Array.from({ length: n }, (_, i) => `row ${i}`);
    assert.equal(read(box(...rows.map((r, i) => (i ? '  ' : '❯ ') + r))).text, rows.join(' '), `${n} rows`);
  }
  assert.equal(read(screen(['❯ an old prompt', '⏺ ok', 'Do you want to proceed?', '❯ 1. Yes'])).state, 'unknown', 'no rules: a dialog');
  assert.equal(read(screen([RULE, '❯ old', RULE, '', RULE, ' Pick one', '  1. Yes', RULE])).state, 'unknown', 'the last box is not a prompt');
  assert.equal(read(screen([])).state, 'unknown');
  const tall = screen([RULE, '❯ typed', RULE, ...Array.from({ length: 60 }, () => '')]);
  assert.equal(readPromptBox(tall, 24).state, 'unknown', 'looked for in the screen, 40 rows at least');
  assert.equal(readPromptBox(tall, 70).text, 'typed');
});

const long0 = Array.from({ length: 120 }, (_, i) => `w${i}`).join(' ');
test('a text too tall for the terminal: the part that shows, and whose it is', () => {
  const up = '─── ↑ 5 more ' + '─'.repeat(30) + ' lead ─', down = '─── ↓ 2 more ' + '─'.repeat(40), past = '─── History 3/9 · ↑ 6 more lines ' + '─'.repeat(20);
  assert.deepEqual(read(screen(['⏺ ok', up, '  w8 w9', '  w10 END', RULE, '  ⏵⏵ auto'])), { state: 'text', text: 'w8 w9 w10 END', cut: true });
  assert.deepEqual(read(screen(['⏺ ok', up, '  w8 w9', down, '  ⏵⏵ auto'])), { state: 'text', text: 'w8 w9', cut: true });
  assert.deepEqual(read(screen(['⏺ ok', RULE, '❯ w0 w1', '  w2', down, '  ⏵⏵ auto'])), { state: 'text', text: 'w0 w1 w2', cut: true });
  assert.deepEqual(read(screen([past, '  an old prompt', RULE])), { state: 'text', text: 'an old prompt', cut: true });
  for (const rows of [[up, '', '', RULE], [RULE, '❯ ', '', down], [up, '', down]]) assert.deepEqual(read(screen(rows)), { state: 'text', text: '', cut: true }, 'blank rows in sight: the text is in the others');
  assert.equal(read(screen([up, '  «the tests»', RULE])).state, 'unknown', 'only grey in sight');
  assert.equal(boxHoldsMessage('', long0, true, true), false, 'a blank part is nobody\'s message');
  assert.equal(read(screen(['⏺ ok', '─── Pick one ' + '─'.repeat(30), '  w8 w9', RULE])).state, 'unknown', 'control: a rule that says nothing of the sort');
  const long = long0;
  assert.equal(boxHoldsMessage('w118 w1 19', long, true, true), true, 'the end of the message, broken by the box');
  assert.equal(boxHoldsMessage('w118 w119', long, false, true), false, 'touched since');
  assert.equal(boxHoldsMessage('w117 w118', long, true, true), false, 'not its end');
  assert.equal(boxHoldsMessage('w118 w119', long, true), false, 'control: a whole box that holds less is not the message');
  assert.equal(boxHoldsMessage('', long, true, true), false);
});

test('a surface\'s own message, unsent: known by its text, or by the label Claude Code draws for a long one', () => {
  assert.equal(boxHoldsMessage('[queued 3 min ago by lead] run the brief', '[queued 3 min ago by lead] run  the brief', false), true);
  assert.equal(boxHoldsMessage('run the brief please', 'run the brief', true), false);
  assert.equal(boxHoldsMessage('', '', true), false);
  const long = 'the long brief '.repeat(65) + 'END';
  for (const shown of ['[Pasted text #1]', '[Pasted text #2]ND', '[Pasted text #3 +5 lines]ND', 'the long [Pasted text #4][Pasted text #5] END']) {
    assert.equal(boxHoldsMessage(shown, long, true), true, shown);
    assert.equal(boxHoldsMessage(shown, long, false), false, `${shown}: touched since, so whose text it is is not known`);
  }
  assert.equal(boxHoldsMessage('[Pasted text #1] and mine', long, true), false);
  const t0 = Date.now();
  assert.equal(boxHoldsMessage('[Pasted text #1]' + 'the[Pasted text #2]'.repeat(30) + ' and mine', long, true), false);
  assert.ok(Date.now() - t0 < 1000, 'many labels take no longer than one');
  assert.equal(boxHoldsMessage(long.slice(0, 600) + '[Pasted text #1]' + long.slice(600), long, true), false, 'a label stands for something');
  assert.equal(boxHoldsMessage('[Pasted text #1]', 'run the brief', true), false, 'a short message is never drawn as a label');
});
