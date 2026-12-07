/** The editing lease (RFC live-preview § 4.5): contract 1, shared id vectors, refresh throttle, release. */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { leaseId, leaseKey, holdLease, releaseLease, releaseAll, createSenderLeases, leaseDir } from '../main/editingLease';

/* What a test expects is derived from the real path, as the App derives its id (leaseKey): fs.realpathSync.native, the same
   rule as the framework hook's os.path.realpath. A path can be spelt otherwise than its real path, and then an id hashed from
   the spelling names a file the App never wrote: on Windows os.tmpdir() is an 8.3 short name (C:\Users\RUNNER~1\...),
   which the native call returns long and the JS fs.realpathSync leaves as it is; macOS's /tmp is /private/tmp. */
const real = (p: string) => fs.realpathSync.native(p);
const idOf = (p: string) => leaseId(real(p));

let dir = '';
let work = '';
beforeEach(() => {
  releaseAll();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-'));
  work = real(fs.mkdtempSync(path.join(os.tmpdir(), 'lease-notes-')));
  process.env.AIOS_EDITING_DIR = dir;
});
const read = (id: string) => JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8'));
const note = (n = 'Note.md') => { const f = path.join(work, n); fs.writeFileSync(f, 'x'); return f; };

test('the id is the first 16 hex of SHA-256 of the real path, lowercased on macOS and Windows', () => {
  assert.equal(leaseId('/Users/Test/aios/Note.md', 'darwin'), 'ee58c8d72f58c8c9');
  assert.equal(leaseId('/home/test/aios/Note.md', 'linux'), '1cb210784e7f85f1');
  assert.equal(leaseId('C:\\Aios\\Note.md', 'win32'), 'dcad7871c9d6757a', 'the shared Windows vector');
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
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.json')), [`${idOf(f)}.json`]);
  releaseLease(f);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.json')), []);
});

test('a note reached under another spelling of its folder: what the test expects comes from the real path, as the App\'s id does', () => {
  /* Windows CI's shape (a temp path spelt short, real long), made on every system with a folder link. 'junction' needs no
     privilege on Windows; elsewhere the type is ignored. */
  const alias = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lease-alias-')), 'notes');
  fs.symlinkSync(work, alias, 'junction');
  const f = path.join(alias, 'Note.md');
  fs.writeFileSync(f, 'x');
  assert.notEqual(f, fs.realpathSync.native(f), 'the spelling as given must differ from the real path for this test to mean anything');
  holdLease(f, 60_000);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.json')), [`${idOf(f)}.json`]);
  assert.deepEqual(read(idOf(f)), { contract: 1, path: real(f), pid: process.pid, until: 63_000 });
});

test('holding writes a contract-1 lease with until 3 s ahead', () => {
  const f = note();
  holdLease(f, 50_000);
  assert.deepEqual(read(idOf(f)), { contract: 1, path: real(f), pid: process.pid, until: 53_000 });
});

test('refresh is at most once a second', () => {
  const f = note();
  holdLease(f, 100_000);
  holdLease(f, 100_500);
  assert.equal(read(idOf(f)).until, 103_000);
  holdLease(f, 101_000);
  assert.equal(read(idOf(f)).until, 104_000);
});

test('release removes it; releaseAll removes only this process\'s leases', () => {
  const a = note('a.md'); const b = note('b.md');
  holdLease(a, 1000); holdLease(b, 1000);
  const other = path.join(dir, 'ffffffffffffffff.json');
  fs.writeFileSync(other, JSON.stringify({ contract: 1, path: '/x', pid: 1, until: 9e12 }));
  releaseLease(a);
  assert.ok(!fs.existsSync(path.join(dir, `${idOf(a)}.json`)));
  assert.ok(fs.existsSync(path.join(dir, `${idOf(b)}.json`)));
  releaseAll();
  assert.ok(!fs.existsSync(path.join(dir, `${idOf(b)}.json`)));
  assert.ok(fs.existsSync(other));
});

test('releasing a path this process did not write leaves that lease alone', () => {
  const f = note();
  const other = path.join(dir, `${idOf(f)}.json`);
  fs.writeFileSync(other, JSON.stringify({ contract: 1, path: f, pid: 1, until: 9e12 }));
  releaseLease(f);
  assert.ok(fs.existsSync(other));
});

