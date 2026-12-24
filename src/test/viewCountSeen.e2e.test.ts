/**
 * "Count this install?" on Next steps: closing that page is closing the question only when the question was in view. Measured
 * on a real App (appHarness.ts), closed by hand (requestClosePane) and then launched again on the same settings: a question
 * that was seen is asked once more only after 7 days (#425); one that was not is asked in its own tab at the next launch.
 *
 * The App's window is never shown here, and Chromium's answer for such a window is not one to lean on, so each case says
 * whether the page is hidden (document.hidden); what is on screen, scrolled away or covered is the page's own layout. The
 * home is that of someone done with setup: a framework, a vault, an account and a stand-in `claude` that does nothing. No case
 * presses "Count this install": nothing is sent.
 *
 * Needs the Electron binary and a display; skips and says why without them. AIOS_VIEW_E2E_STRICT=1 turns that skip into a
 * failure.
 */
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { electronBinary, launchApp, sleep, waitFor, type App, type Cdp } from './appHarness';

const STRICT = process.env.AIOS_VIEW_E2E_STRICT === '1';
const { bin, why } = electronBinary(STRICT);
const skip = !bin && !STRICT ? `skipped: ${why}` : false;

const recordFile = (root: string): string => path.join(root, 'ud', 'install-count.json');
const record = (root: string): string | null => { try { return fs.readFileSync(recordFile(root), 'utf8'); } catch { return null; } };
const has = (page: Cdp, key: string): Promise<boolean> => page.eval<boolean>(`[...panes.values()].some((p) => p.path === '${key}')`);
const ready = (page: Cdp): Promise<unknown> => waitFor('the page to finish its script', () => page.eval<boolean>('window.__workbenchOk === true && typeof openNextStepsTab === "function"').catch(() => false), 30_000);

/** Setup done, all made up: without it a launch stops at the Setup tab, and nothing is asked. The stand-in goes first on PATH
 *  in the login shell's own startup file, so a real claude is never the one found. */
function setupDone(home: string): void {
  const bin = path.join(home, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  for (const f of ['.profile', '.bash_profile', '.zprofile', '.zshrc']) fs.writeFileSync(path.join(home, f), 'export PATH="$HOME/.local/bin:$PATH"\n');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'someone@example.com' } }));
  fs.mkdirSync(path.join(home, 'aios', 'vault', '00 - notes'), { recursive: true });
  fs.writeFileSync(path.join(home, 'aios', 'CLAUDE.md'), '# A framework for a test\n');
}

