/**
 * #81 — a bus message is never typed into a prompt the operator is writing (an operator, 26 Oct:
 * "sessions jump in" while he types). The pane reports its operator's keystrokes (renderer
 * noteOperatorKeys, lifted from the source here); the bus holds while operatorComposing says so,
 * inside its own readiness checks and budgets (source invariant below).
 * #433: and it waits for as long as the box holds text that was not sent.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as vm from 'node:vm';
import { operatorComposing, mustWaitForBox, COMPOSE_QUIET_MS, COMPOSE_STALE_MS, type PromptBox } from '@the-aios/surface-core/sendGuards';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const bus = fs.readFileSync('src/main/commandBus.ts', 'utf8');
const fn = (/const TERM_REPLY = [^\n]+/.exec(app)?.[0] ?? '') + '\n' + (/const CARET_MOVE = [^\n]+/.exec(app)?.[0] ?? '') + '\n' + (/const CARET_CLICK = [^\n]+/.exec(app)?.[0] ?? '') + '\n' + (/function noteOperatorKeys\(p, d\) \{[\s\S]*?\n\}/.exec(app)?.[0] ?? '');

function keys() {
  const sent: Array<[string, boolean]> = [];
  const ctx: Record<string, unknown> = {
    window: { glassShell: { busComposing: (n: string, c: boolean) => sent.push([n, c]) } },
    Date: { now: () => 1_000_000 },
  };
  vm.createContext(ctx);
  vm.runInContext(fn + '\nthis.note = noteOperatorKeys;', ctx);
  return { note: ctx.note as (p: object, d: string) => void, sent };
}

test('the renderer helper exists and reports to the bus', () => { assert.ok(fn, 'noteOperatorKeys in renderer/app.js'); });

test('typing is a draft; Enter and Ctrl-C end it; Ctrl-U does not (it may clear only to the cursor)', () => {
  const { note, sent } = keys(); const p: Record<string, unknown> = { name: 'ali' };
  note(p, 'half a sen'); assert.equal(p.composing, true);
  note(p, '\r'); assert.equal(p.composing, false);
  note(p, 'x'); note(p, '\x03'); assert.equal(p.composing, false);
  note(p, 'y'); note(p, '\x1b[D\x1b[D'); note(p, '\x15'); assert.equal(p.composing, true, 'text after the cursor may remain');
  assert.deepEqual(sent[0], ['ali', true]);
});

test('an up-arrow recalls a prompt, so it is a draft', () => {
  const { note } = keys(); const p: Record<string, unknown> = { name: 'a' };
  note(p, '\x1b[A'); assert.equal(p.composing, true);
});

test('a bracketed paste with line breaks stays a draft until a real Enter', () => {
  const { note } = keys(); const p: Record<string, unknown> = { name: 'a' };
  note(p, '\x1b[200~line one\rline two\r\x1b[201~'); assert.equal(p.composing, true);
  note(p, '\x1b[200~split'); note(p, ' paste\r'); assert.equal(p.composing, true, 'still inside the paste');
  note(p, '\x1b[201~'); note(p, '\r'); assert.equal(p.composing, false);
});

test('text after the last Enter in one chunk is a new draft', () => {
  const { note } = keys(); const p: Record<string, unknown> = { name: 'a' };
  note(p, 'sent\rnext'); assert.equal(p.composing, true);
});

test('is anybody typing now (an `open` asks): while composing or within the quiet window, and not otherwise', () => {
  assert.equal(operatorComposing(undefined, 0), false);
  assert.equal(operatorComposing({ composing: true, at: 0 }, 2 * 60_000), true, "a draft paused 2 min still holds (the 3-min cutoff is pinned below)");
  assert.equal(operatorComposing({ composing: false, at: 0 }, COMPOSE_QUIET_MS - 1), true);
  assert.equal(operatorComposing({ composing: false, at: 0 }, COMPOSE_QUIET_MS), false);
});

test('the pane re-checks with no gap and the bus keeps the request without spending an attempt', () => {
  const send = /case 'sendByName': \{[\s\S]*?\n    \}/.exec(app)?.[0] ?? '';
  assert.ok(send.indexOf('BUS_DEFERRED_TYPING') > 0 && send.lastIndexOf('BUS_DEFERRED_TYPING') < send.indexOf('submitToPty'));
  const r = /const BUS_DEFERRED_TYPING = '([^']+)'/.exec(app)?.[1];
  const m = /const DEFERRED_TYPING = '([^']+)'/.exec(bus)?.[1];
  assert.ok(r && r === m, 'renderer and bus agree on the deferred reason');
  const branch = bus.slice(bus.indexOf('sendResult.reason === DEFERRED_TYPING'), bus.indexOf('if (releaseForSibling'));
  assert.match(branch, /attempts--/);
  assert.doesNotMatch(branch, /markUndelivered|releaseForSibling/);
});

test('a dropped path counts as a draft', () => {
  assert.match(app, /attachDropZone\(el, \(paths\) => \{ dropPathsInto\(id, p, paths\);/);
  assert.match(app, /function dropPathsInto\(id, p, paths\) \{[\s\S]{0,300}noteOperatorKeys\(p, 'drop'\);[^\n]*\n\s*const text = [\s\S]{0,600}p\.term\.paste\(text\)/, 'the terminal side still marks a draft, then pastes (#292)');
});

test('ESC-Enter (a new line inside the draft) does not end it', () => {
  const { note } = keys(); const p: Record<string, unknown> = { name: 'a' };
  note(p, 'line one'); note(p, '\x1b\r'); assert.equal(p.composing, true);
});

test('a draft report goes stale; an ended pane clears its draft', () => {
  assert.equal(operatorComposing({ composing: true, at: 0 }, COMPOSE_STALE_MS - 1), true);
  assert.equal(operatorComposing({ composing: true, at: 0 }, COMPOSE_STALE_MS), false);
  assert.match(app, /p\.exited = true; if \(p\.composing && p\.name\) \{ p\.composing = false; window\.glassShell\.busComposing\(p\.name, false\); \}/);
});

test('terminal replies (focus, cursor position, device attributes, mouse) never make a draft', () => {
  const { note } = keys(); const p: Record<string, unknown> = { name: 'a' };
  for (const r of ['\x1b[I', '\x1b[O', '\x1b[12;40R', '\x1b[?1;2c', '\x1b[>0;10;1c', '\x1b]11;rgb:0000/0000/0000\x07', '\x1b[<0;10;5M', '\x1b[?2004;1$y']) {
    note(p, r);
    assert.notEqual(p.composing, true, JSON.stringify(r));
  }
  assert.equal(p.lastKeyAt, undefined, 'and they do not count as a key');
  note(p, 'x'); assert.equal(p.composing, true);
});

/* ── #433: a message waits until the box is empty ───────────────────────── */
const grabFn = (name: string): string => { const i = app.indexOf('function ' + name + '('); assert.ok(i > 0, name); return app.slice(i, app.indexOf('\n}\n', i) + 3); };
const NOW = 10_000_000;

