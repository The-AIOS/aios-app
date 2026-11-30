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

test('a download that does not finish names the file, the host and the likely cause', () => {
  const it = fs.readFileSync(ps1[1], 'utf8');
  assert.match(it, /function Fetch \{[\s\S]{0,400}-TimeoutSec 600 -ErrorAction Stop \}\s*\n\s*catch \{\s*\n\s*Warn \("the download of " \+ \(Split-Path -Leaf \$Out\) \+ " from " \+ \(\[uri\]\$Url\)\.Host/);
  assert.match(it, /Security software such as McAfee or AVG\/Avast may be holding it/);
  for (const f of ps1) {
    assert.match(fs.readFileSync(f, 'utf8'), /catch \{ throw \("the download of \$Name from " \+ \(\[uri\]\$Url\)\.Host \+ " did not finish \(" \+ \$_\.Exception\.Message \+ "\)\. Security software such as McAfee or AVG\/Avast may be holding it/, `${f}: Invoke-Installer`);
  }
  assert.match(fs.readFileSync(ps1[0], 'utf8'), /Warn \("the official installer failed: " \+ \$_\.Exception\.Message \+ " - falling back to npm"\)/, 'the npm fallback says why');
  assert.match(fs.readFileSync(ps1[0], 'utf8'), /^[\x00-\x7f]*$/, 'phase1 stays ASCII');
});

test('the README\'s Windows notes describe the symptom and the signature-then-allow fix', () => {
  const r = fs.readFileSync('README.md', 'utf8');
  assert.doesNotMatch(r, /not code-signed yet/, 'the installer is signed');
  assert.match(r, /publisher \*\*Pulsar Labs\*\*/);
  assert.match(r, /"Download error"[\s\S]{0,400}Digital Signatures[\s\S]{0,200}Pulsar Labs[\s\S]{0,300}allow that file/);
});
