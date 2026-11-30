/**
 * The App brings the framework along (#259). The grammar half is the framework's (The-AIOS/aios#438);
 * both repos test against one fixture, kept here byte for byte.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { publishArgs } from '../core/releaseGate';
import { parsePairsLine, resolvePairs, versionBelow, frameworkBelow, pairDecision, updateFrameworkCommand, type PairInput } from '../core/frameworkPair';

const ROOT = path.join(__dirname, '..', '..');
const FIXTURE = path.join(ROOT, 'src', 'test', 'fixtures', 'changelog-pairs.cases.json');

/* ONE FIXTURE, TWO REPOS. This is the framework's tests/fixtures/changelog-pairs.cases.json as agreed
   on The-AIOS/aios#438 (head 2d2e64c). A change to the grammar or the fixture is a PR in each repo,
   never one side alone: edit it here only together with the framework's copy, then move this pin. */
const FIXTURE_SHA256 = '480f6613ea5a374b495540e58465621d67f2401f58588937d223102895d60f51';

interface Cases {
  lines: Array<{ line: string; valid: boolean; pairs?: Record<string, string>; why?: string }>;
  excerpts: Array<{ about: string; changelog: string; entry: string | null; expected: Record<string, string> }>;
}
const cases = (): Cases => JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as Cases;

test('the fixture is the framework\'s, byte for byte', () => {
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(FIXTURE)).digest('hex'), FIXTURE_SHA256);
});

test('every fixture line parses as the framework parses it: valid with its surfaces, or invalid', () => {
  const c = cases();
  assert.ok(c.lines.length >= 15 && c.lines.some((l) => l.valid) && c.lines.some((l) => !l.valid));
  for (const l of c.lines) {
    const r = parsePairsLine(l.line);
    if (l.valid) assert.deepEqual('pairs' in r ? r.pairs : r, l.pairs, l.line);
    else assert.ok('why' in r, `${l.line} is invalid (${l.why})`);
  }
});

test('every fixture excerpt resolves to the expected requirement, App and Glass surfaces only', () => {
  for (const e of cases().excerpts) {
    const logged: string[] = [];
    assert.deepEqual(resolvePairs(e.changelog, e.entry, (m) => logged.push(m)), e.expected, e.about);
    /* An invalid line is logged, never guessed. */
    if (/invalid|two pairs/.test(e.about)) assert.ok(logged.length, `${e.about}: logged`);
  }
});

test('a beta sorts below its release; equal and newer are not below; a non-version cannot tell', () => {
  assert.equal(versionBelow('0.18.2-beta.1', '0.18.2'), true, 'a beta never satisfies the release it precedes');
  assert.equal(versionBelow('0.18.2-beta.1', '0.18.1'), false, 'the beta is newer than the release before it');
  assert.equal(versionBelow('0.18.0', '0.18.1'), true);
  assert.equal(versionBelow('0.18.1', '0.18.1'), false);
  assert.equal(versionBelow('0.19.0', '0.18.1'), false);
  assert.equal(versionBelow('0.9.0', '0.10.0'), true, 'numbers, not strings');
  assert.equal(versionBelow('dev', '0.18.1'), null);
});

test('the framework version: dotted numbers of any length, a tag\'s v allowed, unreadable is unknown', () => {
  assert.equal(frameworkBelow('0.8.21', 'v0.8.22'), true);
  assert.equal(frameworkBelow('0.8.20.1', 'v0.8.21'), true, 'a point release is older than the next release');
  assert.equal(frameworkBelow('0.8.22', 'v0.8.22'), false);
  assert.equal(frameworkBelow('0.8.22.1', 'v0.8.22'), false);
  assert.equal(frameworkBelow('0.9.0', 'v0.8.22'), false);
  assert.equal(frameworkBelow('0.8.9', 'v0.8.22'), true, 'numbers, not strings');
  assert.equal(frameworkBelow('', 'v0.8.22'), null);
  assert.equal(frameworkBelow('0.8.21', ''), null);
});

