/**
 * #261: a bus kill carries the session id, so a session the App adopted in a plain terminal tab is
 * found; and that tab, the operator's own shell, takes the idle check instead of a straight close.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const fnSrc = (name: string): string => new RegExp(`(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`).exec(app)![0];

type Pane = { kind: string; name: string; isSession?: boolean; exited?: boolean; sessionId?: string; adoptedShell?: boolean; endedName?: string | null };
function world(tabs: Record<number, Pane>, answers: (number | null)[]) {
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
  const fns = new Function('panes', 'byName', 'ambiguous', 'closePane', 'toast', 't', 'window',
    `${fnSrc('tabsLeftBy')}\n${fnSrc('closeTabsByName')}\nreturn { closeTabsByName };`)(
    panes, byName, () => false, (id: number) => { closedIds.push(id); panes.delete(id); }, () => undefined, (k: string) => k, window) as { closeTabsByName(m: { name: string; id?: string; ask?: string }): Promise<void> };
  return { ...fns, closedIds, reports, get asked() { return asked; } };
}
const adopted = (sid: string): Pane => ({ kind: 'term', name: 'zsh', isSession: true, sessionId: sid, adoptedShell: true });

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

test('the wiring: main sends the session id with the kill; adoption marks a plain shell', () => {
  const bus = fs.readFileSync('src/main/commandBus.ts', 'utf8');
  assert.match(bus, /emit\(w, 'closeByName', \{ name: t \? t\.name : req\.name, id: t \? t\.sessionId : undefined, ask \}\);/);
  assert.match(app, /if \(!p\.isSession\) p\.adoptedShell = true;[^\n]*\n\s*p\.sessionId = a\.id;\n\s*p\.isSession = true;/);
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
