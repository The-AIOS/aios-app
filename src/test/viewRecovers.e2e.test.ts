/**
 * The window's page comes back by itself when its process dies, with every terminal still running in its tab —
 * measured on a real App (appHarness.ts): its own HOME and user-data folder, its window never shown, driven over the
 * DevTools protocol. Never the operator's App, never a process found by name: the page is crashed through its own
 * DevTools session, and only the shells this test opened are looked at.
 *
 * Before main/viewRecovery.ts the window stayed blank and nothing reloaded it; a plain reload would have ended every
 * terminal (main.ts reload rule).
 *
 * Needs the Electron binary and a display; skips and says why without them. AIOS_VIEW_E2E_STRICT=1 turns that skip into a
 * failure.
 */
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { electronBinary, launchApp, waitFor, type App, type Cdp } from './appHarness';

const STRICT = process.env.AIOS_VIEW_E2E_STRICT === '1';
const { bin, why } = electronBinary();
const skip = !bin && !STRICT ? `skipped: ${why}` : false;

/** Everything a pane's terminal holds, as text (scrollback and screen). */
const textOf = (id: number): string => `(() => { const p = panes.get(${id}); if (!p || !p.term) return ''; const b = p.term.buffer.active; const out = []; for (let i = 0; i < b.length; i++) out.push(b.getLine(i).translateToString(true)); return out.join('\\n'); })()`;
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function openTerminals(page: Cdp, names = ['uno', 'dos']): Promise<{ ids: number[]; pids: number[] }> {
  await waitFor('the page to finish its script', () => page.eval<boolean>('window.__workbenchOk === true && typeof createPane === "function"').catch(() => false), 30_000);
  const ids: number[] = [];
  for (const name of names) ids.push(await page.eval<number>(`createPane({ name: '${name}' })`));
  const busy = await page.eval<Record<string, { shell: number }>>(`window.glassShell.ptyBusy(${JSON.stringify(ids)})`);
  return { ids, pids: ids.map((id) => busy[id].shell) };
}

async function typeAndSee(page: Cdp, id: number, cmd: string, want: string): Promise<void> {
  await page.eval(`window.glassShell.ptyWrite(${id}, ${JSON.stringify(cmd + '\r')})`);
  await waitFor(`"${want}" in terminal ${id}`, async () => (await page.eval<string>(textOf(id))).includes(want), 15_000);
}

async function backAfterCrash(app: App, ids: number[]): Promise<Cdp> {
  return waitFor('the page to come back with the terminals in their tabs', async () => {
    let page: Cdp | undefined;
    try {
      page = await app.page(2_000);
      const names = await page.eval<Record<string, string>>(`Object.fromEntries(${JSON.stringify(ids)}.map((id) => [id, panes.get(id) ? panes.get(id).name : '']))`);
      if (ids.every((id) => names[id])) return page;
    } catch { /* still reloading */ }
    page?.close();
    return undefined;
  }, 30_000, 300);
}

