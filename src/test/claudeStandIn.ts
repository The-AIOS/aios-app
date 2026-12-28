/**
 * A stand-in for Claude Code, for the real-App tests of the input box (#382). A small program that draws the box, keeps the
 * registry entry and the transcript, and writes every line it is sent to took.txt in its HOME. It never contacts anything.
 */
import fs from 'node:fs';
import path from 'node:path';
import { sleep, waitFor, type App, type Cdp } from './appHarness';

const STAND_IN = `
const fs = require('fs'), H = process.env.HOME, sid = 'e2e00000-0000-4000-8000-000000000382', dir = H + '/.claude/projects/e2e';
fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(H + '/.claude/sessions', { recursive: true });
const rec = (o) => fs.appendFileSync(dir + '/' + sid + '.jsonl', JSON.stringify({ parentUuid: 'p', isSidechain: false, sessionId: sid, timestamp: new Date().toISOString(), ...o }) + '\\n');
const user = (t) => rec({ type: 'user', message: { role: 'user', content: t } });
const reg = (status) => fs.writeFileSync(H + '/.claude/sessions/' + process.pid + '.json', JSON.stringify({ pid: process.pid, name: 'uno', sessionId: sid, status, cwd: process.cwd(), kind: 'interactive', entrypoint: 'cli', startedAt: Date.now(), updatedAt: Date.now() }));
let box = '', shown = '', busy = false, caret = null, aside = null, mode = '';
/* The box's text is never dim, and the cursor is left far from its start. */
const draw = () => { if (mode) { process.stdout.write('\\x1b[?1049h\\x1b[2J\\x1b[H' + mode); return; } const r = '─'.repeat(Math.max(20, (process.stdout.columns || 80) - 2)); process.stdout.write('\\x1b[?1049l\\x1b[2J\\x1b[H⏺ ok\\r\\n' + (busy ? '✻ Baking… (3s · ↓ 40 tokens)' : '') + '\\r\\n' + r + '\\r\\n❯ ' + (box || shown) + '\\r\\n' + r + '\\r\\n  auto mode on\\x1b[4;' + (box ? 3 + (caret === null ? box.length : caret) : 40) + 'H'); };
const work = (then, ms = 2600) => { busy = true; box = ''; shown = ''; reg('busy'); draw(); setTimeout(() => { busy = false; reg('idle'); then(); draw(); }, ms); };
const ended = () => { rec({ type: 'assistant', message: { id: 'm' + Date.now(), role: 'assistant', model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] } }); rec({ type: 'system', subtype: 'turn_duration' }); shown = 'run the tests'; };
const stopped = (t) => () => { rec({ type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } }); shown = t; };
function take(t) {
  fs.appendFileSync(H + '/took.txt', t + '\\n'); user(t);
  if (t === 'stop me') work(stopped(t)); else if (t === 'phone after') work(() => { ended(); setTimeout(() => { user('from the phone'); work(stopped('from the phone')); }, 5000); });
  else work(ended, 1000 + (Number((/^held up for (\\d+)$/.exec(t) || [])[1]) || 1600));   // a turn that ends a second after the page is free again
}
rec({ type: 'system', subtype: 'start' }); reg('idle'); draw(); process.stdin.setRawMode(true); process.stdin.setEncoding('utf8');
/* What Claude Code does with these keys, as measured on 2.1.358: Ctrl-G opens the editor and its Enter brings the text back; Ctrl-S
   puts the draft aside until after the next message; a backslash before Enter makes a new line; /rewind asks, and Enter chooses. */
const enter = () => {
  if (mode === 'editor') { mode = ''; box = 'the edited text'; return; }
  if (mode === 'rewind') { mode = ''; box = 'an old message'; return; }
  if (box.endsWith('\\\\')) { box = box.slice(0, -1) + ' and more'; return; }
  const t = box.trim(); if (!t) return;
  if (t === '/rewind') { box = ''; mode = 'rewind'; return; }
  take(t);
  if (aside) { const back = aside; aside = null; setTimeout(() => { box = back.box; caret = back.caret; draw(); }, 150); }
};
process.stdin.on('data', (d) => {
  d = d.replace(/\\x1b\\[20[01]~/g, '').replace(/\\x1b\\[[?>\\d;]*[A-Za-z]|\\x1b\\][^\\x07]*\\x07/g, '');
  for (const c of d) {
    if (c === '\\r') { caret = null; enter(); }
    else if (mode) continue;
    else if (c === '\\x01') caret = 0;
    else if (c === '\\x06') caret = Math.min(box.length, (caret === null ? box.length : caret) + 1);
    else if (c === '\\x07') mode = 'editor';
    else if (c === '\\x13') { aside = box ? { box, caret } : null; box = ''; }
    else if (c === '\\x15') { box = ''; caret = null; }
    else if (c >= ' ') { box += c; shown = ''; }
  }
  draw();
});
process.on('SIGHUP', () => process.exit(0));
process.on('SIGUSR2', draw);
`;

