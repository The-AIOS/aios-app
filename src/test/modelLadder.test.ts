/**
 * #211: the model picker's current models come from the framework's resolve-tier, never a copy in the
 * App; the App's own list only names what the framework does not list.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { frameworkLadder, modelLabel, mergeLadder, ladderAfterRefresh } from '../core/modelLadder';
import { bashLookup } from '@the-aios/surface-core/bashResolve';

test('the framework v0.8.21 ladder (real resolve-tier --list output) gives the current family, Fable 5.2 included', () => {
  const list = fs.readFileSync('src/test/fixtures/resolve-tier-list.v0.8.21.txt', 'utf8');
  assert.deepEqual(frameworkLadder(list, 'claude-opus-5-5[1m]'), [
    { label: 'Fable 5.2', value: 'claude-fable-5-2' },
    { label: 'Opus 5.5 — 1M context', value: 'claude-opus-5-5[1m]' },
    { label: 'Sonnet 5.5', value: 'claude-sonnet-5-5' },
    { label: 'Haiku 5.5', value: 'claude-haiku-5-5' },
  ]);
});

test('the framework v0.8.27 ladder (real resolve-tier --list output) gives Opus 5.6 and Sonnet 5.6', () => {
  const list = fs.readFileSync('src/test/fixtures/resolve-tier-list.v0.8.27.txt', 'utf8');
  assert.deepEqual(frameworkLadder(list, 'claude-opus-5-6[1m]'), [
    { label: 'Fable 5.2', value: 'claude-fable-5-2' },
    { label: 'Opus 5.6 — 1M context', value: 'claude-opus-5-6[1m]' },
    { label: 'Sonnet 5.6', value: 'claude-sonnet-5-6' },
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

test('the wiring: modelOptions merges the framework ladder by the ladder\'s rank; a failed refresh keeps the menu; bash is found once, and looked for again while missing', () => {
  const src = fs.readFileSync('src/main/aios.ts', 'utf8');
  assert.match(src, /export function modelOptions\(\): \{ label: string; value: string \}\[\] \{\s*\n\s*refreshFrameworkLadder\(\);[\s\S]{0,300}const out = mergeLadder\(fwLadder\.models, MODEL_LADDER\);/);
  assert.match(src, /run\(\['--list'\]\)[\s\S]{0,120}run\(\['--launch-model', 'judgment'\]\)/);
  const refresh = src.slice(src.indexOf('function refreshFrameworkLadder('), src.indexOf('export function modelOptions('));
  assert.match(refresh, /models: ladderAfterRefresh\(fwLadder\.models, list, judgment\)/, 'the answer goes through ladderAfterRefresh');
  assert.doesNotMatch(refresh, /models: \[\]/, 'no failure path empties the menu');
  assert.match(src, /const ladderBash = bashLookup\(resolveBashAsync\);/, '#289: found once, asked again while not found, never blocking');
  assert.match(refresh, /void \(async \(\) => \{\s*const bash = await ladderBash\(\);\s*if \(!bash\) \{ fwLadder = \{ models: fwLadder\.models, at: Date\.now\(\) \}; return; \}/, 'the lookup runs inside the background refresh');
  assert.doesNotMatch(refresh, /resolveBash\(\)/, 'no synchronous `where bash` on the picker\'s path');
  const ladder = src.slice(src.indexOf('const MODEL_LADDER = ['), src.indexOf('];', src.indexOf('const MODEL_LADDER = [')));
  assert.ok(ladder.indexOf("'claude-fable-5-1'") > ladder.indexOf("'claude-haiku-5-5'"), 'Fable 5.1 is listed only as a previous generation');
});

test('the first picker, before the framework answers, offers the current frontier model first (the fallback)', async () => {
  const { MODEL_OPTIONS } = await import('../main/aios');
  const app = MODEL_OPTIONS.filter((m) => m.value);
  assert.equal(mergeLadder([], app)[0].value, 'claude-fable-5-2');
});

test('merged in the ladder\'s rank: with v0.8.27, the 5.6 models are current, 1M before plain, then the previous generations', async () => {
  const { MODEL_OPTIONS } = await import('../main/aios');
  const app = MODEL_OPTIONS.filter((m) => m.value);
  const fw = frameworkLadder(fs.readFileSync('src/test/fixtures/resolve-tier-list.v0.8.27.txt', 'utf8'), 'claude-opus-5-6[1m]');
  const merged = mergeLadder(fw, app);
  assert.deepEqual(merged.map((m) => m.value), [
    'claude-fable-5-2', 'claude-opus-5-6[1m]', 'claude-opus-5-6', 'claude-sonnet-5-6[1m]', 'claude-sonnet-5-6', 'claude-haiku-5-5',
    'claude-fable-5-1', 'claude-opus-5-5[1m]', 'claude-opus-5-5', 'claude-sonnet-5-5[1m]', 'claude-sonnet-5-5',
    'claude-opus-5[1m]', 'claude-opus-5', 'claude-sonnet-5', 'claude-haiku-4-5-20251001',
  ]);
  assert.deepEqual(merged.slice(0, 6).map((m) => m.label),
    ['Fable 5.2', 'Opus 5.6 — 1M context', 'Opus 5.6', 'Sonnet 5.6 — 1M context', 'Sonnet 5.6', 'Haiku 5.5']);
});

test('with v0.8.21 to v0.8.26 (the same list), the 5.5 models stay current and 5.6 is still offered, after them', async () => {
  const { MODEL_OPTIONS } = await import('../main/aios');
  const app = MODEL_OPTIONS.filter((m) => m.value);
  const fw = frameworkLadder(fs.readFileSync('src/test/fixtures/resolve-tier-list.v0.8.21.txt', 'utf8'), 'claude-opus-5-5[1m]');
  assert.deepEqual(mergeLadder(fw, app).map((m) => m.value), [
    'claude-fable-5-2', 'claude-opus-5-5[1m]', 'claude-opus-5-5', 'claude-sonnet-5-5[1m]', 'claude-sonnet-5-5', 'claude-haiku-5-5',
    'claude-opus-5-6[1m]', 'claude-opus-5-6', 'claude-sonnet-5-6[1m]', 'claude-sonnet-5-6',
    'claude-fable-5-1', 'claude-opus-5[1m]', 'claude-opus-5', 'claude-sonnet-5', 'claude-haiku-4-5-20251001',
  ]);
  /* A framework that moves on: its model leads, and the fallback drops to the previous generations. */
  const next = frameworkLadder('frontier claude-fable-5-3\njudgment <inherit default>\nscale claude-sonnet-5-5\nfast claude-haiku-5-5\n', 'claude-opus-5-5[1m]');
  const v = mergeLadder(next, app).map((m) => m.value);
  assert.equal(v[0], 'claude-fable-5-3');
  assert.ok(v.indexOf('claude-fable-5-2') > v.indexOf('claude-haiku-5-5'), 'the old fallback is a previous generation now');
});

