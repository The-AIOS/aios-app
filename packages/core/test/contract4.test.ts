/**
 * Inbox contract 4, run against canonical's own conformance fixture (copied verbatim from
 * skills/aios/orchestration-ladder/inbox-contract-4.conformance.json). The same test runs in the
 * App against the same file, so the two surfaces pass or fail together.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { contract4Decide, contract4Fields } from '../src/contract4';
import { busSentLine } from '../src/busLog';

const FIX = path.join(__dirname, '..', '..', 'cases', 'inbox-contract-4.conformance.json');
const fx = JSON.parse(fs.readFileSync(FIX, 'utf8')) as { contract: number; cases: { case: string; request: Record<string, unknown>; expect: Record<string, unknown> }[] };

test('the fixture is contract 4 and has cases', () => {
  assert.equal(fx.contract, 4);
  assert.ok(fx.cases.length >= 10);
});

for (const c of fx.cases) {
  test(`conformance: ${c.case}`, () => {
    const d = contract4Decide(c.request);
    const e = c.expect;
    assert.equal(d.accept, e.accept);
    if (!d.accept) {
      assert.equal(d.field, e.dead_letter_field);
      if ('dead_letter_value' in e) assert.equal(d.value, e.dead_letter_value);
      return;
    }
    if (e.verb) assert.equal(d.verb, e.verb);
    if (e.launch_args) assert.deepEqual(d.launchArgs, e.launch_args);
    for (const a of (e.launch_args_contains as string[] | undefined) ?? []) assert.ok(d.launchArgs.includes(a), `${a} in ${JSON.stringify(d.launchArgs)}`);
    for (const a of (e.launch_args_absent as string[] | undefined) ?? []) assert.ok(!d.launchArgs.includes(a), `${a} absent`);
    if (e.record) {
      const prompt = String(c.request.prompt ?? c.request.task ?? 'x');
      const line = JSON.parse(busSentLine(prompt, d.record!.to, d.record!.action, d.record!.via, '', 2_000_000_000, d.record!.from)!);
      for (const [k, v] of Object.entries(e.record as Record<string, string>)) assert.equal(line[k], v, `record.${k}`);
      if (!('from' in (e.record as object))) assert.equal(line.from, undefined, 'no from unless the request carried a usable one');
    }
  });
}

test('an advisor changes nothing, whatever it holds, and the surface is told so it can log it', () => {
  for (const verb of ['spawn', 'resume'] as const) {
    const plain = contract4Decide({ action: verb, name: 'w', task: 'x', effort: 'low' });
    for (const advisor of ['judgment', 'claude-opus-5-6', '', 'no such; thing', 7, null, { a: 1 }]) {
      const j = { action: verb, name: 'w', task: 'x', effort: 'low', advisor };
      assert.deepEqual(contract4Decide(j), plain, JSON.stringify(advisor));
      const f = contract4Fields(j, verb);
      assert.equal(f.accept && f.advisorIgnored, true, JSON.stringify(advisor));
    }
  }
  const without = contract4Fields({ name: 'w', task: 'x' }, 'spawn');
  assert.ok(without.accept && !('advisorIgnored' in without), 'said only when the request carries one');
});
