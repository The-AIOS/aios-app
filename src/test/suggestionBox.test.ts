/**
 * #382: text in Claude Code's input box counts as its own suggestion, whatever its colour and wherever the cursor is, only when
 * the App knows that nobody put it there. The three parts, each on its own: what went into a terminal (preload), how a turn
 * ended (core/turnGate), and what the page makes of both (renderer/app.js). On a real App: viewSuggestionBox.e2e.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as vm from 'vm';
import { turnEndedSince } from '../core/turnGate';

const T0 = 1_800_000_000_000;

// ── what went into a terminal ───────────────────────────────────────────────

/** The compiled preload, with a stand-in for Electron: what it gives the page. */
function preload(clock: { now: number }): { ptyWrite(id: number, d: string): void; ptyRun(id: number, d: string): unknown; ptyInput(id: number): { n: number; enterAt: number } | null } {
  let shell: unknown;
  const electron = { contextBridge: { exposeInMainWorld: (name: string, api: unknown) => { if (name === 'glassShell') shell = api; } },
    ipcRenderer: { send: () => {}, invoke: () => Promise.resolve(true), on: () => {} }, webUtils: {} };
  vm.runInNewContext(fs.readFileSync('out/preload/preload.js', 'utf8'), { require: () => electron, exports: {}, module: {}, process, console, setTimeout, window: {}, Date: { now: () => clock.now } });
  return shell as ReturnType<typeof preload>;
}

test('#382: only a lone Enter leaves a terminal with nothing put into it', () => {
  const clock = { now: T0 }, api = preload(clock);
  assert.equal(api.ptyInput(1), null, 'a terminal this window never typed into');
  api.ptyWrite(1, '\r');
  assert.equal(api.ptyInput(1)!.enterAt, T0);
  const n = api.ptyInput(1)!.n;
  for (const answer of ['\x1b[I', '\x1b[O', '\x1b[12;3R', '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[?2026;2$y', '\x1b]11;rgb:1/1/1\x07', '\x1b]10;rgb:1/1/1\x1b\\']) api.ptyWrite(1, answer);
  assert.deepEqual({ ...api.ptyInput(1)! }, { n, enterAt: T0 }, 'the terminal answering Claude Code is no input');
  const inputs = { 'a key': 'a', space: ' ', escape: '\x1b', up: '\x1b[A', 'shift tab': '\x1b[Z', 'ctrl c': '\x03', 'ctrl u': '\x15', 'ctrl y': '\x19', 'ctrl g': '\x07', 'ctrl s': '\x13', tab: '\t', 'start of the line': '\x01', backspace: '\x7f', 'a paste': '\x1b[200~one two\x1b[201~',
    'a pasted return': '\x1b[200~\r\x1b[201~', 'a dropped path': "'/tmp/a b.png' ", 'an input method': '\u65e5\u672c', 'text with its Enter': 'hello\r', 'a new line in the draft': '\x1b\r', 'a click': '\x1b[<0;5;5M', 'two Enters': '\r\r' };
  for (const [what, data] of Object.entries(inputs)) {
    api.ptyWrite(1, '\r');
    assert.ok(api.ptyInput(1)!.enterAt, 'control: ' + what);
    api.ptyWrite(1, data);
    assert.equal(api.ptyInput(1)!.enterAt, 0, what);
  }
  api.ptyWrite(1, '\r');
  void api.ptyRun(1, 'claude');
  assert.equal(api.ptyInput(1)!.enterAt, 0, 'a command the App runs');
  api.ptyWrite(2, '\r');
  assert.equal(api.ptyInput(1)!.enterAt, 0, 'each terminal on its own');
});

