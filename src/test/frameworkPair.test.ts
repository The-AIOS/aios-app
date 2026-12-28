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
import { parsePairsLine, resolvePairs, versionBelow, frameworkBelow, pairDecision, pairRunLedger, updateFrameworkCommand, remoteTags, type PairInput } from '../core/frameworkPair';

const ROOT = path.join(__dirname, '..', '..');
const FIXTURE = path.join(ROOT, 'src', 'test', 'fixtures', 'changelog-pairs.cases.json');

/* ONE FIXTURE, TWO REPOS. This is the framework's tests/fixtures/changelog-pairs.cases.json as agreed
   on The-AIOS/aios#438 (head c0c5e2a). A change to the grammar or the fixture is a PR in each repo,
   never one side alone: edit it here only together with the framework's copy, then move this pin. */
const FIXTURE_SHA256 = '14465ca0252bca4fb65322249dae379e2c86176c43f31ff008a07a230be9a997';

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
  const base: PairInput = { requiredFramework: 'v0.8.22', installedFramework: '0.8.21', state: 'available', autoUpdates: true, alreadyRan: false, requiredReleased: true };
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

test('from the review: the one automatic run waits until the required framework release is published', () => {
  /* main can move (state 'available') before v0.8.22 exists. Running then would bring 0.8.21.x, record the run, and leave
     the operator with only the pill once v0.8.22 lands. So no run, and no pair pill, until the tag is on the remote. */
  const base: PairInput = { requiredFramework: 'v0.8.22', installedFramework: '0.8.21', state: 'available', autoUpdates: true, alreadyRan: false, requiredReleased: false };
  assert.equal(pairDecision(base), 'none', 'not published: nothing for the pair to bring');
  assert.equal(pairDecision({ ...base, autoUpdates: false }), 'none');
  assert.equal(pairDecision({ ...base, requiredReleased: true }), 'run', 'published: the run');
  const tags = remoteTags([
    '0123456789abcdef0123456789abcdef01234567\tHEAD',
    '0123456789abcdef0123456789abcdef01234567\trefs/heads/main',
    'aaaaaaa0123456789abcdef0123456789abcdef\trefs/tags/v0.8.21',
    'bbbbbbb0123456789abcdef0123456789abcdef\trefs/tags/v0.8.22^{}',
    'ref: refs/heads/main\tHEAD',
  ].join('\n'));
  assert.deepEqual([...tags].sort(), ['v0.8.21', 'v0.8.22'], 'tags, a peeled ^{} folded into its tag, no heads');
  const aios = fs.readFileSync(path.join(ROOT, 'src', 'main', 'aios.ts'), 'utf8');
  assert.match(aios, /lastRemoteTags = remoteTags\(stdout\);/, 'read from the update check\'s own ls-remote: no second network call');
  const host = fs.readFileSync(path.join(ROOT, 'src', 'main', 'panelHost.ts'), 'utf8');
  assert.match(host, /requiredReleased: aios\.frameworkTagPublished\(required\) === true,/, 'unknown (no answer yet) counts as not published');
});

test('from the review: a run that cannot be recorded on disk is still recorded for this launch', () => {
  const m = fs.readFileSync(path.join(ROOT, 'src', 'main', 'frameworkPair.ts'), 'utf8');
  assert.match(m, /export function markRan\(appVersion: string\): void \{\n  ranThisLaunch\.add\(appVersion\);/, 'memory first, before the write that can fail');
  assert.match(m, /export function ranFor\(appVersion: string\): boolean \{\n  if \(ranThisLaunch\.has\(appVersion\)\) return true;/);
});

test('the App declares the framework it pairs with, a release tag, shipped in package.json', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { aios?: { requires?: { framework?: string } }; build?: { files?: string[] } };
  assert.match(String(pkg.aios?.requires?.framework ?? ''), /^v\d+\.\d+\.\d+$/, 'package.json aios.requires.framework');
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'frameworkPair.ts'), 'utf8');
  assert.match(main, /path\.join\(app\.getAppPath\(\), 'package\.json'\)/, 'read from the app itself, inside the asar when packaged');
  assert.match(main, /path\.join\(root, 'plugins', 'aios', '\.claude-plugin', 'plugin\.json'\)/, 'the vault framework\'s own version');
  assert.match(main, /path\.join\(app\.getPath\('userData'\), 'framework-pair\.json'\)/, 'once per machine, never in the roaming vault');
});

