/**
 * The queue rules, run against one fixture both surfaces carry (and canonical can adopt
 * beside inbox-contract-4.conformance.json): a busy target is waited on until its next idle, in
 * order, a newer message from the same sender supersedes an older one, and a late one is aged.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { decideSend, queueTurn, stampAge, batchFor, batchText, batchDelivery, batchRetires, TIMINGS, type QueuedSend } from '../src/sendQueue';

const FIX = path.join(__dirname, '..', '..', 'cases', 'inbox-queue.conformance.json');
const fx = JSON.parse(fs.readFileSync(FIX, 'utf8')) as { cases: Record<string, unknown>[] };

for (const c of fx.cases) {
  test(`queue conformance: ${String(c.case)}`, () => {
    if (c.decideSend) {
      const d = c.decideSend as { target: { name: string; status: string; pid: number } | null; heldMs: number };
      assert.equal(decideSend(d.target ? { ...d.target, sessionId: 's' } : undefined, d.heldMs, TIMINGS.QUEUE_CEILING_MS).do, c.expect);
    } else if (c.queue) {
      const q = c.queue as { me: QueuedSend; held: QueuedSend[] };
      assert.deepEqual(queueTurn(q.me, q.held), c.expect);
    } else if (c.batch) {
      const q = c.batch as { me: QueuedSend; held: QueuedSend[] };
      assert.deepEqual(batchFor(q.me, q.held), c.expect);
    } else if (c.batchText) {
      const b = c.batchText as { marker: string; parts: { text: string; waitedMs: number; from?: string }[] };
      const out = batchText(b.parts, b.marker);
      if (typeof c.expectHeaders === 'number') {
        const headers = out.split('\n').filter((l) => new RegExp(`^\\[part \\d+ of \\d+ · from .* · queued .* ago · ${b.marker}\\]$`).test(l));
        assert.equal(headers.length, c.expectHeaders, 'only the fulfiller writes a header with the marker');
      } else assert.equal(out, c.expect);
    } else if (c.batchRetires) {
      const r = c.batchRetires as { carried: QueuedSend[]; held: QueuedSend[] };
      assert.deepEqual(batchRetires(r.carried, r.held).map((x) => [x.old.key, x.by]), c.expect);
    } else if (c.deliver) {
      const d = c.deliver as { parts: number; text: string };
      assert.equal(batchDelivery(d.parts, d.text), c.expect);
    } else if (c.stamp) {
      const s = c.stamp as { text: string; waitedMs: number; from?: string };
      assert.equal(stampAge(s.text, s.waitedMs, s.from), c.expect);
    } else assert.fail('unknown case shape');
  });
}

test('the old 30-min hold no longer decides a send to a live busy session', () => {
  assert.equal(decideSend({ name: 'w', status: 'busy', pid: 1, sessionId: 's' }, 31 * 60 * 1000, TIMINGS.QUEUE_CEILING_MS).do, 'hold');
});

test('review blocker 5: an adopted hold keeps its FIRST queue time, so a correction is never overtaken', async () => {
  const { withQueuedAt, queuedAtOf } = await import('../src/sendQueue');
  const A = withQueuedAt({ action: 'send', name: 'w', from: 'buddai', prompt: 'old' }, 10 * 60_000);     // 10:00
  const B = withQueuedAt({ action: 'send', name: 'w', from: 'buddai', prompt: 'correction' }, 20 * 60_000);   // 10:20
  withQueuedAt(A, 30 * 60_000);   // the App restarts at 10:30 and ADOPTS A — re-claiming must not move it
  assert.equal(queuedAtOf(A, 0), 10 * 60_000, '_queuedAt is set once and kept');
  const qA = { key: 'A', target: 'w', from: 'buddai', queuedAt: queuedAtOf(A, 0) };
  const qB = { key: 'B', target: 'w', from: 'buddai', queuedAt: queuedAtOf(B, 0), replaces: 'A' };   // #266: a correction names what it replaces
  assert.deepEqual(queueTurn(qA, [qB]), { do: 'superseded', by: 'B' }, 'the old message is the one retired');
  assert.deepEqual(queueTurn(qB, [qA]), { do: 'go' }, 'and the correction is delivered');
});