test('a closed window releases only its own leases; a shared lease waits for its last holder', () => {
  const s = createSenderLeases();
  s.hold(1, 'A', '/a'); s.hold(1, 'S', '/shared'); s.hold(2, 'B', '/b'); s.hold(2, 'S', '/shared');
  assert.deepEqual(s.drop(1), ['A']);
  assert.equal(s.release(2, 'B', '/b'), true);
  assert.equal(s.release(2, 'S', '/shared'), true);
  assert.deepEqual(s.drop(2), []);
  s.hold(3, 'C', '/c');
  assert.equal(s.release(4, 'C', '/c'), false, 'a window that never held it does not release another\'s');
});

test('one note open in two panes under two spellings stays leased while either is dirty', () => {
  const f = note();
  const link = path.join(work, 'link.md');
  fs.symlinkSync(f, link);
  const s = createSenderLeases();
  const k1 = holdLease(f, 1000)!, k2 = holdLease(link, 1000)!;
  assert.equal(k1, k2, 'both spellings are one lease');
  s.hold(1, k1, f); s.hold(1, k2, link);   // the same window, two panes
  assert.equal(leaseKey(link), k1);
  assert.equal(s.release(1, leaseKey(link), link), false, 'the pane under the link went clean: the other still holds it');
  assert.equal(s.release(1, leaseKey(f), f), true, 'the last pane went clean');
  const byPath = createSenderLeases();   // negative control: keyed by the path as given, the first release lets go
  byPath.hold(1, f, f); byPath.hold(1, link, link);
  assert.equal(byPath.release(1, link, link), true);
});

/* Whether a lease is live is the agents' call (the framework's editing-lease hook, and its tests: dead pid, passed until,
   odd values). The App only has to write what that check reads as live. */
test('what the App writes is live by the agents\' rules: contract the integer 1, its own positive pid, until ahead by at most a minute', () => {
  const f = note();
  const now = Date.now();
  holdLease(f, now);
  const l = read(idOf(f));
  assert.equal(l.contract, 1); assert.ok(Number.isInteger(l.contract));
  assert.ok(Number.isInteger(l.pid) && l.pid > 0); assert.equal(l.pid, process.pid);
  assert.ok(l.until > now && l.until - now <= 60_000, String(l.until - now));
  assert.equal(l.path, real(f));
});

test('a keystroke inside the second costs no realpath and no hash: the throttle is checked first, by the path as given', () => {
  const f = note();
  const id = idOf(f);   // before the count starts: the test's own realpath is not the App's
  const native = fs.realpathSync.native;
  let calls = 0;
  (fs.realpathSync as unknown as { native: typeof native }).native = ((p: fs.PathLike) => { calls++; return native(p); }) as typeof native;
  try {
    holdLease(f, 200_000);
    for (let t = 200_050; t < 201_000; t += 50) holdLease(f, t);
    assert.equal(calls, 1, 'one realpath for the write, none for the keystrokes after it');
    holdLease(f, 201_000);
    assert.equal(calls, 2, 'after a second it is resolved again and rewritten');
    assert.equal(read(id).until, 204_000);
  } finally {
    (fs.realpathSync as unknown as { native: typeof native }).native = native;
  }
});

test('a lease released inside the second is written again on the next edit', () => {
  const f = note();
  holdLease(f, 300_000);
  releaseLease(f);
  holdLease(f, 300_200);
  assert.equal(read(idOf(f)).until, 303_200);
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
  assert.match(main, /const key = holdLease\(abs, Date\.now\(\)\);\n\s*if \(key\) senderLeases\.hold\(id, key, abs\);/);
  assert.match(main, /const key = leaseKey\(abs\); if \(senderLeases\.release\(id, key, abs\)\) releaseLeaseId\(key\);/);
  assert.match(pre, /docLease: \(p: string, dirty: boolean\)/);
  assert.match(app, /const setDirty = \(on\) => \{[^\n]*docLease\?\.\(file\.path, on\)/);
  assert.match(app, /paneObj\.dropLease = /);
  assert.match(app, /if \(p\.dropLease\) p\.dropLease\(\)/);
});