test('#433: the page and the shared rule decide the same, for every state of the box and the keys', () => {
  for (const box of ['empty', 'text', 'unknown'] as PromptBox[]) for (const keys of [true, false]) for (const since of [0, 7_999, 8_000, 11_000, 181_000, 23 * 3_600_000]) {
    const page = new Function('Date', 'promptBoxState', grabFn('busMustWait') + 'return busMustWait;')({ now: () => NOW }, () => box) as (p: object) => boolean;
    assert.equal(page({ composing: keys, lastKeyAt: NOW - since }), mustWaitForBox({ box, keysSinceSend: keys, sinceKeyMs: since }), `${box} keys=${keys} ${since} ms`);
  }
});

/** A pane whose screen shows Claude Code's box with these rows; `dim` rows are greyed; `caret` is [row in the box, column]. */
function paneWith(rows: string[], o: { dim?: boolean; caret?: [number, number]; composing?: boolean; since?: number; caretMoved?: boolean; box?: boolean } = {}) {
  const rule = '─'.repeat(60);
  const screen = o.box === false ? ['⏺ ok', '', ...rows, ''] : ['⏺ ok', '', rule, ...rows, rule, '  ⏵⏵ auto mode on'];
  const caret = o.caret ?? [rows.length - 1, rows[rows.length - 1].length];
  return { name: 'worker', kind: 'term', isSession: true, exited: false, composing: !!o.composing, lastKeyAt: NOW - (o.since ?? 3_600_000), caretMoved: !!o.caretMoved,
    term: { rows: 40, buffer: { active: { length: screen.length, baseY: 0, cursorY: 3 + caret[0], cursorX: caret[1],
      getLine: (y: number) => (screen[y] === undefined ? undefined : { length: screen[y].length, translateToString: () => screen[y],
        getCell: (x: number, c: { ch: string; dim: boolean }) => { c.ch = screen[y][x] || ''; c.dim = !!o.dim && x > 1; } }),
      getNullCell: () => ({ ch: '', dim: false, getChars() { return this.ch; }, isDim() { return this.dim; } }) } } } };
}
type Pane = ReturnType<typeof paneWith> & { busTyped?: string; busTypedAt?: number };

