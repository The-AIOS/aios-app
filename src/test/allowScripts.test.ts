/**
 * #354: npm 12 runs a dependency's install scripts only when package.json's `allowScripts` allows them. The list here is
 * what `npm install-scripts approve node-pty` and `deny electron-winstaller` wrote; these tests keep it covering the lock.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.join(__dirname, '..', '..');
const pkg = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { allowScripts?: Record<string, boolean>; build: { win: { target: Array<{ target: string }> } } };
const lockScripts = () => Object.entries((JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version?: string; hasInstallScript?: boolean }> }).packages)
  .filter(([k, v]) => k.startsWith('node_modules/') && v.hasInstallScript === true)
  .map(([k, v]) => ({ name: k.slice(k.lastIndexOf('node_modules/') + 'node_modules/'.length), version: v.version ?? '' }));

/** npm's rule: a name@version entry or a name-only entry; a false entry always wins. */
function decided(allow: Record<string, boolean>, name: string, version: string): boolean | undefined {
  if (allow[name] === false || allow[`${name}@${version}`] === false) return false;
  if (allow[`${name}@${version}`] === true || allow[name] === true) return true;
  return undefined;
}

test('every locked package with an install script is decided by allowScripts, at the version the lock installs', () => {
  const allow = pkg().allowScripts ?? {};
  const pending = lockScripts().filter((p) => decided(allow, p.name, p.version) === undefined).map((p) => `${p.name}@${p.version}`);
  assert.deepEqual(pending, [], 'a bump outside the approval: run `npm install-scripts ls`, review, approve or deny');
  assert.ok(lockScripts().length >= 2, 'the lock is read');
});

test('node-pty may build (the App needs it); electron-winstaller may not, while Windows builds nsis, not Squirrel', () => {
  const allow = pkg().allowScripts ?? {};
  const pty = lockScripts().find((p) => p.name === 'node-pty');
  assert.ok(pty);
  assert.equal(decided(allow, 'node-pty', pty!.version), true);
  assert.equal(allow[`node-pty@${pty!.version}`], true, 'pinned to the locked version, so a bump is reviewed');
  assert.equal(decided(allow, 'electron-winstaller', '0.0.0'), false);
  assert.ok(!pkg().build.win.target.some((t) => /squirrel/i.test(t.target)), 'a Squirrel target needs electron-winstaller\'s script: revisit the denial');
});
