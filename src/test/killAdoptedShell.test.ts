/**
 * #261: a bus kill carries the session id, so a session the App adopted in a plain terminal tab is
 * found; and that tab, the operator's own shell, takes the idle check instead of a straight close.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const fnSrc = (name: string): string => new RegExp(`(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`).exec(app)![0];

type Pane = { kind: string; name: string; isSession?: boolean; exited?: boolean; sessionId?: string; plainShell?: boolean; endedName?: string | null };
function world(tabs: Record<number, Pane>, answers: (number | null)[], alive: string[] = [], rotating: number[] = []) {
  const panes = new Map<number, Pane>(Object.entries(tabs).map(([k, v]) => [Number(k), v]));
  const closedIds: number[] = []; const reports: unknown[] = []; let asked = 0;
  const byName = (name: string, id?: string) => {
    if (id) { const hit = [...panes.entries()].find(([, p]) => p.kind === 'term' && p.sessionId === id); if (hit) return hit; }
    const named = [...panes.entries()].filter(([, p]) => p.kind === 'term' && p.name === name);
    return named.find(([, p]) => !p.exited) || named[0];
  };
  const window = { glassShell: {
    busCloseResult: (...a: unknown[]) => { reports.push(a); },
    ptyBusy: async (ids: number[]) => { const c = answers[Math.min(asked++, answers.length - 1)]; return Object.fromEntries(ids.map((i) => [i, c === null ? null : { shell: 900 + i, child: c }])); },
  } };
  const pulse = { lastRunning: { alive: alive.map((id) => ({ id })) } };
  const ambiguous = (name: string) => [...panes.values()].filter((p) => p.kind === 'term' && p.name === name && !p.exited).length > 1;
  const fns = new Function('panes', 'byName', 'ambiguous', 'closePane', 'toast', 't', 'window', 'pulse', 'rotateInFlight',
    `${fnSrc('awaitingId')}\n${fnSrc('tabsLeftBy')}\n${fnSrc('closeTabsByName')}\nreturn { closeTabsByName };`)(
    panes, byName, ambiguous, (id: number) => { closedIds.push(id); panes.delete(id); }, () => undefined, (k: string) => k, window, pulse, new Set(rotating)) as { closeTabsByName(m: { name: string; id?: string; ask?: string }): Promise<void> };
  return { ...fns, closedIds, reports, get asked() { return asked; } };
}
const adopted = (sid: string): Pane => ({ kind: 'term', name: 'zsh', isSession: true, sessionId: sid, plainShell: true });

test('the kill finds an adopted session by its id, not its tab name, and closes the shell once claude has left it', async () => {
  const w = world({ 1: adopted('s-1'), 2: { kind: 'term', name: 'zsh', isSession: false } }, [4242, 4242, 0]);
  await w.closeTabsByName({ name: 'designer', id: 's-1', ask: 'a1' });
  assert.deepEqual(w.closedIds, [1], 'the adopted tab, not the other zsh');
  assert.equal(w.asked, 3, 'it waited for the killed claude to leave the shell');
  assert.deepEqual(w.reports, [['a1', 1, [], false]]);
});

test('an adopted shell still running something else after the wait stays open, and the bus is told', async () => {
  const w = world({ 1: adopted('s-1') }, [777]);
  await w.closeTabsByName({ name: 'designer', id: 's-1', ask: 'a2' });
  assert.deepEqual(w.closedIds, []);
  assert.deepEqual(w.reports, [['a2', 0, [{ shell: 901, child: 777 }], false]]);
});

test('an adopted shell whose state cannot be read stays open', async () => {
  const w = world({ 1: adopted('s-1') }, [null]);
  await w.closeTabsByName({ name: 'designer', id: 's-1', ask: 'a3' });
  assert.deepEqual(w.closedIds, []);
  assert.deepEqual(w.reports, [['a3', 0, [{ shell: 0, child: 0 }], false]]);
});

test('a session the App started (not adopted) closes straight away, as before', async () => {
  const w = world({ 1: { kind: 'term', name: 'designer', isSession: true, sessionId: 's-9' } }, [4242]);
  await w.closeTabsByName({ name: 'designer', id: 's-9', ask: 'a4' });
  assert.deepEqual(w.closedIds, [1]);
  assert.equal(w.asked, 0, 'no question asked about its shell');
});

test('the wiring: main sends the session id with the kill; a pane launched as a shell is marked at launch', () => {
  const bus = fs.readFileSync('src/main/commandBus.ts', 'utf8');
  assert.match(bus, /emit\(w, 'closeByName', \{ name: t \? t\.name : req\.name, id: t \? t\.sessionId : undefined, ask \}\);/);
  /* Moved from adoptUnidentified (review): decided by what the tab was launched with, so the title path is covered too. */
  assert.match(app, /isSession: mustCwd \|\| paneIsClaude\(cmd\), plainShell: !mustCwd && !paneIsClaude\(cmd\),/);
  assert.doesNotMatch(app, /adoptedShell/, 'no second, path-dependent flag left');
});

