/* Windows' own tools are run by their full path under %SystemRoot%, never found through the search path, which
   libuv starts in the App's working folder. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { windowsPowerShell, windowsWhere } from '../core/windowsTools';

test('where.exe and powershell.exe are named by their full path under SystemRoot, in any spelling of the variable', () => {
  assert.equal(windowsWhere({ SystemRoot: 'C:\\Windows' }), 'C:\\Windows\\System32\\where.exe');
  assert.equal(windowsWhere({ SYSTEMROOT: 'D:\\WINDOWS\\' }), 'D:\\WINDOWS\\System32\\where.exe', 'Windows keys are case-insensitive; a trailing separator is dropped');
  assert.equal(windowsWhere({}), 'where.exe', 'no SystemRoot: the name, as before');
  assert.equal(windowsPowerShell({ SystemRoot: 'C:\\Windows' }), 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.equal(windowsPowerShell({ systemroot: 'C:\\Windows' }), 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
});

/* The bare names may appear only as the two helpers' own fallback, for an environment with no SystemRoot. A command
   line typed into the operator's PowerShell (`powershell -NoProfile …` hints) is not counted: PowerShell itself never
   runs a command from the current folder. */
const ALLOWED: Record<string, number> = { 'src/core/windowsTools.ts': 1, 'src/core/updateSignature.ts': 1 };
/* The name as a whole string, in any of the three quotes: 'where', "powershell.exe", `where.exe`. */
const BARE = /(['"`])(?:powershell\.exe|where(?:\.exe)?)\1/gi;

test('no command the App runs finds where or powershell.exe through the search path', () => {
  const found: Record<string, number> = {};
  let files = 0;
  for (const d of ['src/main', 'src/core']) {
    for (const f of fs.readdirSync(d)) {
      if (!f.endsWith('.ts')) continue;
      files++;
      const text = fs.readFileSync(path.join(d, f), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
      const n = (text.match(BARE) || []).length;
      if (n) found[`${d}/${f}`] = n;
    }
  }
  assert.ok(files > 20, 'the scan read the sources');
  assert.deepEqual(found, ALLOWED);
});

test('the listed sites run PowerShell and where by their full path', () => {
  const src = fs.readFileSync('src/main/aios.ts', 'utf8');
  assert.ok((src.match(/windowsPowerShell\(process\.env\)/g) || []).length >= 11, 'every PowerShell the App runs from aios.ts');
  assert.match(src, /process\.platform === 'win32' \? windowsWhere\(process\.env\) : 'which', \['git'\]/);
  assert.match(src, /out = execFileSync\(windowsPowerShell\(process\.env\), \['-NoProfile', '-NonInteractive', '-Command', authenticodeSnippet\(p\)\]/, 'the setup-signature check');
  assert.match(fs.readFileSync('src/main/procStartProbe.ts', 'utf8'), /run\(windowsPowerShell\(process\.env\), \[/);
  assert.match(fs.readFileSync('src/main/starAsk.ts', 'utf8'), /\? \[windowsPowerShell\(process\.env\), \['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file/, 'the star check\'s .ps1 (#333)');
  assert.match(fs.readFileSync('src/main/main.ts', 'utf8'), /if \(os\.platform\(\) === 'win32'\) return windowsPowerShell\(process\.env\);/, 'the terminal\'s shell: node-pty hands it to CreateProcess');
  assert.match(fs.readFileSync('src/main/resolveBash.ts', 'utf8'), /execFileSync\(windowsWhere\(process\.env\), \['bash'\]/);
  assert.match(fs.readFileSync('src/main/resolveBash.ts', 'utf8'), /execFile\(windowsWhere\(process\.env\), \['bash'\]/, 'the picker\'s async lookup too (#289)');
});

test('the guard sees the names in every kind of quote', () => {
  for (const q of [`'where'`, `"where"`, '`where`', `'where.exe'`, `"powershell.exe"`, '`powershell.exe`', `'PowerShell.exe'`]) {
    assert.equal((`execFile(${q}, [])`.match(BARE) || []).length, 1, q);
  }
  for (const q of [`'powershell'`, '`powershell -NoProfile -File x`', `'C:\\Windows\\System32\\where.exe'`, `'somewhere'`]) {
    assert.equal((`x(${q})`.match(BARE) || []).length, 0, q);
  }
});
