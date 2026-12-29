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

test("a tab dropped on a group's pill joins the group at its end; a folded group stays folded (#279)", () => {
  const fn = /function wireTabDropChip\(c, gid, z\) \{[\s\S]*?\n\}/.exec(app);
  assert.ok(fn, 'wireTabDropChip was not found');
  assert.match(app, /function tgChip\(gid, z\) \{[\s\S]*?\n {2}wireTabDropChip\(c, gid, z\);[\s\S]*?\n\}/, 'every pill is wired');
  /** Drag `dragTab` over the pill of group g and drop it: what the pill accepted, and what it did. */
  const run = (dragTab: unknown, folded = false): { taken: boolean[]; did: unknown[] } => {
    const on: Record<string, (ev: unknown) => void> = {}, did: unknown[] = [], taken: boolean[] = [];
    const group: Record<number, string> = { 1: 'g', 2: 'g', 3: '', 4: 'other' };
    const c = { addEventListener: (k: string, f: (ev: unknown) => void) => { on[k] = f; }, classList: { add: (x: string) => did.push(x), remove: () => undefined } };
    new Function('c', 'dragTab', 'panes', 'tabOrder', 'tgOf', 'tgFoldedIn', 'clearDropHint', 'moveTab', 'keyboardToFront', 'focusAfterTabDrop', `${fn![0]}; wireTabDropChip(c, 'g', 'main');`)(
      c, dragTab, new Map([1, 2, 3, 4].map((i) => [i, {}])), { main: [1, 3, 2, 4] }, (id: number) => group[id], () => folded, () => undefined,
      (...a: unknown[]) => did.push(['move', ...a]), (z: string) => did.push('front of ' + z), (d: { id: number }) => did.push('to the front: ' + d.id));
    for (const k of ['dragover', 'drop']) {
      let ok = false;
      // what a drop from another program could carry: it is never read
      on[k]({ preventDefault: () => { ok = true; }, stopPropagation: () => undefined, dataTransfer: { types: ['application/x-aios-tab'], getData: () => { throw new Error('read'); } } });
      taken.push(ok);
    }
    return { taken, did };
  };
  assert.deepEqual(run({ id: 3, zone: 'main' }), { taken: [true, true], did: ['drop-into', ['move', 'main', 3, 2, true], 'to the front: 3'] }, 'after its last tab');
  assert.deepEqual(run({ id: 4, zone: 'main' }, true).did, ['drop-into', ['move', 'main', 4, 2, true], 'front of main'], 'from another group; bringing it to the front would unfold this one');
  for (const [why, d] of [['nothing of this window is dragged', null], ['a pill, which moves its group', { id: null, group: 'other', zone: 'main' }], ['a tab of the group', { id: 1, zone: 'main' }],
    ['a tab of the other strip', { id: 3, zone: 'term' }], ['a tab that closed meanwhile', { id: 9, zone: 'main' }]] as const) assert.deepEqual(run(d), { taken: [false, false], did: [] }, why);
  assert.match(app, /'\.tab\.drop-before, \.tab\.drop-after, \.tgchip\.drop-into'/, 'the hint is cleared with the others');
  assert.match(fs.readFileSync('renderer/theme.css', 'utf8'), /\.tgchip\.drop-into \.tgpill \{/);
});
