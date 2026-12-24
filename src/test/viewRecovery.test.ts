/**
 * The window's page comes back by itself when its process dies (main/viewRecovery.ts), and its terminals come back in their
 * tabs (renderer adoptLivePtys, main pty:live, main/ptyModes.ts). The decisions are tested here; the whole path, against a
 * real App whose page is crashed, in viewRecovers.e2e.test.ts.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { recoveryStep, isRecoverable, RECOVERY_MAX, RECOVERY_WINDOW_MS, RECOVERY_DELAYS_MS, UNRESPONSIVE_AFTER_MS, UNRESPONSIVE_ACTION } from '../main/viewRecovery';
import { ModeTracker, FOLLOWED_MODES } from '../main/ptyModes';

test('three recoveries in a minute, waiting longer each time; the fourth gives up', () => {
  const t0 = 1_000_000;
  const h: number[] = [];
  for (let i = 0; i < RECOVERY_MAX; i++) {
    const s = recoveryStep(h, t0 + i * 1000);
    assert.equal(s.do, 'reload');
    if (s.do === 'reload') { assert.equal(s.attempt, i + 1); assert.equal(s.delayMs, RECOVERY_DELAYS_MS[i]); }
    h.push(t0 + i * 1000);
  }
  assert.deepEqual(recoveryStep(h, t0 + 5_000), { do: 'give-up', recent: 3 });
  assert.equal(RECOVERY_MAX, 3);
  assert.equal(RECOVERY_WINDOW_MS, 60_000);
});

test('recoveries older than the window no longer count: a page that dies once a day always comes back', () => {
  const t0 = 1_000_000;
  const h = [t0, t0 + 1000, t0 + 2000];
  const s = recoveryStep(h, t0 + 2000 + RECOVERY_WINDOW_MS);
  assert.equal(s.do, 'reload');
  if (s.do === 'reload') { assert.equal(s.attempt, 1); assert.equal(s.delayMs, 500); }
});

test('a window closing or the App quitting is not a failure; a crash or a kill from outside is', () => {
  assert.equal(isRecoverable('clean-exit', false), false);
  assert.equal(isRecoverable('crashed', true), false, 'never reload while quitting');
  for (const r of ['crashed', 'killed', 'oom', 'abnormal-exit', 'launch-failed', 'integrity-failure']) assert.equal(isRecoverable(r, false), true, r);
});

test('a page that stops answering is only logged for now, after 20 s', () => {
  assert.equal(UNRESPONSIVE_AFTER_MS, 20_000);
  assert.equal(UNRESPONSIVE_ACTION, 'log', 'ending a hung page waits until hangs on loaded machines are measured (viewRecovery.ts)');
});

test('the modes a program turns on at its start are replayed, screen first; ones it turned off are not', () => {
  const m = new ModeTracker();
  m.push('\x1b[?1049h\x1b[?25l\x1b[?2004h');
  m.push('hello \x1b[?1003h\x1b[?1006h world');
  m.push('\x1b[?1003l');
  assert.equal(m.replay(), '\x1b[?1049h\x1b[?1006h\x1b[?2004h');
  assert.equal(FOLLOWED_MODES[0], 1049, 'the screen is chosen before anything is drawn into it');
});

test('a mode sequence split across two chunks is still read; one in a single sequence with several modes too', () => {
  const m = new ModeTracker();
  m.push('text\x1b[?20');
  m.push('04h more');
  assert.equal(m.replay(), '\x1b[?2004h');
  const n = new ModeTracker();
  n.push('\x1b[?1000;1006h');
  assert.equal(n.replay(), '\x1b[?1000h\x1b[?1006h');
  const q = new ModeTracker();
  q.push('\x1b[31mhello\x1b[0m \x1b[?12h');   // colours and an unfollowed mode: nothing
  assert.equal(q.replay(), '');
});

/* Static guards on the wiring: each piece is what keeps the terminals alive through a recovery. */
const main = fs.readFileSync('src/main/main.ts', 'utf8');
const app = fs.readFileSync('renderer/app.js', 'utf8');

