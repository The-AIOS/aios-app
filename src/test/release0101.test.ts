/**
 * 0.10.1 — the two fixes that ride with the contributor PRs (#40 microphone entitlement, #39
 * reveal + fs:read gate).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { webPermissionAllowed, DENIED_WEB_PERMISSIONS } from '../main/webPermissions';

test('web content cannot use the microphone, camera or screen, now that the App may reach them (#40)', () => {
  for (const p of ['media', 'display-capture', 'geolocation', 'hid', 'serial', 'usb', 'midiSysex'])
    assert.equal(webPermissionAllowed(p), false, `${p} is denied to web content`);
  for (const p of ['clipboard-sanitized-write', 'fullscreen', 'notifications'])
    assert.equal(webPermissionAllowed(p), true, `${p} keeps Electron's behaviour — the interface relies on it`);
  assert.ok(DENIED_WEB_PERMISSIONS.has('media'));
});

test('the policy is installed on the default session AND every session created later (browser panes)', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'main.ts'), 'utf8');
  assert.match(main, /app\.on\('session-created', \(s\) => installWebPermissionPolicy\(s\)\);/);
  assert.match(main, /installWebPermissionPolicy\(session\.defaultSession\);/);
  const pol = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'webPermissions.ts'), 'utf8');
  assert.match(pol, /setPermissionRequestHandler/, 'the prompted path');
  assert.match(pol, /setPermissionCheckHandler/, 'and the synchronous check path');
});

const app = fs.readFileSync('renderer/app.js', 'utf8');
const dpSrc = /function droppedPaths\(ev\) \{[\s\S]*?\n\}/.exec(app)![0];

test('a drop says where its paths came from; only real desktop files are "files"', () => {
  const run = new Function('ev', 'window', 'fileUrlToPath', `${dpSrc}; return droppedPaths(ev);`) as
    (ev: object, w: object, f: (u: string) => string) => string[] & { source?: string };
  const win = { glassShell: { pathForFile: (f: { p: string }) => f.p } };
  const id = (u: string) => u;
  const dt = (data: Record<string, string>, files: object[] = []) => ({ dataTransfer: { getData: (k: string) => data[k] || '', files } });
  assert.equal(run(dt({}, [{ p: '/Users/x/Desktop/a.png' }]), win, id).source, 'files');
  assert.equal(run(dt({ 'text/plain': 'hello world' }), win, id).source, 'text', 'dropped TEXT is not a file');
  assert.equal(run(dt({ 'text/uri-list': 'https://x.com/a.png' }), win, id).source, 'text', 'a browser link or image URL is not a file');
  assert.equal(run(dt({ 'application/x-aios-path': '/v/n.md' }), win, id).source, 'own');
});

test('the editor zone: text is one message, a Finder file is granted and shown, a Finder folder is added', () => {
  assert.match(app, /if \(source === 'text'\) \{[\s\S]{0,300}toast\(t\('drop\.textNotFile'\)\); return; \}/, 'dropped text → one toast, not one per line');
  assert.match(app, /if \(source === 'files'\) \{[\s\S]{0,400}addFolderPath\(dropped\)[\s\S]{0,900}grantDroppedFiles/, 'folders still become workspace folders; files are granted');
  assert.match(app, /void onPath\(paths, draggedIsDir\(ev\), \{ \.\.\.opts, source: paths\.source, files: paths\.files \}\);/);
});

/* #44 — the setup terminal skips the user's PowerShell profile; every other terminal is unchanged. */
import { shellArgs } from '../main/shellArgs';
test('#44: only setup terminals start PowerShell with -NoProfile; macOS/Linux and ordinary terminals unchanged', () => {
  assert.deepEqual(shellArgs('powershell.exe', 'win32', true), ['-NoLogo', '-NoProfile'], 'setup on Windows');
  assert.deepEqual(shellArgs('powershell.exe', 'win32', false), ['-NoLogo'], 'an ordinary Windows terminal still loads the profile');
  assert.deepEqual(shellArgs('pwsh', 'win32', true), ['-NoLogo', '-NoProfile']);
  assert.deepEqual(shellArgs('C:\\Windows\\System32\\cmd.exe', 'win32', true), [], 'cmd.exe takes no such flag');
  assert.deepEqual(shellArgs('/bin/zsh', 'darwin', true), ['-l'], 'macOS keeps its login shell, setup or not');
  assert.deepEqual(shellArgs('/bin/bash', 'linux', false), ['-l']);
  assert.match(app, /bypassReady: true, noProfile: true \}\);/, 'the setup fix panes ask for it');
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'main.ts'), 'utf8');
  assert.match(main, /pty\.spawn\(shell, held\?\.args \?\? loginArgs\(shell, !!opts\.noProfile\),/);
});

test('EVERY command-bus path that opens a terminal does it in the background (#47) — a fresh spawn included', () => {
  const bus = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'commandBus.ts'), 'utf8');
  const emits = [...bus.matchAll(/emit\(win\(\), 'terminal', \{([^}]*)\}\)/g)].map((m) => m[1]);
  assert.ok(emits.length >= 2, `found ${emits.length} terminal emits — the extractor is broken`);
  for (const e of emits) assert.match(e, /background: true/, `a bus terminal emit without background: { ${e} }`);
});

test('choosing a tab and staying 1s clears its bold, without waiting out the pulse', () => {
  const sa = /function setActive\(id\) \{[\s\S]*?\n\}/.exec(app)![0];
  assert.match(sa, /if \(p\.unseen\) \{[\s\S]{0,300}setTimeout\([\s\S]{0,200}if \(active\[zoneOf\(p\)\] !== id \|\| document\.hidden\) return;[\s\S]{0,200}p\.unseen = false;/,
    'cleared only if the tab is still the active one when the second is up (a flick past it does not count)');
  assert.match(app, /const UNSEEN_CLEAR_ON_CHOOSE_MS = 1000;/);
});

test('the + menu: sessions first (new, then resume), a divider, then the other kinds of tab', () => {
  const menu = /function newTabMenu\(\) \{[\s\S]*?\n\}/.exec(app)![0];
  const at = (re: RegExp) => menu.search(re);
  const order = [at(/newtab\.session/), at(/newtab\.resume/), at(/sep\.className = 'lsep'/), at(/newtab\.terminal/), at(/newtab\.file/), at(/newtab\.browser/)];
  assert.ok(order.every((i) => i >= 0), `every entry present: ${order}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'in that order');
  assert.match(menu, /batchResume\(\)/, 'Resume is the same picker as the panel button');
});

test('hovering a row in a picker never scrolls the list (the bump on the way to "Resume selected")', () => {
  const hovers = app.match(/r\.addEventListener\('mousemove', \(\) => \{ if \(sel !== idx\) \{ sel = idx; HOVER_PAINT = true; try \{ paint\(\); \} finally \{ HOVER_PAINT = false; \} \} \}\);/g) || [];
  assert.ok(hovers.length >= 3, `every picker's hover is flagged (found ${hovers.length})`);
  assert.doesNotMatch(app, /if \(on\) on\.scrollIntoView\(\{ block: 'nearest' \}\);/, 'no picker scrolls on a hover repaint');
});

test('"Full release notes" always opens the releases list', () => {
  assert.match(app, /openExternal\('https:\/\/github\.com\/The-AIOS\/aios-app\/releases'\)\);/);
  assert.doesNotMatch(app, /releases\/tag\/v' \+ v/);
});
