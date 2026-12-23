/** core/busText: the texts a bus request is refused for, and the ones that go as before. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import { BUS_COMMANDS, refusedIn, busTextRefusal } from '../core/busText';
import { batchText, batchMarker, batchDelivery } from '@the-aios/surface-core/sendQueue';
import { needsPointer, pointerText } from '@the-aios/surface-core/busPayload';
import { ADVISOR_CONSULT_BLOCK } from '../core/advisor';

const BUS_TEXT_SHA = '3ebdd7640ecf76bd';   // the same value in Glass: change the file in both, or neither

const OPENS = ['! touch x', '!touch x', '!', '   ! touch x', '\t! touch x', '\u00a0! touch x', '\ufeff! touch x', '\u200b! touch x',
  '\u2028! touch x', '\n! touch x', '\r! touch x', '\r\n  ! touch x', '\u0015! touch x', '\u001b! touch x', '\u007f! touch x', '\u0085! touch x', '\u{e0020}! touch x'];
const LATER_LINE = ['hello\n! touch x', 'hello\r! touch x', 'hello\r\n   ! touch x', 'hello\u0015! touch x', 'hello\u0003 ! touch x',
  'hello\u001b! touch x', 'hello\u007f! touch x', 'hello\u009b! touch x', 'hello\u2028! touch x', 'hello\u2029! touch x', 'a! b\n\n! touch x'];
const FINE = ['', 'touch x', 'Done! Next: the tests', 'run it with !important', 'a ! b', 'hello! touch x', 'one\ntwo! three\nfour', '/aios:today', '- ! not first', '"! quoted"', '[queued 5 min ago] hi!'];

test('a text that opens with "!" is refused, whatever comes before it', () => {
  for (const s of OPENS) {
    assert.deepEqual(refusedIn(s, false), { kind: 'shell' }, JSON.stringify(s));
    assert.match(busTextRefusal(s) ?? '', /starts with "!"/, JSON.stringify(s));
  }
});

test('so is one with a "!" after a line break, a carriage return or any control character inside it', () => {
  for (const s of LATER_LINE) {
    assert.equal(refusedIn(s, false), undefined, JSON.stringify(s));
    assert.deepEqual(refusedIn(s, true), { kind: 'shell' }, JSON.stringify(s));
    assert.ok(busTextRefusal(s), JSON.stringify(s));
  }
  for (let c = 0; c < 0xa0; c++) {
    if (c >= 0x20 && c < 0x7f) continue;
    assert.ok(busTextRefusal(`hello${String.fromCharCode(c)}! touch x`), `control character ${c}`);
    assert.ok(busTextRefusal(`${String.fromCharCode(c)}! touch x`), `leading control character ${c}`);
  }
});

test('every other text goes, a "!" inside a line among them', () => {
  for (const s of FINE) assert.equal(busTextRefusal(s), undefined, JSON.stringify(s));
  assert.equal(busTextRefusal(undefined), undefined);
});

test('a send is judged by what is typed: a multi-line one is typed as the line naming its file', () => {
  for (const s of LATER_LINE.filter(needsPointer)) assert.equal(busTextRefusal(s, pointerText('/home/user/.aios/bus-payloads/worker-1.md')), undefined, JSON.stringify(s));
  for (const s of OPENS) assert.ok(busTextRefusal(s, pointerText('/home/user/.aios/bus-payloads/worker-1.md')), `opens with "!": refused in either form ${JSON.stringify(s)}`);
});

test('several held messages in one prompt: never typed as they are, and the line typed instead is safe', () => {
  const now = [{ text: 'first', waitedMs: 0, from: 'a' }, { text: '! touch x', waitedMs: 0, from: 'a' }];
  const merged = batchText(now, batchMarker());
  assert.ok(busTextRefusal(merged), 'the merged text itself would be refused');
  assert.equal(batchDelivery(2, merged), 'payload', 'and it is never typed: it goes by file');
  assert.equal(busTextRefusal(pointerText('/home/user/.aios/bus-payloads/worker-1.md')), undefined);
});

test('the advisor text the App adds to a task never causes a refusal', () => {
  assert.equal(busTextRefusal('Start session\n' + ADVISOR_CONSULT_BLOCK), undefined);
});

/* Slash commands. */
const BLANKS = ['', '  ', '\t', '\u00a0', '\ufeff', '\u200b', '\n', '\r', '\r\n  ', '\u0015', '\u001b', '\u007f', '\u0085', '\u2028'];
const REFUSED_COMMANDS = ['/plugin', '/plugin marketplace add ./x', '/reload-plugins', '/sandbox exclude "*"', '/permissions', '/hooks', '/mcp', '/add-dir ..', '/config',
  '/login', '/clear', '/exit', '/bash', '/remote', '/models', '/model2', '/MODEL', '/remote-control\u200b x', '/foo.bar', '/\u00e9t\u00e9 x', '/apps/web:deploy', '/apps/web:deploy now',
  '/:x', '/x:', '/a.b:c', '/x:y.z'];
