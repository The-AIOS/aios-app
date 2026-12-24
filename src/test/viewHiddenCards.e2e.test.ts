/**
 * #469: a sidebar card switched off in Settings stays off, after its content is refreshed and after the App is started again.
 * Measured on a real App (appHarness.ts), for every card of the page, each with something to show: a card that is empty
 * hides by itself and would prove nothing.
 *
 * Needs the Electron binary and a display; skips and says why without them. AIOS_VIEW_E2E_STRICT=1 turns that skip into a
 * failure.
 */
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { electronBinary, launchApp, waitFor, type App, type Cdp } from './appHarness';

const STRICT = process.env.AIOS_VIEW_E2E_STRICT === '1';
const { bin, why } = electronBinary(STRICT);
const skip = !bin && !STRICT ? `skipped: ${why}` : false;

/** The App's page, its script done and its first state in. */
async function open(app: App): Promise<Cdp> {
  const page = await app.page();
  await waitFor('the page and its first state', () => page.eval<boolean>('window.__workbenchOk === true && !!pulse.lastState').catch(() => false), 60_000);
  return page;
}

/** Refresh every card, with content for the three that hide when they have none; then the ids on screen. */
async function refreshed(page: Cdp): Promise<string[]> {
  await waitFor('no check already running', () => page.eval<boolean>('!healthChecking && !connChecking'), 60_000);
  return page.eval<string[]>(`(async () => {
    renderPulse({ ...pulse.lastState, type: 'state',
      learnings: [{ title: 'A lesson', source: 'notes', date: '', file: '', line: 1 }],
      outputs: [{ name: 'report.md', group: 'reports', path: '' }],
      suggestions: [{ raw: 'a', task: 'Tidy the notes', agent: 'editor' }] });
    await Promise.all([refreshHealth(), refreshConnectors(), refreshBoards()]);
    return [...document.querySelectorAll('#panel > .pcard')].filter((c) => c.offsetHeight > 0).map((c) => c.id);
  })()`);
}

test('every card switched off in Settings stays off after a refresh, and after a restart', { skip, timeout: 170_000 }, async () => {
  assert.ok(bin, `strict mode, but ${why}`);
  const cards = [...fs.readFileSync(path.resolve(__dirname, '..', '..', 'renderer', 'index.html'), 'utf8').matchAll(/id="(p\w+)" class="pcard"/g)].map((m) => m[1]);
  assert.ok(cards.length >= 12, `the page's cards: ${cards.join(' ')}`);
  let app = launchApp(bin!, { before: (home) => {   // the App keeps its settings in the framework's folder: a made-up one
    fs.mkdirSync(path.join(home, 'aios', 'vault', '00 - notes'), { recursive: true });
    fs.writeFileSync(path.join(home, 'aios', 'CLAUDE.md'), '# A framework for a test\n');
  } });
  try {
    let page = await open(app);
    assert.deepEqual((await refreshed(page)).filter((id) => cards.includes(id)).sort(), [...cards].sort(), 'each has something to show');
    // what the Settings row does with the ticks taken out
    await page.eval(`window.glassShell.setSetting('hiddenCards', ${JSON.stringify(cards)}).then(() => { applyHiddenCards(${JSON.stringify(cards)}); return 0; })`);
    assert.deepEqual((await refreshed(page)).filter((id) => cards.includes(id)), [], 'off after a refresh');
    page.close();
    await app.stop(true);
    app = launchApp(bin!, { root: app.root });
    page = await open(app);
    assert.deepEqual((await refreshed(page)).filter((id) => cards.includes(id)), [], 'off after a restart, and a refresh there');
    // back on: one card, and only that one
    await page.eval(`applyHiddenCards(${JSON.stringify(cards.filter((c) => c !== 'pConnectors'))}); 0`);
    assert.deepEqual((await refreshed(page)).filter((id) => cards.includes(id)), ['pConnectors']);
    page.close();
  } finally { await app.stop(); }
});
