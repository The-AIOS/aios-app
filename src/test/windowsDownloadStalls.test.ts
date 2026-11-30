/**
 * #257: a download in Windows setup never stalls in silence. McAfee held the Node download with no
 * message; setup looked stuck. Every download has a time limit, and one that does not finish names the
 * file and the likely cause. The README's Windows notes describe the symptom and the fix.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';

const ps1 = ['scripts/setup/phase1-prerequisites.ps1', 'scripts/setup/install-tool.ps1'];
const code = (f: string): string[] => fs.readFileSync(f, 'utf8').split(/\r?\n/).filter((l) => !/^\s*#/.test(l));

test('every download in the Windows setup scripts has a time limit', () => {
  for (const f of ps1) {
    for (const line of code(f)) {
      if (/\b(Invoke-WebRequest|Invoke-RestMethod)\b/.test(line) && !/ProgressPreference/.test(line)) {
        assert.match(line, /-TimeoutSec \d+/, `${f}: ${line.trim()}`);
      }
    }
  }
});

test('a download that does not finish within its deadline is stopped, its partial file removed, and named with the likely cause', () => {
  /* -TimeoutSec bounds only the response headers (5.1 and 7): a body held mid-stream, #257's own case, still
     stalled. Each download runs in a job that is stopped after 10 minutes (from the security review). */
  const it = fs.readFileSync(ps1[1], 'utf8');
  const fetch = it.slice(it.indexOf('function Fetch {'), it.indexOf('\n}\n', it.indexOf('function Fetch {')));
  for (const [what, src] of [['Fetch', fetch], ...ps1.map((f) => { const s = fs.readFileSync(f, 'utf8'); const i = s.indexOf('function Invoke-Installer {'); return [f, s.slice(i, s.indexOf('try {\n    powershell', i))]; })]) {
    assert.match(src, /\$job = Start-Job -ScriptBlock \{/, `${what}: the download runs in a job`);
    assert.match(src, /if \(-not \(Wait-Job \$job -Timeout 600\)\) \{ Stop-Job \$job; \$why = 'it did not finish within 10 minutes' \}/, `${what}: a real deadline`);
    assert.match(src, /Remove-Job \$job -Force/, `${what}: the job is removed`);
    assert.match(src, /if \(\$why\) \{\s*\n\s*Remove-Item \$(Out|file) -Force/, `${what}: the partial file goes`);
    assert.match(src, /Security software such as McAfee or AVG\/Avast may be holding it/, `${what}: the likely cause, named`);
  }
  assert.match(fetch, /Warn \("the download of " \+ \(Split-Path -Leaf \$Out\) \+ " from " \+ \(\[uri\]\$Url\)\.Host/);
  assert.match(fs.readFileSync(ps1[0], 'utf8'), /Warn \("the official installer failed: " \+ \$_\.Exception\.Message \+ " - falling back to npm"\)/, 'the npm fallback says why');
  assert.match(fs.readFileSync(ps1[0], 'utf8'), /^[\x00-\x7f]*$/, 'phase1 stays ASCII');
});

test('the README\'s Windows notes describe the symptom and the signature-then-allow fix', () => {
  const r = fs.readFileSync('README.md', 'utf8');
  assert.doesNotMatch(r, /not code-signed yet/, 'the installer is signed');
  assert.match(r, /publisher \*\*Pulsar Labs\*\*/);
  assert.match(r, /"Download error"[\s\S]{0,400}Digital Signatures[\s\S]{0,200}Pulsar Labs[\s\S]{0,300}allow that file/);
});
