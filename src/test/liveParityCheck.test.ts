/** The live parity gate's waits and zoom verdict (src/main/liveParityCheck.ts): the gate reads what the editor shows once it
    has settled by itself, for at most a bound, and the zoom verdict fails each way the zoom can miss the text or the bars. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { settle, zoomProblems, SETTLE_MS, type ZoomReading } from '../main/liveParityCheck';

/* What CI's Linux run read 300 ms after a zoom from 1 to 1.5 (the font and the line had grown, the bar had not), and what the
   bar reads once CodeMirror has measured the zoomed line. */
const at0: ZoomReading = { font: 14.5, line: 24.640625, bar: 24.640625 };
const stale: ZoomReading = { font: 21.75, line: 36.96875, bar: 24.640625 };
const followed: ZoomReading = { font: 21.75, line: 36.96875, bar: 36.96875 };

/** A page as the gate sees it: each rendering frame (`next()` resolving true) shows the next reading, a clock that moves
    `step` ms per wait, and how many times the gate waited. */
function page(readings: ZoomReading[], { frames = true, step = 16 } = {}) {
  let i = 0, t = 0, waits = 0;
  return {
    read: () => readings[Math.min(i, readings.length - 1)],
    next: async () => { waits++; t += step; if (frames) i++; return frames; },
    now: () => t,
    get waits() { return waits; },
  };
}
const followsZoom = (v: ZoomReading) => zoomProblems(1, 1.5, at0, v).length === 0;

test('CI\'s reading fails the zoom check; the same zoom with the bar measured passes it', () => {
  assert.deepEqual(zoomProblems(1, 1.5, at0, stale), ['the change bar did not follow the zoomed line']);
  assert.deepEqual(zoomProblems(1, 1.5, at0, followed), []);
});

test('the zoom verdict is the gate\'s three checks, each failing on its own', () => {
  assert.deepEqual(zoomProblems(1, 1, at0, at0), ['the editor zoom did not change (1 → 1)']);
  assert.deepEqual(zoomProblems(1, Number.NaN, at0, at0), ['the editor zoom did not change (1 → NaN)']);
  assert.deepEqual(zoomProblems(1, 1.5, at0, { ...followed, font: 14.5 }), ['the editor zoom did not reach the text (14.5px → 14.5px at ×1.5)']);
  assert.deepEqual(zoomProblems(1, 1.5, at0, { font: 21.75, line: 24.640625, bar: 24.640625 }), ['the change bar did not follow the zoomed line'],
    'a line that did not grow is not a followed bar, even with the bar at its height');
  assert.deepEqual(zoomProblems(1.5, 1, followed, at0), [], 'zooming out: the line shrinks and the bar with it');
  assert.deepEqual(zoomProblems(1.5, 1, followed, { ...at0, bar: 36.96875 }), ['the change bar did not follow the zoomed line']);
  assert.ok(zoomProblems(1, 1.5, at0, { ...stale, bar: stale.line - 1.4 }).length === 0, 'within a pixel and a half is the line\'s height');
  assert.ok(zoomProblems(1, 1.5, at0, { ...stale, bar: stale.line - 1.5 }).length === 1);
});

test('the bar CodeMirror measures two frames after the zoom is read once it has followed, not before', async () => {
  const p = page([stale, stale, stale, followed]);
  const r = await settle(p.read, followsZoom, SETTLE_MS, p.next, p.now);
  assert.deepEqual(r.value, followed);
  assert.equal(r.frames, 3, 'the frames it took');
  assert.equal(p.waits, 3, 'and it stopped waiting there');
  assert.deepEqual(zoomProblems(1, 1.5, at0, r.value), []);
});

test('a bar that never follows is read at the bound and still fails', async () => {
  const p = page([stale]);
  const r = await settle(p.read, followsZoom, SETTLE_MS, p.next, p.now);
  assert.deepEqual(r.value, stale);
  assert.ok(r.ms >= SETTLE_MS && r.ms < SETTLE_MS + 16, `${r.ms} ms`);
  assert.deepEqual(zoomProblems(1, 1.5, at0, r.value), ['the change bar did not follow the zoomed line']);
});

test('a page that renders no frame is waited on until the bound, never forever, and says it rendered none', async () => {
  const p = page([stale, followed], { frames: false, step: 100 });
  const r = await settle(p.read, followsZoom, SETTLE_MS, p.next, p.now);
  assert.equal(r.frames, 0);
  assert.deepEqual(r.value, stale, 'nothing the gate does moves the editor on: only a frame does');
  assert.equal(r.ms, SETTLE_MS);
});

test('a reading already settled costs no wait', async () => {
  const p = page([followed]);
  const r = await settle(p.read, followsZoom, SETTLE_MS, p.next, p.now);
  assert.equal(p.waits, 0);
  assert.deepEqual(r, { value: followed, frames: 0, ms: 0 });
});

test('settle reads through async reads too (main reads the page that way)', async () => {
  const values = ['a', 'a', 'b'];
  let i = 0;
  const r = await settle(async () => values[Math.min(i, 2)], (v) => v !== 'a', SETTLE_MS, async () => { i++; }, () => i * 25);
  assert.equal(r.value, 'b');
  assert.equal(r.frames, 0, 'a plain wait is not a frame');
});

