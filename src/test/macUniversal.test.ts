/**
 * The Mac build is universal (#303): one installer for Apple Silicon and Intel. What these tests hold,
 * each measured on an unsigned universal build before it was written down:
 *
 *   - build.mac builds the dmg and the zip as `universal`, named AIOS-universal.* — never with "arm64"
 *     in the name, which electron-updater's MacUpdater uses to tell files apart.
 *   - node-pty's prebuilt binaries and electron-rebuild's bin/ copy stay out of the package. Both are
 *     single-architecture files identical in the two slices, which the universal merge refuses
 *     ("Detected file ... that's the same in both x64 and arm64 builds"); node-pty loads build/Release.
 *     The exclusion lives in the top-level `files`: a `mac.files` list REPLACES that whitelist, and on
 *     a measured build it shipped the repo's docs, scripts and compiled test suite.
 *   - the release attaches the universal dmg under the old name AIOS-arm64.dmg too, so old links keep
 *     working, and never lets that alias into latest-mac.yml.
 *   - the feed gate catches an arm64-named file in the feed: an Apple-silicon Mac keeps only those and
 *     finds no zip.
 *   - CI's Intel job builds and checks what ships, not a separate x64 build.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { assertReleaseAssets, macArchsFromBuild } from '../core/releaseAssets';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));

test('build.mac builds universal dmg + zip, named by arch, so neither file says arm64', () => {
  assert.deepEqual(macArchsFromBuild(pkg), ['universal']);
  const targets = pkg.build.mac.target.map((t: { target: string; arch: string[] }) => `${t.target}:${t.arch.join('+')}`);
  assert.deepEqual(targets, ['dmg:universal', 'zip:universal']);
  assert.equal(pkg.build.mac.artifactName, 'AIOS-${arch}.${ext}', 'gives AIOS-universal.dmg / .zip');
});

test('node-pty\'s single-arch copies stay out, from the top-level files, and only those', () => {
  const files: string[] = pkg.build.files;
  assert.ok(files.includes('!**/node_modules/node-pty/prebuilds/darwin-*/**'), 'the darwin prebuilds are identical in both slices: the merge refuses them');
  assert.ok(files.includes('!**/node_modules/node-pty/bin/**'), 'electron-rebuild writes bin/<os>-<arch>-<abi>/node-pty.node, which the release lane runs before packaging');
  assert.equal(pkg.build.mac.files, undefined, 'a mac.files list replaces the whitelist: measured, it shipped docs, scripts and out/test');
  assert.equal(pkg.build.mac.x64ArchFiles, undefined, 'nothing single-arch is left to allow: a new one should fail the build, not pass silently');
  assert.ok(!files.some((f) => f === '!**/node_modules/node-pty/prebuilds/**' || /prebuilds\/win32-x64/.test(f)),
    'Windows packages node-pty\'s win32-x64 prebuild as-is (dist:win skips the rebuild): it must stay');
  assert.ok(files.includes('!out/test/**'), 'the whitelist itself is untouched');
});

const macManifest = (target: string, files: string[]): string =>
  'version: 0.19.0\nfiles:\n'
  + files.map((f) => `  - url: ${f}\n    sha512: BASE64==\n    size: 123\n`).join('')
  + `path: ${target}\nsha512: BASE64==\nreleaseDate: '2026-12-03T00:00:00.000Z'\n`;

const gate = (feedFiles: string[], attached: string[]) => assertReleaseAssets({
  platform: 'darwin', tag: 'v0.19.0', pkgVersion: '0.19.0',
  manifestText: macManifest(feedFiles[0], feedFiles),
  assets: [...attached, 'latest-mac.yml'],
  macArchs: ['universal'],
});

test('the universal feed with the old-name alias ATTACHED but not listed passes for both CPUs', () => {
  const r = gate(['AIOS-universal.zip', 'AIOS-universal.dmg'], ['AIOS-universal.zip', 'AIOS-universal.dmg', 'AIOS-universal.dmg.blockmap', 'AIOS-arm64.dmg']);
  assert.equal(r.ok, true, r.errors.join('\n'));
  assert.ok(r.checks.some((c) => /Intel Mac's MacUpdater takes "AIOS-universal\.zip"; an Apple-silicon Mac's takes "AIOS-universal\.zip"/.test(c)), r.checks.join('\n'));
});

test('the alias LISTED in the feed fails: an Apple-silicon Mac would keep only it, and find no zip', () => {
  const r = gate(['AIOS-universal.zip', 'AIOS-universal.dmg', 'AIOS-arm64.dmg'], ['AIOS-universal.zip', 'AIOS-universal.dmg', 'AIOS-arm64.dmg']);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /offers an Apple-silicon Mac no zip/.test(e) && /AIOS-arm64\.dmg/.test(e)), r.errors.join('\n'));
});

test('the release attaches the universal dmg as AIOS-arm64.dmg too, after the feed is checked, and refuses it in the feed', () => {
  const rel = fs.readFileSync('.github/workflows/release.yml', 'utf8');
  const assertAt = rel.indexOf('--platform darwin --local');
  const aliasAt = rel.indexOf('cp dist/AIOS-universal.dmg dist/AIOS-arm64.dmg');
  const uploadAt = rel.indexOf('gh release create "$TAG"');
  assert.ok(assertAt > 0 && aliasAt > assertAt && uploadAt > aliasAt, 'feed checked on the pure build, then the alias, then the upload (whose dist/*.dmg glob carries it)');
  assert.match(rel, /if grep -Eq '\^\[\[:space:\]\]\*\(- url\|path\):\.\*arm64' dist\/latest-mac\.yml; then/, 'the step stops if the feed names an arm64 file (url/path lines, not the base64 hashes)');
});

test('the Intel CI job builds what the release builds, and runs the feed gate on it', () => {
  const ci = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
  const job = ci.slice(ci.indexOf('\n  mac-intel:'), ci.indexOf('\n  secret-scan:'));
  assert.match(job, /npx electron-builder --mac --publish never -c\.mac\.identity=null -c\.mac\.notarize=false/,
    'package.json\'s targets (universal), so the x64 slice smoked here is the one Intel users get');
  assert.ok(!/--x64/.test(job), 'no separate x64 build that nobody ships');
  assert.match(job, /assert-release-assets\.mjs --tag "\$TAG" --platform darwin --local/);
});

test('the README link survives the switch (the alias name every release carries) and never promises Intel early', () => {
  const readme = fs.readFileSync('README.md', 'utf8');
  const row = readme.split('\n').find((l) => l.startsWith('| **macOS**')) ?? '';
  assert.match(row, /releases\/latest\/download\/AIOS-arm64\.dmg\)/, 'works before the first universal release and, through the alias, after it');
  assert.match(row, /Intel from the first release after 0\.18\.1/, 'main\'s README is read before that release exists: it must not offer Intel today');
});