const PASSED = ['/remote-control', '/model', '/model claude-opus-5-6', '/rename new-name', '/compact', '/compact keep the plan', '/aios:close-session', '/aios:close-session --auto', '/aios:ingest https://example.com/a', '/myplugin:money'];
const PATHS = ['/Users/x/file.md read this', '/Users/x/file.md', '/Users/x/app.ts:12 is wrong', '/Users/x/app.ts:12:3', '/Users/x/app.ts:12-20, please', '/Users/x/file.md: read this', '/tmp/', '/a:b/c.md is the file', '/ is the root', '/'];

test('a slash command that is not on the list is refused by name, whatever blanks or control characters come before it', () => {
  for (const c of REFUSED_COMMANDS) for (const b of BLANKS) {
    const why = busTextRefusal(b + c);
    assert.ok(why, JSON.stringify(b + c));
    assert.ok(why.includes(`the command "${c.split(' ')[0].replace(/[^\x21-\x7e]/g, '?')}"`), why);
    assert.ok(busTextRefusal(b + c, pointerText('/home/user/.aios/bus-payloads/worker-1.md')), `in a long message too: ${JSON.stringify(b + c)}`);
    if (b === '' || needsPointer(b) || b === '\u2028') assert.ok(busTextRefusal(`hello\n${b}${c}`), `on a later line: ${JSON.stringify(b + c)}`);
  }
  for (let ch = 0; ch < 0xa0; ch++) if (ch < 0x20 || ch >= 0x7f) assert.ok(busTextRefusal(`hello${String.fromCharCode(ch)}/plugin`), `control character ${ch}`);
});

test('the listed commands and any plugin command go, on any line', () => {
  assert.deepEqual([...BUS_COMMANDS], ['/remote-control', '/model', '/rename', '/compact']);
  for (const c of PASSED) for (const b of BLANKS) {
    assert.equal(busTextRefusal(b + c), undefined, JSON.stringify(b + c));
    assert.equal(busTextRefusal(`hello\n${b}${c}`), undefined, JSON.stringify(b + c));
  }
  assert.ok(busTextRefusal('/aios:today\n/plugin install x'), 'a listed command does not carry another one');
  assert.ok(busTextRefusal('/aios:today\n! touch x'), 'nor a "!" line');
});

test('a message that starts with a file path goes, and so does a slash inside a line', () => {
  for (const s of [...PATHS, 'use /plugin for that', 'and/or', 'see "/plugin"', '- /plugin', 'https://example.com/plugin']) {
    assert.equal(busTextRefusal(s), undefined, JSON.stringify(s));
    assert.equal(busTextRefusal(`hello\n${s}`), undefined, JSON.stringify(s));
  }
});

test('the reason is one short line of plain characters, whatever the command holds', () => {
  const why = busTextRefusal('/' + 'x\u202e'.repeat(500)) as string;
  assert.ok(why.length < 400, String(why.length));
  assert.match(why, /^[\x20-\x7e]+$/);
});

test('the text about to be typed is checked last, after the queue stamp and the merge are in it', () => {
  const src = fs.readFileSync('src/main/commandBus.ts', 'utf8');
  const send = src.slice(src.indexOf('async function runSendOnce('), src.indexOf('\nfunction runSpawn('));
  const gate = send.indexOf('busTextRefusal(deliverText)');
  const emits = send.indexOf("emit(win(), 'sendByName'");
  assert.ok(gate > 0 && gate < emits, 'the check comes before the typing');
  assert.equal(send.indexOf('deliverText = ', gate), -1, 'and nothing changes the text after it');
});

test('a very long text is judged quickly', () => {
  const at = Date.now();
  assert.equal(busTextRefusal('\n'.repeat(500_000) + 'x' + ' !x'.repeat(200_000)), undefined);
  assert.ok(busTextRefusal('x' + '\n'.repeat(500_000) + '! touch x'));
  assert.equal(busTextRefusal('/'.repeat(500_000)), undefined);
  assert.equal(busTextRefusal('x' + '\n/aios:today'.repeat(100_000)), undefined);
  assert.ok(Date.now() - at < 5_000, `${Date.now() - at} ms`);
});

test('core/busText is Glass\'s file, byte for byte (until the shared package carries it)', () => {
  const sha = createHash('sha256').update(fs.readFileSync('src/core/busText.ts')).digest('hex').slice(0, 16);
  assert.equal(sha, BUS_TEXT_SHA, 'core/busText.ts changed: make the same edit in Glass and update BUS_TEXT_SHA in both');
});
