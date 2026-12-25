/** core/busText: the texts a bus request is refused for, and the ones that go as before. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import { BUS_COMMANDS, aiosPlugins, refusedIn, typedTextRefusal, firstPromptRefusal } from '../core/busText';
import { buildInboxReadme } from '@the-aios/surface-core/inboxReadme';
import { batchText, batchMarker, batchDelivery } from '@the-aios/surface-core/sendQueue';
import { needsPointer, pointerText } from '@the-aios/surface-core/busPayload';

const BUS_TEXT_SHA = '16a364ab44e08838';   // the same value in Glass: change the file in both, or neither

const PLUGINS = (): string[] => ['aios', 'myplugin'];
const START = { shell: 'start', command: 'start' } as const;
const LINE = { shell: 'line', command: 'line' } as const;
/** A send, judged as it is typed when nothing is added to it (or in the form given). */
const sent = (written: string, typed = written): string | undefined => typedTextRefusal(written, typed, PLUGINS);
/** A spawn's task or a resume's prompt. */
const first = (text: string | undefined): string | undefined => firstPromptRefusal(text, PLUGINS);

const OPENS = ['! touch x', '!touch x', '!', '   ! touch x', '\t! touch x', '\u00a0! touch x', '\ufeff! touch x', '\u200b! touch x',
  '\u2028! touch x', '\n! touch x', '\r! touch x', '\r\n  ! touch x', '\u0015! touch x', '\u001b! touch x', '\u007f! touch x', '\u0085! touch x', '\u{e0020}! touch x'];
const LATER_LINE = ['hello\n! touch x', 'hello\r! touch x', 'hello\r\n   ! touch x', 'hello\u0015! touch x', 'hello\u0003 ! touch x',
  'hello\u001b! touch x', 'hello\u007f! touch x', 'hello\u009b! touch x', 'hello\u2028! touch x', 'hello\u2029! touch x', 'a! b\n\n! touch x'];
const FINE = ['', 'touch x', 'Done! Next: the tests', 'run it with !important', 'a ! b', 'hello! touch x', 'one\ntwo! three\nfour', '/aios:today', '- ! not first', '"! quoted"', '[queued 5 min ago] hi!'];

test('a text that opens with "!" is refused, whatever comes before it', () => {
  for (const s of OPENS) {
    assert.deepEqual(refusedIn(s, START, PLUGINS), { kind: 'shell' }, JSON.stringify(s));
    for (const why of [sent(s), first(s)]) assert.match(why ?? '', /starts with "!"/, JSON.stringify(s));
  }
});

test('so is one with a "!" after a line break, a carriage return or any control character inside it', () => {
  for (const s of LATER_LINE) {
    assert.equal(refusedIn(s, START, PLUGINS), undefined, JSON.stringify(s));
    assert.deepEqual(refusedIn(s, LINE, PLUGINS), { kind: 'shell' }, JSON.stringify(s));
    assert.ok(sent(s) && first(s), JSON.stringify(s));
  }
  for (let c = 0; c < 0xa0; c++) {
    if (c >= 0x20 && c < 0x7f) continue;
    assert.ok(sent(`hello${String.fromCharCode(c)}! touch x`) && first(`hello${String.fromCharCode(c)}! touch x`), `control character ${c}`);
    assert.ok(sent(`${String.fromCharCode(c)}! touch x`) && first(`${String.fromCharCode(c)}! touch x`), `leading control character ${c}`);
  }
});

test('every other text goes, a "!" inside a line among them', () => {
  for (const s of FINE) { assert.equal(sent(s), undefined, JSON.stringify(s)); assert.equal(first(s), undefined, JSON.stringify(s)); }
  assert.equal(first(undefined), undefined);
});

test('a send is judged by what is typed: a multi-line one is typed as the line naming its file', () => {
  for (const s of LATER_LINE.filter(needsPointer)) assert.equal(sent(s, pointerText('/home/user/.aios/bus-payloads/worker-1.md')), undefined, JSON.stringify(s));
  for (const s of OPENS) assert.ok(sent(s, pointerText('/home/user/.aios/bus-payloads/worker-1.md')), `opens with "!": refused in either form ${JSON.stringify(s)}`);
});

test('several held messages in one prompt: never typed as they are, and the line typed instead is safe', () => {
  const now = [{ text: 'first', waitedMs: 0, from: 'a' }, { text: '! touch x', waitedMs: 0, from: 'a' }];
  const merged = batchText(now, batchMarker());
  assert.ok(sent(merged), 'the merged text itself would be refused');
  assert.equal(batchDelivery(2, merged), 'payload', 'and it is never typed: it goes by file');
  assert.equal(sent(pointerText('/home/user/.aios/bus-payloads/worker-1.md')), undefined);
});

