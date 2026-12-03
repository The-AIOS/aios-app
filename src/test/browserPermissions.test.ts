/**
 * The browser pane's permission policy is an allowlist: deny by default, grant only what a page needs to be read,
 * hand only https: and mailto: links to the OS. These run the real policy, and the installed handlers.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { browserPermissionAllowed, browserExternalAllowed, installBrowserPermissionPolicy, BROWSER_PARTITION, BROWSER_ALLOWED_PERMISSIONS } from '../main/webPermissions';

test('granted: fullscreen and clipboard writes; nothing else a page asks for', () => {
  for (const p of ['fullscreen', 'clipboard-sanitized-write']) assert.equal(browserPermissionAllowed(p), true, p);
  for (const p of ['clipboard-read', 'notifications', 'media', 'display-capture', 'geolocation', 'midi', 'midiSysex', 'hid', 'serial', 'usb',
    'pointerLock', 'keyboardLock', 'idle-detection', 'window-management', 'storage-access', 'top-level-storage-access', 'mediaKeySystem',
    'speaker-selection', 'fileSystem', 'unknown', 'a-permission-electron-adds-later']) {
    assert.equal(browserPermissionAllowed(p), false, `${p} is refused`);
  }
  assert.deepEqual([...BROWSER_ALLOWED_PERMISSIONS].sort(), ['clipboard-sanitized-write', 'fullscreen']);
});

test('a link handed to the OS: https: and mailto: only', () => {
  for (const u of ['https://example.com/x', 'mailto:someone@example.com']) {
    assert.equal(browserPermissionAllowed('openExternal', u), true, u);
  }
  for (const u of ['http://example.com', 'ssh://host', 'smb://host/share', 'zoommtg://zoom.us/join', 'vscode://file/x', 'search-ms:query=x',
    'file:///etc/hosts', 'javascript:alert(1)', 'obsidian://open', 'tel:123', 'not a url', '']) {
    assert.equal(browserPermissionAllowed('openExternal', u), false, `${u || '(empty)'} is refused`);
  }
  assert.equal(browserPermissionAllowed('openExternal'), false, 'no URL: refused');
  assert.equal(browserExternalAllowed('HTTPS://EXAMPLE.COM'), true, 'the scheme is compared as parsed');
});

test('the installed handlers decide by the same policy, the request path with the URL it would open', () => {
  let request: ((wc: unknown, p: string, cb: (ok: boolean) => void, d?: unknown) => void) | undefined;
  let check: ((wc: unknown, p: string) => boolean) | undefined;
  installBrowserPermissionPolicy({
    setPermissionRequestHandler: (h: unknown) => { request = h as typeof request; },
    setPermissionCheckHandler: (h: unknown) => { check = h as typeof check; },
  } as never);
  const ask = (p: string, d?: unknown) => { let got: boolean | undefined; request!(null, p, (ok) => { got = ok; }, d); return got; };
  assert.equal(ask('openExternal', { externalURL: 'smb://host/share' }), false);
  assert.equal(ask('openExternal', { externalURL: 'https://example.com' }), true);
  assert.equal(ask('clipboard-read', {}), false);
  assert.equal(ask('fullscreen', {}), true);
  assert.equal(check!(null, 'clipboard-read'), false);
  assert.equal(check!(null, 'openExternal'), false, 'the check path has no URL');
});

test('wiring: main installs it on the pane\'s own partition, the one the renderer uses', () => {
  const main = fs.readFileSync('src/main/main.ts', 'utf8');
  const general = main.indexOf('installWebPermissionPolicy(session.defaultSession);');
  const browser = main.indexOf('installBrowserPermissionPolicy(session.fromPartition(BROWSER_PARTITION));');
  assert.ok(general > 0 && browser > general, 'after the general policy, in whenReady, before any window');
  assert.ok(browser < main.indexOf('const win = createWindow();', general));
  assert.equal(BROWSER_PARTITION, 'persist:aios-browser');
  assert.match(fs.readFileSync('renderer/app.js', 'utf8'), /wv\.setAttribute\('partition', 'persist:aios-browser'\);/);
});

test('a <webview> attaches only on the browser partition with an http(s) page, with no preload, no Node, an isolated context and the sandbox', async () => {
  const { hardenWebviewAttach } = await import('../main/webPermissions');
  const prefs: Record<string, unknown> = { preload: 'file:///x/preload.js', preloadURL: 'file:///x/p.js', nodeIntegration: true,
    nodeIntegrationInSubFrames: true, nodeIntegrationInWorker: true, contextIsolation: false };
  assert.equal(hardenWebviewAttach(prefs, { partition: 'persist:aios-browser', src: 'https://example.com' }), true);
  assert.deepEqual(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false, contextIsolation: true, sandbox: true,
    webSecurity: true, allowRunningInsecureContent: false, webviewTag: false });
  for (const partition of [undefined, '', 'persist:other', 'aios-browser']) {
    assert.equal(hardenWebviewAttach({}, { partition, src: 'https://example.com' }), false, `partition ${String(partition)} is refused`);
  }
  assert.equal(hardenWebviewAttach({}, { partition: 'persist:aios-browser', src: 'http://example.com' }), true, 'http: loads (the URL bar upgrades bare names to https:)');
  for (const src of ['file:///etc/hosts', 'javascript:alert(1)', 'data:text/html,x', 'chrome://gpu', 'about:blank', '', undefined]) {
    assert.equal(hardenWebviewAttach({}, { partition: 'persist:aios-browser', src }), false, `src ${String(src)} is refused`);
  }
  const main = fs.readFileSync('src/main/main.ts', 'utf8');
  const on = main.indexOf("wc.on('will-attach-webview', (ev, webPreferences, params) => {");
  assert.ok(on > main.indexOf("app.on('web-contents-created'"), 'installed on every web contents');
  assert.match(main.slice(on, on + 300), /if \(!hardenWebviewAttach\(webPreferences as unknown as Record<string, unknown>, params as unknown as Record<string, unknown>\)\) ev\.preventDefault\(\);/,
    'and a refusal stops the attach');
});