test('the decision: run once with Automatic updates on, offer otherwise, nothing when on the pair or nothing to bring', () => {
  const base: PairInput = { requiredFramework: 'v0.8.22', installedFramework: '0.8.21', state: 'available', autoUpdates: true, alreadyRan: false };
  assert.equal(pairDecision(base), 'run');
  assert.equal(pairDecision({ ...base, alreadyRan: true }), 'offer', 'once per App version, then the pill offers it');
  assert.equal(pairDecision({ ...base, autoUpdates: false }), 'offer', 'Automatic updates off: one click, nothing behind the operator');
  assert.equal(pairDecision({ ...base, installedFramework: '0.8.22' }), 'none', 'already on the pair: nothing new');
  assert.equal(pairDecision({ ...base, installedFramework: '0.8.23' }), 'none');
  assert.equal(pairDecision({ ...base, installedFramework: null }), 'none', 'cannot tell is not behind');
  for (const state of ['up-to-date', 'unknown', 'testing']) {
    assert.equal(pairDecision({ ...base, state }), 'none', `${state}: nothing to bring (or a testing branch an update would pull back)`);
  }
});

test('the App declares the framework it pairs with, a release tag, shipped in package.json', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { aios?: { requires?: { framework?: string } }; build?: { files?: string[] } };
  assert.match(String(pkg.aios?.requires?.framework ?? ''), /^v\d+\.\d+\.\d+$/, 'package.json aios.requires.framework');
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'frameworkPair.ts'), 'utf8');
  assert.match(main, /path\.join\(app\.getAppPath\(\), 'package\.json'\)/, 'read from the app itself, inside the asar when packaged');
  assert.match(main, /path\.join\(root, 'plugins', 'aios', '\.claude-plugin', 'plugin\.json'\)/, 'the vault framework\'s own version');
  assert.match(main, /path\.join\(app\.getPath\('userData'\), 'framework-pair\.json'\)/, 'once per machine, never in the roaming vault');
});

