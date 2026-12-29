/**
 * #437: the Windows update rehearsal. What it does on Windows is seen in its own runs; here, the parts that decide whether it may
 * run, which installer it takes, what it changes and what counts as a pass.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { versionRefusal } from '../core/updateSignature';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const SCRIPT = path.resolve('scripts/rehearse-update-windows.mjs');
interface Parts {
  mayNotRun(o: { platform: string; env: Record<string, string>; found: string[] }): string;
  notTheReleaseRun(run: unknown, repo: string, tag: string): string;
  withAddress(yml: string, url: string): string; keptSettings(yml: string): string;
  signedBy(subject: string, listed: string): boolean; nextVersion(v: string): string;
  feedFile(v: string, name: string, bytes: Buffer, d?: Date): string;
  LINES: string[]; result(steps: { name: string; ok: boolean }[], reopened: string): { ok: boolean; text: string };
}
const load = new Function('u', 'return import(u)') as (u: string) => Promise<Parts>;
const parts = () => load(pathToFileURL(SCRIPT).href);
const OURS = (JSON.parse(fs.readFileSync('package.json', 'utf8')) as { build: { win: { signtoolOptions: { publisherName: string[] } } } }).build.win.signtoolOptions.publisherName[0];
const SHIPPED = `owner: The-AIOS\nrepo: aios-app\nprovider: github\npublisherName:\n  - ${OURS}\nupdaterCacheDirName: aios-app-updater\n`;

test('#437: it runs only on a new GitHub computer with no AIOS and no token, and says why not', async () => {
  const { mayNotRun } = await parts();
  const good = { platform: 'win32', env: { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' } as Record<string, string>, found: [] as string[] };
  assert.equal(mayNotRun(good), '');
  assert.match(mayNotRun({ ...good, platform: 'darwin' }), /Windows/);
  assert.match(mayNotRun({ ...good, env: {} }), /GitHub computer/);
  assert.match(mayNotRun({ ...good, env: { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted' } }), /GitHub computer/);
  assert.match(mayNotRun({ ...good, env: { ...good.env, GH_TOKEN: 'x' } }), /token/);
  assert.match(mayNotRun({ ...good, found: ['C:\\AIOS'] }), /has an AIOS: C:\\AIOS/);
  if (process.platform !== 'win32') {
    const r = spawnSync(process.execPath, [SCRIPT, 'none.exe', '0.22.0'], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' } });
    assert.equal(r.status, 2, 'stopped before it even reads the installer');
    assert.match(r.stderr, /stopped before doing anything/);
  }
});

test('#437: it takes the installer only from the green Windows release run of that tag, in this repository', async () => {
  const { notTheReleaseRun } = await parts(), repo = 'The-AIOS/aios-app';
  const run = { repository: { full_name: repo }, head_repository: { full_name: repo }, path: '.github/workflows/release-windows.yml', event: 'push', head_branch: 'v0.22.0', status: 'completed', conclusion: 'success', display_title: 'Release (Windows) v0.22.0' };
  assert.equal(notTheReleaseRun(run, repo, 'v0.22.0'), '');
  const byHand = { ...run, event: 'workflow_dispatch', head_branch: 'main', display_title: 'Release (Windows) v0.22.0 from v0.22.0' };
  assert.equal(notTheReleaseRun(byHand, repo, 'v0.22.0'), '');
  for (const [why, r, tag] of [
    ['another tag', run, 'v0.21.0'], ['not a tag', run, 'main'], ['a fork', { ...run, head_repository: { full_name: 'x/aios-app' } }, 'v0.22.0'],
    ['another repository', { ...run, repository: { full_name: 'x/y' } }, 'v0.22.0'], ['another workflow', { ...run, path: '.github/workflows/ci.yml' }, 'v0.22.0'],
    ['started by hand from another commit', { ...byHand, display_title: 'Release (Windows) v0.22.0 from main' }, 'v0.22.0'],
    ['red', { ...run, conclusion: 'failure' }, 'v0.22.0'], ['not over', { ...run, status: 'in_progress', conclusion: null }, 'v0.22.0'], ['no answer', null, 'v0.22.0'],
  ] as [string, unknown, string][]) assert.notEqual(notTheReleaseRun(r, repo, tag), '', why);
});

test('#437: only the address changes in app-update.yml, and a setting it does not know stops it', async () => {
  const { withAddress, keptSettings } = await parts(), now = withAddress(SHIPPED, 'http://127.0.0.1:5000/');
  assert.equal(now, `provider: generic\nurl: http://127.0.0.1:5000/\npublisherName:\n  - ${OURS}\nupdaterCacheDirName: aios-app-updater\n`);
  assert.equal(keptSettings(now), keptSettings(SHIPPED));
  assert.equal(keptSettings(withAddress(SHIPPED.replace(/\n/g, '\r\n'), 'x')), keptSettings(SHIPPED), 'Windows line ends');
  assert.notEqual(keptSettings(SHIPPED.replace(OURS, 'CN=Someone Else, O=X, C=US')), keptSettings(SHIPPED));
  assert.throws(() => withAddress(SHIPPED.replace(/publisherName:\n.*\n/, ''), 'x'), /no publisherName/);
  assert.throws(() => withAddress(SHIPPED + 'channel: beta\n', 'x'), /does not know: channel/);
  assert.throws(() => withAddress(SHIPPED + 'publisherName: x\n', 'x'), /twice/);
});

test('#437: the feed is a release\'s own file, for the next version, with the checksum of what is served', async () => {
  const { feedFile, nextVersion } = await parts();
  assert.equal(nextVersion('0.22.0'), '0.22.1'); assert.equal(nextVersion('0.22.9'), '0.22.10'); assert.equal(nextVersion('0.22.0-beta.1'), '0.22.1');
  const y = feedFile('0.22.1', 'AIOS-x64.exe', Buffer.from('abc'), new Date(0));
  const real = '3a81oZNherrMQXNJriBBMRLm+k6JqX6iCp7u5ktV05ohkpkqJ0/BqDa6PCOj/uu9RU1EI2Q86A4qmslPpUyknw==';   // SHA-512 of "abc", FIPS 180-2
  assert.equal(y, `version: 0.22.1\nfiles:\n  - url: AIOS-x64.exe\n    sha512: ${real}\n    size: 3\npath: AIOS-x64.exe\nsha512: ${real}\nreleaseDate: '1970-01-01T00:00:00.000Z'\n`);
});

test('#437: signed by us means every part of the listed name', async () => {
  const { signedBy } = await parts();
  assert.equal(signedBy(OURS, OURS), true);
  assert.equal(signedBy('SERIALNUMBER=1, ' + OURS, OURS), true);
  for (const s of ['', 'CN=Pulsar Labs', OURS.replace('C=KY', 'C=US'), 'CN=Microsoft Windows, O=Microsoft Corporation, L=Redmond, S=Washington, C=US']) assert.equal(signedBy(s, OURS), false, s);
  assert.equal(signedBy('CN=x', ''), false);
});

test('#437: it passes only with every line reached, and with the App seen opening again', async () => {
  const { LINES, result } = await parts(), all = LINES.map((name) => ({ name, ok: true }));
  assert.deepEqual(result(all, 'yes'), { ok: true, text: 'PASS' });
  assert.equal(result(all, 'no').ok, false);
  const unseen = result(all, 'not seen');
  assert.equal(unseen.ok, false); assert.match(unseen.text, /NOT A PASS.*not seen opening again/);
  assert.equal(result([], 'yes').ok, false);
  for (const line of LINES) {
    assert.match(result(all.filter((s) => s.name !== line), 'yes').text, /^FAIL/, `${line}: never reached`);
    assert.match(result(all.map((s) => (s.name === line ? { ...s, ok: false } : s)), 'yes').text, /^FAIL/, line);
  }
});

test('#437: each line is checked once in the script, and the lower version is refused by the words the App logs', async () => {
  const { LINES } = await parts(), src = fs.readFileSync('scripts/rehearse-update-windows.mjs', 'utf8');
  const used = [...src.matchAll(/(?:step\(|^\s+\[)LINES\[(\d+)\]/gm)].map((m) => Number(m[1])).sort((a, b) => a - b);
  assert.deepEqual(used, LINES.map((_, i) => i));
  const said = new RegExp(/\[LINES\[(\d+)\], lower, 'Valid', \/(.*)\/\]/.exec(src)![2]), at = Number(/\[LINES\[(\d+)\], lower/.exec(src)![1]);
  assert.equal(LINES[at], 'refused: ours, but a lower version');
  assert.match(`refused: ${versionRefusal('0.22.0', '0.23.0')}`, said);
});

test('#437: the workflow starts by hand only, reads only, stays out of the release environment, and the App never gets a token', () => {
  const yml = fs.readFileSync('.github/workflows/rehearse-windows.yml', 'utf8').replace(/\r\n/g, '\n');
  const block = (key: string) => new RegExp(`^${key}:\\n((?: .*\\n|\\n)+)`, 'm').exec(yml)?.[1] ?? '';
  assert.deepEqual([...block('on').matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]), ['workflow_dispatch']);
  assert.deepEqual([...block('permissions').matchAll(/^ {2}(\S+): (\w+)/gm)].map((m) => m.slice(1, 3).join(' ')), ['contents read', 'actions read']);
  assert.equal((yml.match(/permissions:/g) ?? []).length, 1);
  assert.doesNotMatch(yml, /^\s*environment:|secrets\./m);
  assert.match(yml, /persist-credentials: false/);
  assert.equal((yml.match(/github\.token/g) ?? []).length, 1);
  assert.match(yml, /curl [^\n]*\/releases\/download\/v0\.22\.0\/AIOS-x64\.exe\n\s+echo '[0-9a-f]{64} \*lower\.exe' \| sha256sum -c -\n/, 'the lower version is the public file, checked');
  const last = yml.slice(yml.lastIndexOf('- name:'));
  assert.match(last, /rehearse-update-windows\.mjs candidate\/AIOS-x64\.exe "\$\{TAG#v\}" lower\.exe\n?$/); assert.doesNotMatch(last, /token/i);
  for (const line of yml.slice(yml.indexOf('steps:')).split('\n')) assert.doesNotMatch(line, /\$\{\{ inputs/, 'an answer reaches a command only as a variable');
});
