/**
 * #210: the spawn check reads the shell and rc file the wrapper installer writes to. On a bash Mac
 * the installer writes ~/.bashrc, and the check used to ask zsh (~/.zshrc), so it stayed red.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as aios from '../main/aios';

const has = (...ps: string[]) => (p: string) => ps.includes(p);

test('the same pair as install-wrappers.sh: bash means ~/.bashrc, anything else ~/.zshrc', () => {
  assert.deepEqual(aios.wrapperShell('/bin/bash', '/Users/op', has('/bin/bash', '/bin/zsh')), { shell: '/bin/bash', rc: path.join('/Users/op', '.bashrc') }, 'a bash Mac');
  assert.deepEqual(aios.wrapperShell('/opt/homebrew/bin/bash', '/Users/op', has('/opt/homebrew/bin/bash')), { shell: '/opt/homebrew/bin/bash', rc: path.join('/Users/op', '.bashrc') }, 'a Homebrew bash');
  assert.deepEqual(aios.wrapperShell('/bin/zsh', '/Users/op', has('/bin/zsh')), { shell: '/bin/zsh', rc: path.join('/Users/op', '.zshrc') });
  /* '' and not undefined: an explicit undefined takes the parameter's default, the test machine's own $SHELL (bash on the
     Linux runners, which is how the Linux legs caught it). With $SHELL unset in a real run the default is undefined too. */
  assert.deepEqual(aios.wrapperShell('', '/Users/op', has('/bin/zsh')), { shell: '/bin/zsh', rc: path.join('/Users/op', '.zshrc') }, 'no $SHELL: the installer defaults to zsh');
  assert.equal(aios.wrapperShell('/usr/bin/fish', '/home/op', has('/usr/bin/zsh', '/bin/bash')).rc, path.join('/home/op', '.zshrc'), 'fish: the installer falls back to ~/.zshrc');
  const installer = path.join(process.env.HOME ?? '', 'code', 'the-aios', 'aios', 'hooks', 'claude-identity', 'install-wrappers.sh');
  if (fs.existsSync(installer)) {
    const src = fs.readFileSync(installer, 'utf8');
    assert.match(src, /case "\$\(basename "\$\{SHELL:-\/bin\/zsh\}"\)" in\s*\n\s*zsh\)\s*RC="\$HOME\/\.zshrc"\s*;;\s*\n\s*bash\) RC="\$HOME\/\.bashrc" ;;\s*\n\s*\*\)\s*RC="\$HOME\/\.zshrc"/, 'the installer still picks its rc file this way');
  }
});

test('probeShell is unchanged on macOS for every other probe', () => {
  assert.equal(aios.probeShell('darwin', '/bin/bash', has('/bin/bash')), '/bin/zsh');
});

test('the wiring: the spawn check asks wrapperShell() and its fallback reads wrapperShell().rc', () => {
  const src = fs.readFileSync('src/main/aios.ts', 'utf8');
  assert.match(src, /shellOnce\(wrapperShell\(\)\.shell, 'type spawn >\/dev\/null 2>&1 && echo HAVESPAWN', '-ic'\)/);
  assert.match(src, /fs\.readFileSync\(wrapperShell\(\)\.rc, 'utf8'\)/);
  assert.doesNotMatch(src, /zshOut\('type spawn/, 'the spawn check no longer asks zsh regardless');
});

test('LIVE: a wrapper written to ~/.bashrc is found by the spawn check\'s shell (bash present)', { skip: process.platform === 'win32' || !fs.existsSync('/bin/bash') }, async () => {
  const home = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aios-210-'));
  fs.writeFileSync(path.join(home, '.bashrc'), 'spawn() { :; }\n');
  const w = aios.wrapperShell('/bin/bash', home);
  const out = require('node:child_process').execFileSync(w.shell, ['-ic', 'type spawn >/dev/null 2>&1 && echo HAVESPAWN'], { env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  assert.match(out, /HAVESPAWN/);
  fs.rmSync(home, { recursive: true, force: true });
});