test('#382: the preload is the only way from the page into a terminal', () => {
  const src = fs.readFileSync('src/preload/preload.ts', 'utf8');
  const ways = src.split('\n').filter((l) => /'pty:(write|run)'/.test(l));
  assert.equal(ways.length, 2);
  for (const l of ways) assert.match(l, /notePtyInput\(id, (data|cmd)\); (return )?ipcRenderer/);
  const main = fs.readFileSync('src/main/main.ts', 'utf8').split('\n').filter((l) => /ptys\.get\([^)]*\)!?\??\.write\(/.test(l));
  assert.equal(main.filter((l) => !/ipcMain\.on\('pty:write'|\?\.write\('(\\r|\\x1b(\[B)?)'\)/.test(l)).length, 0, 'and main types nothing of its own, outside the release smoke');
});

// ── how a turn ended ────────────────────────────────────────────────────────

const at = (s: number): string => new Date(T0 + s * 1000).toISOString();
const conv = (s: number, o: object): string => JSON.stringify({ parentUuid: 'p', isSidechain: false, timestamp: at(s), ...o });
const prompt = (s: number, text = 'go'): string => conv(s, { type: 'user', message: { role: 'user', content: text } });
const answer = (s: number): string => conv(s, { type: 'assistant', message: { role: 'assistant', model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } });
const sys = (s: number, subtype: string): string => conv(s, { type: 'system', subtype });
const queue = (s: number, operation: string, reason?: string): string => JSON.stringify({ type: 'queue-operation', operation, timestamp: at(s), sessionId: 's', ...(reason ? { reason } : {}) });
const DONE = [prompt(1), answer(5), sys(6, 'stop_hook_summary'), sys(6, 'turn_duration')];

test('#382: a turn that ended by itself since the Enter, and nothing after it', () => {
  const yes = (lines: string[], why: string, since = T0, whole = true): void => assert.equal(turnEndedSince(lines, since, whole), true, why);
  const no = (lines: string[], why: string, since = T0, whole = true): void => assert.equal(turnEndedSince(lines, since, whole), false, why);
  yes(DONE, 'a finished turn');
  yes([...DONE, sys(9, 'away_summary'), conv(9, { type: 'user', message: { role: 'user', content: '<local-command-stdout>x</local-command-stdout>' } })], 'records that start nothing');
  yes([prompt(1), queue(2, 'enqueue'), queue(3, 'remove', 'absorbed_mid_turn'), ...DONE.slice(1)], 'a queued message Claude took in');
  yes([prompt(-60), conv(-50, { type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } }), ...DONE], 'a turn stopped before the Enter');
  yes([prompt(-60), ...DONE], 'part of the file, reaching back past the Enter', T0, false);
  no(DONE, 'part of the file that does not reach back that far', T0, false);
  no(DONE, 'a turn that ended before the Enter', T0 + 60_000);
  no(DONE.slice(0, 2), 'an answer whose turn has not ended');
  no([], 'nothing to read');
  no([...DONE, prompt(20)], 'another prompt, from the phone, with no end');
  no([...DONE, prompt(20), conv(21, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } })], 'and stopped');
  no([prompt(1), queue(2, 'enqueue'), queue(3, 'popAll'), ...DONE.slice(1)], 'queued messages taken back');
  no([prompt(1), queue(2, 'enqueue'), queue(3, 'remove'), ...DONE.slice(1)], 'one taken out with no reason given');
  no([prompt(1), conv(2, { type: 'assistant', isApiErrorMessage: true, message: { role: 'assistant', model: '<synthetic>', content: [] } }), ...DONE.slice(1)], 'a turn that failed');
  no([...DONE, '{"parentUuid":"p","type":"us'], 'a line still being written');
  no([prompt(1), answer(5), JSON.stringify({ isSidechain: true, type: 'system', subtype: 'turn_duration', timestamp: at(6) })], 'the end of a subagent, not of the turn');
});

// ── what the page makes of it ───────────────────────────────────────────────