/* Slash commands. */
const BLANKS = ['', '  ', '\t', '\u00a0', '\ufeff', '\u200b', '\n', '\r', '\r\n  ', '\u0015', '\u001b', '\u007f', '\u0085', '\u2028'];
const REFUSED_COMMANDS = ['/plugin', '/plugin marketplace add ./x', '/reload-plugins', '/sandbox exclude "*"', '/permissions', '/hooks', '/mcp', '/add-dir ..', '/config',
  '/login', '/clear', '/exit', '/bash', '/remote', '/models', '/model2', '/MODEL', '/remote-control\u200b x', '/foo.bar', '/\u00e9t\u00e9 x', '/apps/web:deploy', '/apps/web:deploy now',
  '/:x', '/x:', '/a.b:c', '/x:y.z', '/reload:plugins', '/perm:issions', '/hook:s', '/docs:x', '/aio:today', '/AIOS:today', '/aios.x:today'];
const PASSED = ['/remote-control', '/model', '/model claude-opus-5-6', '/rename new-name', '/compact', '/compact keep the plan', '/aios:close-session', '/aios:close-session --auto', '/aios:ingest https://example.com/a', '/myplugin:money'];
const PATHS = ['/Users/x/file.md read this', '/Users/x/file.md', '/Users/x/app.ts:12 is wrong', '/Users/x/app.ts:12:3', '/Users/x/app.ts:12-20, please', '/Users/x/file.md: read this', '/tmp/', '/a:b/c.md is the file', '/ is the root', '/'];

test('a slash command that is not on the list is refused by name, whatever blanks or control characters come before it', () => {
  const pointer = pointerText('/home/user/.aios/bus-payloads/worker-1.md');
  for (const c of REFUSED_COMMANDS) for (const b of BLANKS) {
    for (const why of [sent(b + c), first(b + c), sent(b + c, pointer)]) {
      assert.ok(why?.includes(`the command "${c.split(' ')[0].replace(/[^\x21-\x7e]/g, '?')}"`), `${JSON.stringify(b + c)}: ${why}`);
    }
  }
});

test('on a later line: refused in a text about to be typed, passed in a spawn\'s task or a resume\'s prompt', () => {
  for (const c of [...REFUSED_COMMANDS, '/code-review the PR']) {
    assert.ok(sent(`hello\n${c}`), JSON.stringify(c));
    assert.equal(first(`hello\n${c}`), undefined, JSON.stringify(c));
    assert.equal(first(`/aios:today\n${c}`), undefined, JSON.stringify(c));
  }
  for (let ch = 0; ch < 0xa0; ch++) if (ch < 0x20 || ch >= 0x7f) assert.ok(sent(`hello${String.fromCharCode(ch)}/plugin`), `control character ${ch}`);
  assert.ok(first('/aios:today\n! touch x'), 'a "!" counts on any line of both');
  assert.ok(first('hello\n/code-review\n! touch x'), 'also after a line that passes');
});

test('the listed commands and the commands of the AIOS\'s plugins go', () => {
  assert.deepEqual([...BUS_COMMANDS], ['/remote-control', '/model', '/rename', '/compact']);
  for (const c of PASSED) for (const b of BLANKS) {
    for (const s of [b + c, `hello\n${b}${c}`]) { assert.equal(sent(s), undefined, JSON.stringify(s)); assert.equal(first(s), undefined, JSON.stringify(s)); }
  }
  assert.ok(sent('/aios:today\n/plugin install x'), 'a listed command does not carry another one');
});

test('the spawn-inbox README names exactly the commands that go, and says what the rule does', () => {
  const readme = buildInboxReadme({ surface: 'app', version: '0.0.0' });
  const line = /^- \*\*Claude Code's own commands that go:\*\* (.+)\.$/m.exec(readme);
  assert.ok(line, 'the README has the line');
  assert.deepEqual([...line[1].matchAll(/`([^`]+)`/g)].map((m) => m[1]), [...BUS_COMMANDS]);
  assert.equal(line[1].replace(/`[^`]+`/g, '').replace(/[, ]/g, ''), '', 'and nothing but commands');
  /* Each sentence of that section, against the rule. A send of several lines is typed as a line naming its file. */
  const send = (t: string) => typedTextRefusal(t, 'Read the file /Users/x/p.md', () => ['aios']);
  const start = (t: string) => firstPromptRefusal(t, () => ['aios']);
  for (const f of [send, start]) {
    for (const ok of ['hello', '/Users/x/notes.md', '/aios:today', 'hello\n/plugin']) assert.equal(f(ok), undefined, ok);
    for (const no of ['/plugin', '!ls']) assert.ok(f(no), no);
  }
  assert.equal(send('hello\n!ls'), undefined);
  assert.ok(start('hello\n!ls'));
});

