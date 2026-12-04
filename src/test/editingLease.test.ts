/** The editing lease (RFC live-preview § 4.5): contract 1, shared id vectors, refresh throttle, release. */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { leaseId, holdLease, releaseLease, releaseAll, createSenderLeases, isLeaseLive, leaseDir } from '../main/editingLease';

let dir = '';
let work = '';
beforeEach(() => {
  releaseAll();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-'));
  work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lease-notes-')));
  process.env.AIOS_EDITING_DIR = dir;
});
const read = (id: string) => JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8'));
const note = (n = 'Note.md') => { const f = path.join(work, n); fs.writeFileSync(f, 'x'); return f; };

test('the id is the first 16 hex of SHA-256 of the real path, lowercased on macOS and Windows', () => {
  assert.equal(leaseId('/Users/Test/aios/Note.md', 'darwin'), 'ee58c8d72f58c8c9');
  assert.equal(leaseId('/home/test/aios/Note.md', 'linux'), '1cb210784e7f85f1');
  assert.equal(leaseId('C:\\Aios\\Note.md', 'win32'), leaseId('c:\\aios\\note.md', 'win32'));
  assert.notEqual(leaseId('/home/Test/a.md', 'linux'), leaseId('/home/test/a.md', 'linux'));
  assert.equal(leaseDir(), dir);
});

test('a name with accents gets one id whichever Unicode form it arrives in', () => {
  const nfc = '/Users/Test/aios/Reflexi\u00f3n.md'.normalize('NFC');
  const nfd = nfc.normalize('NFD');
  assert.notEqual(nfc, nfd, 'the two forms must differ as strings for this test to mean anything');
  assert.equal(leaseId(nfc, 'darwin'), 'd83d2b3125c95a8a');
  assert.equal(leaseId(nfd, 'darwin'), 'd83d2b3125c95a8a');
  assert.notEqual(leaseId(nfc, 'linux'), leaseId(nfd, 'linux'), 'Linux file names are bytes; no normalisation there');
  assert.equal(leaseId('/Users/Test/aios/Note.md', 'darwin'), 'ee58c8d72f58c8c9');
  assert.equal(leaseId('/home/test/aios/Note.md', 'linux'), '1cb210784e7f85f1');
});

test('a symlinked path and its target give one lease file', () => {
  const f = note();
  const link = path.join(work, 'link.md');
  fs.symlinkSync(f, link);
  holdLease(link, 10_000);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.json')), [`${leaseId(f)}.json`]);
  releaseLease(f);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.json')), []);
});

test('holding writes a contract-1 lease with until 3 s ahead', () => {
  const f = note();
  holdLease(f, 50_000);
  assert.deepEqual(read(leaseId(f)), { contract: 1, path: f, pid: process.pid, until: 53_000 });
});

test('refresh is at most once a second', () => {
  const f = note();
  holdLease(f, 100_000);
  holdLease(f, 100_500);
  assert.equal(read(leaseId(f)).until, 103_000);
  holdLease(f, 101_000);
  assert.equal(read(leaseId(f)).until, 104_000);
});

test('release removes it; releaseAll removes only this process\'s leases', () => {
  const a = note('a.md'); const b = note('b.md');
  holdLease(a, 1000); holdLease(b, 1000);
  const other = path.join(dir, 'ffffffffffffffff.json');
  fs.writeFileSync(other, JSON.stringify({ contract: 1, path: '/x', pid: 1, until: 9e12 }));
  releaseLease(a);
  assert.ok(!fs.existsSync(path.join(dir, `${leaseId(a)}.json`)));
  assert.ok(fs.existsSync(path.join(dir, `${leaseId(b)}.json`)));
  releaseAll();
  assert.ok(!fs.existsSync(path.join(dir, `${leaseId(b)}.json`)));
  assert.ok(fs.existsSync(other));
});

test('releasing a path this process did not write leaves that lease alone', () => {
  const f = note();
  const other = path.join(dir, `${leaseId(f)}.json`);
  fs.writeFileSync(other, JSON.stringify({ contract: 1, path: f, pid: 1, until: 9e12 }));
  releaseLease(f);
  assert.ok(fs.existsSync(other));
});

test('a closed window releases only its own paths; a shared path waits for its last holder', () => {
  const s = createSenderLeases();
  s.hold(1, '/a'); s.hold(1, '/shared'); s.hold(2, '/b'); s.hold(2, '/shared');
  assert.deepEqual(s.drop(1), ['/a']);
  assert.equal(s.release(2, '/b'), true);
  assert.equal(s.release(2, '/shared'), true);
  assert.deepEqual(s.drop(2), []);
  s.hold(3, '/c');
  assert.equal(s.release(4, '/c'), false, 'a window that never held it does not release another\'s');
});

test('a dead pid or a passed until is void', () => {
  const alive = (pid: number) => pid === 42;
  assert.equal(isLeaseLive({ pid: 42, until: 2000 }, 1000, alive), true);
  assert.equal(isLeaseLive({ pid: 43, until: 2000 }, 1000, alive), false);
  assert.equal(isLeaseLive({ pid: 42, until: 1000 }, 1000, alive), false);
});

test('the README carries the contract stamp', () => {
  holdLease(note(), 1000);
  assert.match(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), /<!-- aios-editing: contract 1 -->/);
  assert.match(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), /normalised to NFC and lowercased first on macOS and Windows/);
});

test('holding never throws, even when the folder cannot be made', () => {
  process.env.AIOS_EDITING_DIR = path.join(note('blocker.md'), 'sub');
  assert.doesNotThrow(() => holdLease(note('c.md'), 1000));
});

test('wiring: main registers doc:lease through resolveIn and releases on quit; preload and viewer call it', () => {
  const main = fs.readFileSync('src/main/main.ts', 'utf8');
  const pre = fs.readFileSync('src/preload/preload.ts', 'utf8');
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  assert.match(main, /ipcMain\.handle\('doc:lease', \(e, p: string, dirty: boolean\) => \{[^}]*resolveIn\(/);
  assert.match(main, /app\.on\('will-quit', releaseAll\)/);
  assert.match(main, /senderLeases\.drop\(id\)/);
  assert.match(pre, /docLease: \(p: string, dirty: boolean\)/);
  assert.match(app, /const setDirty = \(on\) => \{[^\n]*docLease\?\.\(file\.path, on\)/);
  assert.match(app, /paneObj\.dropLease = /);
  assert.match(app, /if \(p\.dropLease\) p\.dropLease\(\)/);
});