/** Run the page's real `case 'sendByName'` on that pane. Timers do not run on their own: `timers` holds what submitToPty set. */
function send(p: Pane, m: Record<string, unknown> = {}) {
  const body = /    case 'sendByName': \{[\s\S]*?\n    \}\n/.exec(app)?.[0];
  const wrote: string[] = [], said: Array<[boolean, string]> = [], timers: Array<() => void> = [];
  const glassShell = { ptyWrite: (_id: number, t: string) => { wrote.push(t); }, busSendResult: (_n: string, ok: boolean, why: string) => { said.push([ok, why]); },
    ptyBusy: async () => ({ 7: { shell: 1, child: 2 } }), busComposing: () => { /* */ } };
  const look = app.slice(app.indexOf('const chatSkinLookBack'), app.indexOf('\n', app.indexOf('const chatSkinLookBack')) + 1);
  const src = ["const BUS_COMPOSE_STALE_MS = 180000; const BUS_DEFERRED_TYPING = 'deferred'; const BUS_FOCUS = 'background';",
    'const ambiguous = () => false, byName = () => [7, panes.get(7)], setActive = () => {}, markActivity = () => {};', look,
    ...['chatSkinCaretAtStart', 'promptBoxAt', 'boxInk', 'promptBoxState', 'chatSkinPromptDraft', 'busMustWait', 'busTextWaiting', 'submitToPty'].map(grabFn),
    'return async (m) => { switch (m.type) {', body, '} };'].join('\n');
  const go = new Function('panes', 'window', 'Date', 'setTimeout', src)(new Map([[7, p]]), { glassShell }, { now: () => NOW }, (f: () => void) => { timers.push(f); }) as (m: object) => Promise<void>;
  return go({ type: 'sendByName', name: 'worker', text: 'run the brief', ...m }).then(() => ({ wrote, said, timers }));
}

test('#433: text that was not sent is left as it is and nothing is typed, however old it is', async () => {
  const tall = ['❯ line 0', ...Array.from({ length: 24 }, (_, i) => `  line ${i + 1}`)];
  const held: Record<string, Pane> = {
    'half a prompt': paneWith(['❯ half a prom'], { composing: true }),
    'the same, a day old': paneWith(['❯ half a prom'], { composing: true, since: 23 * 3_600_000 }),
    'text no key typed (Claude Code put it back)': paneWith(['❯ put back']),
    'a box taller than twelve rows': paneWith(tall),
    'shell mode': paneWith(['! ls']),
    'the caret moved to its start': paneWith(['❯ half a prom'], { caret: [0, 2], caretMoved: true }),
    'no box on screen, keys since the last Enter': paneWith(['half'], { box: false, composing: true }),
    'a key a moment ago': paneWith(['❯ '], { since: 2_000 }),
  };
  for (const [what, p] of Object.entries(held)) for (const m of [{}, { look: true }]) {
    const r = await send(p, m);
    assert.deepEqual(r.wrote, [], what);
    assert.deepEqual(r.said, [[false, 'deferred']], what);
  }
});

