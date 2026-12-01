/**
 * On Linux the App offers an update's download and never downloads or installs one itself (#296).
 *
 * A Linux package in the feed (the AppImage and the deb alike) carries a checksum from the same release and no
 * signature, so nothing on the machine can tell a real update from a swapped one. Until the feed is signed, the App
 * checks, shows the version, and opens the releases page; the operator installs it as they installed the App.
 *
 * Three layers, each tested where it lives:
 * - the rule (`core/updateMode.ts`), executed;
 * - main (`main/updater.ts`): what it sets on electron-updater, what it emits, and that install refuses;
 * - the pill (`renderer/app.js`): executed against a fake DOM, so the guarantee is about what a click does.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { updateMode, RELEASES_LATEST_URL } from '../core/updateMode';

const updater = fs.readFileSync('src/main/updater.ts', 'utf8');
const app = fs.readFileSync('renderer/app.js', 'utf8');
const LOCALES = ['en', 'es', 'pt-br', 'el', 'fr'];

test('the rule: macOS and Windows install, Linux and anything else only offer', () => {
  assert.equal(updateMode('darwin'), 'install');
  assert.equal(updateMode('win32'), 'install');
  assert.equal(updateMode('linux'), 'offer');
  // An unknown platform gets the safe side: nothing installs that nothing on the machine checked.
  assert.equal(updateMode('freebsd'), 'offer');
  assert.equal(updateMode(''), 'offer');
});

test('the download page is a fixed address, never built from the feed', () => {
  assert.equal(RELEASES_LATEST_URL, 'https://github.com/The-AIOS/aios-app/releases/latest');
  const handler = /ipcMain\.handle\('updater:openDownload', [^\n]*\n/.exec(updater);
  assert.ok(handler, 'main must answer updater:openDownload');
  assert.match(handler![0], /shell\.openExternal\(RELEASES_LATEST_URL\)/, 'it opens the constant, and takes no argument');
  assert.doesNotMatch(handler![0], /\(_e|\(e,|version/, 'nothing from the renderer or the feed reaches the address');
});

test('main: in offer mode nothing downloads, nothing installs on quit, and the event is an offer', () => {
  assert.match(updater, /const mode = updateMode\(process\.platform\);/);
  assert.match(updater, /autoUpdater\.autoDownload = mode === 'install';/, 'no background download in offer mode');
  assert.match(updater, /autoUpdater\.autoInstallOnAppQuit = mode === 'install' && !ownQuit;/, 'no install on quit in offer mode');
  assert.match(updater, /autoUpdater\.on\('update-available', \(info\) => emit\(mode === 'offer' \? 'offer' : 'available'/);
  // The two places that could still install: the pill's handler and unattended mode both call `install`.
  const install = /const install = \(\): void => \{[\s\S]*?\n {2}\};/.exec(updater);
  assert.ok(install, 'install must be findable');
  assert.match(install![0], /if \(mode === 'offer'\) \{[^}]*return; \}/, 'install refuses in offer mode, before anything else');
  assert.ok(install![0].indexOf("mode === 'offer'") < install![0].indexOf('quitAndInstall'), 'the refusal comes before quitAndInstall');
  assert.match(updater, /ipcMain\.handle\('updater:quitAndInstall', install\);/);
  assert.match(updater, /unattended\.install = install;/);
  // The menu's check says which kind of update it found.
  assert.match(updater, /offer: updateMode\(process\.platform\) === 'offer'/);
});

/** The pill, executed: a fake DOM and a stubbed bridge that records what a click does. */
function pillHarness() {
  type El = { id: string; className: string; textContent: string; title: string; hidden: boolean; disabled: boolean;
    dataset: Record<string, string>; classList: { toggle: () => void }; handlers: Array<() => unknown>;
    addEventListener: (ev: string, fn: () => unknown) => void; appendChild: () => void; insertBefore: () => void };
  const created: El[] = [];
  const mk = (): El => {
    const el: El = { id: '', className: '', textContent: '', title: '', hidden: true, disabled: false, dataset: {},
      classList: { toggle: () => {} }, handlers: [],
      addEventListener: (ev, fn) => { if (ev === 'click') el.handlers.push(fn); }, appendChild: () => {}, insertBefore: () => {} };
    created.push(el);
    return el;
  };
  const acts = mk(); acts.id = 'dragacts';
  const document = { getElementById: (id: string) => created.find((e) => e.id === id) ?? null, createElement: mk };
  const calls = { install: 0, download: 0, confirm: 0 };
  const win = {
    confirm: () => { calls.confirm++; return true; },
    glassShell: { updaterInstall: async () => { calls.install++; }, updaterOpenDownload: async () => { calls.download++; } },
  };
  const t = (k: string, v?: Record<string, string>) => `${k}${v ? '|' + JSON.stringify(v) : ''}`;
  const m = /function showUpdatePill\(version, state = 'ready', pct = null\) \{[\s\S]*?\n\}/.exec(app);
  assert.ok(m, 'showUpdatePill must be findable');
  const show = new Function('document', 't', 'window', 'explainRelease', `${m![0]} return showUpdatePill;`)(
    document, t, win, () => {}) as (v: string, s: string) => void;
  const pill = () => document.getElementById('updPill') as El;
  const click = async () => { for (const h of pill().handlers) await h(); };
  return { show, pill, click, calls };
}

