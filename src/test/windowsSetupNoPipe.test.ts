/**
 * #216: Windows setup runs its scripts from the App's install folder, and never pipes a download
 * into Invoke-Expression. AVG's Behavior Shield blocked phase1-prerequisites.ps1 as IDP.Generic: run
 * from %TEMP%, with the execution policy bypassed, piping installers into iex is what droppers do.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';

const ps1 = ['scripts/setup/phase1-prerequisites.ps1', 'scripts/setup/install-tool.ps1'];
const code = (f: string): string[] => fs.readFileSync(f, 'utf8').split(/\r?\n/).filter((l) => !/^\s*#/.test(l));

test('no setup script pipes a download into Invoke-Expression', () => {
  for (const f of ps1) {
    for (const line of code(f)) {
      assert.doesNotMatch(line, /\|\s*(iex|Invoke-Expression)\b/i, `${f}: ${line.trim()}`);
      assert.doesNotMatch(line, /\b(irm|iwr|Invoke-RestMethod|Invoke-WebRequest)\b[^\n|]*https?:\/\/[^\n]*\|/i, `${f}: a download piped onward: ${line.trim()}`);
    }
  }
});

test('the remote installers are saved, then run as a file in a child PowerShell whose exit is checked', () => {
  for (const f of ps1) {
    const src = fs.readFileSync(f, 'utf8');
    assert.match(src, /function Invoke-Installer \{/, `${f} has the helper`);
    assert.match(src, /Invoke-WebRequest -Uri \$Url -OutFile \$file -UseBasicParsing -ErrorAction Stop/);
    assert.match(src, /powershell -NoProfile -ExecutionPolicy Bypass -File \$file \| Out-Host\s*\n\s*if \(\$LASTEXITCODE -ne 0\) \{ throw/, 'an exit inside the installer ends only it, and a failure is seen');
    assert.match(src, /Join-Path \$HOME '\.aios\\run\\setup-installers'/, 'saved in the private run folder, not %TEMP%');
  }
  const p1 = fs.readFileSync(ps1[0], 'utf8');
  assert.match(p1, /Invoke-Installer -Url 'https:\/\/claude\.ai\/install\.ps1' -Name 'claude-install\.ps1'/);
  const it = fs.readFileSync(ps1[1], 'utf8');
  assert.match(it, /Invoke-Installer -Url 'https:\/\/astral\.sh\/uv\/install\.ps1' -Name 'uv-install\.ps1'/);
  assert.match(it, /Invoke-Installer -Url 'https:\/\/claude\.ai\/install\.ps1' -Name 'claude-install\.ps1'/);
  assert.match(fs.readFileSync(ps1[0], 'utf8'), /^[\x00-\x7f]*$/, 'phase1 stays ASCII: Windows PowerShell 5.1 reads a BOM-less file as ANSI');
});

test('the setup scripts are unpacked beside the app, and the package check proves it on every platform', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { build: { asarUnpack: string[]; files: string[] } };
  assert.ok(pkg.build.asarUnpack.includes('scripts/setup/**'));
  assert.ok(pkg.build.files.includes('scripts/setup/**/*'));
  const v = fs.readFileSync('scripts/verify-package.mjs', 'utf8');
  assert.match(v, /for \(const sc of \['phase1-prerequisites\.ps1', 'install-tool\.ps1'\]\) if \(checkSetupUnpacked\(tree, label, sc\) !== true\) return;/, 'Windows');
  assert.match(v, /checkSetupUnpacked\(tree, label, 'phase1-prerequisites\.sh'\)/, 'Linux');
  assert.match(v, /Contents\/Resources\/app\.asar\.unpacked\/scripts\/setup\/phase1-prerequisites\.sh/, 'macOS');
});