test('#433: an empty box takes the message, and Claude Code\'s grey suggestion is not text', async () => {
  const goes: Record<string, () => Pane> = {
    'an empty box': () => paneWith(['❯ ']),
    'an empty box after a lone Esc': () => paneWith(['❯ '], { composing: true, since: 9_000 }),
    'a grey suggestion': () => paneWith(['❯ run the tests'], { dim: true, caret: [0, 2] }),
    'a suggestion that is not grey': () => paneWith(['❯ run the tests'], { caret: [0, 2] }),
    'no box on screen, no key since the last Enter': () => paneWith(['x'], { box: false }),
  };
  for (const [what, make] of Object.entries(goes)) {
    const asked = await send(make(), { look: true });
    assert.deepEqual([asked.wrote, asked.said], [[], [[true, '']]], what + ': the question types nothing');
    const p = make();
    const r = await send(p);
    assert.deepEqual([r.wrote, r.said], [['run the brief'], [[true, '']]], what);
    r.timers[0]();
    assert.deepEqual(r.wrote, ['run the brief', '\r'], what);
    assert.deepEqual([p.composing, p.caretMoved], [false, false], what + ': the keys before it are over');
  }
});

test('#433: a message whose Enter was lost gets its Enter, never a second copy, and is never taken for the operator\'s text', async () => {
  const p = paneWith(['❯ [queued 3 min ago by lead] run', '  the brief']) as Pane;
  p.busTyped = '[queued3minagobylead]runthebrief';
  assert.deepEqual((await send(p, { again: true, text: '[queued 4 min ago by lead] run the brief' })).wrote, ['\r']);
  assert.deepEqual((await send(p)).said, [[false, 'deferred']], 'another message waits');
  p.lastKeyAt = NOW - 2_000;
  assert.deepEqual((await send(p, { again: true })).wrote, [], 'not while the operator is at the keys');
  const edited = paneWith(['❯ run the brief please']) as Pane; edited.busTyped = 'runthebrief';
  assert.deepEqual((await send(edited, { again: true })).wrote, [], 'nor once the text was changed');
  const fresh = paneWith(['❯ ']) as Pane;
  const r = await send(fresh);
  r.timers[1]();
  assert.deepEqual(r.wrote, ['run the brief'], 'the box is empty: the Enter arrived, no second one');
});

test('#433: the same for a long message: however many rows it takes, it is recognised, and other text of that height is not', async () => {
  for (const rows of [12, 13, 20, 35]) {
    const text = Array.from({ length: rows }, (_, i) => `row ${i} of a long brief`.padEnd(56, '.'));
    const box = text.map((r, i) => (i ? '  ' : '❯ ') + r);
    const p = paneWith(box) as Pane; p.busTyped = text.join('').replace(/\s+/g, '');
    assert.deepEqual((await send(p, { again: true, text: text.join(' ') })).wrote, ['\r'], `${rows} rows`);
    const theirs = paneWith([...box.slice(0, -1), '  and one line of mine']) as Pane; theirs.busTyped = p.busTyped;
    assert.deepEqual((await send(theirs, { again: true, text: text.join(' ') })).said, [[false, 'deferred']], `${rows} rows, changed`);
  }
});

