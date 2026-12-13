/**
 * The App runs the shared package from this repository, at the version this repository holds.
 *
 * `@the-aios/surface-core` is a workspace (packages/core) and a dependency at an exact version. npm links
 * the workspace only while that version is the workspace's own. Bump packages/core and forget the
 * dependency, and once the older version is on the registry npm can install THAT in its place:
 * the package's tests then pass against the new source while the App runs, and ships, the
 * published old one. Nothing else would say so, because both have a dist/.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.join(__dirname, '..', '..');
const json = (rel: string) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

test('the App depends on exactly the version of the shared package this repository holds', () => {
  const app = json('package.json');
  const core = json('packages/core/package.json');
  assert.equal(core.name, '@the-aios/surface-core');
  assert.deepEqual(app.workspaces, ['packages/core']);
  assert.match(core.version, /^\d+\.\d+\.\d+$/, 'a plain version');
  assert.equal(app.dependencies['@the-aios/surface-core'], core.version,
    'bump the dependency with the package, and run npm install so the lockfile follows');
});

test('the lockfile links the workspace, and never a copy from the registry', () => {
  const lock = json('package-lock.json');
  const core = json('packages/core/package.json');
  const linked = lock.packages['node_modules/@the-aios/surface-core'];
  assert.ok(linked, 'the lockfile must know the package');
  assert.equal(linked.link, true, 'it must be a link to the workspace');
  assert.equal(linked.resolved, 'packages/core');
  assert.equal(lock.packages['packages/core'].version, core.version, 'the lockfile is stale: run npm install');
  assert.equal(lock.packages[''].dependencies['@the-aios/surface-core'], core.version);
});

test('the package is @the-aios/surface-core, and only its own repository publishes it', () => {
  const core = json('packages/core/package.json');
  assert.equal(core.name, '@the-aios/surface-core');
  assert.equal(core.repository.url, 'git+https://github.com/The-AIOS/surface-core.git');
  assert.equal(core.repository.directory, undefined, 'the package is its repository\'s root there');
  const wfDir = path.join(ROOT, '.github', 'workflows');
  for (const f of fs.readdirSync(wfDir)) {
    const text = fs.readFileSync(path.join(wfDir, f), 'utf8');
    assert.doesNotMatch(text, /npm publish/, `${f}: nothing here publishes to npm`);
    assert.doesNotMatch(text, /core-v\*/, `${f}: no package tags here`);
  }
  /* The old name is gone from code, tests, scripts and docs: a stray import of it would resolve to nothing. */
  const stray: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', 'out', 'dist', '.test-out', '.git'].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|js|mjs|cjs|json|md|yml)$/.test(e.name) && e.name !== 'package-lock.json' && e.name !== 'sharedCore.test.ts'
        && /@the-aios(\/|\\\/)core(?![\w-])/.test(fs.readFileSync(p, 'utf8'))) stray.push(path.relative(ROOT, p));
    }
  };
  for (const d of ['src', 'scripts', 'packages', '.github', 'renderer']) walk(path.join(ROOT, d));
  for (const f of ['package.json', 'CLAUDE.md', 'README.md', 'RELEASING.md', 'LICENSE-AUDIT.md']) {
    if (/@the-aios(\/|\\\/)core(?![\w-])/.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))) stray.push(f);
  }
  assert.deepEqual(stray, [], 'files still naming @the-aios/core');
});
