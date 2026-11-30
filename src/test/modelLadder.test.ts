/**
 * #211: the model picker's current models come from the framework's resolve-tier, never a copy in the
 * App; the App's own list only names what the framework does not list.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { frameworkLadder, modelLabel } from '../core/modelLadder';

test('the framework v0.8.21 ladder (real resolve-tier --list output) gives the current family, Fable 5.2 included', () => {
  const list = fs.readFileSync('src/test/fixtures/resolve-tier-list.v0.8.21.txt', 'utf8');
  assert.deepEqual(frameworkLadder(list, 'claude-opus-5-5[1m]'), [
    { label: 'Fable 5.2', value: 'claude-fable-5-2' },
    { label: 'Opus 5.5 — 1M context', value: 'claude-opus-5-5[1m]' },
    { label: 'Sonnet 5.5', value: 'claude-sonnet-5-5' },
    { label: 'Haiku 5.5', value: 'claude-haiku-5-5' },
  ]);
});

test('a framework that moves to a new model is followed with no App release', () => {
  const list = 'frontier    claude-fable-5-3\njudgment    <inherit default>\nscale       claude-sonnet-6\nfast        claude-haiku-5-5\nmechanical  claude-sonnet-4-6\n';
  assert.deepEqual(frameworkLadder(list, 'claude-opus-6[1m]').map((m) => m.value), ['claude-fable-5-3', 'claude-opus-6[1m]', 'claude-sonnet-6', 'claude-haiku-5-5']);
  assert.ok(!frameworkLadder(list, null).some((m) => m.value.includes('sonnet-4-6')), 'the legacy mechanical alias is not offered');
});

test('anything that is not a Claude model id is ignored; an unreadable answer gives an empty ladder', () => {
  assert.deepEqual(frameworkLadder('frontier rm -rf /\nscale $(id)\nfast claude-haiku-5-5\n', null), [{ label: 'Haiku 5.5', value: 'claude-haiku-5-5' }]);
  assert.deepEqual(frameworkLadder('', null), []);
  assert.deepEqual(frameworkLadder('judgment <inherit default>\n', 'not-a-model'), []);
});

test('labels come from the id', () => {
  assert.equal(modelLabel('claude-fable-5-2'), 'Fable 5.2');
  assert.equal(modelLabel('claude-opus-5-5[1m]'), 'Opus 5.5 — 1M context');
  assert.equal(modelLabel('claude-haiku-4-5-20251001'), 'Haiku 4.5');
  assert.equal(modelLabel('claude-opus-5'), 'Opus 5');
});

test('the wiring: modelOptions puts the framework ladder first; the App list holds no current frontier model', () => {
  const src = fs.readFileSync('src/main/aios.ts', 'utf8');
  assert.match(src, /export function modelOptions\(\): \{ label: string; value: string \}\[\] \{\s*\n\s*refreshFrameworkLadder\(\);[\s\S]{0,200}const out = \[\.\.\.fwLadder\.models\];\s*\n\s*for \(const m of MODEL_LADDER\) if \(!out\.some/);
  assert.match(src, /run\(\['--list'\]\)[\s\S]{0,120}run\(\['--launch-model', 'judgment'\]\)/);
  const ladder = src.slice(src.indexOf('const MODEL_LADDER = ['), src.indexOf('];', src.indexOf('const MODEL_LADDER = [')));
  assert.ok(ladder.indexOf("'claude-fable-5-1'") > ladder.indexOf("'claude-haiku-5-5'"), 'Fable 5.1 is listed only as a previous generation');
});

test('core/modelLadder.ts is byte-identical with AIOS Glass\'s copy (until the shared package carries it)', async () => {
  const crypto = await import('node:crypto');
  const sha = crypto.createHash('sha256').update(fs.readFileSync('src/core/modelLadder.ts')).digest('hex').slice(0, 16);
  assert.equal(sha, '889354b5b6f2e214', 'core/modelLadder.ts changed: make the same edit in AIOS Glass and update the pin in both');
});
