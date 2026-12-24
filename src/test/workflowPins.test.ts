/**
 * #352: what CI runs cannot change between two runs of the same commit because a branch moved.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.join(__dirname, '..', '..');
const DIR = path.join(ROOT, '.github', 'workflows');
const workflows = () => fs.readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f)).map((f) => ({ f, body: fs.readFileSync(path.join(DIR, f), 'utf8') }));
const uses = (body: string) => [...body.matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)(.*)$/gm)].map((m) => ({ ref: m[1], rest: m[2] }));

test('INVARIANT: no workflow uses an action by a branch', () => {
  const bad: string[] = [];
  for (const { f, body } of workflows()) for (const u of uses(body)) if (/@(main|master|develop|trunk|HEAD)$/i.test(u.ref)) bad.push(`${f}: ${u.ref}`);
  assert.deepEqual(bad, []);
  assert.ok(workflows().length > 0);
});

test('INVARIANT: the secret scan runs trufflehog pinned by commit, with the release it is and the same scanner version', () => {
  let seen = 0;
  for (const { f, body } of workflows()) {
    for (const u of uses(body)) {
      if (!u.ref.startsWith('trufflesecurity/trufflehog@')) continue;
      seen++;
      assert.match(u.ref, /^trufflesecurity\/trufflehog@[0-9a-f]{40}$/, `${f}: by a 40-character commit sha`);
      const tag = /#\s*v(\d+\.\d+\.\d+)\b/.exec(u.rest);
      assert.ok(tag, `${f}: the release tag in a comment beside the sha`);
      /* The action's `version` input defaults to `latest`, a moving image tag: pinning the action alone leaves the scanner
         itself free to change. It names the same release as the comment, so the two move together. */
      const step = body.slice(body.indexOf(u.ref));
      const v = /\n\s+version:\s*(\S+)/.exec(step.slice(0, step.search(/\n\s*-\s|\n\S/) === -1 ? undefined : step.search(/\n\s*-\s|\n\S/)));
      assert.ok(v, `${f}: the trufflehog step sets version`);
      assert.equal(v![1], tag![1], `${f}: version matches the pinned release`);
    }
  }
  assert.ok(seen >= 1, 'the secret scan uses trufflehog');
});
