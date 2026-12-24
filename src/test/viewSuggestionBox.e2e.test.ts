/**
 * #382: a suggestion that is not grey, with the cursor anywhere, stops neither a send from Chat view nor a message from another
 * session; text that may be the person's still stops both.
 * Measured on a real App (appHarness.ts). A stand-in plays Claude Code: it draws the input box, keeps the registry entry and the
 * transcript, and writes down every line it is sent. It never contacts anything.
 *
 * Needs the Electron binary and a display; skips and says why without them. AIOS_VIEW_E2E_STRICT=1 turns that skip into a
 * failure. The rules themselves run on every system in suggestionBox.test.ts.
 */
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { electronBinary, launchApp, sleep, waitFor } from './appHarness';

const STRICT = process.env.AIOS_VIEW_E2E_STRICT === '1';
const { bin, why } = electronBinary(STRICT);
const skip = !bin && !STRICT ? `skipped: ${why}` : false;

const STAND_IN = `
const fs = require('fs'), H = process.env.HOME, sid = 'e2e00000-0000-4000-8000-000000000382', dir = H + '/.claude/projects/e2e';
fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(H + '/.claude/sessions', { recursive: true });
const rec = (o) => fs.appendFileSync(dir + '/' + sid + '.jsonl', JSON.stringify({ parentUuid: 'p', isSidechain: false, sessionId: sid, timestamp: new Date().toISOString(), ...o }) + '\\n');
const user = (t) => rec({ type: 'user', message: { role: 'user', content: t } });
const reg = (status) => fs.writeFileSync(H + '/.claude/sessions/' + process.pid + '.json', JSON.stringify({ pid: process.pid, name: 'uno', sessionId: sid, status, cwd: process.cwd(), kind: 'interactive', entrypoint: 'cli', startedAt: Date.now(), updatedAt: Date.now() }));
let box = '', shown = '', busy = false;
/* The box's text is never dim, and the cursor is left far from its start. */
const draw = () => { const r = '─'.repeat(60); process.stdout.write('\\x1b[2J\\x1b[H⏺ ok\\r\\n' + (busy ? '✻ Baking… (3s · ↓ 40 tokens)' : '') + '\\r\\n' + r + '\\r\\n❯ ' + (box || shown) + '\\r\\n' + r + '\\r\\n  auto mode on\\x1b[4;' + (box ? 3 + box.length : 40) + 'H'); };
const work = (then) => { busy = true; box = ''; shown = ''; reg('busy'); draw(); setTimeout(() => { busy = false; reg('idle'); then(); draw(); }, 2600); };
const ended = () => { rec({ type: 'assistant', message: { id: 'm' + Date.now(), role: 'assistant', model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] } }); rec({ type: 'system', subtype: 'turn_duration' }); shown = 'run the tests'; };
const stopped = (t) => () => { rec({ type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } }); shown = t; };
function take(t) {
  fs.appendFileSync(H + '/took.txt', t + '\\n'); user(t);
  if (t === 'stop me') work(stopped(t)); else if (t === 'phone after') work(() => { ended(); setTimeout(() => { user('from the phone'); work(stopped('from the phone')); }, 5000); }); else work(ended);
}
rec({ type: 'system', subtype: 'start' }); reg('idle'); draw(); process.stdin.setRawMode(true); process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { d = d.replace(/\\x1b\\[20[01]~/g, '').replace(/\\x1b\\[[?>\\d;]*[A-Za-z]|\\x1b\\][^\\x07]*\\x07/g, ''); for (const c of d) { if (c === '\\r') { const t = box.trim(); if (t) take(t); } else if (c >= ' ') { box += c; shown = ''; } } draw(); });
process.on('SIGHUP', () => process.exit(0));
`;

