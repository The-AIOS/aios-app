/** core/shellMode: the texts a bus request is refused for, and the ones that go as before. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import { opensShellMode, hasShellLine, shellModeRefusal } from '../core/shellMode';
import { batchText, batchMarker, batchDelivery } from '@the-aios/surface-core/sendQueue';
import { needsPointer, pointerText } from '@the-aios/surface-core/busPayload';
import { ADVISOR_CONSULT_BLOCK } from '../core/advisor';

const SHELL_MODE_SHA = '3774a0d23b59721f';   // the same value in Glass: change the file in both, or neither

const OPENS = ['! touch x', '!touch x', '!', '   ! touch x', '\t! touch x', '\u00a0! touch x', '\ufeff! touch x', '\u200b! touch x',
  '\u2028! touch x', '\n! touch x', '\r! touch x', '\r\n  ! touch x', '\u0015! touch x', '\u001b! touch x', '\u007f! touch x', '\u0085! touch x', '\u{e0020}! touch x'];
const LATER_LINE = ['hello\n! touch x', 'hello\r! touch x', 'hello\r\n   ! touch x', 'hello\u0015! touch x', 'hello\u0003 ! touch x',
  'hello\u001b! touch x', 'hello\u007f! touch x', 'hello\u009b! touch x', 'hello\u2028! touch x', 'hello\u2029! touch x', 'a! b\n\n! touch x'];
const FINE = ['', 'touch x', 'Done! Next: the tests', 'run it with !important', 'a ! b', 'hello! touch x', 'one\ntwo! three\nfour', '/aios:today', '- ! not first', '"! quoted"', '[queued 5 min ago] hi!'];

test('a text that opens with "!" is refused, whatever comes before it', () => {
  for (const s of OPENS) {
    assert.equal(opensShellMode(s), true, JSON.stringify(s));
    assert.match(shellModeRefusal(s) ?? '', /starts with "!"/, JSON.stringify(s));
  }
});

test('so is one with a "!" after a line break, a carriage return or any control character inside it', () => {
  for (const s of LATER_LINE) {
    assert.equal(opensShellMode(s), false, JSON.stringify(s));
    assert.equal(hasShellLine(s), true, JSON.stringify(s));
    assert.ok(shellModeRefusal(s), JSON.stringify(s));
  }
  for (let c = 0; c < 0xa0; c++) {
    if (c >= 0x20 && c < 0x7f) continue;
    assert.ok(shellModeRefusal(`hello${String.fromCharCode(c)}! touch x`), `control character ${c}`);
    assert.ok(shellModeRefusal(`${String.fromCharCode(c)}! touch x`), `leading control character ${c}`);
  }
});

test('every other text goes, a "!" inside a line among them', () => {
  for (const s of FINE) assert.equal(shellModeRefusal(s), undefined, JSON.stringify(s));
  assert.equal(shellModeRefusal(undefined), undefined);
});

test('a send is judged by what is typed: a multi-line one is typed as the line naming its file', () => {
  for (const s of LATER_LINE.filter(needsPointer)) assert.equal(shellModeRefusal(s, pointerText('/home/user/.aios/bus-payloads/worker-1.md')), undefined, JSON.stringify(s));
  for (const s of OPENS) assert.ok(shellModeRefusal(s, pointerText('/home/user/.aios/bus-payloads/worker-1.md')), `opens with "!": refused in either form ${JSON.stringify(s)}`);
});

test('several held messages in one prompt: never typed as they are, and the line typed instead is safe', () => {
  const now = [{ text: 'first', waitedMs: 0, from: 'a' }, { text: '! touch x', waitedMs: 0, from: 'a' }];
  const merged = batchText(now, batchMarker());
  assert.ok(shellModeRefusal(merged), 'the merged text itself would be refused');
  assert.equal(batchDelivery(2, merged), 'payload', 'and it is never typed: it goes by file');
  assert.equal(shellModeRefusal(pointerText('/home/user/.aios/bus-payloads/worker-1.md')), undefined);
});

test('the advisor text the App adds to a task never causes a refusal', () => {
  assert.equal(shellModeRefusal('Start session\n' + ADVISOR_CONSULT_BLOCK), undefined);
});

test('the text about to be typed is checked last, after the queue stamp and the merge are in it', () => {
  const src = fs.readFileSync('src/main/commandBus.ts', 'utf8');
  const send = src.slice(src.indexOf('async function runSendOnce('), src.indexOf('\nfunction runSpawn('));
  const gate = send.indexOf('shellModeRefusal(deliverText)');
  const emits = send.indexOf("emit(win(), 'sendByName'");
  assert.ok(gate > 0 && gate < emits, 'the check comes before the typing');
  assert.equal(send.indexOf('deliverText = ', gate), -1, 'and nothing changes the text after it');
});

test('a very long text is judged quickly', () => {
  const at = Date.now();
  assert.equal(shellModeRefusal('\n'.repeat(500_000) + 'x' + ' !x'.repeat(200_000)), undefined);
  assert.ok(shellModeRefusal('x' + '\n'.repeat(500_000) + '! touch x'));
  assert.ok(Date.now() - at < 5_000, `${Date.now() - at} ms`);
});

test('core/shellMode is Glass\'s file, byte for byte (until the shared package carries it)', () => {
  const sha = createHash('sha256').update(fs.readFileSync('src/core/shellMode.ts')).digest('hex').slice(0, 16);
  assert.equal(sha, SHELL_MODE_SHA, 'core/shellMode.ts changed: make the same edit in Glass and update SHELL_MODE_SHA in both');
});
