/**
 * The signing and publish secrets live in the `release` environment, never as repository secrets (RELEASING.md,
 * "Why an environment"). Anyone with write access can push a branch, and a workflow on that branch can read every
 * repository secret; an environment secret reaches only a job that names the environment, which admits main and v*
 * tags after the owner approves the run. These tests keep every job that reads a secret inside it, including a job
 * added later, and keep the four release lanes inside it whether or not they read one today.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const DIR = '.github/workflows';

/** Each job's text, keyed `<file>:<job>`: from its `  <id>:` line under `jobs:` to the next one. */
function jobs(): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of fs.readdirSync(DIR).filter((n) => /\.ya?ml$/.test(n))) {
    const text = fs.readFileSync(path.join(DIR, f), 'utf8');
    const body = text.slice(text.indexOf('\njobs:\n') + 1);
    const heads = [...body.matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm)];
    heads.forEach((m, i) => out.set(`${f}:${m[1]}`, body.slice(m.index, heads[i + 1]?.index ?? body.length)));
  }
  return out;
}

const inRelease = (job: string): boolean => /^ {4}environment: release\s*$/m.test(job);

test('the job splitter finds every job, so the rule below cannot pass by reading nothing', () => {
  const all = jobs();
  for (const k of ['release.yml:release', 'release-linux.yml:linux', 'release-windows.yml:windows', 'canary.yml:canary', 'ci.yml:unit']) {
    assert.ok(all.has(k), `${k} is found`);
  }
  assert.ok(/secrets\.MAC_CSC_LINK/.test(all.get('release.yml:release') ?? ''), 'and a job\'s text includes its steps');
});

test('every job that reads a secret runs in the release environment', () => {
  const readers = [...jobs()].filter(([, j]) => /secrets\.(?!GITHUB_TOKEN\b)[A-Z_]+/.test(j));
  assert.ok(readers.length >= 3, 'the signing lanes read secrets');
  for (const [k, j] of readers) assert.ok(inRelease(j), `${k} reads a secret outside the release environment`);
});

test('the four release lanes run in the release environment, Linux included, so no lane publishes unapproved', () => {
  const all = jobs();
  for (const k of ['release.yml:release', 'release-linux.yml:linux', 'release-windows.yml:windows', 'canary.yml:canary']) {
    assert.ok(inRelease(all.get(k) ?? ''), `${k} names environment: release`);
  }
});

test('the rule fails a job that reads a secret without the environment (control)', () => {
  const bare = '  sneaky:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo "$X"\n        env:\n          X: ${{ secrets.APPLE_ID }}\n';
  assert.ok(/secrets\.(?!GITHUB_TOKEN\b)[A-Z_]+/.test(bare) && !inRelease(bare));
  assert.ok(inRelease(bare.replace('    runs-on:', '    environment: release\n    runs-on:')));
});

test('an unsigned Windows build stops the lane before anything is attached, so it never reaches a user', () => {
  const wf = fs.readFileSync(path.join(DIR, 'release-windows.yml'), 'utf8');
  const at = wf.indexOf('- name: Say plainly when this build is unsigned');
  assert.ok(at > 0, 'the unsigned step exists');
  const step = wf.slice(at, wf.indexOf('- name:', at + 1));
  assert.match(step, /if: env\.ESIGNER != 'yes'/, 'it runs exactly when the build is unsigned');
  assert.match(step, /::error::/, 'an error, not a warning');
  assert.match(step, /^\s+exit 1\s*$/m, 'and it stops the lane');
  assert.ok(at < wf.indexOf('- name: Attach the Windows artifacts'), 'before the installer is attached');
});

test('#364: RELEASING.md names every workflow in the release environment, and says a re-run asks for approval again', () => {
  const doc = fs.readFileSync('RELEASING.md', 'utf8');
  const named = fs.readdirSync(DIR).filter((n) => /\.ya?ml$/.test(n) && /^ {4}environment: release\s*$/m.test(fs.readFileSync(path.join(DIR, n), 'utf8'))).sort();
  assert.ok(named.length >= 5, 'the lanes, publish and canary');
  const line = /The (\w+) workflows that name\nit: ([^\n]+)\./.exec(doc);
  assert.ok(line, 'the list of workflows');
  assert.deepEqual([...line![2].matchAll(/`([^`]+)`/g)].map((m) => m[1]).sort(), named, 'every one, and only those');
  const words: Record<number, string> = { 3: 'three', 4: 'four', 5: 'five', 6: 'six', 7: 'seven' };
  assert.equal(line![1], words[named.length], 'and the count says how many');
  assert.match(doc, /\*\*A re-run asks for approval again\*\*/);
  const steps = doc.slice(doc.indexOf('### Approvals, in order'));
  assert.ok(steps.indexOf('**The three tag runs**') > 0 && steps.indexOf('**Any re-run of a lane**') > steps.indexOf('**The three tag runs**') && steps.indexOf('**Publish release**') > steps.indexOf('**Any re-run of a lane**'), 'the order the sheet copies');
});
