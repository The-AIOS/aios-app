/** A real quit on Windows ends the App's own shells (src/main/shellsOnQuit.ts). The real App is in windowsQuit.e2e.test.ts. */
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { trackShell, endShellsOnQuit } from '../main/shellsOnQuit';

function shell(pid: number): { pid: number; onExit: (f: (e: { exitCode: number }) => void) => { dispose(): void }; exit(): void } {
  let heard: (e: { exitCode: number }) => void = () => { /* not yet */ };
  return { pid, onExit: (f) => { heard = f; return { dispose() { /* unused */ } }; }, exit: () => heard({ exitCode: 0 }) };
}

test('only on Windows, only the shells still there, and one that has just gone stops nothing', () => {
  const a = shell(11), gone = shell(12), b = shell(13), notStarted = shell(0);
  for (const s of [a, gone, b, notStarted]) trackShell(s);
  gone.exit();
  const ended: number[] = [];
  const end = (pid: number): void => { ended.push(pid); if (pid === 11) throw new Error('ESRCH'); };
  for (const os of ['darwin', 'linux'] as const) endShellsOnQuit(os, end);
  assert.deepEqual(ended, [], 'macOS and Linux are left alone');
  endShellsOnQuit('win32', end);
  assert.deepEqual(ended, [11, 13]);
  for (const s of [a, b, notStarted]) s.exit();
  ended.length = 0;
  endShellsOnQuit('win32', end);
  assert.deepEqual(ended, []);
});

test('every terminal is tracked, and they end once the windows are gone', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'main.ts'), 'utf8');
  assert.match(main, /trackShell\(p\);\n\s*const id = nextId\+\+;/);
  assert.match(main, /app\.on\('will-quit', \(\) => endShellsOnQuit\(\)\);/, 'at before-quit the page would still see its sessions end, and save that');
});
