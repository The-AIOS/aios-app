/**
 * #349: a batch of held sends stops at a part whose `deliver` differs from the carrier's, so a `when-turn-idle` send and a
 * plain one from the same sender go in their own turns: the first at turn idle, the next at the session's full idle.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { batchSameDeliver } from '../core/batchDeliver';
import { batchFor, queueTurn, type QueuedSend } from '@the-aios/surface-core/sendQueue';

type Held = QueuedSend & { deliver?: string };
const TI = 'when-turn-idle';
const q = (key: string, queuedAt: number, deliver?: string): Held =>
  ({ key, target: 'w', from: 'worker-a', queuedAt, batchable: true, bytes: 10, ...(deliver ? { deliver } : {}) });

test('#349: the batch ends at the first part whose deliver differs, in queue order', () => {
  const held = [q('a', 1), q('b', 2), q('c', 3, TI), q('d', 4)];
  assert.deepEqual(batchSameDeliver(['b', 'c', 'd'], held, undefined), ['b'], 'a plain carrier takes plain parts up to the first when-turn-idle');
  assert.deepEqual(batchSameDeliver(['b', 'c', 'd'], held, TI), [], 'a when-turn-idle carrier takes no plain part');
  assert.deepEqual(batchSameDeliver(['c', 'd'], held, TI), ['c'], 'and a when-turn-idle part rides a when-turn-idle carrier');
  assert.deepEqual(batchSameDeliver(['b', 'd'], held, undefined), ['b', 'd'], 'control: the same deliver all through, the whole batch');
  assert.deepEqual(batchSameDeliver([], held, TI), []);
  assert.deepEqual(batchSameDeliver(['b', 'zz', 'd'], held, undefined), ['b'], 'a part no longer held ends it: nothing is guessed');
});

test('#349: with the shared queue, a when-turn-idle send and a newer plain one go in two turns', () => {
  const first = q('first.json.holding', 1000, TI);
  const second = q('second.json.holding', 2000);
  const held = [first, second];
  assert.deepEqual(batchFor(first, held), ['second.json.holding'], 'the shared queue alone would carry the plain one at turn idle');
  assert.deepEqual(batchSameDeliver(batchFor(first, held), held, TI), [], 'cut: the plain send does not ride');
  assert.deepEqual(queueTurn(second, held), { do: 'wait', behind: 'first.json.holding' }, 'it waits its own turn behind the first');
  assert.deepEqual(queueTurn(second, [second]), { do: 'go' }, 'and goes once the first is delivered, through its own (full idle) path');
  /* The other way round: a plain carrier does not take a when-turn-idle part either. */
  const p1 = q('p1.json.holding', 1000), t2 = q('t2.json.holding', 2000, TI);
  assert.deepEqual(batchSameDeliver(batchFor(p1, [p1, t2]), [p1, t2], undefined), []);
});

test('#349 wiring: held sends carry their deliver, and the fulfiller cuts the batch with it', () => {
  const bus = fs.readFileSync('src/main/commandBus.ts', 'utf8');
  const held = bus.slice(bus.indexOf('function heldSends()'), bus.indexOf('export function heldSendCount('));
  assert.match(held, /\.\.\.\(b\.deliver === DELIVER_WHEN_TURN_IDLE \? \{ deliver: DELIVER_WHEN_TURN_IDLE \} : \{\}\)/, 'only the one known value, never a raw string');
  assert.match(bus, /const batchKeys = batchTaken === undefined \? batchSameDeliver\(batchFor\(me, heldNow\), heldNow, req\.deliver\) : \[\];/);
  assert.equal((bus.match(/batchFor\(/g) || []).length, 1, 'no other batch is taken without the cut');
});
