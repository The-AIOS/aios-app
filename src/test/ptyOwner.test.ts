/**
 * #163, step 1: each terminal belongs to the window that opened it.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PtyOwners } from '../core/ptyOwner';

const ROOT = path.join(__dirname, '..', '..');
const main = () => fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.ts'), 'utf8');

test('a terminal answers only the window that opened it, and only while main holds it', () => {
  const o = new PtyOwners();
  o.claim(1, 10); o.claim(2, 10); o.claim(3, 20);
  assert.equal(o.owns(1, 10), true);
  assert.equal(o.owns(3, 10), false, 'another window\'s terminal');
  assert.equal(o.owns(9, 10), false, 'an id main never made');
  for (const bad of ['1', 1.5, NaN, null, undefined, { id: 1 }]) assert.equal(o.owns(bad, 10), false, String(bad));
  assert.deepEqual([...o.ownedBy(10)].sort(), [1, 2]);
  o.release(1);
  assert.equal(o.owns(1, 10), false, 'gone once it ended or was killed');
});

test('a refusal is logged once a minute per action and terminal, so keystrokes cannot flood the log', () => {
  const o = new PtyOwners();
  assert.equal(o.shouldLog('write', 7, 1000), true);
  assert.equal(o.shouldLog('write', 7, 30_000), false);
  assert.equal(o.shouldLog('resize', 7, 30_000), true, 'another action');
  assert.equal(o.shouldLog('write', 8, 30_000), true, 'another terminal');
  assert.equal(o.shouldLog('write', 7, 61_001), true, 'a minute later');
});

test('main: spawn records the owner; write, resize, kill, run and record check it first; recovery reads back only its own', () => {
  const m = main();
  assert.match(m, /ptys\.set\(id, p\);\n\s+ptyOwners\.claim\(id, e\.sender\.id\);/);
  assert.match(m, /ipcMain\.on\('pty:write', \(e, \{ id, data \}: \{ id: number; data: string \}\) => \{ if \(ownsPty\(e, id, 'write'\)\) ptys\.get\(id\)\?\.write\(data\); \}\);/);
  assert.match(m, /ipcMain\.on\('pty:resize', \(e, [^\n]*\n\s+if \(!ownsPty\(e, id, 'resize'\)\) return;/);
  assert.match(m, /ipcMain\.on\('pty:kill', \(e, \{ id \}: \{ id: number \}\) => \{ if \(!ownsPty\(e, id, 'kill'\)\) return;/);
  assert.match(m, /ipcMain\.handle\('pty:run', \(e, [^\n]*\n\s+if \(!ownsPty\(e, id, 'run'\)\) return false;/);
  assert.match(m, /ipcMain\.handle\('pty:record', \(e, [^\n]*\n\s+if \(!ownsPty\(e, id, 'record'\)\) return \{ file: '' \};/);
  assert.match(m, /ipcMain\.handle\('pty:live', \(e\) => \[\.\.\.ptys\]\.filter\(\(\[id\]\) => ptyOwners\.owns\(id, e\.sender\.id\)\)/);
  assert.match(m, /p\.onExit\(\(\{ exitCode \}\) => \{ endRecording\(id, 'exit'\); ptys\.delete\(id\); ptyOwners\.release\(id\);/);
  // no pty action reads its id straight into the map without the check
  assert.doesNotMatch(m, /ipcMain\.on\('pty:(write|resize|kill)', \(_e,/);
  // a page that recovers is the same webContents reloaded, so it still owns its terminals
  assert.match(fs.readFileSync(path.join(ROOT, 'src', 'main', 'viewRecovery.ts'), 'utf8'), /win\.webContents\.reload\(\);/);
});
