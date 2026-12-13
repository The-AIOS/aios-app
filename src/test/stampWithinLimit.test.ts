/**
 * A queued send's age stamp never changes how it is delivered. The inline-or-pointer decision is made
 * once; a stamp that would push an inline message past the limit is left off, so the text typed, the
 * needle that verifies it and the provenance record are the same text.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { stampAge } from '@the-aios/surface-core/sendQueue';
import { needsPointer } from '@the-aios/surface-core/busPayload';

test('the case is real: a 1000-byte message queued 10 minutes crosses the limit once stamped', () => {
  const raw = 'x'.repeat(1000);
  assert.equal(needsPointer(raw), false);
  assert.equal(needsPointer(stampAge(raw, 10 * 60_000, 'coordinator-session')), true);
});

test('the send keeps the decided form: over the limit, the stamp is left off', () => {
  const src = fs.readFileSync('src/main/commandBus.ts', 'utf8');
  assert.match(src, /needsPointer\(stamped\) && !needsPointer\(/, 'the stamped text is checked against the limit');
  assert.match(src, /without its queue-age stamp/, 'and the log says so');
});
