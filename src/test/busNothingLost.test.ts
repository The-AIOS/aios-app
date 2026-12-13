/** #266: nothing a sender writes to a busy session is lost. Newer messages from one sender ride the oldest as one prompt;
 *  only a send that says "replaces": true replaces the older ones from its sender. The decisions are the shared
 *  package's (inbox-queue conformance cases); this pins how the App's fulfiller uses them. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import { parseRequest } from '../core/commandBus';
import { queueTurn, batchFor, batchText, supersedes } from '@the-aios/surface-core/sendQueue';
import { batchedName, batchedBody } from '@the-aios/surface-core/supersede';

const bus = fs.readFileSync('src/main/commandBus.ts', 'utf8');

test('"replaces" is read only as the JSON value true, and only on a send', () => {
  const r = (j: Record<string, unknown>) => parseRequest(JSON.stringify({ name: 'w', from: 'x', prompt: 'p', ...j }));
  assert.equal(r({ action: 'send', replaces: true })?.replaces, true);
  for (const v of ['true', 1, 'yes', false, null, {}]) assert.equal(r({ action: 'send', replaces: v })?.replaces, undefined, JSON.stringify(v));
  assert.equal(r({ action: 'resume', replaces: true })?.replaces, undefined, 'a resume never replaces');
});

test('three sends from one sender to a busy session: the oldest carries the other two, in order', () => {
  const held = [
    { key: 'w-1.json.holding', target: 'w', from: 'sarah', queuedAt: 1000, batchable: true },
    { key: 'w-2.json.holding', target: 'w', from: 'sarah', queuedAt: 2000, batchable: true },
    { key: 'w-3.json.holding', target: 'w', from: 'sarah', queuedAt: 3000, batchable: true },
  ];
  assert.deepEqual(queueTurn(held[0], held), { do: 'go' });
  assert.deepEqual(queueTurn(held[1], held), { do: 'wait', behind: 'w-1.json.holding' });
  assert.deepEqual(batchFor(held[0], held), ['w-2.json.holding', 'w-3.json.holding']);
  assert.deepEqual(supersedes(held[2], held), [], 'nothing is replaced unless a send says so');
  const fourth = { key: 'w-4.json.holding', target: 'w', from: 'sarah', queuedAt: 4000, batchable: true, replaces: true };
  const all = [...held, fourth];
  for (const h of held) assert.deepEqual(queueTurn(h, all), { do: 'superseded', by: 'w-4.json.holding' });
  assert.deepEqual(queueTurn(fourth, all), { do: 'go' });
  assert.deepEqual(supersedes(fourth, all).map((h) => h.key), held.map((h) => h.key));
  assert.equal(batchText([{ text: 'one', waitedMs: 0, from: 'sarah' }, { text: 'two', waitedMs: 3 * 60000, from: 'sarah' }]),
    '[queued under 1 min ago by sarah] one\n\n[queued 3 min ago by sarah] two');
  assert.equal(batchedName('w-2.json.holding'), 'w-2.json.batched');
  assert.deepEqual((batchedBody({ prompt: 'two' }, 'w-1.json.holding', 'app', 5) as { _batched: { into: string } })._batched.into, 'w-1.json.holding');
});

test('the App lists replaces and batchable for every held send, from the request itself', () => {
  assert.match(bus, /replaces: b\.replaces === true,/);
  assert.match(bus, /batchable: normalizeVerb\(b\.action\) === 'send' && typeof b\.prompt === 'string' && !!b\.prompt && !\/\^\\s\*\\\/\/\.test\(b\.prompt\),/);
  assert.match(bus, /const me = \{ key: path\.basename\(heldPath\), target: sessionKey\(req\.name\), from: req\.from, queuedAt, replaces: req\.replaces === true, batchable: !\/\^\\s\*\\\/\/\.test\(req\.prompt\) \};/);
});

test('the batch is taken before the first type, recorded in the carrier, then archived, and its text is what is typed', () => {
  const go = bus.indexOf('const batch = takeBatch(heldPath, batchFor(me, heldSends()));');
  const typed = bus.indexOf("emit(win(), 'sendByName'");
  assert.ok(go > 0 && typed > go, 'taken at go time, before anything is typed');
  assert.match(bus.slice(go, go + 1600), /const combined = batchText\(\[\{ text: req\.prompt, waitedMs: now - queuedAt, from: req\.from \},/);
  assert.match(bus.slice(go, go + 1600), /if \(needsPointer\(combined\)\) \{\s*const spilled = writePayload\(req\.name, combined\);/, 'a long batch is spilled like any long prompt');
  assert.match(bus.slice(go, go + 2600), /needle = safeNeedle\(deliverText\);/, 'verification looks for the batch as typed');
  const take = bus.slice(bus.indexOf('function takeBatch('), bus.indexOf('/* #70'));
  const rec = take.indexOf('mine._batch = parts.map(');
  const arch = take.indexOf('batchedName(p.key)');
  const unlink = take.indexOf('fs.unlinkSync(path.join(dir, p.key));');
  assert.ok(rec > 0 && arch > rec && unlink > arch, 'recorded in the carrier first, archived next, removed last');
  assert.match(take, /\} catch \{ return \[\]; \}   \/\/ cannot record them/, 'a batch that cannot be recorded is not taken');
});