test('settle and zoomProblems run in the page from their source: no outer names', async () => {
  /* The gate inlines both into its page script (Function.prototype.toString). Rebuilt from that source alone, with nothing
     else in scope, they must still work. */
  const rebuilt = new Function(`return [${settle.toString()}, ${zoomProblems.toString()}];`)() as [typeof settle, typeof zoomProblems];
  const p = page([stale, followed]);
  const r = await rebuilt[0](p.read, (v: ZoomReading) => rebuilt[1](1, 1.5, at0, v).length === 0, SETTLE_MS, p.next, p.now);
  assert.deepEqual(r.value, followed);
  assert.deepEqual(rebuilt[1](1, 1.5, at0, stale), ['the change bar did not follow the zoomed line']);
});

/* The gate itself needs Electron; its wiring is read from the source, with a negative control for the read that failed. */
const gateOf = (src: string): string => {
  const i = src.indexOf('async function liveParitySmoke(');
  assert.ok(i >= 0, 'the live parity gate exists');
  return src.slice(i, src.indexOf('\n}\n', i));
};

test('the live parity gate reads the zoom, the find mark, the bars and the ruler once they settle, by frames, within the bound', () => {
  const gate = gateOf(fs.readFileSync('src/main/main.ts', 'utf8'));
  assert.match(gate, /const settle = \$\{settle\.toString\(\)\}, zoomProblems = \$\{zoomProblems\.toString\(\)\};/, 'the page runs the tested helpers');
  assert.match(gate, /const frame = \(\) => new Promise\(\(r\) => \{ setTimeout\(\(\) => r\(false\), 100\); requestAnimationFrame\(\(\) => r\(true\)\); \}\);/,
    'one rendering frame, or 100 ms on a page that renders none');
  const zoomRead = (x: string) => /o\.at1 = await settle\(measure, \(v\) => zoomProblems\(o\.z0, o\.z1, o\.at0\.value, v\)\.length === 0, \$\{SETTLE_MS\}, frame, now\);/.test(x);
  assert.ok(zoomRead(gate), 'after the zoom: read once the bar has followed, or at the bound');
  assert.equal(zoomRead(gate.replace('zoomProblems(o.z0, o.z1, o.at0.value, v).length === 0', 'true')), false, 'negative control');
  assert.doesNotMatch(gate, /setTimeout\(r, 300\)/, 'no fixed sleep stands in for the frames the editor needs');
  assert.match(gate, /o\.findMarks = await settle\(\(\) => host\.querySelectorAll\('\.cm-lp-find-cur'\)\.length, \(n\) => n === 1, \$\{SETTLE_MS\}, frame, now\);/);
  assert.match(gate, /o\.counts = await settle\(counts, \(c\) => c\.bars === 1 && c\.ruler === 1, \$\{SETTLE_MS\}, frame, now\);/);
  assert.match(gate, /o\.at0 = await settle\(measure, \(v\) => Math\.abs\(v\.bar - v\.line\) < 1\.5, \$\{SETTLE_MS\}, frame, now\);\s*await frame\(\);[^\n]*\n\s*setEdZoom\(/,
    'the zoom starts from a measured line, after the frame that measured it has ended');
  /* The verdict is the tested one, on the settled reading: nothing weaker than before. */
  assert.match(gate, /bad\.push\(\.\.\.zoomProblems\(Number\(r\.z0\), Number\(r\.z1\), at0\.value, at1\.value\)\);/);
  assert.match(gate, /if \(!f \|\| f\.count !== 1 \|\| f\.index !== 0 \|\| findMarks\.value !== 1\) bad\.push\('find did not select and mark the match'\);/);
  assert.match(gate, /if \(counts\.value\.bars !== 1 \|\| counts\.value\.ruler !== 1\) bad\.push\('the change bar or the ruler mark is missing'\);/);
});

test('the gate reads Tab, typing, Undo and Redo once the text changed, within the bound; checks that nothing changes still wait', () => {
  const gate = gateOf(fs.readFileSync('src/main/main.ts', 'utf8'));
  assert.match(gate, /const changed = async <T>\(read: \(\) => Promise<T>, from: T\): Promise<T> => \(await settle\(read, \(v\) => v !== from, SETTLE_MS, \(\) => sleep\(25\)\)\)\.value;/);
  for (const read of [
    'const tabbed = await changed(value, start);',
    'const tabUndone = await changed(value, tabbed);',
    'const typed = await changed(value, tabUndone);',
    'const undone = await changed(value, typed);',
    'const redone = await changed(value, undone);',
    "const fTyped = await changed(field, '');",
    'const fUndone = await changed(field, fTyped);',
    'const fRedone = await changed(field, fUndone);',
  ]) assert.ok(gate.includes(read), read);
  /* With no window in front Undo must change nothing: there is nothing to wait for, so those reads keep the menu's fixed wait. */
  assert.match(gate, /await menu\('undo', null, true\);\s*const unseen = await value\(\);/);
  assert.match(gate, /await menu\('undo', null, false\);\s*const unseen2 = await value\(\);/);
  assert.match(gate, /const liveAfter = await value\(\);/);
});
