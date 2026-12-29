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

test('the two Mac jobs run on a pull request that is ready, on a release\'s, and by hand; every other job also runs on a draft', () => {
  const ci = fs.readFileSync(path.join(DIR, 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(ci, /\n {2}pull_request:\n(?: {4}#.*\n)* {4}types: \[opened, synchronize, reopened, ready_for_review\]\n/, 'marking a draft ready starts a run');
  const jobs = [...ci.slice(ci.indexOf('\njobs:\n')).matchAll(/^ {2}([a-z-]+):\n([\s\S]*?)(?=^ {2}[a-z-]+:\n|(?![\s\S]))/gm)].map((m) => ({ name: m[1], os: /^ {4}runs-on: (\S+)/m.exec(m[2])![1], when: /^ {4}if: (.+)$/m.exec(m[2])?.[1] ?? 'true' }));
  assert.deepEqual(jobs.filter((j) => /macos/.test(j.os)).map((j) => j.name), ['smoke', 'mac-intel']);
  assert.ok(jobs.length >= 7);
  for (const j of jobs) {
    const runs = (event_name: string, draft?: boolean, head_ref = '') =>
      new Function('github', 'startsWith', `return !!(${j.when})`)({ event_name, head_ref, event: { pull_request: { draft } } }, (s: string, p: string) => s.startsWith(p)) as boolean;
    const mac = /macos/.test(j.os);
    assert.equal(runs('pull_request', true, 'feat/x'), !mac, `${j.name}, on a draft`);
    assert.equal(runs('pull_request', false, 'feat/x'), true, `${j.name}, on one that is ready`);
    assert.equal(runs('pull_request', true, 'release/0.23.0'), true, `${j.name}, on a release's draft`);
    assert.equal(runs('workflow_dispatch'), true, `${j.name}, by hand`);
    if (mac) assert.equal(runs('push'), false, `${j.name}, on a push to main`);
  }
});

test('INVARIANT: CI stops an older run only for the same pull request, and never on main, by hand or for a release branch', () => {
  const ci = fs.readFileSync(path.join(DIR, 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  const m = /^concurrency:\n {2}group: ci-\$\{\{ (.+) \}\}\n {2}cancel-in-progress: true\n/m.exec(ci);
  assert.ok(m, 'one group for the whole workflow');
  assert.equal((ci.match(/concurrency:/g) ?? []).length, 1);
  /* The expression in GitHub's own words: ==, !, && and || mean the same in both languages for these values. */
  const group = (event_name: string, run_id: number, number?: number, head_ref = '') =>
    new Function('github', 'startsWith', `return ${m![1]}`)({ event_name, run_id, head_ref, event: { pull_request: { number } } }, (s: string, p: string) => s.startsWith(p)) as unknown;
  assert.equal(group('pull_request', 1, 460, 'feat/x'), group('pull_request', 2, 460, 'feat/x'), 'a new push to the same pull request');
  assert.notEqual(group('pull_request', 1, 460, 'feat/x'), group('pull_request', 2, 461, 'feat/x'), 'another pull request');
  for (const [why, e, n, h] of [['main', 'push', undefined, ''], ['by hand', 'workflow_dispatch', undefined, ''], ['a release branch', 'pull_request', 470, 'release/0.22.0']] as [string, string, number | undefined, string][])
    assert.notEqual(group(e, 1, n, h), group(e, 2, n, h), why);
});