test('a suggestion that is not grey stops nothing, and the person\'s text still does', { skip, timeout: 170_000 }, async () => {
  assert.ok(bin, `strict mode, but ${why}`);
  const app = launchApp(bin!, { before: (home) => fs.writeFileSync(path.join(home, 'stand-in.cjs'), STAND_IN) });
  try {
    const page = await app.page();
    await waitFor('the page', () => page.eval<boolean>('window.__workbenchOk === true && !!pulse.lastState').catch(() => false), 60_000);
    const took = (): string[] => { try { return fs.readFileSync(path.join(app.home, 'took.txt'), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
    await page.eval(`(async () => { window.T = await createPane({ name: 'uno', cmd: ${JSON.stringify(`'${process.execPath}' '${path.join(app.home, 'stand-in.cjs')}'`)}, bypassReady: true }); return 0; })()`);
    await waitFor('the session to be known', () => page.eval<boolean>(`!!panes.get(T).sessionId && ((pulse.lastRunning || {}).alive || []).length === 1`), 40_000);
    const box = (): Promise<{ text: string; send: boolean; bus: boolean }> => page.eval(`(() => { const p = panes.get(T), at = promptBoxAt(p); return { text: at ? at.first.slice(2).trim() : '?', send: chatSkinPromptEmpty(p), bus: !busMustWait(p) }; })()`);
    /** Type a message as the App does, and wait for its turn to begin: until then the box still shows the message itself. */
    const say = async (text: string): Promise<void> => {
      await page.eval(`submitToPty(T, ${JSON.stringify(text)}); 0`);
      await waitFor(`the turn of "${text}"`, () => page.eval<boolean>('!!chatSkinSpinnerLine(panes.get(T))'), 10_000);
    };
    const until = (text: string): Promise<unknown> => waitFor(`the box to show "${text}"`, async () => (await box()).text === text, 15_000);
    const lets = (what: string): Promise<unknown> => waitFor(what, async () => { const b = await box(); return b.send && b.bus; }, 15_000);
    const stops = async (text: string, what: string): Promise<void> => { await until(text); for (let i = 0; i < 5; i++) { assert.deepEqual(await box(), { text, send: false, bus: false }, what); await sleep(700); } };

    await say('first');
    await until('run the tests');
    await lets('a suggestion after a turn seen whole to stop nothing');
    // the two ways in, for real
    await page.eval(`(() => { chatSkinSetView(T, 'chat'); return 0; })()`);
    await waitFor('Chat view', () => page.eval<boolean>(`!!panes.get(T).chatSkin && panes.get(T).view === 'chat'`), 15_000);
    await page.eval(`(() => { const p = panes.get(T); p.chatSkin.input.value = 'from chat view'; chatSkinSendNow(T, p); return 0; })()`);
    await waitFor('the send from Chat view', () => took().includes('from chat view'), 15_000);
    await until('run the tests');
    await lets('the next suggestion too');
    app.request('m.json', { action: 'send', name: 'uno', from: 'dos', prompt: 'from another session' });
    await waitFor('the message from another session', () => took().includes('from another session'), 40_000);
    await until('run the tests');
    await lets('and the one after');

    await page.eval(`panes.get(T).term.input(' '); 0`);
    await sleep(8500);   // a key pressed in the last 8 seconds holds a message by itself
    assert.deepEqual(await page.eval(`(() => { const p = panes.get(T); return [chatSkinPromptEmpty(p), busMustWait(p)]; })()`), [true, false], 'control: a space leaves the box blank, and blank is empty');
    await page.eval(`panes.get(T).term.input('mine'); 0`);
    await sleep(8500);
    await stops('mine', 'typed by the person');
    await page.eval(`panes.get(T).term.input('\\r'); 0`);
    await until('run the tests');
    await lets('after their own Enter and a turn, a suggestion again');
    await say('stop me');
    await stops('stop me', 'a stopped turn puts its text back');
    await page.eval(`submitToPty(T, 'phone after'); 0`);
    await until('run the tests');
    await lets('control: the turn before the phone\'s');
    await stops('from the phone', 'a turn from the phone, stopped, puts its text back');
    assert.deepEqual(took().filter((t) => /mine.*mine|testsf|tests from/.test(t)), [], 'nothing was glued to anything');
  } finally { await app.stop(); }
});