const app = fs.readFileSync('renderer/app.js', 'utf8');
const fn = (name: string): string => { const i = app.indexOf(`\nfunction ${name}(`) + 1; assert.ok(i > 0, name); return app.slice(i, app.indexOf('\n}\n', i) + 3); };
const line = (head: string): string => { const i = app.indexOf(head); assert.ok(i >= 0, head); return app.slice(i, app.indexOf('\n', i) + 1); };
const RULE = '─'.repeat(60), SUGGESTION = 'run the tests';

/** One session with the page's own code around it. `turn`, `endedAt`: whether the last turn ended by itself, and when. */
function session() {
  const w = { now: T0, turn: true, endedAt: Infinity, asked: 0, alive: [{ id: 'sid-1' }] as Array<{ id: string }>, input: null as { n: number; enterAt: number } | null, timers: [] as Array<{ due: number; run: () => void }> };
  let rows: string[] = [], caret = 40;
  const p: Record<string, any> = { isSession: true, sessionId: 'sid-1', exited: false, lastKeyAt: 0, composing: false, term: { rows: 50, buffer: { active: {
    get length() { return rows.length; }, baseY: 0, get cursorX() { return caret; }, cursorY: 3, getNullCell: () => ({}),
    getLine: (y: number) => rows[y] === undefined ? undefined : { length: 80, translateToString: () => rows[y].replace(/\s+$/, ''), getCell: (x: number, c: any) => { c.getChars = () => rows[y][x] ?? ''; c.isDim = () => 0; return c; } },
  } } } };
  const page = new Function('Date', 'window', 'pulse', 'setTimeout', line('const BUS_COMPOSE_STALE_MS') + line('const chatSkinLookBack') + line('const CS_SPINNER_LIVE') + line('const BOX_LOOK_MS') + line('const boxShows')
    + ['boxFromOutside', 'chatSkinScreenText', 'chatSkinSpinnerLine', 'chatSkinCaretAtStart', 'promptBoxAt', 'boxInk', 'boxLookSoon', 'boxInput', 'boxLook', 'boxIsClaudes', 'promptBoxState', 'chatSkinPromptEmpty', 'chatSkinPromptDraft', 'busMustWait'].map(fn).join('')
    + 'return { look: boxLook, soon: boxLookSoon, empty: chatSkinPromptEmpty, draft: chatSkinPromptDraft, wait: busMustWait };')(
    { now: () => w.now }, { glassShell: { ptyInput: () => w.input, turnEnded: (_id: number, _sid: string, since: number) => { w.asked++; return Promise.resolve(w.turn && w.endedAt >= since); } } }, { get lastRunning() { return { alive: w.alive }; } }, (run: () => void, ms: number) => { w.timers.push({ due: w.now + ms, run }); return 1; });
  const draw = (text: string, working = false): void => { rows = ['⏺ ok', working ? '✻ Baking… (3s · ↓ 40 tokens)' : '', RULE, '❯ ' + text, RULE, '  ⏵⏵ auto mode on']; };
  const s = {
    w, p, draw, line: (y: number, text: string): void => { rows[y] = text; }, look: async (): Promise<void> => { page.look(1, p); await Promise.resolve(); await Promise.resolve(); },
    soon: (): void => page.soon(1, p),
    pass: (ms: number): void => { w.now += ms; }, caret: (x: number): void => { caret = x; },
    enter: (): void => { w.input = { n: (w.input?.n ?? 0) + 1, enterAt: w.now }; }, type: (): void => { w.input = { n: (w.input?.n ?? 0) + 1, enterAt: 0 }; },
    /** A turn from an Enter to its end, seen from start to finish. */
    async turn(): Promise<void> { s.enter(); draw('', true); s.pass(1500); await s.look(); s.pass(4000); await s.look(); },
    goes: (): { send: boolean; bus: boolean; quoted: string } => ({ send: page.empty(p), bus: !page.wait(p), quoted: page.draft(p) }),
  };
  return s;
}
const LETS_GO = { send: true, bus: true, quoted: '' }, STOPS = (text = SUGGESTION) => ({ send: false, bus: false, quoted: text });