test('#433: a message Claude Code draws as "[Pasted text #1]" gets its Enter too, and somebody else\'s paste never does', async () => {
  const text = 'the long brief '.repeat(65) + 'END';
  const pane = (row: string, o: { typedAt?: number; keyAt?: number; typed?: string } = {}) => {
    const p = paneWith([row]) as Pane;
    p.busTyped = (o.typed ?? text).replace(/\s+/g, ''); p.busTypedAt = o.typedAt ?? NOW - 20_000; p.lastKeyAt = o.keyAt ?? NOW - 60_000;
    return p;
  };
  const wrote = async (p: Pane) => (await send(p, { again: true, text })).wrote;
  for (const row of ['❯ [Pasted text #1]', '❯ [Pasted text #2]ND', '❯ [Pasted text #3 +5 lines]ND', '❯ the long [Pasted text #4][Pasted text #5] END']) assert.deepEqual(await wrote(pane(row)), ['\r'], row);
  assert.deepEqual(await wrote(pane('❯ [Pasted text #1]', { keyAt: NOW - 10_000 })), [], 'a key or a paste since: whose text it is, is not known');
  assert.deepEqual(await wrote(pane('❯ [Pasted text #1] and mine')), [], 'more than the message');
  assert.deepEqual(await wrote(pane('❯ [Pasted text #1]', { typed: 'run the brief' })), [], 'a short message is never drawn as a label');
  const fresh = paneWith(['❯ ']) as Pane;
  await send(fresh, { text });
  assert.equal(fresh.busTypedAt, NOW);
});

test('#433: a question alone is answered from the box, before any process is read', async () => {
  assert.deepEqual((await send(paneWith(['❯ ']) as Pane, { look: true })).said, [[true, '']]);
  assert.deepEqual((await send(paneWith(['❯ half a prompt']) as Pane, { look: true })).said, [[false, 'deferred']]);
  const body = /    case 'sendByName': \{[\s\S]*?\n    \}\n/.exec(app)?.[0] ?? '';
  assert.ok(body.indexOf('if (m.look)') > 0 && body.indexOf('if (m.look)') < body.indexOf('ptyBusy'), 'on Windows that read takes seconds, and the bus waits one');
});

test('#433: the bus asks first, holds with the reason, and gives up only at the queue\'s 24 hours', () => {
  const ask = bus.indexOf('if (await boxHoldsText(win, req.name, attempts > 0)) {');
  const type = bus.indexOf("emit(win(), 'sendByName', { name: req.name, text: deliverText, again: attempts > 1 });");
  assert.ok(ask > 0 && ask < type, 'asked before it is typed');
  assert.ok(bus.indexOf('landedBeforeRetype(!!firstTypedAt') < ask, 'an earlier copy that landed is found first');
  const held = bus.slice(ask, type);
  assert.match(bus, /emit\(win\(\), 'askByName', \{ name, look: true, again \}\);/);
  assert.match(app, /case 'askByName':[^\n]*\n    case 'sendByName': \{/, 'the page answers it with the same checks');
  assert.match(held, /heldMs >= \(firstTypedAt \? MAX_HOLD_MS : TIMINGS\.QUEUE_CEILING_MS\)\) \{\s*markUndelivered\(heldPath, req, `the input box of/);
  assert.match(held, /noteHold\('draft', holdText\('draft', req\.name\)\)/);
  assert.ok(held.indexOf('continue;') < held.indexOf('attempts++'), 'waiting costs no attempt');
  assert.ok(held.indexOf('continue;') < held.indexOf('recordTyped('), 'and records nothing as typed');
  assert.match(held, /if \(!heldForDraft\) \{ heldForDraft = true; log\(/, 'logged once per request');
  const send = /case 'sendByName': \{[\s\S]*?\n    \}/.exec(app)?.[0] ?? '';
  assert.doesNotMatch(send, /\\x13/, 'the text is never moved out of the way');
});

test('a tab opened on a tmux takes no message, even when it counts as a session: the sender gets the reason', async () => {
  for (const m of [{}, { look: true }]) {
    const r = await send(Object.assign(paneWith(['❯ ']), { attached: 920 }), m);
    assert.deepEqual([r.wrote, r.said], [[], [[false, 'it runs in tmux, and AIOS types nothing there']]]);
  }
  assert.ok((await send(paneWith(['❯ ']))).wrote.length, "control: the App's own tab");
});