test('the page comes back after its process dies, every terminal still running and in its tab', { skip, timeout: 240_000 }, async () => {
  assert.ok(bin, `strict mode, but ${why}`);
  const app = launchApp(bin!, { maxLifeMs: 230_000 });
  try {
    const page = await app.page();
    const { ids, pids } = await openTerminals(page);
    /* A prompt wider than the tab, so it wraps on every runner (CI's long host name did this on some): the shell at that
       prompt must still show its last output after the recovery. */
    const cols = await page.eval<number>(`panes.get(${ids[0]}).term.cols`);
    await typeAndSee(page, ids[0], `PS1='${'p'.repeat(cols + 12)}$ '; echo ps1-$((40+1))`, 'ps1-41');
    await typeAndSee(page, ids[0], 'echo antes-$((40+2))', 'antes-42');
    page.crash();
    const back = await backAfterCrash(app, ids);
    /* the same processes, never restarted */
    for (const pid of pids) assert.ok(alive(pid), `shell ${pid} was ended by the recovery`);
    const busy = await back.eval<Record<string, { shell: number }>>(`window.glassShell.ptyBusy(${JSON.stringify(ids)})`);
    assert.deepEqual(ids.map((id) => busy[id].shell), pids, 'each tab sits on the shell it had');
    /* the names the operator saw */
    assert.deepEqual(await back.eval(`${JSON.stringify(ids)}.map((id) => panes.get(id).name)`), ['uno', 'dos']);
    /* what the terminal printed before the crash is on screen (main's tail), and it still answers both ways */
    /* The tail is written into the terminal as the tab mounts, and xterm applies a write asynchronously: wait for it to be
       on screen (bounded), never read the buffer at the instant the tabs reappear. It is still a failure if it never comes. */
    const shown = await waitFor('the output from before the crash to be on screen', async () =>
      ((await back.eval<string>(textOf(ids[0]))).includes('antes-42') ? true : undefined), 10_000).catch(() => false);
    assert.ok(shown, 'the output from before the crash is not shown');
    await typeAndSee(back, ids[0], 'echo despues-$((40+3))', 'despues-43');
    await typeAndSee(back, ids[1], 'echo dos-$((40+4))', 'dos-44');
    assert.match(app.busLog(), /view: the window's page ended \(crashed[^)]*\); reloading it in 500 ms \(attempt 1\/3\), terminals kept/);
    /* and the inbox reaches the page that came back: a kill for a name with no session is answered by the page */
    app.request('e2e-nadie.json', { action: 'kill', name: 'e2e-nadie' });
    const line = await waitFor('the kill to settle', () => app.busLog().split('\n').find((l) => /kill 'e2e-nadie'/.test(l)), 60_000);
    assert.match(line, /nothing to close/, `the page that came back did not answer the bus: ${line}`);
    back.close();
  } finally { await app.stop(); }
});

test('after the recovery the width nudge reaches a full-screen program and a claude session, and no other program on the normal screen', { skip, timeout: 240_000 }, async () => {
  assert.ok(bin, `strict mode, but ${why}`);
  /* Each program says when its size changes (a WINCH trap), so the nudge (one column narrower, then fitted back) is seen
     arriving or not. Each is a script, the foreground job of its tab, so the signal reaches it (an interactive shell's
     own loop would not get it: each sleep it runs is the foreground job). The claude session is a stand-in named claude,
     put first on PATH in its own command line (the login profile rebuilds PATH, and a real claude must never start
     here): the App knows a session by the word claude in its command. */
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-e2e-bin-'));
  const loop = (mark: string, pre = ''): string => `#!/bin/sh\n${pre}trap 'echo winch-${mark}' WINCH\necho ${mark}-listo\nwhile :; do sleep 0.2; done\n`;
  fs.writeFileSync(path.join(fake, 'claude'), loop('claude'), { mode: 0o755 });
  fs.writeFileSync(path.join(fake, 'normal.sh'), loop('normal'), { mode: 0o755 });
  fs.writeFileSync(path.join(fake, 'full.sh'), loop('full', "printf '\\033[?1049h'\n"), { mode: 0o755 });
  const app = launchApp(bin!, { maxLifeMs: 230_000 });
  try {
    const page = await app.page();
    const { ids } = await openTerminals(page, ['normal', 'full']);
    const [normal, full] = ids;
    const claude = await page.eval<number>(`createPane({ name: 'sesion', cmd: ${JSON.stringify(`PATH='${fake}':$PATH claude`)}, bypassReady: true })`);
    await waitFor('the claude stand-in to start', async () => (await page.eval<string>(textOf(claude))).includes('claude-listo'), 15_000);
    await typeAndSee(page, normal, `sh '${fake}/normal.sh'`, 'normal-listo');
    await typeAndSee(page, full, `sh '${fake}/full.sh'`, 'full-listo');
    const count = async (p: Cdp, id: number, mark: string): Promise<number> => ((await p.eval<string>(textOf(id))).match(new RegExp(`winch-${mark}`, 'g')) || []).length;
    await new Promise((r) => setTimeout(r, 500));
    const before = await count(page, normal, 'normal');
    console.log('DIAG5 before', JSON.stringify(await page.eval<unknown>(`[${normal}, ${full}, ${claude}].map((id) => { const p = panes.get(id); return [id, p.name, p.term.cols + 'x' + p.term.rows, p.lastGeom, p.el.offsetParent !== null]; })`)), 'geomlog-before', JSON.stringify(await page.eval<unknown>('window.__geom || []')));
    page.crash();
    const back = await backAfterCrash(app, [normal, full, claude]);
    await waitFor('the full-screen program to be resized', async () => ((await count(back, full, 'full')) > 0 ? true : undefined), 10_000);
    await waitFor('the claude session to be resized', async () => ((await count(back, claude, 'claude')) > 0 ? true : undefined), 10_000);
    await new Promise((r) => setTimeout(r, 1_000));   // the nudge is done for every tab by now (50 ms, then 150 ms)
    console.log('DIAG5 after', JSON.stringify({ ids: { normal, full, claude }, before, now: await count(back, normal, 'normal'), live: await back.eval<unknown>('window.glassShell.ptyLive().then((l) => l.map((m) => [m.id, m.name, JSON.stringify(m.modes)]))'), panes: await back.eval<unknown>(`[${normal}, ${full}, ${claude}].map((id) => { const p = panes.get(id); return [id, p.name, p.term.cols + 'x' + p.term.rows, p.lastGeom, p.el.offsetParent !== null, p.isSession]; })`), geom: await back.eval<unknown>('window.__geom || []') }));
    assert.equal(await count(back, normal, 'normal'), before, 'a program on the normal screen, not a claude session, was resized by the recovery');
    back.close();
  } finally { await app.stop(); fs.rmSync(fake, { recursive: true, force: true }); }
});

test('a page that keeps dying stops being reloaded after three tries in a minute, and the terminals keep running', { skip, timeout: 240_000 }, async () => {
  assert.ok(bin, `strict mode, but ${why}`);
  const app = launchApp(bin!, { maxLifeMs: 230_000 });
  try {
    const page = await app.page();
    const { ids, pids } = await openTerminals(page);
    page.crash();
    for (let i = 1; i <= 3; i++) {
      const back = await backAfterCrash(app, ids);
      back.crash();
    }
    await waitFor('the recovery to give up', () => /not reloading it again\. The terminals are still running/.test(app.busLog()), 20_000);
    for (const pid of pids) assert.ok(alive(pid), `shell ${pid} ended when the recovery gave up`);
    assert.equal((app.busLog().match(/reloading it in/g) || []).length, 3, 'exactly three reloads');
  } finally { await app.stop(); }
});