test('a failed or unreadable refresh keeps the models already shown', () => {
  const shown = [{ label: 'Fable 5.2', value: 'claude-fable-5-2' }];
  assert.deepEqual(ladderAfterRefresh(shown, null, null), shown, 'a timeout or error');
  assert.deepEqual(ladderAfterRefresh(shown, 'garbage\n', null), shown, 'nothing readable');
  assert.deepEqual(ladderAfterRefresh(shown, 'frontier claude-fable-5-3\n', null).map((m) => m.value), ['claude-fable-5-3'], 'a real answer replaces it');
  assert.deepEqual(ladderAfterRefresh([], null, null), [], 'and with nothing shown yet, nothing');
});

test('core/modelLadder.ts is byte-identical with AIOS Glass\'s copy (until the shared package carries it)', async () => {
  const crypto = await import('node:crypto');
  const sha = crypto.createHash('sha256').update(fs.readFileSync('src/core/modelLadder.ts')).digest('hex').slice(0, 16);
  assert.equal(sha, '0163748cd64d69d5', 'core/modelLadder.ts changed: make the same edit in AIOS Glass and update the pin in both');
});

test('#289: a bash not found is asked for again on the next refresh; a bash found is not', async () => {
  const answers: (string | null)[] = [null, null, 'C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\other\\bash.exe'];
  let asked = 0;
  const lookup = bashLookup(async () => answers[asked++]);
  assert.equal(await lookup(), null, 'no Git Bash yet');
  assert.equal(await lookup(), null, 'still none: asked again');
  assert.equal(asked, 2);
  assert.equal(await lookup(), 'C:\\Program Files\\Git\\bin\\bash.exe', 'Setup installed it: found without a restart');
  assert.equal(await lookup(), 'C:\\Program Files\\Git\\bin\\bash.exe', 'kept');
  assert.equal(await lookup(), 'C:\\Program Files\\Git\\bin\\bash.exe');
  assert.equal(asked, 3, 'a found bash is not looked up again');
});
