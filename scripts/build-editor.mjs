#!/usr/bin/env node
/**
 * Bundle the live editor (editor/live/index.mjs) into renderer/vendor/cm-live.js.
 *
 * CodeMirror 6 is ESM-only, and the renderer loads plain scripts under `script-src 'self'`, so one IIFE exposing
 * `window.AiosLive` is the shape it can take. `npm run compile` runs this, so every start, test, smoke and package
 * builds it first. The output is generated, git-ignored, and proven by the smoke and the packaged-app check.
 */
import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

await build({
  entryPoints: [join(root, 'editor', 'live', 'index.mjs')],
  outfile: join(root, 'renderer', 'vendor', 'cm-live.js'),
  bundle: true,
  format: 'iife',
  globalName: 'AiosLive',
  minify: true,
  target: 'es2022',
  logLevel: 'warning',
});
console.log('build-editor ✓ renderer/vendor/cm-live.js');
