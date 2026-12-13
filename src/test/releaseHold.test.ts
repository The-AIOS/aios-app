/** #342: a release lane that completes the set leaves the release a DRAFT for the hand check. It goes public only through
 *  the "Publish release" workflow, which runs the gate with --publish and the hand check's pin, in the `release`
 *  environment. The gate refuses unless that environment requires a reviewer (fail closed) and unless the draft's files
 *  still give the pin (publish what was checked). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { gateMode, pinFrom, assetPin, hasRequiredReviewer, REQUIRED_MANIFESTS } from '../core/releaseGate';

const ROOT = path.resolve(__dirname, '..', '..');
const wf = (f: string) => fs.readFileSync(path.join(ROOT, '.github', 'workflows', f), 'utf8');
const sha = (s: string) => `sha256:${createHash('sha256').update(s).digest('hex')}`;
const files = [...REQUIRED_MANIFESTS, 'AIOS-universal.dmg', 'AIOS-universal.zip'].map((name) => ({ name, digest: sha(name) }));

/* The environment as GitHub returns it today: a named reviewer, plus the branch-and-tag policy. */
const PROTECTED = { name: 'release', protection_rules: [
  { type: 'required_reviewers', prevent_self_review: false, reviewers: [{ type: 'User', reviewer: { login: 'owner' } }] },
  { type: 'branch_policy', reviewers: [] },
] };

test('the gate holds unless it is told exactly --publish', () => {
  assert.equal(gateMode([]), 'hold');
  assert.equal(gateMode(['--tag', 'v0.20.0']), 'hold', 'how every lane calls it');
  assert.equal(gateMode(['--tag', 'v0.20.0', '--publish']), 'publish');
  assert.equal(gateMode(['--publish', '--tag', 'v0.20.0']), 'publish');
  for (const near of ['--publish=true', '--Publish', 'publish', '--publish ', '-p']) {
    assert.equal(gateMode(['--tag', 'v0.20.0', near]), 'hold', `${JSON.stringify(near)} is not the flag`);
  }
});

test('the pin: one value for every file and its digest, in any order', () => {
  const p = assetPin(files);
  assert.match(p!, /^[0-9a-f]{64}$/);
  assert.equal(assetPin([...files].reverse()), p, 'order does not matter');
  const swapped = files.map((f) => (f.name === 'AIOS-universal.dmg' ? { ...f, digest: sha('other bytes') } : f));
  assert.notEqual(assetPin(swapped), p, 'a replaced file changes it');
  assert.notEqual(assetPin([...files, { name: 'extra.bin', digest: sha('x') }]), p, 'an added file changes it');
  assert.notEqual(assetPin(files.slice(1)), p, 'a removed file changes it');
  assert.notEqual(assetPin(files.map((f) => (f.name === 'latest.yml' ? { ...f, name: 'latest-x.yml' } : f))), p, 'a renamed file changes it');
  for (const bad of [null, undefined, '', 'sha256:abc', `sha512:${'0'.repeat(64)}`, `sha256:${'A'.repeat(64)}`]) {
    assert.equal(assetPin([...files, { name: 'x', digest: bad }]), null, `a file with digest ${String(bad)} gives no pin`);
  }
  assert.equal(assetPin([]), null);
  assert.equal(assetPin([{ name: 'a b', digest: sha('a') }]), null, 'a name with a space cannot be pinned unambiguously');
});

test('the pin a publish run was given: exactly 64 lowercase hex after --pin', () => {
  const p = 'a'.repeat(64);
  assert.equal(pinFrom(['--tag', 'v1.0.0', '--publish', '--pin', p]), p);
  for (const argv of [[], ['--pin'], ['--pin', 'a'.repeat(63)], ['--pin', 'A'.repeat(64)], ['--pin', `${p}0`], [`--pin=${p}`]]) {
    assert.equal(pinFrom(argv), null, JSON.stringify(argv));
  }
});

test('fail closed: only an environment that requires a reviewer lets a publish run on', () => {
  assert.equal(hasRequiredReviewer(PROTECTED), true);
  assert.equal(hasRequiredReviewer({ name: 'release', protection_rules: [] }), false, 'an environment created on the fly has no rules');
  assert.equal(hasRequiredReviewer({ protection_rules: [{ type: 'required_reviewers', reviewers: [] }] }), false, 'a reviewer rule with nobody in it');
  assert.equal(hasRequiredReviewer({ protection_rules: [{ type: 'branch_policy' }, { type: 'wait_timer', wait_timer: 5 }] }), false);
  for (const odd of [null, undefined, {}, 'release', { protection_rules: 'x' }, { protection_rules: [null] }]) {
    assert.equal(hasRequiredReviewer(odd), false, JSON.stringify(odd));
  }
});