test('#382: after a turn seen from its Enter to its end, a suggestion stops nothing, in any colour, with the cursor anywhere', async () => {
  for (const x of [2, 3, 14, 17, 40, 0]) {
    const s = session();
    await s.turn();
    s.draw(SUGGESTION); s.caret(x);
    await s.look();
    s.pass(60_000);
    assert.deepEqual(s.goes(), LETS_GO, `cursor at ${x}`);
    s.p.chatSkin = { framing: true };
    assert.deepEqual(s.goes(), LETS_GO, `cursor at ${x}, the cursor hidden for good`);
  }
});

test('#382: whatever may be the person\'s still stops a send and holds a message', async () => {
  const cases: Record<string, (s: ReturnType<typeof session>) => Promise<void> | void> = {
    'a key, a paste, a drop or a text the App types, after the turn': (s) => s.type(),
    'the same, and an Enter that took nothing': (s) => { s.type(); s.enter(); },
    'an input method open': (s) => { s.p.imeAt = s.w.input!.n; },
    'another terminal running the same session': (s) => { s.w.alive.push({ id: 'sid-1' }); },
    'a session no longer listed': (s) => { s.w.alive = []; },
    'a session in tmux': (s) => { s.p.attached = 4242; },
    'another session in the same tab': (s) => { s.p.sessionId = 'sid-2'; },
    'a restart, a reload or a resume: nothing seen yet': (s) => { s.p.boxSeen = null; s.w.input = null; },
    'other text than the one checked': (s) => { s.w.turn = false; s.draw('my own words'); },
  };
  for (const [what, change] of Object.entries(cases)) {
    const s = session();
    await s.turn(); s.draw(SUGGESTION); await s.look(); s.pass(60_000);
    assert.deepEqual(s.goes(), LETS_GO, 'control, before: ' + what);
    await change(s);
    const text = what.startsWith('other text') ? 'my own words' : SUGGESTION;
    assert.deepEqual(s.goes(), STOPS(text), what);
    await s.look(); s.pass(60_000);
    assert.deepEqual(s.goes(), STOPS(text), what + ', and after another look');
  }
});

/** The person's text, back or still in the box after `run`, stops both, now and later. */
const still = async (what: string, run: (s: ReturnType<typeof session>) => Promise<void>, text: string): Promise<void> => {
  const s = session();
  await s.turn(); s.draw(SUGGESTION); await s.look();
  assert.equal(s.goes().send, true, 'control, before: ' + what);
  s.type(); await run(s);
  for (let i = 0; i < 4; i++) { await s.look(); s.pass(60_000); assert.deepEqual(s.goes(), STOPS(text), `${what}, look ${i}`); }
};
test(`#382: an Enter proves nothing by itself: a backslash and Enter: a new line in the draft`, () => still('a backslash and Enter: a new line in the draft', async (s) => { s.enter(); s.draw('hola mundo'); }, 'hola mundo'));
test(`#382: an Enter proves nothing by itself: an editor closed with Enter: the text comes back`, () => still('an editor closed with Enter: the text comes back', async (s) => { s.draw(''); await s.look(); s.enter(); s.draw('the edited text'); }, 'the edited text'));
test(`#382: an Enter proves nothing by itself: a draft set aside comes back after the next message`, () => still('a draft set aside comes back after the next message', async (s) => { s.enter(); s.draw('', true); s.pass(150); await s.look(); s.draw('the draft', true); s.pass(1500); await s.look(); s.draw('the draft'); }, 'the draft'));
test(`#382: an Enter proves nothing by itself: an old message chosen with Enter`, () => still('an old message chosen with Enter', async (s) => { s.draw(''); await s.look(); s.enter(); s.draw(''); s.pass(1500); await s.look(); s.draw('an old message'); }, 'an old message'));

