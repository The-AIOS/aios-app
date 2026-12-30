/**
 * Whose text is in the prompt box: a person's draft has the cursor right behind it, Claude Code's own suggestion has it in
 * front (renderer boxFromOutside). Asked here of a real xterm buffer, the one the App draws with, so the widths are the
 * terminal's own: wide letters, spaces typed at the end, wide spaces, accents, emoji and lines that wrap (#481).
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';

const app = fs.readFileSync('renderer/app.js', 'utf8');
type Outside = (pane: unknown) => boolean;

/** The page's own check, optionally with one line of it changed. */
function outside(change: (fn: string) => string = (x) => x): Outside {
  const fn = (name: string): string => { const i = app.indexOf(`function ${name}(`); assert.ok(i > 0, name); return app.slice(i, app.indexOf('\n}\n', i) + 2); };
  const line = (head: string): string => { const i = app.indexOf(head); assert.ok(i > 0, head); return app.slice(i, app.indexOf('\n', i) + 1); };
  const api = new Function(`${line('const chatSkinLookBack')}${line('const boxShows =')}${fn('promptBoxAt')}${change(fn('boxFromOutside'))} return { at: promptBoxAt, out: boxFromOutside };`)() as { at: (p: unknown) => unknown; out: (at: unknown) => boolean };
  return (pane) => api.out(api.at(pane));
}

/** A pane that shows `text` in Claude Code's prompt box, drawn by a real xterm. */
async function pane(text: string, caret: 'end' | 'start'): Promise<unknown> {
  const g = globalThis as Record<string, unknown>;
  g.self ??= g; g.window ??= g;   // xterm's browser build looks for them; nothing is drawn
  g.document ??= { createElement: () => ({ getContext: () => null, style: {} }), addEventListener: () => undefined };
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Terminal } = require('@xterm/xterm'), { Unicode11Addon } = require('@xterm/addon-unicode11');
  const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
  term.loadAddon(new Unicode11Addon()); term.unicode.activeVersion = '11';
  const rule = '─'.repeat(78);
  await new Promise<void>((done) => { term.write(`⏺ ok\r\n\r\n${rule}\r\n❯\u00a0${text}${caret === 'start' ? '\x1b[3G' : ''}\x1b7\r\n${rule}\r\n  auto mode on\x1b8`, done); });
  return { term };
}

const DRAFTS = ['run the tests', 'run the tests ', 'run the tests  ', 'run the tests   ', 'テスト', 'テスト  ', 'テスト\u3000', 'テスト\u3000\u3000', '修复登录问题', '修复 bug 登录', '한국어', 'fix 🚲', 'cafe\u0301 ok', 'x'.repeat(100), '修'.repeat(60)];
const SUGGESTIONS = ['run the tests', 'テスト', '修复登录问题  '];

test('text with the cursor right behind it is a person\'s draft, in every script and with spaces at the end', async () => {
  const asks = outside();
  for (const text of DRAFTS) assert.equal(asks(await pane(text, 'end')), true, JSON.stringify(text));
  for (const text of SUGGESTIONS) assert.equal(asks(await pane(text, 'start')), false, `cursor in front: ${JSON.stringify(text)}`);
});

test('the control: a count that skips typed spaces misses two spaces at the end, in English and in Japanese', async () => {
  const skips = outside((fn) => { const b = fn.replace('if (!ch) continue;', 'if (!ch || !ch.trim()) continue;'); assert.notEqual(b, fn); return b; });
  for (const text of ['run the tests  ', 'テスト  ', 'テスト\u3000']) assert.equal(skips(await pane(text, 'end')), false, JSON.stringify(text));
  assert.equal(skips(await pane('テスト', 'end')), true);
});

test('the control: a count by letters misses Japanese, Chinese and Korean', async () => {
  const letters = outside((fn) => { const b = fn.replace(/let end = 0;\n  for \([\s\S]*?\n  \}/, 'const end = line.translateToString(true).length;'); assert.notEqual(b, fn); return b; });
  for (const text of ['テスト', '修复登录问题', '한국어']) assert.equal(letters(await pane(text, 'end')), false, text);
  assert.equal(letters(await pane('run the tests  ', 'end')), true);
});
