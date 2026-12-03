/**
 * 0.18.1 hand test on a fresh Windows user: "Log in to GitHub" read as already done with no login anywhere, because
 * `cmdkey /list:git:https://github.com` names github.com in its header even when it lists nothing. The pattern the
 * probe matches per line is run here against what cmdkey prints.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { CMDKEY_GITHUB_TARGET } from '../main/aios';

// PowerShell's -match on an array of lines keeps the lines that match, case-insensitively.
const stored = (out: string) => out.split(/\r?\n/).some((l) => new RegExp(CMDKEY_GITHUB_TARGET, 'i').test(l));

test('nothing stored: the header names github.com, and that is not a login', () => {
  assert.equal(stored('\r\nCurrently stored credentials for git:https://github.com:\r\n\r\n* NONE *\r\n'), false);
});

test('a stored credential is the indented Target line', () => {
  assert.equal(stored('\r\nCurrently stored credentials for git:https://github.com:\r\n\r\n    Target: LegacyGeneric:target=git:https://github.com\r\n    Type: Generic \r\n    User: PersonalAccessToken\r\n    Local machine persistence\r\n'), true);
});

test('another language reads the same: no word of the output is matched', () => {
  assert.equal(stored('\r\nCredenciales almacenadas actualmente para git:https://github.com:\r\n\r\n* NINGUNO *\r\n'), false);
  assert.equal(stored('\r\nCredenciales almacenadas actualmente para git:https://github.com:\r\n\r\n    Destino: LegacyGeneric:target=git:https://github.com\r\n'), true);
});

test('a credential for another host is not GitHub', () => {
  assert.equal(stored('    Target: LegacyGeneric:target=git:https://github.com.evil.example\r\n'), false);
});

test('both cmdkey reads in the Windows probe use the pattern; none matches "github" anywhere in the output', () => {
  const src = fs.readFileSync('src/main/aios.ts', 'utf8');
  assert.equal((src.match(/\(cmdkey \/list:git:https:\/\/github\.com 2>\$null\) -match "' \+ CMDKEY_GITHUB_TARGET \+ '"/g) || []).length, 2);
  assert.ok(!/cmdkey[^\n]*Out-String\) -match "github"/.test(src));
});

test('Setup no longer says nothing can be installed without winget', () => {
  const ps = fs.readFileSync('scripts/setup/phase1-prerequisites.ps1', 'utf8');
  assert.ok(!/cannot be installed without it/.test(ps));
  assert.match(ps, /winget not found; each tool below is installed another way/);
});
