/**
 * Plain web addresses in a terminal are ⌘-click links (0.18.1 hand test): the real `urlCandidates`
 * out of renderer/app.js, run on lines a terminal prints, and the wiring that opens them.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';

const app = fs.readFileSync('renderer/app.js', 'utf8');
function grab(re: RegExp, what: string): string {
  const m = re.exec(app);
  assert.ok(m, `could not find ${what} in renderer/app.js`);
  return m![0];
}
const urlCandidates = new Function([
  grab(/^const URL_RE = .*$/m, 'URL_RE'),
  grab(/^function urlCandidates\(text\) \{[\s\S]*?\n\}/m, 'urlCandidates'),
  'return urlCandidates;',
].join('\n'))() as (t: string) => { index: number; value: string }[];
const vals = (t: string) => urlCandidates(t).map((u) => u.value);

test('a plain address is found where it starts', () => {
  assert.deepEqual(urlCandidates('A3: click -> https://example.org/?aios-a3'), [{ index: 13, value: 'https://example.org/?aios-a3' }]);
});

test('sentence punctuation after an address is not part of it', () => {
  assert.deepEqual(vals('See https://example.org/docs. Then https://a.example/x, and http://b.example/y!'), ['https://example.org/docs', 'https://a.example/x', 'http://b.example/y']);
});

test('a closing bracket stays only when the address opened one', () => {
  assert.deepEqual(vals('(see https://example.org/a)'), ['https://example.org/a']);
  assert.deepEqual(vals('https://en.wikipedia.org/wiki/Foo_(bar)'), ['https://en.wikipedia.org/wiki/Foo_(bar)']);
  assert.deepEqual(vals('[https://example.org/b]'), ['https://example.org/b']);
});

test('nothing that is not a web address becomes a link', () => {
  assert.deepEqual(vals('file:///etc/passwd javascript:alert(1) mailto:a@b.c ftp://x.example example.org https://'), []);
  assert.deepEqual(vals('"https://example.org/q"'), ['https://example.org/q']);
});

test('every terminal gets the provider, and a link opens only on ⌘/Ctrl-click through openExternal', () => {
  assert.match(app, /attachPathLinks\(term, cwd, id\);\n {2}attachUrlLinks\(term\);/);
  const body = grab(/^function attachUrlLinks\(term\) \{[\s\S]*?\n\}/m, 'attachUrlLinks');
  assert.match(body, /if \(!ev\.metaKey && !ev\.ctrlKey\) return;\n\s*void window\.glassShell\.openExternal\(u\.value\);/);
});

test('a run longer than any real address is not offered, and a line of brackets stays fast', () => {
  const t0 = Date.now();
  assert.deepEqual(vals('https://example.org/' + ')'.repeat(20000)), []);
  assert.ok(Date.now() - t0 < 200, `took ${Date.now() - t0} ms`);
  assert.deepEqual(vals('https://example.org/' + 'a'.repeat(2000)), ['https://example.org/' + 'a'.repeat(2000)]);
});
