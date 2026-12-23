/**
 * Where the Electron binary is, for the tests that start a real App.
 *
 * `require('electron')` downloads the binary when it is missing (since Electron 42), and it is missing in the unit lane
 * on purpose (`npm ci --ignore-scripts`). Several test files then downloaded and unpacked into one folder at once, and the
 * first of them could hang until the suite's 120 s limit. So look on disk first, and require it only when it is there, or
 * when a strict lane says these tests must run (`download`).
 */
import * as fs from 'fs';
import * as path from 'path';

export function electronOnDisk(dir = path.dirname(require.resolve('electron/package.json'))): boolean {
  try { return fs.existsSync(path.join(dir, 'dist', fs.readFileSync(path.join(dir, 'path.txt'), 'utf8'))); } catch { return false; }
}

export function electronBinary(download: boolean): { bin?: string; why?: string } {
  let p: unknown;
  try {
    if (!download && !electronOnDisk()) return { why: 'the electron binary was not downloaded (npm ci --ignore-scripts)' };
    p = require('electron');
  } catch (e) { return { why: `electron is not installed (${(e as Error).message.split('\n')[0]})` }; }
  if (typeof p !== 'string' || !fs.existsSync(p)) return { why: 'the electron binary was not downloaded (npm ci --ignore-scripts)' };
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return { why: 'no display (run under xvfb-run)' };
  return { bin: p };
}
