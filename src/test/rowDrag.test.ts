/**
 * #219: drag a session or terminal row in the Running card, the way you drag a tab. The wiring is read from the source;
 * the drop itself goes through moveTab, whose group rules are already tested with the tab strip.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const css = fs.readFileSync('renderer/theme.css', 'utf8');
const body = (name: string): string => {
  const at = app.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} not found in renderer/app.js — this test would measure nothing`);
  return app.slice(at, app.indexOf('\n}\n', at));
};

test('rows with a live tab here are draggable: sessions with their own pane, terminals that have not ended', () => {
  assert.match(body('sessionRow'), /if \(ownPane\) \{[\s\S]*?attachRowDrag\(r, ownPane\.id, 'sess'\);/, 'only a session with a tab here, like the arrows');
  assert.match(body('terminalRow'), /if \(!p\.exited\) attachRowDrag\(r, tid, 'term'\);/, 'an ended terminal cannot be moved');
});

test('a row drop is a tab drop: moveTab without keepGroup, so the strip decides the group', () => {
  const f = body('attachRowDrag');
  assert.match(f, /setData\('application\/x-aios-session-row', String\(paneId\)\)/, 'its own private drag type');
  assert.match(f, /moveTab\(zone, id, paneId, ev\.clientY - b\.top > b\.height \/ 2\);/, 'no keepGroup argument: dropping regroups');
  assert.doesNotMatch(f, /moveTab\([^)]*true\)/, 'never keepGroup');
});

test('a drop stays in its own strip and section, never on itself or an ended tab', () => {
  const f = body('rowDropOk');
  assert.match(f, /dragRow\.id === id/, 'not itself');
  assert.match(f, /dragRow\.kind !== kind/, 'a session row lands on session rows, a terminal row on terminal rows');
  assert.match(f, /zoneOf\(p\) === dragRow\.zone/, 'same strip, like a tab');
  assert.match(f, /!p\.exited/, 'not an ended tab');
});

test('a group heading takes a row: it joins the group at the end of that strip', () => {
  const f = body('wireRowDropHead');
  assert.match(f, /tabOrder\[hz\]\.filter\(\(x\) => tgOf\(x\) === gid/, 'the last tab of that group in that strip');
  assert.match(f, /moveTab\(zone, id, last, true\);/, 'dropped after a member of the group, so it takes its group');
  assert.match(body('pgroupRunner'), /if \(typeof wireRowDropHead === 'function'\) wireRowDropHead\(head, gid, hz\);/, 'every heading is wired');
});

test('the poll does not cancel a drag: the repaint is held and done on dragend', () => {
  assert.match(body('renderPulseRunning'), /if \(dragRow\) \{ runRepaintHeld = true; return; \}\n {2}const R = document\.getElementById\('pRun'\);/,
    'held before the card is rebuilt');
  assert.match(body('endRowDrag'), /if \(runRepaintHeld\) \{ runRepaintHeld = false; try \{ renderPulseRunning\(\); \}/, 'and painted once the drag ends');
  assert.match(app, /window\.addEventListener\('dragend', endRowDrag, true\);/, 'cleared from the window too, when a refresh replaced the source');
  assert.match(app, /window\.addEventListener\('mousemove', \(e\) => \{ if \(dragRow && e\.buttons === 0\) endRowDrag\(\); \}\);/);
});

test('a row drag is refused by the file drop zones and lights no overlays', () => {
  assert.match(app, /isInternalDrag = \(ev\) => \{[^}]*application\/x-aios-session-row/, 'no drop-here overlays');
  assert.match(app, /const ok = \(ev\) => \{[\s\S]{0,700}?if \(types\.includes\('application\/x-aios-session-row'\)\) return false;/, 'refused by attachDropZone');
  assert.match(body('isFileDrag'), /application\/x-aios-session-row/, 'never switches tabs by dwell');
  assert.match(app, /!ty\.includes\('application\/x-aios-session-row'\) && ty\.some\(/, 'the chat box does not take it');
});

test('the panel-card reorder is untouched: it only acts on a card drag', () => {
  assert.match(app, /return c && dragCardId && c\.id !== dragCardId \? c : null;/, 'a row drag sets no dragCardId, so the card drop ignores it');
});

test('however a row drag ends, the keyboard goes back to the tab in front, and the session does not come forward (#475)', () => {
  const run = (dragRow: unknown, held = false): unknown[] => {
    const did: unknown[] = [];
    new Function('did', `let dragRow = ${JSON.stringify(dragRow)}, runRepaintHeld = ${held}; const document = { querySelectorAll: () => [] }, clearRowDropHint = () => {};
      const renderPulseRunning = () => did.push('repaint'), keyboardToFront = (z) => did.push('front of ' + z); ${body('endRowDrag')}\n}\nendRowDrag(); endRowDrag();`)(did);
    return did;
  };
  assert.deepEqual(run({ id: 1, zone: 'term', kind: 'sess' }), ['front of term'], 'let go without a drop: once, though the end of a drag is heard twice');
  assert.deepEqual(run({ id: 1, zone: 'main', kind: 'term' }, true), ['repaint', 'front of main'], 'after the held repaint, which rebuilds the rows');
  assert.deepEqual(run(null), [], 'no row was dragged');
  for (const f of ['attachRowDrag', 'wireRowDropHead']) {
    assert.match(body(f), /dragRow = null;[^\n]*\n[\s\S]*?moveTab\([^\n]*\n {4}keyboardToFront\(zone\);/, f + ': after the drop too');
    assert.doesNotMatch(body(f), /setActive|focusAfterTabDrop/, f);
  }
});

test('the arrows stay as the keyboard path, and still never regroup', () => {
  assert.match(body('moveSessionTab'), /moveTab\(z, paneId, order\[j\], dir > 0, true\);/);
});

test('the drop line and the heading hint are styled', () => {
  assert.match(css, /\.prow2\.drop-before \{/);
  assert.match(css, /\.prow2\.drop-after \{/);
  assert.match(css, /\.pgroup-head\.drop-into \{/);
});
