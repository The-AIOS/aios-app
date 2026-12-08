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
import * as path from 'node:path';
import { updateMode, applyUpdateMode, offerUrl, RELEASES_LATEST_URL } from '../core/updateMode';
import { ownsQuitInstall } from '../core/updaterLog';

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

test('the download page is built here from the repository and a plain version; nothing else from the feed enters it', () => {
  assert.equal(offerUrl('0.18.2'), 'https://github.com/The-AIOS/aios-app/releases/tag/v0.18.2');
  assert.equal(RELEASES_LATEST_URL, 'https://github.com/The-AIOS/aios-app/releases/latest');
  for (const bad of ['', '0.18.2-beta.1', '0.18.2/../../evil', 'https://evil.example/x', '0.18.2?x=1', ' 0.18', '1.2.3.4', 42, null, undefined]) {
    assert.equal(offerUrl(bad), RELEASES_LATEST_URL, `${JSON.stringify(bad)} never reaches the address`);
  }
  const handler = /ipcMain\.handle\('updater:openDownload', \(\) => \{[\s\S]*?\n {2}\}\);/.exec(updater);
  assert.ok(handler, 'main answers updater:openDownload, taking nothing from the renderer');
  assert.match(handler![0], /const url = offerUrl\(offered\.version\);/, 'from the version main itself was offered');
  assert.match(handler![0], /if \(!\/\^https:\\\/\\\/\/\.test\(url\)\) return false;/, 'https only');
  assert.match(handler![0], /shell\.openExternal\(url\)/);
  assert.match(updater, /if \(mode === 'offer'\) offered\.version = String\(info\.version \|\| ''\);/);
});