test('the self-update path is the pill\'s path, marked before it runs, and it types nothing after the command', () => {
  const host = fs.readFileSync(path.join(ROOT, 'src', 'main', 'panelHost.ts'), 'utf8');
  assert.match(host, /if \(pair\.action === 'run'\) \{ fwPair\.markRan\(pair\.app\); this\.routeCommand\('aios\.updateFramework', \[\]\); \}\n/);
  assert.match(host, /case 'aios\.updateFramework': term\('update', updateFrameworkCommand\(aios\.shellSettings\(\)\.claudeCmd\)\); return;/);
  /* Nothing in main sends to the update session: no `send`, no pty write naming it. */
  assert.doesNotMatch(host, /ptyWrite|sendTo\('update'|name: 'update'.*prompt/);
  const app = fs.readFileSync(path.join(ROOT, 'renderer', 'app.js'), 'utf8');
  assert.match(app, /const paired = pair && \(pair\.action === 'offer' \|\| pair\.action === 'run'\);/);
  assert.match(app, /railUpdate\.onclick = \(\) => pulse\.cmd\('aios\.updateFramework'\);/, 'one click runs the same command');
});

test('the command pre-answers nothing', () => {
  const cmd = updateFrameworkCommand('claude');
  assert.equal(cmd, "claude --name update '/aios:update'");
  assert.doesNotMatch(cmd, /\s-p\b|--print|dangerously|--permission-mode|--yes|\byes\b|\||<|;|&&/);
});

test('LIVE: a fake framework update asks the hold\'s question; after the App\'s command, it is still waiting and nothing was typed', { skip: process.platform === 'win32' || !fs.existsSync('/bin/zsh') }, async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pty = require('node-pty') as typeof import('node-pty');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-pair-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const answered = path.join(dir, 'ANSWERED');
  const started = path.join(dir, 'STARTED');
  /* A stand-in for claude running /aios:update: it records its argv, asks the hold's question
     (The-AIOS/aios#347) and waits. Any byte that reaches it is an answer, written to ANSWERED. */
  fs.writeFileSync(path.join(bin, 'claude'), [
    '#!/bin/sh',
    `printf '%s\\n' "$@" > '${started}'`,
    "printf 'hooks/context/floor-at-start.py changed upstream and runs by itself. Replace it? [y/N] '",
    `IFS= read -r ans && printf '%s' "$ans" > '${answered}'`,
    '',
  ].join('\n'), { mode: 0o755 });
  const p = pty.spawn('/bin/zsh', ['-f', '-i'], { name: 'xterm', cols: 200, rows: 24, cwd: dir, env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir } });
  let out = '';
  p.onData((d) => { out += d; });
  let exited = false;
  p.onExit(() => { exited = true; });
  try {
    await new Promise((r) => setTimeout(r, 400));
    /* What the pane does with the intent: the command, once, and Enter. */
    p.write(updateFrameworkCommand('claude') + '\r');
    for (let i = 0; i < 30 && !out.includes('Replace it? [y/N]'); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(out.includes('Replace it? [y/N]'), 'the hold asked its question');
    assert.deepEqual(fs.readFileSync(started, 'utf8').trim().split('\n'), ['--name', 'update', '/aios:update'], 'a named session whose first prompt is the command');
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(fs.existsSync(answered), false, 'nothing was typed after the command: the question is still waiting');
    assert.equal(exited, false, 'and the session is still there for the operator');
    /* Control: a path that typed anything after the command would have answered it. */
    p.write('y\r');
    for (let i = 0; i < 20 && !fs.existsSync(answered); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(fs.readFileSync(answered, 'utf8'), 'y', 'control: one typed key answers the hold');
  } finally { p.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the beta goes public as a pre-release, never latest; a release as latest; anything else is refused', () => {
  assert.deepEqual(publishArgs('v0.18.1'), ['release', 'edit', 'v0.18.1', '--draft=false', '--latest']);
  assert.deepEqual(publishArgs('v0.18.2-beta.1'), ['release', 'edit', 'v0.18.2-beta.1', '--draft=false', '--prerelease', '--latest=false']);
  for (const bad of ['0.18.1', 'v0.18', 'v0.18.1 --latest', 'v0.18.2-beta.1;x', 'core-v0.1.0', '']) assert.equal(publishArgs(bad), null, JSON.stringify(bad));
  const gate = fs.readFileSync(path.join(ROOT, 'scripts', 'release-gate.mjs'), 'utf8');
  assert.match(gate, /const publish = publishArgs\(tag\);\nif \(!publish\) \{/, 'refused before anything is read');
  assert.match(gate, /execFileSync\('gh', publish, \{ stdio: 'inherit' \}\);/);
  assert.doesNotMatch(gate, /'--latest'\]/, 'no hard-coded --latest left in the gate');
  /* The stable feed never reads a pre-release: the App sets no allowPrerelease (electron-updater turns
     it on by itself only on an install that IS a pre-release, the hand-installed beta). */
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'src', 'main', 'updater.ts'), 'utf8'), /allowPrerelease/);
});

test('a beta build names its update feed latest*.yml, the names the gate requires (measured, then pinned)', () => {
  /* MEASURED 30 Nov on this branch: `electron-builder --mac zip:arm64 --publish never -c.mac.identity=null
     -c.mac.notarize=false -c.extraMetadata.version=0.18.2-beta.1` with electron-builder 26.15.2 wrote
     latest-mac.yml (version: 0.18.2-beta.1), not beta-mac.yml. For the github provider electron-builder
     never takes a channel from the version (it does for generic and the providers that resolve one), so
     the feed keeps the gate's names (core/releaseGate REQUIRED_MANIFESTS) and the beta does not stay a
     draft. That holds under three conditions, pinned here; when one changes, re-measure (RELEASING.md,
     the beta dry run) before moving the pin. */
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { build: Record<string, unknown> & { publish: Array<Record<string, unknown>> } };
  assert.deepEqual(pkg.build.publish.map((p) => p.provider), ['github'], 'the github provider, alone');
  assert.ok(pkg.build.publish.every((p) => p.channel === undefined), 'no channel set on the publish config');
  for (const k of ['detectUpdateChannel', 'generateUpdatesFilesForAllChannels', 'channel']) assert.equal(pkg.build[k], undefined, `build.${k} unset`);
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version: string }> };
  assert.equal(lock.packages['node_modules/app-builder-lib'].version, '26.15.2', 'the builder the measurement was made with (npm ci installs exactly this)');
});
