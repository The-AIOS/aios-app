/**
 * The live editor ships as one script: CodeMirror is ESM and the renderer loads plain scripts under
 * `script-src 'self'`, so scripts/build-editor.mjs bundles editor/live/index.mjs into renderer/vendor/cm-live.js.
 * `npm run compile` builds it (the file is never committed), so these tests run against what compile produced.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { importEsm } from './helpers/esm';

const root = path.join(__dirname, '..', '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf8');

test('the bundle is built by compile and defines AiosLive', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.scripts.compile, /npm run build:editor/, 'compile builds the bundle');
  assert.ok(pkg.scripts.compile.indexOf('build:editor') < pkg.scripts.compile.indexOf('tsc'), 'before tsc');
  assert.equal(pkg.scripts['build:editor'], 'node scripts/build-editor.mjs');
  assert.match(read('.gitignore'), /^renderer\/vendor\/$/m, 'the generated bundle is never committed');
  const file = path.join(root, 'renderer', 'vendor', 'cm-live.js');
  assert.ok(fs.existsSync(file), 'renderer/vendor/cm-live.js exists after compile');
  const sandbox: Record<string, any> = {};
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file });
  assert.equal(typeof sandbox.AiosLive?.create, 'function', 'window.AiosLive.create is a function');
  assert.equal(typeof sandbox.AiosLive.version, 'string');
});

test('index.html loads the bundle before app.js', () => {
  const html = read('renderer/index.html');
  const bundle = html.indexOf('<script src="vendor/cm-live.js"></script>');
  const app = html.indexOf('<script src="app.js"></script>');
  assert.ok(bundle !== -1, 'the bundle script tag is present');
  assert.ok(bundle < app, 'and comes before app.js');
});

test('the editor source is importable from tests', async () => {
  const mod = await importEsm('editor/live/index.mjs');
  assert.equal(typeof mod.version, 'string');
});

test('verify-package requires the live editor line', () => {
  const src = read('scripts/verify-package.mjs');
  assert.match(src, /live editor bundle OK/, 'the packaged smoke must print the live editor line');
  assert.ok(/never printed "live editor bundle OK"/.test(src), 'and a missing line is a failure');
  assert.ok((src.match(/liveEditorProven\(/g) ?? []).length >= 4, 'on every platform path (macOS, Linux, Windows) and its definition');
  assert.match(read('src/main/main.ts'), /shell-smoke: live editor bundle OK/, 'main prints the line');
});
