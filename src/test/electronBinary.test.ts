import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { electronOnDisk } from './electronBinary';

test('a missing Electron is seen on disk, never downloaded to find out', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-electron-'));
  try {
    assert.equal(electronOnDisk(dir), false, 'nothing there');
    fs.writeFileSync(path.join(dir, 'path.txt'), 'electron');
    assert.equal(electronOnDisk(dir), false, 'half an install: the name without the file');
    fs.mkdirSync(path.join(dir, 'dist'));
    fs.writeFileSync(path.join(dir, 'dist', 'electron'), '');
    assert.equal(electronOnDisk(dir), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('no other test file requires Electron itself: that starts the download', () => {
  const files = fs.readdirSync('src/test').filter((f) => f.endsWith('.ts') && !/^electronBinary(\.test)?\.ts$/.test(f) && !/Harness\.ts$/.test(f));
  for (const f of [...files, 'appHarness.ts']) {
    assert.doesNotMatch(fs.readFileSync(path.join('src/test', f), 'utf8'), /require\('electron'\)/, f);
  }
});
