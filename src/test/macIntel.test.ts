/**
 * Intel Macs (#303). The App ships for Apple silicon only, and three gates would mis-judge a build
 * that also targets Intel. Each test below fails against the code before this change:
 *
 *   - verify-package decided "this machine's bundle" from the FOLDER NAME. electron-builder writes an
 *     x64 bundle to plain dist/mac/, so on an Apple-silicon runner it ran that bundle's live smoke
 *     under Rosetta, where it loses the fast gates' 25 s race with no gate failing (measured).
 *   - verify-signing refused any dist/ with two bundles, so a release carrying arm64 + x64 could not
 *     be verified at all.
 *   - the update-feed gate passed a feed that offers an Intel Mac nothing: electron-updater's
 *     MacUpdater drops every file with "arm64" in its name on Intel.
 *
 * Plus the CI job that runs the x64 build on a real Intel runner, and the smoke's ceiling, which now
 * reports what it used instead of dying as "Object has been destroyed".
 * (The canary comment and the README's macOS floor change in the same PR, as docs; not pinned here.)
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as cp from 'node:child_process';
import { assertReleaseAssets, macArchsFromBuild, macUpdateFiles } from '../core/releaseAssets';

const probe = (js: string): string =>
  cp.execFileSync(process.execPath, ['--input-type=module', '-e', `import * as m from './scripts/macArch.mjs'; ${js}`], { encoding: 'utf8' }).trim();
const j = (js: string): unknown => JSON.parse(probe(`console.log(JSON.stringify(${js}))`));

/* ─── which bundle runs here: the Mach-O header, never the folder name ─── */

test('lipo output parses into slices, and only a bundle with this machine\'s slice runs natively', () => {
  assert.deepEqual(j(`m.parseLipoArchs('x86_64 arm64\\n')`), ['x86_64', 'arm64']);
  assert.deepEqual(j(`m.parseLipoArchs('')`), []);
  assert.equal(j(`m.canRunNatively(['x86_64'], 'arm64')`), false, 'an x64 bundle on Apple silicon would run under Rosetta: skip its smoke');
  assert.equal(j(`m.canRunNatively(['arm64'], 'x86_64')`), false);
  assert.equal(j(`m.canRunNatively(['x86_64', 'arm64'], 'arm64')`), true, 'a universal bundle has the native slice');
  assert.equal(j(`m.canRunNatively(['x86_64', 'arm64'], 'x86_64')`), true);
  assert.equal(j(`m.canRunNatively([], 'arm64')`), false, 'an unreadable bundle is never taken for native');
});