/** Next steps opened, its two answers painted; in the page, `wrap` is its scroller and `ans` the row of answers. */
async function openNextSteps(app: App, hidden: boolean): Promise<Cdp> {
  const page = await app.page();
  await ready(page);
  await page.eval(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${hidden} }); 0`);
  assert.equal(await page.eval<boolean>('window.glassShell.readiness().then((r) => r.ready)'), true, 'the made-up home is one that is done with setup');
  await page.eval('openNextStepsTab(); 0');
  await waitFor('the two answers', () => page.eval<boolean>(`(() => {
    const p = [...panes.values()].find((q) => q.path === '::nextsteps'); if (!p) return false;
    window.ans = [...p.el.querySelectorAll('.step-acts')].find((a) => [...a.querySelectorAll('button')].some((b) => b.textContent === t('count.yes')));
    return !!window.ans && window.ans.querySelectorAll('button').length === 2; })()`), 60_000);
  /* away from the question, wherever this window's height leaves it */
  await page.eval(`(() => { const s = document.createElement('div'); s.style.height = '4000px'; ans.closest('section').before(s); })()`);
  return page;
}
const closeByHand = (page: Cdp): Promise<unknown> => page.eval(`requestClosePane([...panes.entries()].find(([, p]) => p.path === '::nextsteps')[0]).then(() => 0)`);

/** What the next launch does with the question. */
async function askedAtNextLaunch(root: string, keep = false): Promise<boolean> {
  const app = launchApp(bin!, { root, maxLifeMs: 110_000 });
  try {
    const page = await app.page();
    await ready(page);
    assert.equal(await page.eval<boolean>('PROFILE_WAS_EMPTY'), false, 'the second launch is on the first one\'s settings');
    assert.equal(await page.eval<boolean>('window.glassShell.readiness().then((r) => r.ready)'), true, 'setup is still done');
    const ask = await page.eval<boolean>('window.glassShell.countStatus().then((s) => s.ask)');
    if (ask) await waitFor('the Count tab to open by itself', () => has(page, '::count'), 20_000);
    else { await sleep(4_000); assert.equal(await has(page, '::count'), false, 'nothing to ask, but the Count tab opened'); }
    page.close();
    return ask;
  } finally { await app.stop(keep); }
}

async function run(hidden: boolean, act: (page: Cdp) => Promise<void>, want: { closed: boolean }): Promise<void> {
  assert.ok(bin, `strict mode, but ${why}`);
  const app = launchApp(bin!, { maxLifeMs: 170_000, before: setupDone });
  let kept = false;
  try {
    const page = await openNextSteps(app, hidden);
    await act(page);
    assert.equal(await has(page, '::count'), false, 'a first launch is asked on Next steps, not in the Count tab');
    await closeByHand(page);
    assert.equal(await has(page, '::nextsteps'), false, 'the page is closed either way');
    const version = (JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8')) as { version: string }).version;
    assert.equal(record(app.root), want.closed ? JSON.stringify({ asked: version, day: new Date().toISOString().slice(0, 10) }) : null, 'what closing Next steps left');
    /* the page's own settings reach the disk a moment after they are set */
    await sleep(1_000);
    page.close();
    await app.stop(true); kept = true;
    assert.equal(await askedAtNextLaunch(app.root, want.closed), !want.closed, 'asked again at the next launch');
    if (want.closed) {   // #425: the same record, eight days old
      const file = recordFile(app.root), rec = JSON.parse(fs.readFileSync(file, 'utf8')) as { day: string };
      fs.writeFileSync(file, JSON.stringify({ ...rec, day: new Date(Date.now() - 8 * 86_400_000).toISOString().slice(0, 10) }));
      assert.equal(await askedAtNextLaunch(app.root), true, 'asked once more after 7 days');
    }
  } finally { if (!kept) await app.stop(); fs.rmSync(app.root, { recursive: true, force: true }); }
}
const toAnswers = `ans.scrollIntoView({ block: 'center' }); 0`;

test('seen: the answers in view for more than a second, then Next steps closed: not asked again at the next launch', { skip, timeout: 300_000 }, () =>
  run(false, async (page) => { await page.eval(toAnswers); await sleep(2_500); }, { closed: true }));

test('not seen: Next steps open for a while, the question never scrolled to: nothing is written, and the Count tab asks at the next launch', { skip, timeout: 300_000 }, () =>
  run(false, async () => { await sleep(2_500); }, { closed: false }));

test('not seen: the question scrolled to in a window that is not visible: asked at the next launch', { skip, timeout: 300_000 }, () =>
  run(true, async (page) => { await page.eval(toAnswers); await sleep(2_500); }, { closed: false }));

test('not seen: only passed by, or covered: neither marks the question, and staying on it afterwards does', { skip, timeout: 120_000 }, async () => {
  assert.ok(bin, `strict mode, but ${why}`);
  const app = launchApp(bin!, { maxLifeMs: 110_000, before: setupDone });
  try {
    const page = await openNextSteps(app, false);
    const seen = (): Promise<boolean> => page.eval<boolean>(`[...panes.values()].find((p) => p.path === '::nextsteps').countSeen === true`);
    /* in view for half a second, away, and again: looks do not add up */
    await page.eval(`(async () => { const up = ans.closest('.tool').firstElementChild; for (let i = 0; i < 4; i++) { ans.scrollIntoView({ block: 'center' }); await new Promise((r) => setTimeout(r, 500)); up.scrollIntoView(); await new Promise((r) => setTimeout(r, 400)); } })()`);
    assert.equal(await seen(), false, 'passed by');
    await page.eval(`(() => { ans.scrollIntoView({ block: 'center' }); const c = document.createElement('div'); c.id = 'cover'; c.style.cssText = 'position:fixed;inset:0;z-index:2147483647'; document.body.appendChild(c); })()`);
    await sleep(2_000);
    assert.equal(await seen(), false, 'covered');
    await page.eval(`document.getElementById('cover').remove(); 0`);
    await waitFor('the question to count as seen', seen, 5_000);
    page.close();
  } finally { await app.stop(); }
});