test('the reload rule leaves the terminals alone for the one reload a recovery starts', () => {
  const rule = main.slice(main.indexOf("win.webContents.on('did-navigate', (_e, url) => {"), main.indexOf("win.webContents.on('did-navigate', (_e, url) => {") + 600);
  assert.match(rule, /if \(\+\+navigations === 1\) return;\s*if \(recovering\) \{ recovering = false; return; \}\s*for \(const id of \[\.\.\.ptys\.keys\(\)\]\)/);
  assert.match(main, /beforeReload: \(\) => \{\s*recovering = true;/);
});

test('main keeps what each terminal was opened as, and forgets it when the terminal ends', () => {
  assert.match(main, /ptyMeta\.set\(id, \{ name: String\(opts\.name \|\| ''\), cmd: String\(opts\.cmd \|\| ''\), cwd \}\);/);
  assert.equal((main.match(/ptyTails\.delete\(id\); ptyMeta\.delete\(id\); ptyModes\.delete\(id\);/g) || []).length, 3, 'exit, kill and the reload rule');
  assert.match(main, /ipcMain\.handle\('pty:live'/);
});

test('the page mounts the running terminals before the launch offer, and the offer steps aside for them', () => {
  assert.match(app, /liveAdoption = adoptLivePtys\(\)/);
  assert.match(app, /async function offerRestore\(\) \{\s*if \(await liveAdoption\) return;/);
  const mount = /function mountLivePane\([\s\S]*?\n\}/.exec(app)?.[0] ?? '';
  assert.doesNotMatch(mount, /ptySpawn|ptyRun/, 'a running terminal is never spawned again nor given its opening command again');
  assert.match(mount, /newTerminal\(\)/);
  assert.match(mount, /wireTermPane\(id, p,/);
  assert.match(mount, /if \(m\.modes\) term\.write\(m\.modes\);\s*if \(m\.tail\) term\.write\(m\.tail\);/);
  /* the width nudge is for full-screen programs and claude sessions: a terminal with neither, on the normal screen, is left
     as its tail shows it, since a prompt wider than the tab redraws over the last output on a width change */
  assert.match(mount, /const fullScreen = \/\\x1b\\\[\\\?\(1049\|1047\|47\)h\/\.test\(m\.modes \|\| ''\);/);
  assert.match(mount, /if \(!fullScreen && !p\.isSession\) return;\s*term\.resize\(term\.cols - 1, term\.rows\);/);
  /* and the tab starts at the pty's own size, with no fit at mount: mounting resizes nothing (a fit there, before the
     layout is final, gave a row more and resized the pty twice) */
  assert.match(main, /tail: ptyTails\.get\(id\) \?\? '', cols: p\.cols, rows: p\.rows \}\)/);
  assert.match(mount, /if \(sized\) \{ term\.resize\(m\.cols, m\.rows\); p\.lastGeom = m\.cols \+ 'x' \+ m\.rows; \}/);
  assert.match(mount, /if \(m\.tail\) term\.write\(m\.tail\);\s*if \(!sized\) fit\.fit\(\);/);
});

test('a page that came back reopens every saved tab but the terminals: files, App pages and browser tabs (0.20.0 hand test, A8)', () => {
  /* The filter kept only 'view' (files), written before #317 saved 'page' and 'browser' too: after a crash Settings, the
     Marketplace and browser tabs were gone although the snapshot held them. Plain terminals stay out: they are mounted live. */
  const adopt = /async function adoptLivePtys\(\) \{[\s\S]*?\n\}/.exec(app)?.[0] ?? '';
  assert.match(adopt, /await restoreOthers\(\{ \.\.\.saved, others: others\.filter\(\(o\) => o && o\.kind !== 'term'\) \}, front\);/);
  /* the terminal is in front before the pages come back: each page hands the front back to what was there (#359 CI) */
  const front = adopt.indexOf('setActive(front);'), others2 = adopt.indexOf('await restoreOthers(');
  assert.ok(front > 0 && front < others2, 'adoptLivePtys brings the terminal forward before restoreOthers');
  assert.doesNotMatch(adopt, /o\.kind === 'view'\) \}\)/, 'not files only');
  const restore = /async function restoreOthers\(saved, keepFront = null\) \{[\s\S]*?\n\}/.exec(app)?.[0] ?? '';
  for (const k of ['view', 'page', 'browser']) assert.match(restore, new RegExp(`o\\.kind === '${k}'`), `restoreOthers reopens '${k}'`);
});

test('a closed output never becomes an error dialog, and a test instance can neither show one nor outlive its test', () => {
  assert.match(main, /for \(const out of \[process\.stdout, process\.stderr\]\) out\?\.on\?\.\('error'/);
  const e2e = main.slice(main.indexOf('if (E2E_HIDDEN) {'), main.indexOf('if (E2E_HIDDEN) {') + 1400);
  assert.match(e2e, /dialog\.showErrorBox = /);
  assert.match(e2e, /process\.on\('uncaughtException'[^\n]*app\.exit\(70\)/);
  assert.match(e2e, /process\.ppid !== parent/);
  assert.match(e2e, /e2e-max-life-ms/);
});
