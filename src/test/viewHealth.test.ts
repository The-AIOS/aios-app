/**
 * The page's readiness, as the bus reads it (main/viewHealth.ts), plus the static guards that keep the bus asking it.
 * The behaviour against a real page that dies is measured end to end in viewGone.e2e.test.ts.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { ViewHealth, VIEW_WAIT_MS, viewWaitMs, viewGoneReason } from '../main/viewHealth';

test('a page is not ready until it says so, and stops being ready when it goes', () => {
  let now = 1_000;
  const h = new ViewHealth(() => now);
  assert.equal(h.isReady(), false, 'the window starts with a page that has not loaded');
  assert.match(h.reason(), /not loaded/);
  h.markReady();
  assert.equal(h.isReady(), true);
  assert.equal(h.reason(), '');
  now = 5_000;
  h.markGone('its view process ended (killed, exit code 9)');
  assert.equal(h.isReady(), false);
  assert.equal(h.goneSince(), 5_000);
  assert.match(h.reason(), /killed/);
});

test('the clock starts at the FIRST loss: the reload that follows a crash does not restart it', () => {
  let now = 0;
  const h = new ViewHealth(() => now);
  h.markReady();
  now = 10_000; h.markGone('its view process ended (crashed, exit code 11)');
  now = 12_000; h.markGone('the window is loading its page');
  assert.equal(h.goneSince(), 10_000);
  assert.match(h.reason(), /loading/, 'the reason is the latest one: it says what the page is doing now');
});

test('waitReady wakes on markReady, and gives up after its time without it', async () => {
  const h = new ViewHealth();
  const back = h.waitReady(5_000);
  setTimeout(() => h.markReady(), 20);
  assert.equal(await back, true);
  h.markGone('gone');
  const t0 = Date.now();
  assert.equal(await h.waitReady(60), false);
  assert.ok(Date.now() - t0 >= 50, 'it waited the time it was given');
  assert.equal(await new ViewHealth().waitReady(0), false);
});

test('waitReady on a ready page answers at once', async () => {
  const h = new ViewHealth(); h.markReady();
  assert.equal(await h.waitReady(0), true);
});

test('the wait is two minutes unless the end-to-end test shortens it', () => {
  assert.equal(viewWaitMs({}), VIEW_WAIT_MS);
  assert.equal(VIEW_WAIT_MS, 120_000);
  assert.equal(viewWaitMs({ AIOS_VIEW_WAIT_MS: '4000' }), 4000);
  assert.equal(viewWaitMs({ AIOS_VIEW_WAIT_MS: 'x' }), VIEW_WAIT_MS);
  assert.equal(viewWaitMs({ AIOS_VIEW_WAIT_MS: '-1' }), VIEW_WAIT_MS);
});

test('the dead letter says what happened, since when, and that nothing was typed or opened', () => {
  const r = viewGoneReason('send', 'worker-a', 'its view process ended (killed, exit code 9)', Date.UTC(2026, 0, 1, 8, 12, 45), 120_000);
  assert.match(r, /^send 'worker-a': the App's window could not take it/);
  assert.match(r, /killed, exit code 9/);
  assert.match(r, /since 08:12:45 UTC/);
  assert.match(r, /within 120 s/);
  assert.match(r, /Nothing was typed and no tab was opened/);
});

/* Static guards: the bus must ask before the steps only the page can do. A refactor that drops one brings back a request
   emitted into a page that no longer exists, which raises nothing and reads as done. */
const bus = fs.readFileSync('src/main/commandBus.ts', 'utf8');
const main = fs.readFileSync('src/main/main.ts', 'utf8');
const app = fs.readFileSync('renderer/app.js', 'utf8');

test('send waits for the page before an attempt is spent', () => {
  const at = bus.indexOf("emit(win(), 'sendByName'");
  const gate = bus.lastIndexOf('if (!viewHealth.isReady())', at);
  const attempt = bus.lastIndexOf('attempts++;', at);
  assert.ok(gate > 0 && attempt > gate, 'the page check must sit before attempts++ and the emit');
});

test('spawn and resume wait for the page before runImmediate opens their tab', () => {
  assert.match(bus, /needsView\(held\.req\) && !viewHealth\.isReady\(\)/);
  assert.match(bus, /function needsView\(req: BusRequest\): boolean \{\s*return \(req\.action === 'spawn' \|\| req\.action === 'resume'\)/);
});

test('a typed send held for a busy target retires at MAX_HOLD_MS, not the 24 h queue ceiling', () => {
  const hold = bus.slice(bus.indexOf("if (decision.do === 'hold') {"), bus.indexOf("if (decision.do === 'hold') {") + 1600);
  assert.match(hold, /firstTypedAt && Date\.now\(\) - firstTypedAt >= MAX_HOLD_MS/);
  assert.match(hold, /markUndelivered\(/);
});

test('main takes readiness back when the page dies or reloads, and the page states it at the end of its script', () => {
  assert.match(main, /webContents\.on\('render-process-gone'[\s\S]{0,200}viewHealth\.markGone/);
  assert.match(main, /webContents\.on\('did-navigate', \(\) => viewHealth\.markGone/);
  assert.match(main, /ipcMain\.on\('shell:viewReady'/);
  const tail = app.slice(-4000);
  assert.match(tail, /window\.glassShell\.viewReady\(\)/, 'the page says it is ready in its last lines, after the intent handler exists');
});

test('a closed output never becomes an error dialog, and a test instance can neither show one nor outlive its test', () => {
  assert.match(main, /for \(const out of \[process\.stdout, process\.stderr\]\) out\?\.on\?\.\('error'/);
  const e2e = main.slice(main.indexOf('if (E2E_HIDDEN) {'), main.indexOf('if (E2E_HIDDEN) {') + 1400);
  assert.match(e2e, /dialog\.showErrorBox = /);
  assert.match(e2e, /process\.on\('uncaughtException'[^\n]*app\.exit\(70\)/);
  assert.match(e2e, /process\.ppid !== parent/);
  assert.match(e2e, /e2e-max-life-ms/);
});