test('#382: text that came in without a key stays the person\'s when the cursor is right behind it, or it names a file', async () => {
  const s = session();
  await s.turn(); s.draw(SUGGESTION); await s.look();
  for (const x of [15, 16]) { s.caret(x); assert.deepEqual(s.goes(), STOPS(), `cursor at ${x}`); }
  s.caret(40); assert.deepEqual(s.goes(), LETS_GO, 'control');
  s.draw('@notes.md#L1-20'); await s.look();
  assert.deepEqual(s.goes(), STOPS('@notes.md#L1-20'), 'a mention from an IDE, wherever the cursor is');
  const t = session();
  await t.turn(); t.draw(''); await t.look(); t.pass(7000); t.draw('look at @notes.md'); await t.look();
  assert.deepEqual(t.goes(), STOPS('look at @notes.md'), 'and with no suggestion before it');
});

test('#382: the box is read between frames', async () => {
  const s = session();
  s.enter(); s.pass(1500); s.draw('', true); s.p.frameOpen = true; s.p.lastPtyAt = s.w.now; await s.look();
  s.p.frameOpen = false; s.draw(SUGGESTION); await s.look();
  assert.deepEqual(s.goes(), STOPS(), 'blank only in the middle of a frame');
  const t = session();
  t.enter(); t.pass(1500); t.draw('', true); t.p.frameOpen = true;
  for (let i = 0; i < 24; i++) { t.pass(150); t.p.lastPtyAt = t.w.now; await t.look(); }
  t.draw(SUGGESTION); t.pass(400); await t.look();
  assert.deepEqual(t.goes(), LETS_GO, 'a cursor hidden for good is no frame');
});

test('#382: a turn not seen whole, or not ended by itself, proves nothing', async () => {
  const after = async (what: string, run: (s: ReturnType<typeof session>) => Promise<void>, text = SUGGESTION): Promise<void> => {
    const s = session();
    await run(s);
    s.draw(text); await s.look(); s.pass(60_000); await s.look();
    assert.deepEqual(s.goes(), STOPS(text), what);
  };
  await after('no Enter seen', async (s) => { s.draw('', true); s.pass(1500); await s.look(); });
  await after('a key pressed while the turn runs', async (s) => { s.enter(); s.draw('', true); s.pass(500); s.type(); s.pass(1500); await s.look(); s.pass(3000); await s.look(); });
  await after('an Enter, and no turn', async (s) => { s.enter(); s.pass(3000); });
  await after('text still in the box while Claude works: the Enter was lost', async (s) => { s.enter(); s.draw('', true); s.pass(1500); await s.look(); s.draw('half a message', true); await s.look(); s.draw('', true); s.pass(1500); await s.look(); }, 'half a message');
  await after('a turn stopped, here or from the phone', async (s) => { s.w.turn = false; await s.turn(); }, 'go');
  await after('a second turn, from the phone, stopped before its answer', async (s) => {
    await s.turn(); s.draw(SUGGESTION); await s.look(); assert.deepEqual(s.goes().send, true, 'control: known until then');
    s.w.endedAt = s.w.now; s.pass(5000); s.draw('', true); await s.look(); s.pass(2000); await s.look(); }, 'the message from the phone');
  await after('a turn only ever seen with something else on screen', async (s) => { s.enter(); s.draw('', true); await s.look(); s.pass(500); await s.look(); });
});

test('#382: a frame drawn without the spinner is not the end of a turn, and the end is asked for again until it is written', async () => {
  const s = session();
  await s.turn();
  s.w.turn = false; s.draw(''); await s.look(); s.pass(300); s.draw('', true); await s.look();
  s.draw(SUGGESTION); await s.look();
  assert.equal(s.goes().send, false, 'not written yet');
  s.w.turn = true; s.pass(1500); await s.look();
  assert.deepEqual(s.goes(), { ...LETS_GO }, 'written');
  const t = session(); t.w.turn = false; await t.turn(); t.draw(SUGGESTION);
  for (let i = 0; i < 40; i++) { t.pass(1500); await t.look(); }
  assert.ok(t.w.asked <= 8, `asked ${t.w.asked} times`);
});

