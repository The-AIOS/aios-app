/**
 * 0.18.1 hand test: `claude` started in a tab the operator named by hand. The session takes the tab's name, so the tab,
 * the Running card and the registry the bus addresses agree; it is typed only while the operator is not writing there.
 * Runs the real adoptUnidentified and renameAdoptedSessions out of renderer/app.js.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';

const app = fs.readFileSync('renderer/app.js', 'utf8');
function grab(re: RegExp, what: string): string {
  const m = re.exec(app);
  if (!m) assert.fail(`${what} must be findable in renderer/app.js`);
  return m[0];
}

type Pane = { kind: string; name: string; sessionId?: string | null; isSession?: boolean; exited?: boolean; manualName?: boolean;
  confirmedName?: string | null; renameSessionTo?: string | null; composing?: boolean; lastKeyAt?: number };

function harness(pane: Pane) {
  const panes = new Map<number, Pane>([[7, pane]]);
  const typed: Array<[number, string]> = [];
  const renamed: string[] = [];
  const src = [
    grab(/function adoptUnidentified\(m\) \{[\s\S]*?\n\}/, 'adoptUnidentified'),
    grab(/function renameAdoptedSessions\(m\) \{[\s\S]*?\n\}/, 'renameAdoptedSessions'),
    'return { adoptUnidentified, renameAdoptedSessions };',
  ].join('\n');
  const api = new Function('panes', 'renamePane', 'persistSessions', 'submitToPty', src)(
    panes, (_id: number, n: string) => { renamed.push(n); }, () => { /* */ }, (id: number, text: string) => { typed.push([id, text]); },
  ) as { adoptUnidentified: (m: unknown) => void; renameAdoptedSessions: (m: unknown) => void };
  return { ...api, pane, typed, renamed };
}
const pulse = { running: [{ id: 'aaaaaaaa-0000-4000-8000-000000000007', name: 'obsidian-0b', pane: 7, status: 'idle' }] };
const withStatus = (status?: string) => ({ running: [{ ...pulse.running[0], status }] });

test('a session in a hand-named tab is renamed to the tab, and the tab stays the operator\'s', () => {
  const h = harness({ kind: 'term', name: 'my tab', sessionId: null, manualName: true });
  h.adoptUnidentified(pulse);
  assert.deepEqual(h.renamed, [], 'the tab is not renamed to the session');
  h.renameAdoptedSessions(pulse);
  assert.deepEqual(h.typed, [[7, '/rename my tab']]);
  h.pane.confirmedName = 'my tab';   // the liveness pass follows the /rename
  h.renameAdoptedSessions(pulse);
  assert.equal(h.pane.manualName, true, 'the tab stays the operator\'s: no "(ended)" over it, and a kill never closes it (#278)');
  assert.equal(h.typed.length, 1, 'typed once');
});

test('nothing is typed while the operator is writing in that pane; the next pulse tries again', () => {
  const h = harness({ kind: 'term', name: 'my tab', sessionId: null, manualName: true, lastKeyAt: Date.now() });
  h.adoptUnidentified(pulse);
  h.renameAdoptedSessions(pulse);
  assert.deepEqual(h.typed, [], 'a key in the last seconds: wait');
  h.pane.lastKeyAt = Date.now() - 9000; h.pane.composing = true;
  h.renameAdoptedSessions(pulse);
  assert.deepEqual(h.typed, [], 'a draft in the box: wait');
  h.pane.composing = false;
  h.renameAdoptedSessions(pulse);
  assert.deepEqual(h.typed, [[7, '/rename my tab']]);
});

test('a tab nobody named takes the session name as before, and nothing is typed', () => {
  const h = harness({ kind: 'term', name: 'terminal', sessionId: null });
  h.adoptUnidentified(pulse);
  h.renameAdoptedSessions(pulse);
  assert.deepEqual(h.renamed, ['obsidian-0b']);
  assert.deepEqual(h.typed, []);
});

test('a session that ended before the box was free is not renamed', () => {
  const h = harness({ kind: 'term', name: 'my tab', sessionId: null, manualName: true, lastKeyAt: Date.now() });
  h.adoptUnidentified(pulse);
  h.pane.exited = true;
  h.renameAdoptedSessions(pulse);
  assert.deepEqual(h.typed, []);
  assert.equal(h.pane.renameSessionTo, null);
});

test('every pulse runs it, right after adoption', () => {
  assert.match(app, /  adoptUnidentified\(pulse\.lastRunning\);\n  renameAdoptedSessions\(pulse\.lastRunning\);\n/);
});

test('nothing is typed while the session is working or waiting on the operator (a permission or trust prompt); idle again, it is', () => {
  const h = harness({ kind: 'term', name: 'build 2', sessionId: null, manualName: true, lastKeyAt: Date.now() - 9000 });
  h.adoptUnidentified(pulse);
  for (const st of ['waiting', 'busy', 'needs-input', '', undefined]) {
    h.renameAdoptedSessions(withStatus(st));
    assert.deepEqual(h.typed, [], `status ${JSON.stringify(st)}: nothing typed, an Enter there would answer the prompt`);
  }
  h.renameAdoptedSessions({ running: [] });
  assert.deepEqual(h.typed, [], 'not in the registry: nothing typed');
  assert.equal(h.pane.renameSessionTo, 'build 2', 'still owed: a later pulse tries again');
  h.renameAdoptedSessions(withStatus('idle'));
  assert.deepEqual(h.typed, [[7, '/rename build 2']]);
});
