/**
 * #365: a send leaves one payload file per delivered prompt. It writes its payload when claimed; if it then goes out inside
 * a batch (a new file), or is batched into an older send, superseded or dead-lettered, the file it wrote is never pointed to.
 * Each send now removes, on the way out, every payload file it wrote and never pointed to.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { unusedSpills, writeUniquePayload } from '../core/sendSpills';

const bus = fs.readFileSync('src/main/commandBus.ts', 'utf8');

test('the rule: every file a send wrote and never pointed to is removed; a file whose pointer went out stays', () => {
  assert.deepEqual(unusedSpills({ written: ['claim.md', 'batch.md'], pointed: new Set(['batch.md']) }), ['claim.md'], 'held long send delivered in a batch: its claim-time file goes');
  assert.deepEqual(unusedSpills({ written: ['claim.md'], pointed: new Set() }), ['claim.md'], 'batched into another, superseded or dead-lettered: never pointed to');
  assert.deepEqual(unusedSpills({ written: ['claim.md'], pointed: new Set(['claim.md']) }), [], 'delivered alone: its file stays for the reader');
  assert.deepEqual(unusedSpills({ written: [], pointed: new Set() }), []);
});

test('every way a send leaves runs the removal, and the files are recorded where they are written and pointed to', () => {
  assert.match(bus, /import \{ unusedSpills, writeUniquePayload, type SendSpills \} from '\.\.\/core\/sendSpills';/);
  assert.match(bus, /return writeUniquePayload\(dir, name, prompt\);/, 'every payload goes through the unique writer');
  assert.match(bus, /const spills: SendSpills = \{ written: \[\], pointed: new Set\(\) \};\n\s+try \{ await runSendOnce\(win, heldPath, req, claimedAt, spills\); \}\n\s+finally \{ for \(const f of unusedSpills\(spills\)\) \{ try \{ fs\.rmSync\(f, \{ force: true \}\); \}/);
  assert.match(bus, /const spilled = writePayload\(req\.name, req\.prompt\);\n\s+if \(spilled\) \{ spills\.written\.push\(spilled\); curSpill = spilled; \}/, 'the claim-time file');
  assert.match(bus, /const spilled = writePayload\(req\.name, combined\);\n[^\n]*\n\s+spills\.written\.push\(spilled\); curSpill = spilled;/, 'the batch file');
  assert.match(bus, /\} else \{ deliverText = combined; curSpill = ''; \}/, 'a batch typed inline points to no file');
  assert.match(bus, /if \(curSpill\) spills\.pointed\.add\(curSpill\);[^\n]*\n\s+recordTyped\(deliverText, req\.name, 'send', req\.from\);[^\n]*\n\s+emit\(win\(\), 'sendByName',/, 'marked as pointed to just before its pointer may be typed');
  assert.equal([...bus.matchAll(/writePayload\(/g)].length, 3, 'the definition and the two writes: none unrecorded');
  for (const call of bus.matchAll(/void runSend\(/g)) assert.ok(call, 'every send goes through the wrapper');
  assert.doesNotMatch(bus, /void runSendOnce\(/, 'nothing skips the wrapper');
});

test('two spills to one recipient in the same millisecond get two files, and neither overwrites the other', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-payload-'));
  try {
    const now = () => 1797478260000;
    const a = writeUniquePayload(dir, 'worker', 'first');
    const b = writeUniquePayload(dir, 'worker', 'second', now);
    const c = writeUniquePayload(dir, 'worker', 'third', now);
    assert.ok(a && b && c);
    assert.equal(new Set([a, b, c]).size, 3, 'three paths');
    assert.deepEqual([fs.readFileSync(a, 'utf8'), fs.readFileSync(b, 'utf8'), fs.readFileSync(c, 'utf8')], ['first', 'second', 'third']);
    if (process.platform !== 'win32') assert.equal(fs.statSync(b).mode & 0o777, 0o600, 'owner-only');
    // a name already taken is never overwritten: the same time and suffix twice, then a fresh suffix
    let n = 0;
    const rand = () => (n++ < 2 ? 'aaaa' : 'bbbb');
    const first = writeUniquePayload(dir, 'w2', 'one', now, rand);
    const second = writeUniquePayload(dir, 'w2', 'two', now, rand);
    assert.notEqual(first, second);
    assert.equal(fs.readFileSync(first, 'utf8'), 'one', 'the first file is untouched');
    assert.equal(fs.readFileSync(second, 'utf8'), 'two');
    assert.equal(writeUniquePayload(dir, 'w3', 'x', now, () => 'same', 3) !== '', true);
    assert.equal(writeUniquePayload(dir, 'w3', 'y', now, () => 'same', 3), '', 'every candidate taken: nothing written, nothing overwritten');
    assert.equal(writeUniquePayload(path.join(dir, 'missing', 'dir'), 'w4', 'z', now), '', 'another error is not retried');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
