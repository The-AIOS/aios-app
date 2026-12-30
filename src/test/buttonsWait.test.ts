/** #490: a button never adds its command to text the operator typed and hasn't sent. The page's own functions, run with a stand-in page. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { mustWaitForBox } from '@the-aios/surface-core/sendGuards';

const app = fs.readFileSync('renderer/app.js', 'utf8').replace(/\r\n/g, '\n');
const fn = (n: string): string => { const m = new RegExp(`^(?:async )?function ${n}\\([\\s\\S]*?\\n\\}`, 'm').exec(app); assert.ok(m, n + ' not found'); return m[0] + '\n'; };
const line = (re: RegExp): string => { const m = re.exec(app); assert.ok(m, String(re)); return m[0] + '\n'; };

type Box = 'empty' | 'text' | 'unknown';
interface Pane { name: string; box: Box; composing?: boolean; exited?: boolean; attached?: number; sessionId?: string; isSession?: boolean }

/** The page, with these panes. `did`: what it typed, brought to the front, opened and said, in order. */
function page(list: Pane[], pick: unknown = null) {
  const did: string[] = [], panes = new Map(list.map((p, i) => [i + 1, { kind: 'term', ...p }]));
  const src = [line(/const byName = \(name, id\) => \{[\s\S]*?\n\};/), line(/const inTmux = .*/), ...['tellTmux', 'boxHasDraft', 'heldByDraft', 'runInPrimary', 'runWhere', 'closeAllSessions'].map(fn)].join('');
  const p = new Function('panes', 'did', 'promptBoxState', 'window', 'pick', 'setTimeout', `
    const t = (k, v) => k + (v ? ' ' + [v.names, v.name, v.n].filter((x) => x !== undefined).join(' ') : ''), toast = (m) => did.push(m), setActive = (id) => did.push('front ' + panes.get(id).name);
    const submitToPty = (id, x) => did.push(panes.get(id).name + ' < ' + x), createPane = (o) => did.push('open ' + o.name), untypable = () => false, CLAUDE = 'claude', shq = (x) => x, statusInfo = () => ({ label: '', cls: 'idle' });
    const pulse = { lastRunning: { running: [...panes.values()].map((q) => ({ name: q.name, status: 'idle' })) } }, listModal = async () => pick, checkModal = async (_t, items) => items.map((i) => i.value).filter(pick || (() => false));
    const typedWhole = async (x) => x, addDirArgs = () => '', taskFileOf = () => '';   // what is typed for the text: quotedLine.test.ts
    const watchThenKill = (x) => did.push('then close ' + x.map((s) => s.name).join());
    ${src} return { runInPrimary, runWhere, closeAllSessions, boxHasDraft };`)(
    panes, did, (q: Pane) => q.box, { glassShell: { shellConfig: async () => ({ primary: 'desk', terminalMode: 'ask' }), sessionSignal: async () => did.push('signal') } }, pick, (f: () => void) => f()) as {
    runInPrimary(s: string): Promise<boolean>; runWhere(s: string, n: string): Promise<boolean>; closeAllSessions(a: object[]): Promise<void>; boxHasDraft(p: object): boolean };
  return { ...p, did };
}

test('a command goes into the primary session only when its box holds nothing typed', async () => {
  const free = page([{ name: 'desk', box: 'empty' }]);
  assert.equal(await free.runInPrimary('/aios:close-day'), true);
  assert.deepEqual(free.did, ['desk < /aios:close-day', 'front desk']);
  const held = page([{ name: 'desk', box: 'text' }]);
  assert.equal(await held.runInPrimary('/aios:close-day'), false);
  assert.deepEqual(held.did, ['front desk', 'run.boxHasText desk'], 'nothing typed: it comes to the front and says why');
  const none = page([]);
  assert.equal(await none.runInPrimary('/aios:today'), true);
  assert.deepEqual(none.did, ['open desk'], 'no such session: it is opened, as before');
});

test('the same for a session picked in the list', async () => {
  const held = page([{ name: 'desk', box: 'empty' }, { name: 'shop', box: 'text' }], 'shop');
  assert.equal(await held.runWhere('/aios:today', 'today'), false, 'the caller is told that nothing went in');
  assert.deepEqual(held.did, ['front shop', 'run.boxHasText shop']);
  const free = page([{ name: 'desk', box: 'text' }, { name: 'shop', box: 'empty' }], 'shop');
  assert.equal(await free.runWhere('/aios:today', 'today'), true);
  assert.deepEqual(free.did, ['shop < /aios:today', 'front shop'], 'only the box of the session it goes to counts');
});

test('Close all leaves a session with text not sent as it is, names it, and closes the others', async () => {
  const all = [{ name: 'desk', box: 'text' as Box }, { name: 'shop', box: 'empty' as Box }, { name: 'yard', box: 'text' as Box }];
  const h = page(all, (v: { kind: string }) => v.kind !== 'closeday');
  await h.closeAllSessions(all.map((p, i) => ({ name: p.name, pid: 100 + i, status: 'idle' })));
  assert.deepEqual(h.did, ['shop < /aios:close-session --auto', 'pulse.closeAllSent 1', 'pulse.closeAllHeld desk, yard', 'then close shop']);
  const only = page([{ name: 'shop', box: 'text' }], (v: { kind: string }) => v.kind === 'sess');
  await only.closeAllSessions([{ name: 'shop', pid: 7, status: 'idle' }]);
  assert.deepEqual(only.did, ['pulse.closeAllHeld shop'], 'none to close: it does not say that it is closing any');
});

test('the box is read by the rule messages follow, without its wait for the last key', () => {
  const { boxHasDraft } = page([]);
  for (const box of ['empty', 'text', 'unknown'] as const) for (const composing of [false, true]) {
    assert.equal(boxHasDraft({ name: 'x', box, composing }), mustWaitForBox({ box, keysSinceSend: composing, sinceKeyMs: Infinity }), `${box}, keys since the last send: ${composing}`);
  }
});

test('every place that types a command for a button looks at the box first', () => {
  const typed = [...app.matchAll(/submitToPty\(([^,]+), ('\/(?:aios:close-session|rename )|slash\b)/g)];
  assert.equal(typed.length, 7, typed.map((m) => m[0]).join('\n'));
  for (const m of typed) {
    const before = app.slice(m.index - 620, m.index);
    if (/renameAdoptedSessions/.test(app.slice(m.index - 900, m.index))) assert.match(before, /if \(p\.composing \|\| Date\.now\(\) - \(p\.lastKeyAt \|\| 0\) < 8000\) continue;/, 'no button: it tries again until the box is free');
    else assert.match(before, /heldByDraft\((?:hit\[0\]|id)\)|boxHasDraft\(panes\.get\(hit\[0\]\)\)/, app.slice(m.index - 80, m.index + 60));
  }
});
