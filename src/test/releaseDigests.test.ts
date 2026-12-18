/**
 * #320: the files on a release are compared with the ones CI kept for the tag. A tampered file fails; a file no CI artifact
 * holds is "not compared", never a pass; a lane whose artifact is missing fails. The script runs against a fake `gh` that
 * lives only in this test's temp folder (put first on the CHILD's PATH, never this process's).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { compareReleaseDigests, digestReportLines, platformOfAsset, untrustedRunReason, ARTIFACT_NAMES, ARTIFACT_WORKFLOWS, type RunArtifact, type ArtifactRun } from '../core/releaseDigests';

const hex = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
const EXE = hex('the signed installer');
const win = (runId: number, files: Record<string, string>): RunArtifact => ({ platform: 'win32', runId, files });

test('#320: which lane a release file comes from', () => {
  for (const n of ['AIOS-universal.dmg', 'AIOS-arm64.dmg', 'AIOS-universal.zip', 'AIOS-universal.dmg.blockmap', 'latest-mac.yml']) assert.equal(platformOfAsset(n), 'darwin', n);
  for (const n of ['AIOS-x86_64.AppImage', 'AIOS-amd64.deb', 'latest-linux.yml']) assert.equal(platformOfAsset(n), 'linux', n);
  for (const n of ['AIOS-x64.exe', 'AIOS-x64.exe.blockmap', 'latest.yml']) assert.equal(platformOfAsset(n), 'win32', n);
  assert.equal(platformOfAsset('notes.txt'), undefined);
  assert.equal(ARTIFACT_NAMES.win32!('v0.21.0'), 'AIOS-windows-x64-v0.21.0', 'the name release-windows.yml gives its artifact');
});

test('#320: every file matched is the only pass; a tampered file fails', () => {
  const ok = compareReleaseDigests([{ name: 'AIOS-x64.exe', digest: `sha256:${EXE}` }], [win(7, { 'AIOS-x64.exe': EXE })]);
  assert.equal(ok.status, 'pass');
  assert.equal(ok.rows[0].matchedRun, 7);
  const tampered = compareReleaseDigests([{ name: 'AIOS-x64.exe', digest: `sha256:${hex('a different file')}` }], [win(7, { 'AIOS-x64.exe': EXE })]);
  assert.equal(tampered.status, 'fail', 'the release file is not the one CI built');
  assert.equal(tampered.rows[0].verdict, 'mismatch');
  const lines = digestReportLines(tampered, 'v9.9.9');
  assert.ok(lines[0].includes(hex('a different file')) && lines[0].includes(EXE) && /MISMATCH/.test(lines[0]), 'the line names both digests');
  assert.match(lines.at(-1)!, /^release-digests v9\.9\.9: FAIL/);
});

test('#320: a file no CI artifact holds is "not compared", and that is never a pass', () => {
  const r = compareReleaseDigests(
    [{ name: 'AIOS-x64.exe', digest: `sha256:${EXE}` }, { name: 'AIOS-universal.dmg', digest: `sha256:${hex('dmg')}` }, { name: 'latest.yml', digest: `sha256:${hex('yml')}` }],
    [win(7, { 'AIOS-x64.exe': EXE })]);
  assert.equal(r.status, 'incomplete');
  assert.deepEqual(r.rows.map((x) => [x.name, x.verdict]), [['AIOS-universal.dmg', 'not-compared'], ['AIOS-x64.exe', 'match'], ['latest.yml', 'not-compared']]);
  assert.match(digestReportLines(r, 'v1.0.0').at(-1)!, /INCOMPLETE — 1 matched, 0 mismatched, 0 without a release digest, 2 not compared, 0 artifact\(s\) missing/);
  assert.equal(compareReleaseDigests([], [win(7, {})]).status, 'incomplete', 'a release with no files is not a pass either');
});

test('#320: a lane that keeps an artifact, with none found for the tag, fails', () => {
  const r = compareReleaseDigests([{ name: 'AIOS-x64.exe', digest: `sha256:${EXE}` }], []);
  assert.equal(r.status, 'fail');
  assert.deepEqual(r.missingArtifacts, ['win32']);
  assert.match(digestReportLines(r, 'v1.0.0').join('\n'), /MISSING ARTIFACT: no run artifact AIOS-windows-x64-v1\.0\.0 was found for win32/);
});

test('#320: a file built twice matches either run; a release file with no readable digest fails', () => {
  const two = compareReleaseDigests([{ name: 'AIOS-x64.exe', digest: `sha256:${EXE}` }], [win(7, { 'AIOS-x64.exe': hex('a refused dispatch') }), win(9, { 'AIOS-x64.exe': EXE })]);
  assert.equal(two.status, 'pass');
  assert.equal(two.rows[0].matchedRun, 9);
  assert.equal(two.rows[0].ci.length, 2, 'both copies are listed');
  for (const digest of [undefined, '', 'sha256:xyz', 'md5:abc']) {
    const r = compareReleaseDigests([{ name: 'AIOS-x64.exe', digest }], [win(7, { 'AIOS-x64.exe': EXE })]);
    assert.equal(r.status, 'fail', String(digest));
    assert.equal(r.rows[0].verdict, 'no-release-digest');
  }
  assert.equal(compareReleaseDigests([{ name: 'AIOS-x64.exe', digest: EXE.toUpperCase() }], [win(7, { 'AIOS-x64.exe': EXE })]).status, 'pass', 'a bare hex, any case');
});

test('#320: only this repository\'s own release runs for the tag can vouch for a file', () => {
  const REPO = 1266795001; const SHA = 'a'.repeat(40);
  const base: ArtifactRun = { id: 1, event: 'push', path: ARTIFACT_WORKFLOWS.win32!, headSha: SHA, headBranch: 'v1.0.0', repositoryId: REPO, headRepositoryId: REPO };
  const why = (o: Partial<ArtifactRun>) => untrustedRunReason({ ...base, ...o }, 'win32', REPO, 'v1.0.0', SHA);
  assert.equal(why({}), '', 'a push of the tag at its commit, by the release workflow');
  assert.equal(why({ headSha: SHA.toUpperCase() }), '');
  assert.equal(why({ event: 'workflow_dispatch', headSha: 'b'.repeat(40), headBranch: 'main' }), '', 'a dispatch of the release workflow (write access, the release environment)');
  assert.match(why({ headRepositoryId: 999, event: 'pull_request' }), /another repository/, 'a fork\'s pull request, whatever it named its artifact');
  assert.match(why({ repositoryId: 999 }), /another repository/);
  assert.match(why({ event: 'pull_request' }), /a pull_request run/, 'a pull request in this repository');
  assert.match(why({ path: '.github/workflows/ci.yml' }), /not the release workflow/);
  assert.match(why({ path: '.github/workflows/ci.yml', event: 'workflow_dispatch' }), /not the release workflow/, 'a dispatch of another workflow');
  assert.match(why({ headSha: 'c'.repeat(40) }), /not a push of v1\.0\.0 at its commit/);
  assert.match(why({ headBranch: 'v1.0.1' }), /not a push of v1\.0\.0 at its commit/);
  assert.match(why({ event: 'schedule' }), /a schedule run/);
});

test('#320 script: against a fake gh, a tampered release file exits 1 naming both digests, even with a fork run holding a matching copy; the true one exits 2 with the feed not compared', { skip: process.platform === 'win32' }, () => {
  const run = (releaseExe: string): { code: number | null; out: string } => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-320-'));
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    const fixture = {
      releases: [{ tag_name: 'v9.9.9', assets: [{ name: 'AIOS-x64.exe', digest: `sha256:${hex(releaseExe)}` }, { name: 'latest.yml', digest: `sha256:${hex('yml')}` }] }],
      artifacts: [{ id: 1, expired: false, workflow_run: { id: 4242 } }, { id: 2, expired: true, workflow_run: { id: 4243 } },
        { id: 3, expired: false, workflow_run: { id: 5050 } }],
      runs: {
        4242: { id: 4242, event: 'push', path: '.github/workflows/release-windows.yml', head_sha: 'a'.repeat(40), head_branch: 'v9.9.9', repository: { id: 77 }, head_repository: { id: 77 } },
        /* A fork's pull request that named its artifact the same, holding a copy of the TAMPERED file. */
        5050: { id: 5050, event: 'pull_request', path: '.github/workflows/ci.yml', head_sha: 'f'.repeat(40), head_branch: 'v9.9.9', repository: { id: 77 }, head_repository: { id: 666 } },
      },
      exe: 'the signed installer',
      forkExe: 'a tampered installer',
    };
    fs.writeFileSync(path.join(tmp, 'fixture.json'), JSON.stringify(fixture));
    /* The fake answers only what the script asks, and writes only under the --dir it is given, inside tmp. */
    fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const f = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(tmp, 'fixture.json'))}, 'utf8'));
