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

/* The bare names may appear only as the helpers' own fallback and as the interactive terminal's shell, which node-pty
   starts for the operator (main.ts defaultShell), not a command the App runs on its own. */
const ALLOWED: Record<string, number> = { 'src/core/windowsTools.ts': 1, 'src/core/updateSignature.ts': 1, 'src/main/main.ts': 1 };

test('no command the App runs finds where or powershell.exe through the search path', () => {
  const found: Record<string, number> = {};
  let files = 0;
  for (const d of ['src/main', 'src/core']) {
    for (const f of fs.readdirSync(d)) {
      if (!f.endsWith('.ts')) continue;
      files++;
      const text = fs.readFileSync(path.join(d, f), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
      const n = (text.match(/'(?:powershell\.exe|where(?:\.exe)?)'/gi) || []).length;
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
  assert.match(fs.readFileSync('src/main/resolveBash.ts', 'utf8'), /execFileSync\(windowsWhere\(process\.env\), \['bash'\]/);
  assert.match(fs.readFileSync('src/main/resolveBash.ts', 'utf8'), /execFile\(windowsWhere\(process\.env\), \['bash'\]/, 'the picker\'s async lookup too (#289)');
});
