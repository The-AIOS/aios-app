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
    assert.match(src, /Invoke-WebRequest -Uri \$u -OutFile \$o -UseBasicParsing -PassThru -TimeoutSec 600 -ErrorAction Stop/);
    assert.match(src, /\} -ArgumentList \$Url, \$file/);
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

test('security review: never elevated, https to the end, and no string is ever evaluated', () => {
  const helper = (f: string) => { const s = fs.readFileSync(f, 'utf8'); const a = s.indexOf('function Invoke-Installer {'); return s.slice(a, s.indexOf('} finally { Remove-Item $file -Force -ErrorAction SilentlyContinue }\n}\n', a)); };
  assert.equal(helper(ps1[0]), helper(ps1[1]), 'one helper, byte-identical in both scripts');
  const h = helper(ps1[0]);
  assert.match(h, /if \(\$admin\) \{ throw "not run from an administrator terminal/, 'refused when elevated: the saved file is in a folder this user can write');
  assert.match(h, /if \(\$Url -notmatch '\^https:\/\/'\) \{ throw/);
  assert.match(h, /\$r\.BaseResponse\.ResponseUri\.AbsoluteUri[\s\S]*\$r\.BaseResponse\.RequestMessage\.RequestUri\.AbsoluteUri[\s\S]*\$final = Receive-Job \$job[\s\S]*if \(-not \$final -or \$final -notmatch '\^https:\/\/'\) \{ Remove-Item \$file/, 'the final URL after redirects must be https (5.1 and 7)');
  for (const f of ps1) {
    for (const line of code(f)) assert.doesNotMatch(line, /\b(Invoke-Expression|iex)\b/i, `${f}: nothing is evaluated as a string: ${line.trim()}`);
  }
  const it = fs.readFileSync(ps1[1], 'utf8');
  assert.match(it, /if \(\$Then -ne 'gh auth login --web --git-protocol https'\) \{ Warn "unknown follow-up refused: \$Then"; exit 1 \}[\s\S]{0,120}\n\s*gh auth login --web --git-protocol https\n/, '-Then is an allowlist of one, called directly');
});

test('when the official Claude installer fails, setup says why, and never runs the npm route elevated', () => {
  const p1 = fs.readFileSync('scripts/setup/phase1-prerequisites.ps1', 'utf8');
  const at = p1.indexOf("Invoke-Installer -Url 'https://claude.ai/install.ps1' -Name 'claude-install.ps1'");
  const block = p1.slice(at, at + 1400);
  assert.match(block, /Warn \("the official installer failed: " \+ \$_\.Exception\.Message/, 'the reason, not only that it failed');
  /* From the review: a warning was not enough; an administrator terminal is refused, as Invoke-Installer refuses it. */
  assert.match(block, /if \(\$elevated\) \{ Warn "not installing Claude Code from this administrator terminal: npm install -g would run elevated\./);
  assert.match(block, /\n\s*else \{ npm install -g @anthropic-ai\/claude-code \| Out-Null \}/, 'npm runs only when not elevated');
  assert.equal((block.match(/npm install -g @anthropic-ai\/claude-code/g) || []).length, 1, 'no other npm install in that path');
});