const a = process.argv.slice(2);
if (a[0] === 'api' && /\\/releases\\?/.test(a[1])) { process.stdout.write(JSON.stringify(f.releases)); process.exit(0); }
if (a[0] === 'api' && a[1] === 'repos/example/app') { process.stdout.write(JSON.stringify({ id: 77 })); process.exit(0); }
if (a[0] === 'api' && a[1] === 'repos/example/app/commits/v9.9.9') { process.stdout.write(JSON.stringify({ sha: 'a'.repeat(40) })); process.exit(0); }
const rm = /^repos\\/example\\/app\\/actions\\/runs\\/(\\d+)$/.exec(a[1] || '');
if (a[0] === 'api' && rm && f.runs[rm[1]]) { process.stdout.write(JSON.stringify(f.runs[rm[1]])); process.exit(0); }
if (a[0] === 'api' && /\\/actions\\/artifacts\\?name=AIOS-windows-x64-v9\\.9\\.9&/.test(a[1])) { process.stdout.write(JSON.stringify({ artifacts: f.artifacts })); process.exit(0); }
if (a[0] === 'run' && a[1] === 'download' && a[2] === '4242') {
  const dir = a[a.indexOf('--dir') + 1];
  if (!path.resolve(dir).startsWith(${JSON.stringify(os.tmpdir())})) process.exit(9);
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'AIOS-x64.exe'), f.exe); process.exit(0);
}
if (a[0] === 'run' && a[1] === 'download' && a[2] === '5050') {
  const dir = a[a.indexOf('--dir') + 1];
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'AIOS-x64.exe'), f.forkExe); process.exit(0);
}
process.stderr.write('fake gh: unexpected ' + a.join(' ')); process.exit(3);
`, { mode: 0o755 });
    const r = spawnSync(process.execPath, ['scripts/release-digests.mjs', '--tag', 'v9.9.9', '--repo', 'example/app'], {
      encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    });
    fs.rmSync(tmp, { recursive: true, force: true });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const bad = run('a tampered installer');
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, new RegExp(`AIOS-x64\\.exe  release ${hex('a tampered installer')}  ci ${EXE} \\(run 4242\\)  MISMATCH`));
  assert.match(bad.out, /release-digests v9\.9\.9: FAIL/);
  assert.match(bad.out, /ignored artifact AIOS-windows-x64-v9\.9\.9 from run 5050: a run from another repository/, 'the fork\'s matching copy is ignored, and said');
  assert.doesNotMatch(bad.out, /MATCH \(run 5050\)/, 'it never vouches for the tampered file');
  const good = run('the signed installer');
  assert.equal(good.code, 2, good.out);
  assert.match(good.out, /AIOS-x64\.exe .* MATCH \(run 4242\)/);
  assert.match(good.out, /latest\.yml .* not compared/);
  assert.match(good.out, /release-digests v9\.9\.9: INCOMPLETE/, 'one file not compared: never a pass, even with the installer matching');
});