type Frame = [ms: number, text: string, working: boolean];
/** A look right at the Enter, before Claude Code has drawn anything, then `frames` as it draws them. From `from` to `to` ms after
    the Enter the page is held up: timers and output both wait, and then run in either order. A frame is on the screen only a
    moment after its output came in, so a look can meet an old screen. The page's own timers make every look but the first.
    `lag`: every timer, and with it the screen, is that much late. The Enter goes 80 ms after the message (submitToPty), so the look
    from the message's own output is then still waiting. */
async function heldUp(from: number, to: number, frames: Frame[], first: 'timers' | 'output', before: (s: ReturnType<typeof session>) => void = () => {}, lag = 0): Promise<ReturnType<typeof session>> {
  const s = session(), free = (ms: number): number => (ms >= from && ms < to ? to : ms);
  before(s);
  s.draw('');
  if (lag) { s.soon(); s.pass(80 + lag); }
  s.enter(); const t0 = s.w.now;
  if (!lag) await s.look();
  const out = frames.map((f) => ({ at: free(f[0]), rank: first === 'output' ? 0 : 1, run: (): void => { s.p.lastPtyAt = s.w.now; s.soon(); shown.push({ at: s.w.now - t0 + lag, rank: 2, run: () => s.draw(f[1], f[2]) }); } }));
  const shown: typeof out = [];
  for (;;) {
    const timers = s.w.timers.map((t) => ({ at: free(t.due - t0 + lag), rank: first === 'output' ? 1 : 0, run: (): void => { s.w.timers.splice(s.w.timers.indexOf(t), 1); t.run(); } }));
    const next = [...out, ...shown, ...timers].sort((a, b) => a.at - b.at || a.rank - b.rank)[0];
    if (!next || next.at > 30_000) return s;
    for (const list of [out, shown]) if (list.includes(next)) list.splice(list.indexOf(next), 1);
    s.w.now = Math.max(s.w.now, t0 + next.at); next.run();
    for (let i = 0; i < 4; i++) await Promise.resolve();
  }
}
const ORDERS = ['timers', 'output'] as const;

test('#382: a page held up right after the Enter still knows the suggestion after that turn', async () => {
  for (const first of ORDERS) for (const hold of [0, 900, 1300, 1700, 2200, 4000]) {
    const s = await heldUp(1, 1 + hold, [[10, '', true], [Math.max(2600, hold + 1000), SUGGESTION, false]], first);
    assert.deepEqual(s.goes(), LETS_GO, `held up for ${hold} ms, ${first} first`);
  }
});

test('#382: and what is the person\'s, or cannot be told, still stops a send and holds a message there', async () => {
  const stops = async (what: string, frames: Frame[], text = SUGGESTION, before?: (s: ReturnType<typeof session>) => void): Promise<void> => {
    for (const first of ORDERS) for (const from of [1, 30, 170, 1455]) for (const hold of [0, 1300, 1700, 2200, 4000]) {
      assert.deepEqual((await heldUp(from, from + hold, frames, first, before)).goes(), STOPS(text), `${what}, held up at ${from} for ${hold} ms, ${first} first`);
    }
  };
  const stopped = (s: ReturnType<typeof session>): void => { s.w.turn = false; };
  await stops('a turn over before its spinner was seen', [[10, '', true], [100, SUGGESTION, false]]);
  await stops('a slash command that shows no spinner', [[10, '', false], [400, SUGGESTION, false]]);
  await stops('a turn stopped with Esc puts its text back', [[10, '', true], [2600, 'my message', false]], 'my message', stopped);
  await stops('a turn from the phone, stopped, after one that ended', [[10, '', true], [2600, SUGGESTION, false], [7600, '', true], [10_200, 'from the phone', false]], 'from the phone', stopped);
  await stops('a draft set aside comes back while Claude works', [[10, '', true], [160, 'my draft', true], [2610, 'my draft', false]], 'my draft');
  await stops('the same, in a longer turn', [[10, '', true], [160, 'my draft', true], [8000, 'my draft', false]], 'my draft');
  await stops('the same, when the turn starts late', [[1300, '', true], [1460, 'my draft', true], [3900, 'my draft', false]], 'my draft');
  await stops('the same, in a very short turn that starts late', [[1300, '', true], [1460, 'my draft', true], [1560, 'my draft', false]], 'my draft');
  /* Another turn, long after an Enter that started none: it has to be seen from its start, for a second. */
  await stops('another turn, seen only as it starts', [[10, '', false], [6000, '', true], [6900, 'put back', false]], 'put back');
});

