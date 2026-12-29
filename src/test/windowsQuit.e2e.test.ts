/**
 * Windows: a quit ends, whatever runs in the terminals, and what the page saved is there the next time.
 *
 * Measured on a real App. Without shellsOnQuit.ts the main process stays, with no window, for as long as a shell does, and
 * holds the storage folder: the next App then starts as if nothing had been saved. On Windows build 20348 one idle shell is
 * enough, and it never ends. On build 26100 Windows closes the console after about 5 s, so there the App only waits that
 * long: that wait is what the last two cases look for, so they fail without the fix on both.
 *
 * Windows only. It needs the Electron binary; AIOS_VIEW_E2E_STRICT=1 (or CI) turns a skip there into a failure.
 */
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { windowsElectronBinary, launchApp, waitFor, sleep, type App, type Cdp } from './appHarness';

const WIN = process.platform === 'win32';
const STRICT = WIN && (process.env.AIOS_VIEW_E2E_STRICT === '1' || !!process.env.CI);
const { bin, why } = windowsElectronBinary(STRICT);
const skip = !bin && !STRICT ? `skipped: ${why}` : false;

const QUIT_MS = 15_000;

/** What runs in the tab: it ignores the console closing, says who it is, and has a child of its own the way a session has. */
const STAND_IN = `
const fs = require('fs'), { spawn } = require('child_process');
const [mode, file] = process.argv.slice(2);
if (mode === 'idle') { fs.writeFileSync(file, JSON.stringify([process.ppid])); process.exit(); }   // only the shell stays
for (const s of ['SIGHUP', 'SIGINT', 'SIGBREAK', 'SIGTERM']) process.on(s, () => {});
const kid = spawn(process.execPath, ['-e', 'process.stdin.resume(); process.stdin.on("end", () => process.exit())'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
fs.writeFileSync(file, JSON.stringify([process.ppid, process.pid, kid.pid]));
setInterval(() => { if (mode === 'noisy') process.stdout.write('x'.repeat(4000)); }, 5);
`;

const runs = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const quote = (s: string): string => `'${s.replace(/'/g, "''")}'`;

async function ready(app: App): Promise<Cdp> {
  const page = await app.page(60_000);
  await waitFor('the page and its first state', () => page.eval<boolean>('window.__workbenchOk === true && !!pulse.lastState').catch(() => false), 60_000);
  return page;
}

for (const mode of ['none', 'idle', 'quiet', 'noisy']) {
  test(`a quit ends with ${{ none: 'no terminal', idle: 'an idle shell', quiet: 'a program that ignores the close', noisy: 'a program that ignores the close and keeps writing' }[mode]}`, { skip, timeout: 110_000 }, async (t) => {
    assert.ok(bin, `strict mode, but ${why}`);
    let app = launchApp(bin!, { maxLifeMs: 100_000 });
    let pids: number[] = [];
    try {
      let page = await ready(app);
      const file = path.join(app.root, 'pids.json'), script = path.join(app.root, 'stand-in.js');
      fs.writeFileSync(script, STAND_IN);
      if (mode !== 'none') {
        await page.eval(`createPane({ name: 'held', cmd: ${JSON.stringify(`& ${quote(process.execPath)} ${quote(script)} ${mode} ${quote(file)}`)} }).then(() => 0)`);
      }
      if (mode !== 'none') {
        pids = await waitFor('the program in the tab', () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) as number[]; } catch { return null; } }, 40_000);
        await sleep(1500);
        assert.ok(pids.every(runs), `control: everything runs before the quit (${pids})`);
      }
      await page.eval(`localStorage.setItem('e2eQuit', ${JSON.stringify(mode)})`);
      const t0 = Date.now();
      void page.eval('window.close()').catch(() => { /* the page goes with it */ });
      const until = t0 + QUIT_MS;
      while (app.child.exitCode === null && Date.now() < until) await sleep(50);
      const ended = app.child.exitCode !== null;
      const took = Date.now() - t0;
      const waited = pids.length > 1 && !runs(pids[1]);   // the program that ignores the close goes about 5 s later
      while (pids.some(runs) && Date.now() < until) await sleep(50);
      t.diagnostic(`${mode}: ${ended ? `the App ended in ${took} ms` : `the App was still there after ${took} ms`}; its terminal ${pids.some(runs) ? `left ${pids.filter(runs).length} of ${pids.length} processes` : `was gone after ${Date.now() - t0} ms`}`);
      assert.ok(ended, `the App ends within ${QUIT_MS} ms`);
      assert.equal(waited, false, 'the App did not wait for a program that ignores the close');
      assert.deepEqual(pids.filter(runs), [], 'nothing of its terminals stays');
      await app.stop(true);

      app = launchApp(bin!, { root: app.root, maxLifeMs: 60_000 });
      page = await ready(app);
      assert.equal(await page.eval(`localStorage.getItem('e2eQuit')`), mode, 'what the page saved is there the next time');
      page.close();
    } finally {
      for (const p of pids) { try { process.kill(p); } catch { /* gone */ } }
      await app.stop();
    }
  });
}
