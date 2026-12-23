/**
 * The inbox does not go silent when the App's page is gone — measured on a real App (appHarness.ts), not read from source.
 *
 * The page runs in its own process. When that process dies, the window stays a valid object and every request sent to
 * it is dropped with no error. Before main/viewHealth.ts, a spawn claimed in that state was logged as done and its file
 * deleted (no tab, no dead letter), and a send spent its attempts typing into nothing. The same held for the first
 * seconds after launch, while the page loads: requests left in the inbox were claimed before the page could take them.
 *
 * Needs the Electron binary and a display, like boardIsolation.e2e; skips and says why without them.
 * AIOS_VIEW_E2E_STRICT=1 turns that skip into a failure.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { electronBinary, launchApp, waitFor, sleep, type App } from './appHarness';

const STRICT = process.env.AIOS_VIEW_E2E_STRICT === '1';
const { bin, why } = electronBinary(STRICT);
const skip = !bin && !STRICT ? `skipped: ${why}` : false;
const WAIT_MS = 4000;   // AIOS_VIEW_WAIT_MS for these runs: the production two minutes, shortened

const lines = (app: App, re: RegExp): string[] => app.busLog().split('\n').filter((l) => re.test(l));
const readyLine = /view: the window can take requests/;

test('a spawn claimed while the page is gone is held, and goes out only once the page is back, or is dead-lettered naming the page', { skip, timeout: 90_000 }, async () => {
  /* Two honest endings, depending on whether this build also brings the page back by itself (the window-recovery change):
     the page returns and the spawn goes out after it, or it never returns and the spawn is dead-lettered with the reason.
     The one thing that may never happen is the old ending: logged as opened while the page was gone. */
  assert.ok(bin, `strict mode, but ${why}`);
  const app = launchApp(bin!, { env: { AIOS_VIEW_WAIT_MS: String(WAIT_MS) } });
  try {
    await waitFor('the page to say it is ready', () => readyLine.test(app.busLog()), 60_000);
    const page = await app.page();
    page.crash();
    await waitFor('main to see the page go', () => /view: the window's page is gone/.test(app.busLog()), 15_000);
    const req = app.request('e2e-vista.json', { name: 'e2e-vista', task: 'hola' });
    const dead = req + '.undelivered';
    await waitFor('the spawn to be claimed and held', () => lines(app, /holding spawn 'e2e-vista'/).length > 0, 10_000);
    const backLine = /spawn 'e2e-vista': the App's window is back; going on/;
    await waitFor('the page to come back or the dead letter', () => fs.existsSync(dead) || backLine.test(app.busLog()), WAIT_MS + 10_000);
    const log = app.busLog().split('\n');
    const held = log.findIndex((l) => /holding spawn 'e2e-vista'/.test(l));
    const back = log.findIndex((l) => backLine.test(l));
    const opened = log.findIndex((l) => /\] spawn 'e2e-vista'(?!:)/.test(l));
    if (back >= 0) {
      assert.ok(held < back, 'held first');
      await waitFor('the spawn to go out once the page is back', () => lines(app, /\] spawn 'e2e-vista'(?!:)/).length > 0, 10_000);
      const out = app.busLog().split('\n').findIndex((l) => /\] spawn 'e2e-vista'(?!:)/.test(l));
      assert.ok(out > back, `the spawn went out before the page was back:\n${app.busLog()}`);
      assert.ok(!fs.existsSync(dead), 'and it was not dead-lettered');
    } else {
      assert.equal(opened, -1, 'the spawn was logged as opened into a page that does not exist');
      const body = JSON.parse(fs.readFileSync(dead, 'utf8')) as { _undelivered?: { reason?: string } };
      const reason = String(body._undelivered?.reason || '');
      assert.match(reason, /^spawn 'e2e-vista': the App's window could not take it/);
      assert.match(reason, /view process ended|the window is loading its page/);   // #353: either state the page was in when the wait ran out
      assert.match(reason, /Nothing was typed and no tab was opened/);
    }
  } finally { await app.stop(); }
});

test('a request left in the inbox before launch waits for the page instead of racing it', { skip, timeout: 90_000 }, async () => {
  assert.ok(bin, `strict mode, but ${why}`);
  const app = launchApp(bin!, {
    env: { AIOS_VIEW_WAIT_MS: '60000' },
    before: (home) => fs.writeFileSync(path.join(home, '.aios', 'spawn-inbox', 'e2e-boot.json'), JSON.stringify({ name: 'e2e-boot', task: 'hola' })),
  });
  try {
    await waitFor('the spawn to go out', () => lines(app, /\] spawn 'e2e-boot'(?!:)/).length > 0, 60_000);
    const log = app.busLog().split('\n');
    const ready = log.findIndex((l) => readyLine.test(l));
    const spawned = log.findIndex((l) => /\] spawn 'e2e-boot'(?!:)/.test(l));
    assert.ok(ready >= 0 && ready < spawned, `the spawn went out before the page could take it:\n${log.join('\n')}`);
    assert.ok(lines(app, /holding spawn 'e2e-boot'.*has not loaded yet/).length > 0, 'it was held for the page, and the log says why');
    /* And the page did get it. With no Claude Code in this HOME's PATH the page refuses to start the session and says so
       in a toast naming what is missing — something only the spawn's intent produces (Setup opens on its own at a
       newcomer's launch, so an open Setup tab would prove nothing). The toast lives a few seconds: read it at once. */
    const page = await app.page();
    const toasts = await waitFor('the page to act on the spawn', async () => {
      const all = await page.eval<string[]>("[...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent)");
      /* The setup gate's toast ("isn't set up yet — missing: …"). Its list depends on the machine: the scratch HOME never
         has the framework, so the toast always comes, but whether Claude Code is listed depends on whether the App finds
         it in a well-known folder (/opt/homebrew/bin on a Mac with Homebrew). Matching the toast itself, not one item in
         it, keeps the test the same on every machine. */
      return all.some((s) => /isn.t set up yet — missing: /.test(s)) ? all : undefined;
    }, 8_000).catch(() => [] as string[]);
    page.close();
    assert.ok(toasts.length > 0, 'the page never acted on the request it was handed (no "isn\u2019t set up yet" toast)');
  } finally { await app.stop(); }
});

test('control: a kill (which never waits for the page) left before launch shows whether an early request reaches the page', { skip, timeout: 120_000 }, async () => {
  /* Not a gate on the fix: a measurement that keeps the boot test above honest. If an intent sent while the page loads
     is lost, a kill for a name with no session gets no answer from the page ("no window answered"); if it arrives, the
     page answers ("nothing to close"). Either way it is reported, so the reason the boot test exists stays visible. */
  assert.ok(bin, `strict mode, but ${why}`);
  const app = launchApp(bin!, {
    before: (home) => fs.writeFileSync(path.join(home, '.aios', 'spawn-inbox', 'e2e-nadie.json'), JSON.stringify({ action: 'kill', name: 'e2e-nadie' })),
  });
  try {
    const line = await waitFor('the kill to settle', () => lines(app, /kill 'e2e-nadie'/)[0], 90_000);
    const lost = /no window answered/.test(line);
    console.log(`boot race (kill left before launch): ${lost ? 'the page never got it' : 'the page answered'} — ${line.replace(/^.*\] /, '')}`);
    await sleep(0);
  } finally { await app.stop(); }
});
