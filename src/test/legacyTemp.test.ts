/**
 * #195 review: what older builds left in the Windows temp folder (report snapshots, Setup's scripts) is cleared once
 * it is a day old, by exact name, and nothing else in %TEMP% is touched. Runs the real sweep against a scratch folder.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { sweepLegacyWindowsTemp } from '../main/legacyTemp';

test('old aios-report-*.txt files and aios-setup go; everything else in the temp folder stays', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aios-legacy-')));
  const oldReport = path.join(tmp, 'aios-report-terminal-1.txt');
  const freshReport = path.join(tmp, 'aios-report-terminal-2.txt');
  const setup = path.join(tmp, 'aios-setup');
  const others = [path.join(tmp, 'aios-report-notes.md'), path.join(tmp, 'aios-setup-old'), path.join(tmp, 'installer.exe'), path.join(tmp, 'aios-report-dir.txt')];
  fs.writeFileSync(oldReport, 'r'); fs.writeFileSync(freshReport, 'r');
  fs.mkdirSync(setup); fs.writeFileSync(path.join(setup, 'done.ps1'), 's');
  fs.writeFileSync(others[0], 'x'); fs.mkdirSync(others[1]); fs.writeFileSync(others[2], 'x'); fs.mkdirSync(others[3]);
  const past = new Date(Date.now() - 3 * 24 * 3600 * 1000);
  for (const p of [oldReport, setup, ...others]) fs.utimesSync(p, past, past);
  assert.equal(sweepLegacyWindowsTemp({ tmp, platform: 'darwin' }), 0, 'only Windows ever wrote there');
  assert.equal(sweepLegacyWindowsTemp({ tmp, platform: 'win32' }), 2);
  assert.ok(!fs.existsSync(oldReport) && !fs.existsSync(setup), 'the old report and the old setup folder go');
  assert.ok(fs.existsSync(freshReport), 'a recent report stays: a session may not have read it yet');
  for (const p of others) assert.ok(fs.existsSync(p), `${path.basename(p)} is not ours and stays`);
});

test('main runs it at launch, beside the other sweeps', () => {
  assert.match(fs.readFileSync('src/main/main.ts', 'utf8'), /sweepReportSnapshots\(\); sweepHandoffDirs\(\); sweepLegacyWindowsTemp\(\);/);
});

test('from the review: an aios-setup that is a symlink (a junction on Windows) is never followed or removed', () => {
  /* Belt and braces: lstat reports a link as neither a file nor a folder, so the isDirectory check would also stop it; the
     isSymbolicLink check names the case. Either way the link's target, and what is in it, stay. */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-legacy-'));
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-legacy-target-'));
  fs.writeFileSync(path.join(target, 'keep.txt'), 'the operator\'s file');
  const link = path.join(tmp, 'aios-setup');
  fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  try { fs.lutimesSync(link, old, old); } catch { /* a platform without lutimes: the age check is not what this tests */ }
  const removed = sweepLegacyWindowsTemp({ tmp, platform: 'win32', now: Date.now() });
  assert.equal(removed, 0);
  assert.ok(fs.lstatSync(link).isSymbolicLink(), 'the link itself is left');
  assert.equal(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'the operator\'s file', 'and nothing behind it is touched');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(target, { recursive: true, force: true });
});
