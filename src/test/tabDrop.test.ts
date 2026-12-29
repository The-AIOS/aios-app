/** 0.17: drop a file onto a Running tab, or hold it there to switch to that session. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';

const app = fs.readFileSync('renderer/app.js', 'utf8');

test('a session tab is a drop target that types the path into THAT session', () => {
  assert.match(app, /attachDropZone\(p\.tab, \(paths\) => \{ if \(panes\.get\(id\) === p && !p\.exited\) \{ dropPathsInto\(id, p, paths\); setActive\(id\); \} \}, \{ accept: \(\) => panes\.get\(id\) === p && !p\.exited \}\);/);
  assert.match(app, /if \(opts\.accept && !opts\.accept\(\)\) return false;/, 'an exited session\'s tab never lights or swallows a drop (review)');
  assert.match(app, /const ok = \(ev\) => \{[\s\S]{0,500}?if \(types\.includes\('application\/x-aios-card'\)\) return false;/, 'a card drag is refused by the drop zone too, not only by the dwell (review)');
  assert.match(app, /if \(p && !p\.exited && active\[zoneOf\(p\)\] !== id\) setActive\(id\);/, 'holding over the tab already in front does nothing (review)');
  assert.match(app, /attachTabDragDwell\(p\.tab, id\);/);
});

test('holding a FILE over a tab switches to it; a tab or card reorder never does', () => {
  const fn = /function isFileDrag\(ev\) \{[\s\S]*?\n\}/.exec(app);
  assert.ok(fn);
  const isFileDrag = new Function(`${fn![0]}; return isFileDrag;`)() as (ev: unknown) => boolean;
  const ev = (types: string[]) => ({ dataTransfer: { types } });
  assert.equal(isFileDrag(ev(['Files'])), true, 'a file from Finder');
  assert.equal(isFileDrag(ev(['application/x-aios-path', 'text/plain'])), true, 'a file from the explorer');
  assert.equal(isFileDrag(ev(['application/x-aios-tab'])), false, 'a tab being reordered');
  assert.equal(isFileDrag(ev(['application/x-aios-card'])), false, 'a panel card being reordered');
  assert.equal(isFileDrag(ev(['text/plain'])), false, 'plain text is not a file');
});

test('a tab dropped on the strip comes to the front and takes the keyboard; a pill or a restored placeholder does not', () => {
  const drop = /tab\.addEventListener\('drop', \(ev\) => \{[\s\S]*?\n  \}\);/.exec(app);
  assert.ok(drop, 'the tab drop handler was not found');
  assert.match(drop![0], /const moved = dragTab;\n    dragTab = null;\n    focusAfterTabDrop\(moved\);/, 'the drop ends by handing the dragged tab to focusAfterTabDrop, after the drag state is cleared');
  const fn = /function focusAfterTabDrop\(d\) \{[\s\S]*?\n\}/.exec(app);
  assert.ok(fn, 'focusAfterTabDrop was not found');
  const run = (d: unknown, panes: Map<number, { kind: string }>, active: Record<string, number | null>): (number | string)[] => {
    const hit: (number | string)[] = [];
    new Function('panes', 'active', 'setActive', 'keyboardToFront', `${fn![0]}; return focusAfterTabDrop;`)(panes, active, (id: number) => hit.push(id), (z: string) => hit.push(`front of ${z}`))(d);
    return hit;
  };
  const panes = new Map([[1, { kind: 'term' }], [2, { kind: 'term' }], [3, { kind: 'restore' }]]);
  assert.deepEqual(run({ id: 2, zone: 'main' }, panes, { main: 1 }), [2], 'the dragged tab is activated');
  assert.deepEqual(run({ id: 3, zone: 'main' }, panes, { main: 1 }), ['front of main'], 'a restored placeholder is not resumed by a move: the tab in front gets the keyboard back');
  assert.deepEqual(run({ id: 2, zone: 'main', group: 'g1' }, panes, { main: 1 }), ['front of main'], 'a dragged group pill keeps the tab in front, and activates nothing: that would unfold its group');
  assert.deepEqual(run({ id: 9, zone: 'main' }, panes, { main: null }), ['front of main'], 'a tab that closed mid-drag is not activated');
  assert.deepEqual(run(null, panes, { main: 1 }), [], 'no drag state, nothing happens');
});