test('the self-update path is the pill\'s command, marked once its session opened (#313), and it types nothing after the command', () => {
  const host = fs.readFileSync(path.join(ROOT, 'src', 'main', 'panelHost.ts'), 'utf8');
  assert.match(host, /if \(pair\.action === 'run' && fwPair\.pairRun\.claim\(pair\.app\)\) \{[\s\S]{0,300}this\.intent\('terminal', \{ name: 'update', cmd: updateFrameworkCommand\(aios\.shellSettings\(\)\.claudeCmd\), pairRun: pair\.app \}\);/);
  assert.doesNotMatch(host, /fwPair\.markRan\(/, 'main never marks the run before the pane answers');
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
  /* What this proves, and what it does not (from the review): it types updateFrameworkCommand('claude') into a real zsh
     and shows the command itself answers nothing. It does NOT drive the App's routeCommand path, so it cannot catch the
     App typing something extra; that half is the source pins in 'the self-update path is the pill's path' above, which
     forbid any send or pty write to the update session. */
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
  /* A busy computer starts zsh late: each step waits for what it needs to see, not for a fixed time. */
  const until = async (seen: () => boolean) => { for (let i = 0; i < 200 && !seen(); i++) await new Promise((r) => setTimeout(r, 100)); };
  try {
    await until(() => /% *(\x1b\[[0-9;?]*[A-Za-z])*$/.test(out));   // zsh's prompt
    /* What the pane does with the intent: the command, once, and Enter. */
    p.write(updateFrameworkCommand('claude') + '\r');
    await until(() => out.includes('Replace it? [y/N]'));
    assert.ok(out.includes('Replace it? [y/N]'), 'the hold asked its question');
    assert.deepEqual(fs.readFileSync(started, 'utf8').trim().split('\n'), ['--name', 'update', '/aios:update'], 'a named session whose first prompt is the command');
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(fs.existsSync(answered), false, 'nothing was typed after the command: the question is still waiting');
    assert.equal(exited, false, 'and the session is still there for the operator');
    /* Control: a path that typed anything after the command would have answered it. */
    p.write('y\r');
    await until(() => fs.existsSync(answered) && fs.readFileSync(answered, 'utf8') !== '');
    assert.equal(fs.readFileSync(answered, 'utf8'), 'y', 'control: one typed key answers the hold');
  } finally { p.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the beta goes public as a pre-release, never latest; a release as latest; anything else is refused', () => {
  assert.deepEqual(publishArgs('v0.18.1'), ['release', 'edit', 'v0.18.1', '--draft=false', '--latest']);
  assert.deepEqual(publishArgs('v0.18.2-beta.1'), ['release', 'edit', 'v0.18.2-beta.1', '--draft=false', '--prerelease', '--latest=false']);
  for (const bad of ['0.18.1', 'v0.18', 'v0.18.1 --latest', 'v0.18.2-beta.1;x', 'core-v0.1.0', '', 'v0.18.2-rc1', 'v0.18.1-hotfix', 'v0.18.2-beta', 'v0.18.2-beta.x']) {
    assert.equal(publishArgs(bad), null, JSON.stringify(bad));   // from the review: only -beta.N is a pre-release
  }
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

test('from the review: a stable cut after a beta compares its notes with the last release, never with its own beta (LIVE git)', () => {
  /* `git tag --sort=-v:refname` puts v0.18.2-beta.1 above v0.18.2. This runs the real scripts/check-whatsnew.mjs in a
     scratch repo holding a release (v0.18.1, older copy) and a beta (v0.18.2-beta.1, this copy), at version 0.18.2. */
  const { execFileSync } = require('node:child_process') as typeof import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-whatsnew-'));
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...a], { cwd: dir, stdio: 'pipe' });
  const locales = ['en', 'es', 'pt-br', 'el', 'fr'];
  const write = (version: string, sub: string) => {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version }));
    fs.mkdirSync(path.join(dir, 'src', 'i18n', 'locales'), { recursive: true });
    for (const l of locales) fs.writeFileSync(path.join(dir, 'src', 'i18n', 'locales', `${l}.json`), JSON.stringify({ 'whatsnew.for': version, 'whatsnew.sub': `${sub} ${l}` }));
  };
  const run = () => { try { return { ok: true, out: String(execFileSync('node', [path.join(ROOT, 'scripts', 'check-whatsnew.mjs')], { cwd: dir, stdio: 'pipe' })) }; }
    catch (e) { return { ok: false, out: String((e as { stderr?: Buffer }).stderr ?? e) }; } };
  try {
    git('init', '-q');
    write('0.18.1', 'old'); git('add', '-A'); git('commit', '-qm', 'r'); git('tag', 'v0.18.1');
    write('0.18.2-beta.1', 'new'); git('add', '-A'); git('commit', '-qm', 'b'); git('tag', 'v0.18.2-beta.1');
    write('0.18.2', 'new'); git('add', '-A'); git('commit', '-qm', 's');
    const r = run();
    assert.equal(r.ok, true, `the stable cut passes: it compared with v0.18.1, not its beta. ${r.out}`);
    write('0.18.2', 'old'); const stale = run();
    assert.equal(stale.ok, false, 'and the check still bites: notes identical to v0.18.1 are refused');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/* #313: the run is marked only once its session opened. */
test('#313: the run is asked for once per launch, and marked only when its session opened', () => {
  const ran = new Set<string>(); const marks: string[] = [];
  const ledger = pairRunLedger((v) => ran.has(v), (v) => { ran.add(v); marks.push(v); });
  assert.equal(ledger.claim('0.18.3'), true, 'first check: ask for the session');
  assert.equal(ledger.claim('0.18.3'), false, 'a second window or the next poll, while unanswered: not again');
  ledger.opened('0.18.3', false);
  assert.equal(marks.length, 0, 'refused (setup gate, a held name): not marked, so the next launch tries again');
  assert.equal(ledger.claim('0.18.3'), false, 'and not asked again this launch: the gate would refuse again');
  const next = pairRunLedger((v) => ran.has(v), (v) => { ran.add(v); marks.push(v); });   // the next launch
  assert.equal(next.claim('0.18.3'), true, 'next launch: asked again');
  next.opened('0.18.3', true);
  assert.deepEqual(marks, ['0.18.3'], 'opened: marked');
  assert.equal(pairRunLedger((v) => ran.has(v), () => {}).claim('0.18.3'), false, 'and never again for that version');
  next.opened('9.9.9', true);
  assert.deepEqual(marks, ['0.18.3'], 'an answer for a run it never asked for marks nothing');
});

test('#313: the renderer answers whether the session opened; main marks only this App\'s version', () => {
  const app = fs.readFileSync(path.join(ROOT, 'renderer', 'app.js'), 'utf8');
  const handler = app.slice(app.indexOf("case 'terminal': {"), app.indexOf("case 'toggleChatView'"));
  assert.match(handler, /const id = await createPane\(/);
  assert.match(handler, /if \(typeof m\.pairRun === 'string' && m\.pairRun\) \{ try \{ window\.glassShell\.pairRunOpened\(m\.pairRun, !!id\); \}/, 'answered with whether createPane opened it');
  const pre = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'preload.ts'), 'utf8');
  assert.match(pre, /pairRunOpened: \(appVersion: string, opened: boolean\): void => ipcRenderer\.send\('pair:opened', \{ appVersion, opened \}\)/);
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.ts'), 'utf8');
  assert.match(main, /ipcMain\.on\('pair:opened', [^\n]*\n\s*if \(v && v\.appVersion === app\.getVersion\(\)\) fwPair\.pairRun\.opened\(app\.getVersion\(\), v\.opened === true\);/);
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'main', 'frameworkPair.ts'), 'utf8');
  assert.match(fp, /export const pairRun = pairRunLedger\(ranFor, markRan\);/, 'one ledger for every window');
});
