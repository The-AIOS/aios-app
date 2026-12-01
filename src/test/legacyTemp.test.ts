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
