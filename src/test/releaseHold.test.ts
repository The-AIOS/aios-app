/** #342: a release lane that completes the set leaves the release a DRAFT for the hand check. It goes public only through
 *  the "Publish release" workflow, which runs the gate with --publish in the `release` environment. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { gateMode, REQUIRED_MANIFESTS } from '../core/releaseGate';

const ROOT = path.resolve(__dirname, '..', '..');
const wf = (f: string) => fs.readFileSync(path.join(ROOT, '.github', 'workflows', f), 'utf8');

test('the gate holds unless it is told exactly --publish', () => {
  assert.equal(gateMode([]), 'hold');
  assert.equal(gateMode(['--tag', 'v0.20.0']), 'hold', 'how every lane calls it');
  assert.equal(gateMode(['--tag', 'v0.20.0', '--publish']), 'publish');
  assert.equal(gateMode(['--publish', '--tag', 'v0.20.0']), 'publish');
  for (const near of ['--publish=true', '--Publish', 'publish', '--publish ', '-p']) {
    assert.equal(gateMode(['--tag', 'v0.20.0', near]), 'hold', `${JSON.stringify(near)} is not the flag`);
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
  }
});

test('the publish workflow: started by hand, in the release environment, the gate with --publish', () => {
  const text = wf('release-publish.yml');
  const on = text.slice(text.indexOf('\non:'), text.indexOf('\npermissions:'));
  assert.match(on, /^\s{2}workflow_dispatch:/m);
  assert.doesNotMatch(on, /push:|pull_request|schedule|workflow_run|release:/, 'nothing starts it but a person');
  assert.match(text, /^\s{4}environment: release$/m, 'waits for the owner\'s approval, on main or a v* tag');
  assert.match(text, /RELEASE_TAG: \$\{\{ github\.event\.inputs\.tag \}\}/, 'the tag reaches the shell as an environment variable');
  assert.match(text, /run: node scripts\/release-gate\.mjs --tag "\$RELEASE_TAG" --publish$/m);
  assert.doesNotMatch(text.slice(text.indexOf('steps:')), /run:[^\n]*\$\{\{/, 'no input is interpolated into a shell line');
  assert.match(text, /persist-credentials: false/);
});

test('the gate script: a held draft exits before the publish call, and a publish run on an incomplete draft fails', () => {
  const gate = fs.readFileSync(path.join(ROOT, 'scripts', 'release-gate.mjs'), 'utf8');
  assert.match(gate, /const mode = gateMode\(process\.argv\.slice\(2\)\);/);
  const feeds = gate.indexOf("for (const platform of ['darwin', 'win32', 'linux'])");
  const hold = gate.indexOf("if (mode === 'hold') {");
  const publish = gate.indexOf("execFileSync('gh', publish,");
  assert.ok(feeds > 0 && hold > feeds && publish > hold, 'feeds checked, then held, and only then the publish');
  assert.match(gate.slice(hold, publish), /process\.exit\(0\);/);
  assert.match(gate, /if \(mode === 'publish'\) \{ console\.error\([^\n]*\); process\.exit\(1\); \}/, 'a publish run says it could not, rather than exiting 0');
});

/* The script itself, against a fake `gh`: a complete draft is held without --publish and published with it. */
function runGate(args: string[], draft: { isDraft: boolean; assets: string[] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate342-'));
  try {
    fs.mkdirSync(path.join(dir, 'scripts')); fs.mkdirSync(path.join(dir, 'out', 'core'), { recursive: true }); fs.mkdirSync(path.join(dir, 'bin'));
    fs.copyFileSync(path.join(ROOT, 'scripts', 'release-gate.mjs'), path.join(dir, 'scripts', 'release-gate.mjs'));
    fs.copyFileSync(path.join(__dirname, '..', 'core', 'releaseGate.js'), path.join(dir, 'out', 'core', 'releaseGate.js'));
    fs.writeFileSync(path.join(dir, 'scripts', 'assert-release-assets.mjs'), 'process.exit(0);\n');
    const log = path.join(dir, 'gh.log');
    const view = JSON.stringify({ isDraft: draft.isDraft, assets: draft.assets.map((name) => ({ name })) });
    fs.writeFileSync(path.join(dir, 'bin', 'gh'), `#!/bin/sh\necho "$*" >> "${log}"\nif [ "$2" = view ]; then printf '%s' '${view}'; fi\n`, { mode: 0o755 });
    let code = 0; let out = '';
    try {
      out = execFileSync(process.execPath, ['scripts/release-gate.mjs', ...args], {
        cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH}` },
      });
    } catch (e) { code = (e as { status: number }).status; out = String((e as { stderr: string }).stderr); }
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
    return { code, out, calls };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const complete = { isDraft: true, assets: [...REQUIRED_MANIFESTS, 'AIOS-universal.dmg'] };

test('a lane that completes the set leaves the draft a draft', { skip: process.platform === 'win32' && 'a POSIX fake gh' }, () => {
  const r = runGate(['--tag', 'v0.20.0'], complete);
  assert.equal(r.code, 0);
  assert.match(r.out, /READY and stays a DRAFT/);
  assert.ok(!r.calls.some((c) => c.startsWith('release edit')), `no publish call: ${r.calls.join(' | ')}`);
});

test('the publish run publishes a complete draft as latest', { skip: process.platform === 'win32' && 'a POSIX fake gh' }, () => {
  const r = runGate(['--tag', 'v0.20.0', '--publish'], complete);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.calls.includes('release edit v0.20.0 --draft=false --latest'), r.calls.join(' | '));
});

test('the publish run refuses a draft that is missing a platform', { skip: process.platform === 'win32' && 'a POSIX fake gh' }, () => {
  const r = runGate(['--tag', 'v0.20.0', '--publish'], { isDraft: true, assets: ['latest-mac.yml', 'latest.yml'] });
  assert.equal(r.code, 1);
  assert.match(r.out, /cannot be published: still missing latest-linux\.yml/);
  assert.ok(!r.calls.some((c) => c.startsWith('release edit')));
});