test('main: in offer mode nothing downloads, nothing installs on quit, and the event is an offer', () => {
  assert.match(updater, /const mode = applyUpdateMode\(autoUpdater, process\.platform, ownQuit\);/, 'the switches come from the platform');
  assert.match(updater, /emit\(mode === 'offer' \? 'offer' : 'available', \{ version: info\.version \}\)/);
  assert.doesNotMatch(updater, /autoUpdater\.(autoDownload|autoInstallOnAppQuit)\s*=/, 'no other line sets the switches');
  assert.doesNotMatch(updater, /APPIMAGE|package-type|DebUpdater|AppImageUpdater/, 'the gate is the platform, never the package type');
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

test('applyUpdateMode sets both switches: offer turns both off, install keeps the library quit-install only where ours is absent', () => {
  const u = () => ({ autoDownload: true, autoInstallOnAppQuit: true });
  const linux = u(); assert.equal(applyUpdateMode(linux, 'linux', false), 'offer');
  assert.deepEqual(linux, { autoDownload: false, autoInstallOnAppQuit: false });
  const mac = u(); assert.equal(applyUpdateMode(mac, 'darwin', false), 'install');
  assert.deepEqual(mac, { autoDownload: true, autoInstallOnAppQuit: true });
  const win = u(); assert.equal(applyUpdateMode(win, 'win32', true), 'install');
  assert.deepEqual(win, { autoDownload: true, autoInstallOnAppQuit: false }, 'Windows installs on quit through its own handler');
});

/* electron-updater's own Linux updaters, run through its own checkForUpdates with only the feed's answer stubbed.
   main.js picks one by resources/package-type: deb → DebUpdater, rpm → RpmUpdater, pacman → PacmanUpdater, anything
   else or none → AppImageUpdater. Each one, configured the way updater.ts configures it on Linux, must report the
   update and never download it, never register a quit-time install, and never install. */
const EU = path.dirname(require.resolve('electron-updater/out/main.js'));
const PICKS: Array<[string, string]> = [['AppImage', 'AppImageUpdater'], ['deb', 'DebUpdater'], ['rpm', 'RpmUpdater'], ['pacman', 'PacmanUpdater'], ['(none)', 'AppImageUpdater']];

test("the package-type table matches electron-updater's own selection", () => {
  const main = fs.readFileSync(path.join(EU, 'main.js'), 'utf8');
  for (const [type, cls] of PICKS.filter(([t]) => ['deb', 'rpm', 'pacman'].includes(t))) {
    assert.match(main, new RegExp(`case "${type}":\\s*_autoUpdater = new \\(require\\("\\./${cls}"\\)\\.${cls}\\)\\(\\);`));
  }
  assert.match(main, /else \{\s*_autoUpdater = new \(require\("\.\/AppImageUpdater"\)\.AppImageUpdater\)\(\);/, 'the default on Linux, with no package type');
});

async function runLinuxUpdater(cls: string, platform: string) {
  const quitHandlers: unknown[] = [];
  const app = {
    version: '0.18.2', name: 'AIOS', isPackaged: true, appUpdateConfigPath: '/nonexistent/app-update.yml',
    userDataPath: '/nonexistent', baseCachePath: '/nonexistent',
    whenReady: async () => {}, relaunch: () => {}, quit: () => {}, onQuit: (h: unknown) => { quitHandlers.push(h); },
  };
  const Klass = require(path.join(EU, `${cls}.js`))[cls];
  const u = new Klass(null, app);
  u.logger = null;
  u.forceDevUpdateConfig = true;   // active whether or not APPIMAGE is set: the gate must hold on its own
  const calls = { download: 0, quitAndInstall: 0, install: 0, doInstall: 0 };
  u.downloadUpdate = () => { calls.download++; return Promise.resolve([]); };
  u.quitAndInstall = () => { calls.quitAndInstall++; };
  u.install = () => { calls.install++; return true; };
  u.doInstall = () => { calls.doInstall++; return true; };
  const files = [{ url: 'AIOS-x86_64.AppImage', sha512: 'a', size: 1 }, { url: 'AIOS-amd64.deb', sha512: 'b', size: 1 }];
  u.getUpdateInfoAndProvider = async () => ({ info: { version: '9.9.9', files, path: files[0].url, sha512: 'a', releaseDate: '2026-12-04T00:00:00Z' }, provider: {} });
  const offered: string[] = [];
  u.on('update-available', (i: { version: string }) => offered.push(i.version));
  applyUpdateMode(u, platform, ownsQuitInstall(platform));
  const r = await u.checkForUpdates();
  return { r, calls, offered, quitHandlers, u };
}

for (const [type, cls] of PICKS) {
  test(`Linux, package type ${type} (${cls}): the update is offered, never downloaded, never installed`, async () => {
    const { r, calls, offered, quitHandlers, u } = await runLinuxUpdater(cls, 'linux');
    assert.deepEqual(offered, ['9.9.9'], 'the update is reported, so the pill can offer it');
    assert.equal(r.isUpdateAvailable, true);
    assert.equal(r.downloadPromise, null, 'nothing downloads');
    assert.deepEqual(calls, { download: 0, quitAndInstall: 0, install: 0, doInstall: 0 });
    assert.equal(quitHandlers.length, 0, 'no install is registered for the quit');
    assert.equal(u.autoInstallOnAppQuit, false);
  });
}

test('control: the same harness sees the download when the platform installs (the gate reverted reads like this)', async () => {
  const { r, calls } = await runLinuxUpdater('DebUpdater', 'darwin');
  assert.ok(r.downloadPromise, 'with install mode the library downloads');
  assert.equal(calls.download, 1);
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
  const m = /function showUpdatePill\(version, state = 'ready', pct = null, unchecked = false\) \{[\s\S]*?\n\}/.exec(app);
  assert.ok(m, 'showUpdatePill must be findable');
  const show = new Function('document', 't', 'window', 'explainRelease', `${m![0]} return showUpdatePill;`)(
    document, t, win, () => {}) as (v: string, s: string, pct?: number | null, unchecked?: boolean) => void;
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

test('the pill: a Windows update nobody could check (#318) is the same offer, with its own tip', async () => {
  const { show, pill, click, calls } = pillHarness();
  show('0.18.3', 'offer', null, true);
  assert.equal(pill().disabled, false);
  assert.equal(pill().textContent, 'update.pillOffer');
  assert.match(pill().title, /update\.tipUnchecked\|.*0\.18\.3/);
  await click();
  assert.deepEqual(calls, { install: 0, download: 1, confirm: 0 }, 'it opens the release page; nothing installs');
  show('0.18.3', 'offer');
  assert.match(pill().title, /update\.tipOffer\|/, 'a plain offer keeps the Linux tip');
});

test("the renderer routes main's offer to the pill, and the menu's check says it is an offer", () => {
  const handler = /window\.glassShell\.onUpdater\(\(\{ channel, payload \}\) => \{[\s\S]*?\n {2}\}\);/.exec(app);
  assert.ok(handler);
  assert.match(handler![0], /channel === 'offer'\) showUpdatePill\(\(payload \|\| \{\}\)\.version, 'offer', null, \(payload \|\| \{\}\)\.unchecked === true\)/);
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