test('no release lane publishes: each ends at the gate without --publish', () => {
  for (const f of ['release.yml', 'release-linux.yml', 'release-windows.yml']) {
    const text = wf(f);
    assert.match(text, /node scripts\/release-gate\.mjs --tag "\$RELEASE_TAG"\n/, `${f} ends at the gate, holding`);
    assert.doesNotMatch(text, /release-gate\.mjs[^\n]*--publish/, `${f} never passes --publish to the gate`);
    assert.doesNotMatch(text, /--draft=false/, `${f} never publishes by hand either`);
  }
  for (const f of fs.readdirSync(path.join(ROOT, '.github', 'workflows'))) {
    if (f === 'release-publish.yml') continue;
    assert.doesNotMatch(wf(f), /release-gate\.mjs[^\n]*--publish/, `${f}: only the publish workflow publishes`);
    assert.doesNotMatch(wf(f), /--draft=false/, `${f}: no other way to publish`);
  }
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(path.join(ROOT, 'scripts'))) {
    if (path.basename(f) === 'release-gate.mjs') continue;
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /--draft=false|draft:\s*false/, `${path.relative(ROOT, f)} publishes nothing`);
  }
});

test('the publish workflow: started by hand, in the release environment, the gate with --publish and the pin', () => {
  const text = wf('release-publish.yml');
  const on = text.slice(text.indexOf('\non:'), text.indexOf('\npermissions:'));
  assert.match(on, /^\s{2}workflow_dispatch:/m);
  assert.doesNotMatch(on, /push:|pull_request|schedule|workflow_run|release:/, 'nothing starts it but a person');
  assert.match(on, /^\s{6}pin:\n[^\n]*\n\s{8}required: true$/m, 'the pin is a required input');
  assert.match(text, /^\s{4}environment: release$/m, 'waits for the owner\'s approval, on main or a v* tag');
  assert.match(text, /^\s{2}actions: read\b/m, 'may read the environment it checks');
  assert.match(text, /RELEASE_TAG: \$\{\{ github\.event\.inputs\.tag \}\}/);
  assert.match(text, /RELEASE_PIN: \$\{\{ github\.event\.inputs\.pin \}\}/);
  assert.match(text, /run: node scripts\/release-gate\.mjs --tag "\$RELEASE_TAG" --publish --pin "\$RELEASE_PIN"$/m);
  assert.doesNotMatch(text.slice(text.indexOf('steps:')), /run:[^\n]*\$\{\{/, 'no input is interpolated into a shell line');
  assert.match(text, /persist-credentials: false/);
});

test('the gate script: checks the environment and the pin before the publish call, and holds before either', () => {
  const gate = fs.readFileSync(path.join(ROOT, 'scripts', 'release-gate.mjs'), 'utf8');
  const env = gate.indexOf('if (!hasRequiredReviewer(env))');
  const feeds = gate.indexOf("for (const platform of ['darwin', 'win32', 'linux'])");
  const hold = gate.indexOf("if (mode === 'hold') {");
  const pinCheck = gate.indexOf('if (nowPin !== pin)');
  const publish = gate.indexOf("execFileSync('gh', publish,");
  assert.ok(env > 0 && feeds > env && hold > feeds && pinCheck > hold && publish > pinCheck,
    'environment, feeds, hold, pin, and only then the publish');
  assert.match(gate, /if \(mode === 'publish'\) \{ console\.error\([^\n]*\); process\.exit\(1\); \}/, 'a publish run on an incomplete draft fails');
});

/* The script itself, against a fake `gh`. */
function runGate(args: string[], draft: { isDraft: boolean; assets: { name: string; digest: string }[] },
  opts: { env?: unknown; envFails?: boolean; after?: { isDraft: boolean; assets: { name: string; digest: string }[] } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate342-'));
  try {
    for (const d of ['scripts', path.join('out', 'core'), 'bin']) fs.mkdirSync(path.join(dir, d), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'scripts', 'release-gate.mjs'), path.join(dir, 'scripts', 'release-gate.mjs'));
    fs.copyFileSync(path.join(__dirname, '..', 'core', 'releaseGate.js'), path.join(dir, 'out', 'core', 'releaseGate.js'));
    fs.writeFileSync(path.join(dir, 'scripts', 'assert-release-assets.mjs'), 'process.exit(0);\n');
    const log = path.join(dir, 'gh.log');
    const views = path.join(dir, 'views');
    fs.writeFileSync(path.join(dir, 'view1.json'), JSON.stringify(draft));
    fs.writeFileSync(path.join(dir, 'view2.json'), JSON.stringify(opts.after ?? draft));
    fs.writeFileSync(path.join(dir, 'env.json'), JSON.stringify(opts.env ?? PROTECTED));
    /* `release view` answers view1 the first time and view2 after, so a file can change between the check and the publish. */
    fs.writeFileSync(path.join(dir, 'bin', 'gh'), [
      '#!/bin/sh', `echo "$*" >> "${log}"`,
      `if [ "$1" = api ]; then ${opts.envFails ? 'exit 1' : `cat "${path.join(dir, 'env.json')}"`}; exit 0; fi`,
      `if [ "$2" = view ]; then n=$(cat "${views}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${views}";`,
      `  if [ $n -le 1 ]; then cat "${path.join(dir, 'view1.json')}"; else cat "${path.join(dir, 'view2.json')}"; fi; fi`,
      '',
    ].join('\n'), { mode: 0o755 });
    let code = 0; let out = '';
    try {
      out = execFileSync(process.execPath, ['scripts/release-gate.mjs', ...args], {
        cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH}` },
      });
    } catch (e) { code = (e as { status: number }).status; out = String((e as { stdout: string }).stdout) + String((e as { stderr: string }).stderr); }
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
    return { code, out, calls, edited: calls.some((c) => c.startsWith('release edit')) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const POSIX = { skip: process.platform === 'win32' && 'a POSIX fake gh' };
const complete = { isDraft: true, assets: files };
const PIN = assetPin(files)!;

test('a lane that completes the set leaves the draft a draft, and prints its files and pin', POSIX, () => {
  const r = runGate(['--tag', 'v0.20.0'], complete);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /READY and stays a DRAFT/);
  assert.ok(r.out.includes(`release-gate: pin ${PIN}`), r.out);
  assert.ok(r.out.includes(`${files[3].digest}  AIOS-universal.dmg`), 'each file with its digest, to compare with the hand check');
  assert.equal(r.edited, false, r.calls.join(' | '));
  assert.ok(!r.calls.some((c) => c.startsWith('api')), 'a lane does not need the environment');
});

test('the publish run publishes the checked draft as latest', POSIX, () => {
  const r = runGate(['--tag', 'v0.20.0', '--publish', '--pin', PIN], complete);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.calls.includes('release edit v0.20.0 --draft=false --latest'), r.calls.join(' | '));
  assert.ok(r.calls.includes('api repos/{owner}/{repo}/environments/release'));
});

test('the publish run refuses when a file changed after the hand check', POSIX, () => {
  const after = { isDraft: true, assets: files.map((f) => (f.name === 'AIOS-universal.dmg' ? { ...f, digest: sha('re-uploaded') } : f)) };
  const r = runGate(['--tag', 'v0.20.0', '--publish', '--pin', PIN], complete, { after });
  assert.equal(r.code, 1);
  assert.match(r.out, /its files changed since the hand check/);
  assert.equal(r.edited, false);
});

test('the publish run refuses a pin that is not this draft\'s', POSIX, () => {
  const r = runGate(['--tag', 'v0.20.0', '--publish', '--pin', 'b'.repeat(64)], complete);
  assert.equal(r.code, 1);
  assert.equal(r.edited, false);
});

test('the publish run refuses without a pin', POSIX, () => {
  const r = runGate(['--tag', 'v0.20.0', '--publish'], complete);
  assert.equal(r.code, 1);
  assert.match(r.out, /needs --pin/);
  assert.equal(r.edited, false);
});

test('fail closed: no publish when the environment requires no reviewer, or cannot be read', POSIX, () => {
  for (const opts of [{ env: { name: 'release', protection_rules: [] } }, { env: { protection_rules: [{ type: 'branch_policy' }] } }, { envFails: true }]) {
    const r = runGate(['--tag', 'v0.20.0', '--publish', '--pin', PIN], complete, opts);
    assert.equal(r.code, 1, JSON.stringify(opts));
    assert.match(r.out, /refusing to publish: the "release" environment/);
    assert.equal(r.edited, false);
  }
});

test('the publish run refuses a draft that is missing a platform', POSIX, () => {
  const partial = { isDraft: true, assets: files.filter((f) => f.name !== 'latest-linux.yml') };
  const r = runGate(['--tag', 'v0.20.0', '--publish', '--pin', assetPin(partial.assets)!], partial);
  assert.equal(r.code, 1);
  assert.match(r.out, /cannot be published: still missing latest-linux\.yml/);
  assert.equal(r.edited, false);
});