test('THE TITLE PATH: a plain tab bound by its title (`claude --name designer` typed by hand) is still the operator\'s shell', async () => {
  /* The title listener binds it first: isSession, sessionId and the session's name on the tab, and adoptUnidentified never runs
     for it. Launched as a shell, so plainShell; a kill waits for claude to leave and closes only an idle shell. */
  const w = world({ 1: { kind: 'term', name: 'designer', isSession: true, sessionId: 's-7', plainShell: true } }, [4242, 0], ['s-7']);
  await w.closeTabsByName({ name: 'designer', id: 's-7', ask: 'b1' });
  assert.equal(w.asked, 2, 'it asked about the shell instead of closing it at once');
  assert.deepEqual(w.closedIds, [1], 'and closed it once claude had left');
  const v = world({ 1: { kind: 'term', name: 'designer', isSession: true, sessionId: 's-7', plainShell: true } }, [777], ['s-7']);
  await v.closeTabsByName({ name: 'designer', id: 's-7', ask: 'b2' });
  assert.deepEqual(v.closedIds, [], 'something else running in the operator\'s shell: it stays');
});

test('A FRESH SPAWN: the kill\'s id is on no pane yet, and the session pane of that name has no id: it closes', async () => {
  const w = world({ 1: { kind: 'term', name: 'worker', isSession: true } }, [0]);
  await w.closeTabsByName({ name: 'worker', id: 's-new', ask: 'c1' });
  assert.deepEqual(w.closedIds, [1]);
  assert.equal(w.asked, 0);
});

test('/CLEAR OR /RESUME: the pane still holds the id that left the registry: it closes; a pane whose id is live does not', async () => {
  const w = world({ 1: { kind: 'term', name: 'worker', isSession: true, sessionId: 's-old' } }, [0], ['s-other']);
  await w.closeTabsByName({ name: 'worker', id: 's-new', ask: 'c2' });
  assert.deepEqual(w.closedIds, [1], 'its id is no longer registered: mid-rotation');
  const r = world({ 1: { kind: 'term', name: 'worker', isSession: true, sessionId: 's-old' } }, [0], ['s-old'], [1]);
  await r.closeTabsByName({ name: 'worker', id: 's-new', ask: 'c3' });
  assert.deepEqual(r.closedIds, [1], 'followRotatedId is asking about it right now');
  const v = world({ 1: { kind: 'term', name: 'worker', isSession: true, sessionId: 's-live' } }, [0], ['s-live']);
  await v.closeTabsByName({ name: 'worker', id: 's-new', ask: 'c4' });
  assert.deepEqual(v.closedIds, [], 'a live session that merely shares the name is another session');
});

test('the name fallback never reaches the operator\'s shell, an ended tab, or an ambiguous name', async () => {
  const w = world({ 1: { kind: 'term', name: 'worker', isSession: true, plainShell: true } }, [0]);
  await w.closeTabsByName({ name: 'worker', id: 's-new', ask: 'd1' });
  assert.deepEqual(w.closedIds, [], 'a plain shell is reached by id only');
  const x = world({ 1: { kind: 'term', name: 'worker', isSession: false } }, [0]);
  await x.closeTabsByName({ name: 'worker', id: 's-new', ask: 'd2' });
  assert.deepEqual(x.closedIds, [], 'not a session pane');
  const y = world({ 1: { kind: 'term', name: 'worker', isSession: true }, 2: { kind: 'term', name: 'worker', isSession: true } }, [0]);
  await y.closeTabsByName({ name: 'worker', id: 's-new', ask: 'd3' });
  assert.deepEqual(y.closedIds, [], 'two of that name: neither');
});

test('a kill whose id matches no pane here never falls back to a same-named terminal', async () => {
  const w = world({ 1: { kind: 'term', name: 'ingest', isSession: false } }, [0]);
  await w.closeTabsByName({ name: 'ingest', id: 'lives-elsewhere', ask: 'a5' });
  assert.deepEqual(w.closedIds, [], 'the operator\'s plain terminal named ingest is not the session');
  assert.equal(w.asked, 0);
  assert.deepEqual(w.reports, [['a5', 0, [], false]], 'reported as nothing closed here');
});

test('without an id, only a real session pane closes at once; a plain same-named terminal is left', async () => {
  const w = world({ 1: { kind: 'term', name: 'ingest', isSession: false } }, [0]);
  await w.closeTabsByName({ name: 'ingest', ask: 'a6' });
  assert.deepEqual(w.closedIds, []);
  const v = world({ 1: { kind: 'term', name: 'ingest', isSession: true } }, [0]);
  await v.closeTabsByName({ name: 'ingest', ask: 'a7' });
  assert.deepEqual(v.closedIds, [1]);
});

test('from the review: a session that ends leaves the operator\'s shell, so a session started there by hand takes the idle check', () => {
  /* A claude-launched tab (plainShell false) whose session ended is a shell now. Without this, a claude the operator then
     starts by hand in it is adopted with plainShell still false, and a kill closes the tab at once, with no idle check. */
  const i = app.indexOf('      pane.isSession = false;\n');
  assert.ok(i > 0, 'the liveness pass ends a session here');
  assert.match(app.slice(i, i + 200), /pane\.isSession = false;\n\s*pane\.plainShell = true;/);
});
