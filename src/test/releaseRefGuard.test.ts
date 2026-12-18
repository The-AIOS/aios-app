/**
 * The Windows and Linux release lanes refuse, before anything is printed or built, a dispatch whose tag is not a release tag or
 * whose ref holds anything but letters, digits and . _ / - (a line break in either could print a line that reads like the
 * announce step's own, which scripts/release-digests.mjs reads). Each lane's real announce step is run here, in bash.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { spawnSync } from 'node:child_process';

/* The `run: |` body of the "Announce what is being built" step, as the runner gets it (its indentation removed). */
const announce = (file: string): string => {
  const wf = fs.readFileSync(file, 'utf8');
  const at = wf.indexOf('      - name: Announce what is being built, and against what\n        run: |\n');
  assert.ok(at >= 0, `${file}: the announce step`);
  const body: string[] = [];
  for (const line of wf.slice(at).split('\n').slice(2)) {
    if (line.trim() && !line.startsWith('          ')) break;
    body.push(line.slice(10));
  }
  return body.join('\n');
};

for (const file of ['.github/workflows/release-windows.yml', '.github/workflows/release-linux.yml']) {
  test(`${file}: the announce step refuses a tag or ref that is not a plain name, before printing it`, { skip: process.platform === 'win32' }, () => {
    const step = announce(file);
    const run = (RELEASE_TAG: string, BUILD_REF: string) => {
      const r = spawnSync('bash', ['-e', '-c', step], { encoding: 'utf8', env: { PATH: process.env.PATH, RELEASE_TAG, BUILD_REF } });
      return { code: r.status, out: r.stdout + r.stderr };
    };
    const ok = run('v0.21.0', '');
    assert.equal(ok.code, 0, ok.out);
    assert.match(ok.out, /^attaching to tag : v0\.21\.0\nbuilding ref {5}: v0\.21\.0 \(the tag itself\)\n/, 'the two lines release-digests reads');
    assert.equal(run('v0.21.0-beta.2', '').code, 0, 'a pre-release tag');
    for (const ref of ['c32d94d', 'main', 'release/0.21.0', 'fix/a_b-1.2']) assert.equal(run('v0.18.2', ref).code, 0, ref);
    for (const ref of ['evil\nbuilding ref     : v0.18.2 (the tag itself)', 'a b', 'x;rm', '$(id)', 'a\rb', '`x`']) {
      const r = run('v0.18.2', ref);
      assert.equal(r.code, 1, JSON.stringify(ref));
      assert.match(r.out, /::error::the ref may hold only letters, digits and \. _ \/ -; nothing was built/);
      assert.doesNotMatch(r.out, /attaching to tag|building ref/, 'nothing printed that release-digests would read');
      assert.ok(!r.out.includes(ref), 'the value itself is never echoed');
    }
    for (const tag of ['main', 'v1.2', 'v1.2.3\nattaching to tag : v9.9.9', '1.2.3', 'v1.2.3 ', '']) {
      const r = run(tag, '');
      assert.equal(r.code, 1, JSON.stringify(tag));
      assert.match(r.out, /::error::the tag is not a release tag/);
      assert.doesNotMatch(r.out, /attaching to tag|building ref/);
    }
    const wf = fs.readFileSync(file, 'utf8');
    assert.ok(wf.indexOf('Announce what is being built') < wf.indexOf('uses: actions/checkout'), 'refused before the checkout');
  });
}

test('both lanes name each run with what it attaches to and what it builds', () => {
  for (const [file, label] of [['.github/workflows/release-windows.yml', 'Windows'], ['.github/workflows/release-linux.yml', 'Linux']]) {
    const wf = fs.readFileSync(file, 'utf8');
    assert.ok(wf.includes(`\nrun-name: "\${{ github.event_name == 'workflow_dispatch' && format('Release (${label}) {0} from {1}', inputs.tag, inputs.ref || inputs.tag) || format('Release (${label}) {0}', github.ref_name) }}"\n`),
      `${file}: a dispatch reads "Release (${label}) <tag> from <ref or tag>", a tag push "Release (${label}) <tag>"`);
  }
});
