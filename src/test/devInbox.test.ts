/**
 * #283: a dev copy of the App never claims from the real spawn inbox.
 *
 * Measured: a dev build run beside the installed App (`electron . --user-data-dir=…`) watched `~/.aios/spawn-inbox`, claimed a
 * send addressed to a live session and held it until the dev copy was closed, and rewrote the inbox README's contract stamp.
 * This EXECUTES the real `inboxDir()` from src/main/commandBus.ts with Electron stubbed, packaged and not.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as os from 'node:os';
import * as path from 'node:path';

const REAL = path.join(os.homedir(), '.aios', 'spawn-inbox');
const USER_DATA = path.join(os.tmpdir(), 'aios-dev-userdata-283');

function inboxDirWith(isPackaged: boolean, busDir?: string): string {
  const Module = require('module') as { _load(r: string, p: unknown, m: boolean): unknown; _cache: Record<string, unknown> };
  const noop = () => { /* stub */ };
  const electron = {   // the stub killGuard.integration.test.ts uses, with isPackaged and userData chosen per case
    app: { isPackaged, getPath: (k: string) => (k === 'userData' ? USER_DATA : os.tmpdir()), getVersion: () => '0.0.0-test', on: noop, whenReady: () => Promise.resolve() },
    ipcMain: { on: noop, handle: noop, removeHandler: noop },
    BrowserWindow: { getAllWindows: () => [], fromWebContents: () => undefined },
    Notification: Object.assign(class { on() { return this; } show() { /* */ } }, { isSupported: () => false }),
    nativeImage: { createFromDataURL: () => ({}) },
  };
  const origLoad = Module._load;
  const before = process.env.AIOS_BUS_DIR;
  if (busDir === undefined) delete process.env.AIOS_BUS_DIR; else process.env.AIOS_BUS_DIR = busDir;
  Module._load = function (this: unknown, r: string, p: unknown, m: boolean) { return r === 'electron' ? electron : origLoad.call(this, r, p, m); } as typeof Module._load;
  try {
    const file = require.resolve('../main/commandBus');
    delete require.cache[file];   // a fresh module per case: the stubbed `app` is read when it loads
    return (require(file) as { inboxDir: () => string }).inboxDir();
  } finally {
    Module._load = origLoad;
    if (before === undefined) delete process.env.AIOS_BUS_DIR; else process.env.AIOS_BUS_DIR = before;
  }
}

test('a dev build watches its own inbox under its user data, never ~/.aios/spawn-inbox', () => {
  const dir = inboxDirWith(false);
  assert.notEqual(dir, REAL);
  assert.equal(dir, path.join(USER_DATA, 'spawn-inbox'));
});

test('a dev build with AIOS_BUS_DIR watches that folder, as before', () => {
  assert.equal(inboxDirWith(false, '/tmp/aios-bus-283'), path.resolve('/tmp/aios-bus-283'));
});

test('AIOS_BUS_DIR=~/… means the home folder, on every platform', () => {
  assert.equal(inboxDirWith(false, '~/.aios/spawn-inbox'), REAL, 'the documented opt-back-in reaches the real inbox');
  const win = inboxDirWith(false, '~\\.aios\\spawn-inbox');
  assert.equal(win, path.resolve(path.join(os.homedir(), '\\.aios\\spawn-inbox')), 'a Windows spelling: under the home folder');
  if (process.platform === 'win32') assert.equal(win, REAL, 'and on Windows it is the real inbox');
  assert.equal(inboxDirWith(false, '~other/x'), path.resolve('~other/x'), 'only ~ alone or ~ followed by a separator');
});

test('a packaged App always watches the real inbox, and AIOS_BUS_DIR cannot divert it', () => {
  assert.equal(inboxDirWith(true), REAL);
  assert.equal(inboxDirWith(true, '/tmp/aios-bus-283'), REAL);
});
