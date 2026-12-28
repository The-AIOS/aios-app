/**
 * #278, from the review: a bus `send` is never typed into the shell a session left behind.
 *
 * `isSession` clears only at the liveness pass, a pulse or two after claude exits. A send landing in that window typed the
 * prompt and Enter into the shell, which ran it as a command. #278 widened what a name reaches (an adopted plain tab now
 * carries the session's name), so the pane asks the process table, fresh, before it types.
 *
 * These tests EXECUTE the real `case 'sendByName'` from renderer/app.js against a faked pane and process table.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const body = /    case 'sendByName': \{[\s\S]*?\n    \}\n/.exec(app)?.[0];

const fnOf = (name: string): string => { const i = app.indexOf('function ' + name + '('); return app.slice(i, app.indexOf('\n}\n', i) + 3); };

type Busy = { shell: number; child: number } | null | 'throw';

function run(busy: Busy, onRead: (p: Record<string, unknown>) => void = () => { /* */ }) {
  assert.ok(body, "case 'sendByName' must be findable in renderer/app.js");
  const panes = new Map<number, Record<string, unknown>>([[7, { kind: 'term', name: 'worker', isSession: true, exited: false, lastKeyAt: 0 }]]);
  const typed: string[] = [];
  const results: Array<[string, boolean, string]> = [];
  const glassShell = {
    busSendResult: (n: string, ok: boolean, why: string) => { results.push([n, ok, why]); },
    ptyBusy: async (ids: number[]) => { onRead(panes.get(7)!); if (busy === 'throw') throw new Error('ps'); return { [ids[0]]: busy }; },
    ptyWrite: () => { /* */ },
  };
  const src = [
    "const BUS_COMPOSE_STALE_MS = 180000; const BUS_DEFERRED_TYPING = 'deferred'; const BUS_FOCUS = 'background';",
    'const ambiguous = () => false;',
    "const byName = (n) => [...panes.entries()].find(([, q]) => q.name === n);",
    'const submitToPty = (id, text) => typed.push(text);',
    'const setActive = () => {}; const markActivity = () => {};',
    "const promptBoxState = () => 'empty';", fnOf('busMustWait'), fnOf('busTextWaiting'),
    'return async function (m) { switch (m.type) {', body, '} };',
  ].join('\n');
  const handle = new Function('panes', 'window', 'typed', 'setTimeout', src)(panes, { glassShell }, typed, (f: () => void) => f()) as
    (m: Record<string, unknown>) => Promise<void>;
  return { go: () => handle({ type: 'sendByName', name: 'worker', id: '', text: 'run the brief' }), typed, results };
}

test('claude has exited and the shell is at its prompt: nothing is typed, and the bus is told why', async () => {
  const r = run({ shell: 100, child: 0 });
  await r.go();
  assert.deepEqual(r.typed, [], 'the prompt never reaches the shell');
  assert.equal(r.results[0]?.[1], false);
  assert.match(r.results[0]?.[2] ?? '', /no longer running the session/, 'the reason the bus already dead-letters');
});

test('claude still runs under the shell: the send is typed, as before', async () => {
  const r = run({ shell: 100, child: 101 });
  await r.go();
  assert.deepEqual(r.typed, ['run the brief']);
  assert.equal(r.results[0]?.[1], true);
});

test('the process table cannot be read: the isSession check alone decides, as before', async () => {
  for (const busy of [null, 'throw'] as Busy[]) {
    const r = run(busy);
    await r.go();
    assert.deepEqual(r.typed, ['run the brief'], `busy=${String(busy)}`);
  }
});

test('the pane exits while the table is read: nothing is typed', async () => {
  const r = run({ shell: 100, child: 101 }, (p) => { p.exited = true; });
  await r.go();
  assert.deepEqual(r.typed, []);
  assert.equal(r.results[0]?.[1], false);
});

test('#81 after the read: a keystroke while the process table is read defers the send, nothing is typed', async () => {
  /* On Windows the read is a fresh scan that takes seconds. The typing check before it passed; the operator types meanwhile. */
  const r = run({ shell: 100, child: 101 }, (p) => { p.lastKeyAt = Date.now(); });
  await r.go();
  assert.deepEqual(r.typed, [], 'not merged into what the operator is writing');
  assert.deepEqual(r.results[0], ['worker', false, 'deferred'], 'deferred, so the bus keeps it without spending an attempt');
});