test('a message that starts with a file path goes, and so does a slash inside a line', () => {
  for (const s of [...PATHS, 'use /plugin for that', 'and/or', 'see "/plugin"', '- /plugin', 'https://example.com/plugin']) {
    for (const t of [s, `hello\n${s}`]) { assert.equal(sent(t), undefined, JSON.stringify(t)); assert.equal(first(t), undefined, JSON.stringify(t)); }
  }
});

test('the reason is one line of plain characters, whatever the command holds', () => {
  const why = sent('/' + 'x\u202e'.repeat(500)) as string;
  assert.ok(why.length < 450, String(why.length));
  assert.match(why, /^[\x20-\x7e]+$/);
});

test('the plugins are the ones in the framework\'s plugins folder, by the name in plugin.json; only aios when it cannot be read', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bustext-'));
  const plugin = (dir: string, manifest: string): void => {
    fs.mkdirSync(path.join(tmp, dir, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(tmp, dir, '.claude-plugin', 'plugin.json'), manifest);
  };
  plugin('aios/plugins/aios', '{"name":"aios"}');
  plugin('aios/plugins/custom/folder-name', '{"name":"mine"}');
  plugin('aios/plugins/acme/tools', '{"name":"acme-tools"}');
  plugin('aios/plugins/custom/broken', '{ not json');
  plugin('aios/plugins/custom/unnamed', '{"name":7}');
  plugin('aios/plugins/acme/tools/deep/er', '{"name":"too-deep"}');
  plugin('elsewhere/outside', '{"name":"outside"}');
  fs.mkdirSync(path.join(tmp, 'aios/plugins/acme/not-a-plugin'));
  fs.writeFileSync(path.join(tmp, 'aios/plugins/_index.md'), '');
  let linked = true;
  try { fs.symlinkSync(path.join(tmp, 'elsewhere/outside'), path.join(tmp, 'aios/plugins/custom/link'), 'junction'); } catch { linked = false; }
  assert.deepEqual(aiosPlugins(path.join(tmp, 'aios')).sort(), ['acme-tools', 'aios', 'mine'], linked ? 'a link out of the folder does not count' : '');
  fs.symlinkSync(path.join(tmp, 'aios'), path.join(tmp, 'by-link'), 'junction');
  assert.deepEqual(aiosPlugins(path.join(tmp, 'by-link')).sort(), ['acme-tools', 'aios', 'mine'], 'a framework folder that is itself a link is read');
  assert.deepEqual(aiosPlugins(path.join(tmp, 'missing')), ['aios']);
  assert.deepEqual(aiosPlugins(undefined), ['aios']);
  const none = (): string[] => aiosPlugins(undefined);
  assert.equal(typedTextRefusal('/aios:close-session --auto', '/aios:close-session --auto', none), undefined);
  assert.ok(typedTextRefusal('/mine:x', '/mine:x', none));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the text about to be typed is checked last, after the queue stamp and the merge are in it', () => {
  const src = fs.readFileSync('src/main/commandBus.ts', 'utf8');
  const send = src.slice(src.indexOf('async function runSendOnce('), src.indexOf('\nfunction runSpawn('));
  const gate = send.indexOf('typedTextRefusal(deliverText, deliverText, busPlugins)');
  const emits = send.indexOf("emit(win(), 'sendByName'");
  assert.ok(gate > 0 && gate < emits, 'the check comes before the typing');
  assert.equal(send.indexOf('deliverText = ', gate), -1, 'and nothing changes the text after it');
});

test('a very long text is judged quickly', () => {
  const at = Date.now();
  assert.equal(sent('\n'.repeat(500_000) + 'x' + ' !x'.repeat(200_000)), undefined);
  assert.ok(sent('x' + '\n'.repeat(500_000) + '! touch x'));
  assert.equal(sent('/'.repeat(500_000)), undefined);
  assert.equal(sent('x' + '\n/aios:today'.repeat(100_000)), undefined);
  assert.ok(Date.now() - at < 5_000, `${Date.now() - at} ms`);
});

test('core/busText is Glass\'s file, byte for byte (until the shared package carries it)', () => {
  const sha = createHash('sha256').update(fs.readFileSync('src/core/busText.ts')).digest('hex').slice(0, 16);
  assert.equal(sha, BUS_TEXT_SHA, 'core/busText.ts changed: make the same edit in Glass and update BUS_TEXT_SHA in both');
});