test('verify-package asks the binary, not the folder, before running a live smoke', () => {
  const v = fs.readFileSync('scripts/verify-package.mjs', 'utf8');
  assert.ok(!/mac-\(arm64\|x64\)/.test(v), 'the folder-name test that took dist/mac/ (x64) for native is gone');
  assert.match(v, /canRunNatively\(archs, arch\)/, 'the live smoke is gated on the bundle\'s own slices');
  assert.match(v, /live smoke skipped \(bundle is/, 'a skip says which architecture it skipped, never silent');
});

test('a run that would launch no bundle at all is an error, not a pass', () => {
  const two = j(`m.liveSmokePlan([{ app: 'dist/mac-arm64/AIOS.app', archs: ['arm64'] }, { app: 'dist/mac/AIOS.app', archs: ['x86_64'] }], 'arm64')`) as { run: string[]; skip: string[]; error: string };
  assert.deepEqual(two.run, ['dist/mac-arm64/AIOS.app']);
  assert.deepEqual(two.skip, ['dist/mac/AIOS.app'], 'the x64 bundle is skipped on Apple silicon, and that is fine: the arm64 one launches');
  assert.equal(two.error, '');
  const none = j(`m.liveSmokePlan([{ app: 'dist/mac/AIOS.app', archs: ['x86_64'] }], 'arm64')`) as { run: string[]; error: string };
  assert.deepEqual(none.run, []);
  assert.match(none.error, /nothing was launched/, 'an x64-only build on an Apple-silicon runner would otherwise pass with no smoke');
  const uni = j(`m.liveSmokePlan([{ app: 'dist/mac-universal/AIOS.app', archs: ['x86_64', 'arm64'] }], 'x86_64')`) as { run: string[]; error: string };
  assert.deepEqual(uni.run, ['dist/mac-universal/AIOS.app']);
  assert.match(fs.readFileSync('scripts/verify-package.mjs', 'utf8'), /if \(plan\.error\) fail\(plan\.error\);/, 'verify-package fails on it');
});

test('every slice finds a node-pty it can load, in node-pty\'s own search order', () => {
  assert.deepEqual(j(`m.ptyDirsFor('x86_64')`), ['build/Release', 'build/Debug', 'prebuilds/darwin-x64'],
    'uname says x86_64, node-pty\'s prebuild folder says x64');
  assert.deepEqual(j(`m.ptyDirsFor('arm64')`), ['build/Release', 'build/Debug', 'prebuilds/darwin-arm64']);
  assert.deepEqual(j(`m.missingSlices(['x86_64', 'arm64'], ['arm64'])`), ['x86_64']);
  const v = fs.readFileSync('scripts/verify-package.mjs', 'utf8');
  assert.match(v, /for \(const app of apps\) checkNativeArchs\(app\);/, 'the native-arch check runs on every macOS bundle');
  assert.match(v, /\['pty\.node', 'spawn-helper'\]/, 'both the module and the helper node-pty execs are checked');
});

/* ─── verify-signing judges every bundle, and still refuses a leftover ─── */

test('two bundles for two architectures are both judged; two for the same one are refused', () => {
  const both = j(`m.bundlesToJudge([{ app: 'dist/mac-arm64/AIOS.app', archs: ['arm64'] }, { app: 'dist/mac/AIOS.app', archs: ['x86_64'] }])`) as { apps: string[]; error: string };
  assert.deepEqual(both.apps, ['dist/mac-arm64/AIOS.app', 'dist/mac/AIOS.app'], 'an arm64 + x64 release is verified whole');
  assert.equal(both.error, '');

  const stale = j(`m.bundlesToJudge([{ app: 'dist/mac-universal/AIOS.app', archs: ['x86_64', 'arm64'] }, { app: 'dist/mac-arm64/AIOS.app', archs: ['arm64'] }])`) as { apps: string[]; error: string };
  assert.deepEqual(stale.apps, [], 'nothing is judged when one bundle must be a leftover');
  assert.match(stale.error, /both contain arm64/);
  assert.match(stale.error, /mac-universal/);
  assert.match(stale.error, /mac-arm64/);

  assert.match((j(`m.bundlesToJudge([])`) as { error: string }).error, /no \.app found/);
  assert.match((j(`m.bundlesToJudge([{ app: 'dist/mac/AIOS.app', archs: [] }])`) as { error: string }).error, /cannot read the architecture/);
});

test('verify-signing loops over what bundlesToJudge returns instead of refusing a second bundle', () => {
  const v = fs.readFileSync('scripts/verify-signing.mjs', 'utf8');
  assert.match(v, /import \{ bundlesToJudge, findMacBundles \} from '\.\/macArch\.mjs';/);
  assert.match(v, /for \(const appPath of locateApps\(\)\) \{/, 'every located bundle goes through every check');
  assert.ok(!/more than one AIOS\.app under dist\//.test(v), 'two bundles are no longer refused for being two');
});

/* ─── an Intel Mac must find its update ─── */

const macManifest = (version: string, target: string, files: string[]): string =>
  `version: ${version}\nfiles:\n`
  + files.map((f) => `  - url: ${f}\n    sha512: BASE64==\n    size: 123\n`).join('')
  + `path: ${target}\nsha512: BASE64==\nreleaseDate: '2026-12-03T00:00:00.000Z'\n`;

const feed = (target: string, files: string[], macArchs?: string[]) => assertReleaseAssets({
  platform: 'darwin', tag: 'v0.19.0', pkgVersion: '0.19.0',
  manifestText: macManifest('0.19.0', target, files),
  assets: [...files, 'latest-mac.yml', ...files.filter((f) => f.endsWith('.zip')).map((f) => f.replace(/\.zip$/, '.dmg'))],
  macArchs,
});

test('the update filter mirrors electron-updater\'s MacUpdater, which still matches on "arm64" in the name', () => {
  const src = fs.readFileSync('node_modules/electron-updater/out/MacUpdater.js', 'utf8');
  assert.match(src, /pathname\.includes\("arm64"\)/, 'if electron-updater changes how it tells arm64 files apart, macUpdateFiles must follow');
  assert.deepEqual(macUpdateFiles(['AIOS-arm64.zip'], false), [], 'an arm64-only feed leaves an Intel Mac nothing');
  assert.deepEqual(macUpdateFiles(['AIOS-arm64.zip', 'AIOS-x64.zip'], false), ['AIOS-x64.zip']);
  assert.deepEqual(macUpdateFiles(['AIOS-arm64.zip', 'AIOS-x64.zip'], true), ['AIOS-arm64.zip']);
  assert.deepEqual(macUpdateFiles(['AIOS-universal.zip'], true), ['AIOS-universal.zip'], 'Apple silicon takes a universal build');
  assert.deepEqual(macUpdateFiles(['AIOS-universal.zip'], false), ['AIOS-universal.zip']);
});

test('the build config decides whether Intel must be served', () => {
  assert.deepEqual(macArchsFromBuild({ build: { mac: { target: [{ target: 'dmg', arch: ['arm64'] }] } } }), ['arm64']);
  assert.deepEqual(macArchsFromBuild({ build: { mac: { target: [{ target: 'dmg', arch: ['arm64', 'x64'] }, { target: 'zip', arch: ['arm64', 'x64'] }] } } }), ['arm64', 'x64']);
  assert.deepEqual(macArchsFromBuild({ build: { mac: { target: [{ target: 'dmg', arch: 'universal' }] } } }), ['universal']);
  assert.deepEqual(macArchsFromBuild({}), []);
});

test('an arm64-only build passes and says Intel is not served; shipping Intel with an arm64-only feed fails', () => {
  const today = feed('AIOS-arm64.zip', ['AIOS-arm64.zip'], ['arm64']);
  assert.equal(today.ok, true, today.errors.join('\n'));
  assert.ok(today.checks.some((c) => /Intel Macs are not served: build\.mac targets arm64 only/.test(c)));

  const broken = feed('AIOS-arm64.zip', ['AIOS-arm64.zip'], ['arm64', 'x64']);
  assert.equal(broken.ok, false, 'Intel clients of this release would never update');
  assert.ok(broken.errors.some((e) => /offers an Intel Mac no zip/.test(e) && /MacUpdater/.test(e)), broken.errors.join('\n'));
});

test('two artifacts and a universal build both serve each Mac; a universal named "arm64" does not', () => {
  const two = feed('AIOS-x64.zip', ['AIOS-x64.zip', 'AIOS-arm64.zip'], ['arm64', 'x64']);
  assert.equal(two.ok, true, two.errors.join('\n'));
  assert.ok(two.checks.some((c) => /Intel Mac's MacUpdater takes "AIOS-x64\.zip"; an Apple-silicon Mac's takes "AIOS-arm64\.zip"/.test(c)), two.checks.join('\n'));

  const uni = feed('AIOS-universal.zip', ['AIOS-universal.zip'], ['universal']);
  assert.equal(uni.ok, true, uni.errors.join('\n'));

  const misnamed = feed('AIOS-universal-arm64.zip', ['AIOS-universal-arm64.zip'], ['universal']);
  assert.equal(misnamed.ok, false, 'Intel updaters filter out any file with arm64 in its name, universal or not');
});

test('the gate reads build.mac from package.json, so the rule arms itself when Intel ships', () => {
  const s = fs.readFileSync('scripts/assert-release-assets.mjs', 'utf8');
  assert.match(s, /macArchs: macArchsFromBuild\(pkg\)/);
});

/* ─── the Intel runner, and what the smoke reports ─── */

test('CI builds and smokes x64 on a real Intel runner, proves it is one, and never spends a model call', () => {
  const ci = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
  const job = ci.slice(ci.indexOf('\n  mac-intel:'), ci.indexOf('\n  secret-scan:'));
  assert.ok(job.length > 100, 'the mac-intel job exists');
  assert.match(job, /runs-on: macos-15-intel/);
  assert.match(job, /AIOS_SMOKE_CHAT: '0'/, 'the real-session chat gate is off by name, not by luck');
  assert.match(job, /\[ "\$\(uname -m\)" = x86_64 \]/, 'the job fails if the runner is not x64');
  assert.match(job, /sysctl\.proc_translated/, '…or if it runs under Rosetta');
  assert.match(job, /npx electron-rebuild -f -w node-pty/, 'node-pty is rebuilt for the runner before the unit tests');
  assert.match(job, /node --test --test-timeout=120000 "out\/test\/\*\.test\.js"/);
  assert.match(job, /npm run smoke/);
  assert.match(job, /electron-builder --mac --publish never -c\.mac\.identity=null -c\.mac\.notarize=false/, 'the universal the release builds (macUniversal.test.ts)');
  assert.match(job, /npm run verify:package/);
  assert.match(job, /AIOS_SMOKE_STRICT: '1'/);
  assert.match(job, /run: npm run test:e2e:view\n\s+env:\n\s+AIOS_VIEW_E2E_STRICT: '1'/, 'the page lifecycle, where a skip is a failure');
});

test('the smoke reports how much of its 25 s ceiling it used, and names the ceiling when it loses', () => {
  const main = fs.readFileSync('src/main/main.ts', 'utf8');
  assert.match(main, /const FAST_GATES_CEILING_MS = 25000;/, 'the ceiling itself is unchanged');
  assert.match(main, /shell-smoke: fast gates took /, 'a run that fits reports its share of the ceiling');
  assert.match(main, /shell-smoke: FAIL — the fast gates did not finish within/, 'a run that does not fit says it was the clock');
  assert.match(main, /clearTimeout\(ceiling\);/, 'a passing run never prints the ceiling\'s FAIL line while the chat gates run');
  const v = fs.readFileSync('scripts/verify-package.mjs', 'utf8');
  assert.match(v, /fast gates took\|FAIL — the fast gates/, 'verify-package echoes the measurement, so the packaged run reports it too');
});