test('the pill: an offer is clickable, opens the download page, and never installs or asks to restart', async () => {
  const { show, pill, click, calls } = pillHarness();
  show('0.18.2', 'offer');
  assert.equal(pill().hidden, false);
  assert.equal(pill().disabled, false, 'an offer is the call to action, so it is clickable');
  assert.equal(pill().textContent, 'update.pillOffer');
  assert.match(pill().title, /update\.tipOffer\|.*0\.18\.2/);
  await click();
  assert.deepEqual(calls, { install: 0, download: 1, confirm: 0 });
});

test('the pill: a ready update on macOS and Windows still installs after the question, as before', async () => {
  const { show, click, calls } = pillHarness();
  show('0.18.2', 'ready');
  await click();
  assert.deepEqual(calls, { install: 1, download: 0, confirm: 1 });
});

test("the renderer routes main's offer to the pill, and the menu's check says it is an offer", () => {
  const handler = /window\.glassShell\.onUpdater\(\(\{ channel, payload \}\) => \{[\s\S]*?\n {2}\}\);/.exec(app);
  assert.ok(handler);
  assert.match(handler![0], /channel === 'offer'\) showUpdatePill\(\(payload \|\| \{\}\)\.version, 'offer'\)/);
  assert.match(app, /toast\(t\(r\.offer \? 'update\.foundOffer' : 'update\.found', \{ version: r\.version \}\)\)/);
  const preload = fs.readFileSync('src/preload/preload.ts', 'utf8');
  assert.match(preload, /updaterOpenDownload: \(\): Promise<unknown> => ipcRenderer\.invoke\('updater:openDownload'\)/);
});

test('every locale says it, and the offer label is never wider than the install label', () => {
  for (const loc of LOCALES) {
    const d = JSON.parse(fs.readFileSync(`src/i18n/locales/${loc}.json`, 'utf8')) as Record<string, string>;
    for (const k of ['update.pillOffer', 'update.tipOffer', 'update.foundOffer']) assert.ok(d[k], `${loc} is missing ${k}`);
    assert.match(d['update.tipOffer'], /\{version\}/, `${loc}: the tip names the version`);
    assert.match(d['update.foundOffer'], /\{version\}/, `${loc}: the toast names the version`);
    assert.match(d['update.tipOffer'], /Linux/, `${loc}: the tip says why (Linux)`);
    assert.ok([...d['update.pillOffer']].length <= [...d['update.pill']].length, `${loc}: the offer label fits where the install label does`);
  }
});
