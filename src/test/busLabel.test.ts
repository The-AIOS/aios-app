/**
 * Chat view's "delivered by the bus" label (core/busLabel). The fingerprint in bus-sent.jsonl is only the text, so the
 * label must also be close in time: canonical's 14 days (hooks/context/bus_log.py KEEP_SECONDS), measured back from
 * the message. The first case is the 0.20.1 hand test's A4: the bus typed "hello" on 13 Nov, and the operator's own
 * "hello" on 17 Dec was drawn as a bus delivery. Each rule has its negative control beside it.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { busLabelFor, BUS_LABEL_KEEP_SECONDS, BUS_LABEL_SLACK_SECONDS } from '../core/busLabel';

const MSG = '2026-12-17T19:02:00.000Z';
const msgSec = Date.parse(MSG) / 1000;
const NOW = Date.parse('2026-12-17T19:05:00.000Z');

test('the A4 case: a text the bus typed five weeks earlier does not label the operator\'s own message', () => {
  assert.equal(busLabelFor([{ at: 1794641584 }], MSG, NOW), null);   // 2026-11-13, the real entry for "hello"
  // control: the same entry, with the message on the day the bus typed it, is labelled
  assert.deepEqual(busLabelFor([{ at: 1794641584 }], new Date((1794641584 + 2) * 1000).toISOString(), NOW), { from: '' });
});

test('the 14-day window is canonical\'s, measured back from the message', () => {
  assert.equal(BUS_LABEL_KEEP_SECONDS, 14 * 86400);
  assert.deepEqual(busLabelFor([{ at: msgSec - BUS_LABEL_KEEP_SECONDS + 1 }], MSG, NOW), { from: '' });
  assert.equal(busLabelFor([{ at: msgSec - BUS_LABEL_KEEP_SECONDS - 1 }], MSG, NOW), null);
});

test('an entry a few minutes after the message still counts; one well after does not', () => {
  assert.deepEqual(busLabelFor([{ at: msgSec + BUS_LABEL_SLACK_SECONDS }], MSG, NOW), { from: '' });
  assert.equal(busLabelFor([{ at: msgSec + BUS_LABEL_SLACK_SECONDS + 1 }], MSG, NOW), null);
});

test('the sender is the newest entry in the window, and an old entry outside it is ignored', () => {
  const entries = [{ at: msgSec - 20 * 86400, from: 'old' }, { at: msgSec - 3 * 86400, from: 'buddai' }, { at: msgSec - 60, from: 'sarah' }];
  assert.deepEqual(busLabelFor(entries, MSG, NOW), { from: 'sarah' });
  assert.deepEqual(busLabelFor(entries.slice(0, 2), MSG, NOW), { from: 'buddai' });
  assert.equal(busLabelFor(entries.slice(0, 1), MSG, NOW), null);
});

test('no time on the message: measured from now, as canonical does', () => {
  const nowSec = NOW / 1000;
  assert.deepEqual(busLabelFor([{ at: nowSec - 86400 }], undefined, NOW), { from: '' });
  assert.equal(busLabelFor([{ at: nowSec - 15 * 86400 }], 'not a date', NOW), null);
});

test('nothing to match: no label', () => {
  assert.equal(busLabelFor(undefined, MSG, NOW), null);
  assert.equal(busLabelFor([], MSG, NOW), null);
  assert.equal(busLabelFor([{ at: Number.NaN }], MSG, NOW), null);
});

test('wiring: the chat sends the message time, and main judges with busLabelFor', () => {
  const root = path.resolve(__dirname, '..', '..');
  const app = fs.readFileSync(path.join(root, 'renderer', 'app.js'), 'utf8');
  const main = fs.readFileSync(path.join(root, 'src', 'main', 'main.ts'), 'utf8');
  const pre = fs.readFileSync(path.join(root, 'src', 'preload', 'preload.ts'), 'utf8');
  assert.match(app, /chatSkinBusLabel\(rec, text, item\.ts\)/);
  assert.match(app, /gs\.chatBusFrom\(text, typeof ts === 'string' \? ts : undefined\)/);
  assert.match(pre, /ipcRenderer\.invoke\('chat:busFrom', text, ts\)/);
  assert.match(main, /return busLabelFor\(busSentCache\.byFp\.get\(busFingerprint\(text\)\)/);
  assert.doesNotMatch(main, /return hit \? \{ from: hit\.from/);   // the text-only answer is gone
});
