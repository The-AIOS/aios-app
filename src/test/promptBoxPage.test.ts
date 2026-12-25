/** #433: the page reads Claude Code's prompt box with its own code, because a plain script cannot import the shared module that
 *  Glass uses (packages/core/src/promptBox.ts). Both run here over the same screens, so they cannot drift apart unseen. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import { readPromptBox, boxHoldsMessage } from '@the-aios/surface-core/promptBox';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const fn = (name: string): string => { const i = app.indexOf(`function ${name}(`); assert.ok(i > 0, name); return app.slice(i, app.indexOf('\n}\n', i) + 3); };
const line = (head: string): string => app.slice(app.indexOf(head), app.indexOf('\n', app.indexOf(head)) + 1);
const NOW = 1_800_000_000_000;
const page = new Function('Date', 'const BUS_COMPOSE_STALE_MS = 180000;' + line('const chatSkinLookBack')
  + ['chatSkinCaretAtStart', 'promptBoxAt', 'boxInk', 'promptBoxState', 'chatSkinPromptDraft', 'busTextWaiting'].map(fn).join('')
  + 'return { state: promptBoxState, draft: chatSkinPromptDraft, waiting: busTextWaiting };')({ now: () => NOW }) as {
    state: (p: object) => string; draft: (p: object, part?: boolean) => string; waiting: (p: object) => boolean };

/** What is between « and » is drawn dim. */
function pane(rows: string[], height = 50): { term: { rows: number; buffer: { active: any } } } & Record<string, unknown> {
  const lines = rows.map((r) => {
    let dim = false; const cells: Array<{ ch: string; dim: boolean }> = [];
    for (const ch of r) { if (ch === '«') dim = true; else if (ch === '»') dim = false; else cells.push({ ch, dim }); }
    const load = (x: number, c: any) => { const at = cells[x]; const out = c ?? {}; out.getChars = () => at?.ch ?? ''; out.isDim = () => (at?.dim ? 1 : 0); return out; };
    return { length: 80, translateToString: () => cells.map((c) => c.ch).join('').replace(/\s+$/, ''), getCell: load };
  });
  const active = { length: lines.length, baseY: 0, cursorX: 40, cursorY: 0, getLine: (y: number) => lines[y], getNullCell: () => ({}) };
  /* caretMoved: the page's caret rule (#382) needs the operator's keys, which the shared reader does not have. */
  return { term: { rows: height, buffer: { active } }, caretMoved: true };
}
const RULE = '─'.repeat(60);
const UP = '─── ↑ 5 more ' + '─'.repeat(30) + ' lead ─', DOWN = '─── ↓ 2 more ' + '─'.repeat(40);
const boxed = (...rows: string[]) => ['⏺ ok', '', RULE, ...rows, RULE, '  ⏵⏵ auto mode on'];

test('#433: the page and the shared module read the same box from the same screen', () => {
  const tall = (n: number) => Array.from({ length: n }, (_, i) => (i ? '  ' : '❯ ') + `row ${i}`);
  const screens: Record<string, string[]> = {
    empty: boxed('❯ '), text: boxed('❯ half a prompt'), wrapped: boxed('❯ half a', '  prompt'), grey: boxed('❯ «run the tests»'), both: boxed('❯ run« the tests»'),
    shell: boxed('! ls'), 'shell, empty': boxed('! '), 'no box': ['⏺ ok', '❯ old'], dialog: [RULE, '❯ old', RULE, RULE, ' Pick one', RULE],
    '13 rows': boxed(...tall(13)), '35 rows': boxed(...tall(35)), 'far up': [...boxed('❯ typed'), ...Array.from({ length: 60 }, () => '')],
    'cut above': [UP, '  w8 w9', '  ! END', RULE], 'cut below': [RULE, '❯ w0 w1', '  w2', DOWN], 'cut twice': [UP, '  w8 w9', DOWN], 'cut, grey': [UP, '  «the tests»', RULE], 'cut above, blank': [UP, '', '', RULE], 'cut below, blank': [RULE, '❯ ', '', DOWN], 'cut twice, blank': [UP, '', DOWN], 'cut, history': ['─── History 3/9 · ↑ 6 more lines ' + '─'.repeat(20), '  old', RULE],
  };
  const seen = new Set<string>();
  for (const [name, rows] of Object.entries(screens)) for (const height of [24, 80]) {
    const p = pane(rows, height); const shared = readPromptBox(p.term.buffer.active, height);
    seen.add(shared.state);
    assert.equal(page.state(p), shared.state, `${name}, ${height} rows`);
    if (name.startsWith('cut')) assert.equal(shared.state, name === 'cut, grey' ? 'unknown' : 'text', `${name}: never empty`);
    if (!rows.some((r) => r.startsWith('!'))) {
      assert.equal(page.draft(p, true), shared.text, `${name}, ${height} rows: the text`);
      assert.equal(page.draft(p), shared.cut ? '' : shared.text, `${name}: a part is never given for the whole`);
    }
  }
  assert.deepEqual([...seen].sort(), ['empty', 'text', 'unknown'], 'control: the screens reach all three answers');
});

test('#433: and the end of a message in a box that shows only a part', () => {
  const message = Array.from({ length: 120 }, (_, i) => `w${i}`).join(' '); let yes = 0;
  for (const [shown, untouched] of [['w118 w119', true], ['w118 w119', false], ['w117 w118', true]] as Array<[string, boolean]>) {
    const p = Object.assign(pane([UP, '  ' + shown, RULE]), { busTyped: message.replace(/\s+/g, ''), busTypedAt: NOW - 20_000, lastKeyAt: untouched ? NOW - 60_000 : NOW - 10_000 });
    const box = readPromptBox(p.term.buffer.active as never, 50), ours = boxHoldsMessage(box.text, message, untouched, box.cut);
    if (ours) yes++;
    assert.equal(page.waiting(p), ours, `${shown} ${untouched}`);
  }
  assert.equal(yes, 1);
});

test('#433: and both know the same message as the surface\'s own', () => {
  const long = 'the long brief '.repeat(65) + 'END';
  let yes = 0;
  for (const message of ['run the brief', long]) for (const shown of ['', 'run the brief', 'run the brief please', '[Pasted text #1]', '[Pasted text #2]ND', '[Pasted text #1] and mine', 'the long [Pasted text #4] brief [Pasted text #5] END', '[Pasted text #1]' + ' the [Pasted text #2]'.repeat(12) + ' and mine'])
    for (const untouched of [true, false]) {
      const p = Object.assign(pane(boxed('❯ ' + shown)), { busTyped: message.replace(/\s+/g, ''), busTypedAt: NOW - 20_000, lastKeyAt: untouched ? NOW - 60_000 : NOW - 10_000 });
      const shared = boxHoldsMessage(shown, message, untouched);
      if (shared) yes++;
      assert.equal(page.waiting(p), shared, `${shown || '(empty)'} · ${message.length} characters · ${untouched ? 'untouched' : 'touched'}`);
    }
  assert.equal(yes, 5, 'control: the short text twice, three rows with labels once each');
});