export const putStandIn = (home: string): void => fs.writeFileSync(path.join(home, 'stand-in.cjs'), STAND_IN);

export interface Box { text: string; send: boolean; bus: boolean }

/** What the App makes of the box of the pane `T`, in this page. */
export function inPage(page: Cdp) {
  /** The box as the App reads it: would a send from Chat view go, and a message from another session? `idle`: no key for that long. */
  const box = (idle = 0): Promise<Box> => page.eval(`(() => { const p = panes.get(T), at = promptBoxAt(p); if (${idle}) p.lastKeyAt = Date.now() - ${idle};
    return { text: at ? at.first.slice(2).trim() : '?', send: chatSkinPromptEmpty(p), bus: !busMustWait(p) }; })()`);
  const until = (text: string): Promise<unknown> => waitFor(`the box to show "${text}"`, async () => (await box()).text === text, 15_000);
  return {
    box, until,
    lets: (what: string): Promise<unknown> => waitFor(what, async () => { const b = await box(); return b.send && b.bus; }, 15_000),
    /** `text` shows and stops both, now and for the next seconds, although no key was pressed for 4 minutes. */
    stops: async (text: string, what: string): Promise<void> => {
      await until(text);
      for (let i = 0; i < 5; i++) { const b = await box(240_000); if (b.text !== text || b.send || b.bus) throw new Error(`${what}: ${JSON.stringify(b)}, look ${i}`); await sleep(600); }
    },
  };
}

/** The App's page with one session of the stand-in open, and the ways to use it. `T` in the page is its pane. */
export async function openStandIn(app: App) {
  const page: Cdp = await app.page();
  await waitFor('the page', () => page.eval<boolean>('window.__workbenchOk === true && !!pulse.lastState').catch(() => false), 60_000);
  /* The same size on every computer: on a small screen the terminal is so narrow that the box wraps. */
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.eval(`(async () => { window.T = await createPane({ name: 'uno', cmd: ${JSON.stringify(`'${process.execPath}' '${path.join(app.home, 'stand-in.cjs')}'`)}, bypassReady: true }); return 0; })()`);
  await waitFor('the session to be known', () => page.eval<boolean>(`!!panes.get(T).sessionId && ((pulse.lastRunning || {}).alive || []).length === 1`), 40_000);
  const { box, until, lets, stops } = inPage(page);
  return {
    page, box, until, lets, stops,
    /** Have the session draw its screen again, as Claude Code does now and then, with no key pressed. */
    redraw: (): void => { for (const f of fs.readdirSync(path.join(app.home, '.claude', 'sessions'))) process.kill(Number(path.basename(f, '.json')), 'SIGUSR2'); },
    took: (): string[] => { try { return fs.readFileSync(path.join(app.home, 'took.txt'), 'utf8').split('\n').filter(Boolean); } catch { return []; } },
    type: (keys: string): Promise<unknown> => page.eval(`panes.get(T).term.input(${JSON.stringify(keys)}); 0`),
    /** Type a message as the App does, and wait for its turn to begin: until then the box still shows the message itself. */
    say: async (text: string): Promise<void> => {
      await page.eval(`submitToPty(T, ${JSON.stringify(text)}); 0`);
      await waitFor(`the turn of "${text}"`, () => page.eval<boolean>('!!chatSkinSpinnerLine(panes.get(T))'), 10_000);
    },
  };
}