test('#382: when every timer is late, as on a busy computer or in the background, the suggestion is still known, and a draft is still the person\'s', async () => {
  for (const first of ORDERS) for (const lag of [50, 100, 150, 200, 300]) {
    const run = (frames: Frame[]): Promise<ReturnType<typeof session>> => heldUp(0, 0, frames, first, () => {}, lag);
    /* The turn's one frame comes in while the look from the message's own output is waiting. */
    assert.deepEqual((await run([[5, '', true], [2605, SUGGESTION, false]])).goes(), LETS_GO, `${lag} ms late, ${first} first`);
    assert.deepEqual((await run([[5, '', true], [155, 'my draft', true], [2605, 'my draft', false]])).goes(), STOPS('my draft'), `a draft, ${lag} ms late, ${first} first`);
  }
});

test('#382: blank on a look that comes late is believed only when it still is a moment later', async () => {
  const s = session();
  s.draw(''); s.enter(); await s.look();
  s.pass(10); s.draw('', true); s.soon();
  const run = async (ms: number): Promise<void> => { s.pass(ms); s.w.timers.shift()!.run(); await Promise.resolve(); };
  await run(150);   // seen working and blank; then the page is held up, and the draft's output waits
  s.pass(3000); s.w.timers.shift()!.run(); await run(2000);
  assert.equal(s.p.boxSeen.blank, false, 'an old screen, on a late look');
  s.draw('my draft', true); await run(50);
  assert.equal(s.p.boxSeen.not, true, 'read again');
  const t = session();
  t.draw(''); t.enter(); await t.look(); t.draw('', true); t.soon();
  for (let i = 0; i < 5; i++) { t.pass(1100); t.w.timers.shift()?.run(); await Promise.resolve(); }
  assert.equal(t.p.boxSeen.blank, true, 'and believed when nothing changed, although every timer is late');
  t.soon(); t.pass(1100); t.w.timers.shift()!.run();
  assert.equal(t.p.boxSeen.blank, true, 'and not asked again once it is known: the turn may end right after');
});

test('#382: a spinner this App does not know proves nothing, and text typed while the page was held up is the person\'s', async () => {
  const s = session();
  s.draw(''); s.enter(); await s.look();
  const older = '* Baking… (esc to interrupt)';
  s.pass(1700); s.draw('', true); s.line(1, older); await s.look(); s.pass(1500); await s.look();
  s.draw(SUGGESTION); await s.look(); s.pass(60_000); await s.look();
  assert.deepEqual(s.goes(), STOPS());
  const t = session();
  t.draw(''); t.enter(); await t.look();
  t.pass(1700); t.type(); t.draw('', true); await t.look(); t.pass(500); t.draw('typed meanwhile'); await t.look(); t.pass(60_000); await t.look();
  assert.deepEqual(t.goes(), STOPS('typed meanwhile'));
});

test('#382: once this Enter\'s turn has been seen, a second without the spinner is its end: the next turn is another one', async () => {
  const s = session();
  await s.turn();
  s.w.turn = false; s.draw(''); await s.look(); s.pass(3000);
  s.draw('', true); await s.look();
  s.w.turn = true; s.draw('put back'); await s.look(); s.pass(60_000);
  assert.deepEqual(s.goes(), STOPS('put back'), 'seen only as it started');
});
