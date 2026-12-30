/**
 * #318: on Windows the App checks a downloaded update's signature itself (src/core/updateSignature.ts): Windows
 * PowerShell, then PowerShell 7, and refused when neither gives a verdict. Runs the real functions with the programs
 * replaced; the Windows CI job runs them against a file Windows signs (ci.yml, "Windows signature check").
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import {
  verifyUpdateSignature, judge, parseVerdict, subjectMatches, verdictArgs, withoutModulePath, installSignatureCheck,
  isUncheckedRefusal, UNCHECKED_REFUSAL, asked, windowsPowerShell, versionRefusal, type Run, type RunResult,
} from '../core/updateSignature';

const OURS = 'CN=Pulsar Labs, O=Pulsar Labs, L=George Town, C=KY';
const LIST = [OURS];
const FILE = 'C:\\Users\\op\\AppData\\Local\\aios-app-updater\\pending\\AIOS-Setup-0.18.3.exe';
const RUNNING = '0.18.2';
const said = (status: string, subject = OURS, p = FILE, version: unknown = '0.18.3'): RunResult =>
  ({ ok: true, stdout: JSON.stringify({ status, subject, path: p, version }) + '\r\n', stderr: '' });
const failed = (error: string): RunResult => ({ ok: false, stdout: '', stderr: '', error });

function runner(answers: Record<string, RunResult | Error>) {
  const calls: Array<{ exe: string; args: string[]; env: NodeJS.ProcessEnv }> = [];
  const run: Run = async (exe, args, env) => {
    calls.push({ exe, args, env });
    const a = answers[exe] ?? failed(`spawn ${exe} ENOENT`);
    if (a instanceof Error) throw a;
    return a;
  };
  const logs: string[] = [];
  return { run, calls, logs, log: (l: 'info' | 'warn', m: string) => { logs.push(`${l} ${m}`); } };
}
const check = (r: ReturnType<typeof runner>, env: NodeJS.ProcessEnv = {}) =>
  verifyUpdateSignature(LIST, FILE, { run: r.run, env, running: RUNNING, log: r.log });

test('the version inside the file: higher or the same is accepted, lower or unreadable is refused', async () => {
  const at = (v: unknown) => check(runner({ 'powershell.exe': said('Valid', OURS, FILE, v), pwsh: said('Valid') }));
  for (const v of ['0.18.3', '0.18.2', '0.18.2.0', '0.18.10', '0.100.0', '1.0.0', ' 0.18.2 ']) assert.equal(await at(v), null, v);
  for (const v of ['0.18.1', '0.9.9', '0.18.1.9', '0.2.0', '0.18']) {
    const out = await at(v);
    assert.equal(out, `the version inside the file is ${v}, lower than the running ${RUNNING}`);
    assert.equal(isUncheckedRefusal(out), false, 'it is a verdict, so nothing offers that file again');
  }
  for (const v of ['', null, 18, 'latest', '1', '1.2.3.4.5', '9.9.9-beta', 'v9.9.9', '9.9.9 0.1.0', '-9.9.9']) {
    assert.match(String(await at(v)), /^the version inside the file can't be read \(/, String(v));
  }
  const none = { ok: true, stdout: JSON.stringify({ status: 'Valid', subject: OURS, path: FILE }), stderr: '' };
  assert.match(String(await check(runner({ 'powershell.exe': none }))), /can't be read \(""\)$/, 'no version in the answer');
  assert.match(String(versionRefusal('9.9.9', '')), /^the running App's version can't be read/);
  const other = await check(runner({ 'powershell.exe': said('Valid', 'CN=Someone, O=Someone, C=US', FILE, '0.1.0') }));
  assert.match(String(other), /not a listed publisher/, 'the signer is judged first');
  assert.match(verdictArgs("C:\\it's\\x.exe")[5], /version = \[string\]\(Get-Item -LiteralPath 'C:\\it''s\\x\.exe'\)\.VersionInfo\.ProductVersion \}$/, 'read from the same file');
});

test('a Mac build tells its updater not to go back to a lower version', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { build: { mac: { extendInfo: Record<string, unknown> } } };
  assert.equal(pkg.build.mac.extendInfo.ElectronSquirrelPreventDowngrades, true);
});

test('a Valid verdict from the listed publisher is accepted; Windows PowerShell answers and PowerShell 7 is not asked', async () => {
  const r = runner({ 'powershell.exe': said('Valid') });
  assert.equal(await check(r), null);
  assert.deepEqual(r.calls.map((c) => c.exe), ['powershell.exe']);
});

test('another signer, or any status but Valid, is refused, and a verdict is final (no second opinion)', async () => {
  for (const [v, why] of [
    [said('Valid', 'CN=Pulsar Labs, O=Someone Else, C=KY'), /not a listed publisher/],
    [said('Valid', 'CN=Pulsar Labs'), /not a listed publisher/],
    [said('NotSigned', ''), /NotSigned, not Valid/],
    [said('HashMismatch'), /HashMismatch, not Valid/],
    [said('UnknownError'), /UnknownError, not Valid/],
    [said('Valid', OURS, 'C:\\other.exe'), /not the downloaded/],
  ] as const) {
    const r = runner({ 'powershell.exe': v, pwsh: said('Valid') });
    const out = await check(r);
    assert.match(String(out), why);
    assert.equal(isUncheckedRefusal(out), false, 'a verdict is not an unchecked refusal');
    assert.deepEqual(r.calls.map((c) => c.exe), ['powershell.exe'], 'pwsh is never asked to overrule a verdict');
  }
});

test('Windows PowerShell failing falls back to PowerShell 7', async () => {
  for (const ps of [failed('spawn powershell.exe ENOENT'), { ok: true, stdout: 'garbage', stderr: '' }, { ok: true, stdout: '', stderr: 'TypeData already present' },
    new Error('EPERM')] as Array<RunResult | Error>) {
    const r = runner({ 'powershell.exe': ps, pwsh: said('Valid') });
    assert.equal(await check(r), null, String((ps as RunResult).error ?? (ps as Error).message ?? (ps as RunResult).stdout));
    assert.deepEqual(r.calls.map((c) => c.exe), ['powershell.exe', 'pwsh']);
    assert.ok(r.logs.some((l) => /^warn update signature: Windows PowerShell gave no verdict/.test(l)), 'the log says why');
  }
  const wrong = runner({ 'powershell.exe': failed('timeout'), pwsh: said('Valid', 'CN=Mallory, O=Mallory, C=US') });
  assert.match(String(await check(wrong)), /not a listed publisher/, "PowerShell 7's verdict is held to the same rule");
});

test('both failing refuses, as an unchecked refusal, and says why for each', async () => {
  const r = runner({ 'powershell.exe': failed('spawn powershell.exe ENOENT'), pwsh: failed('spawn pwsh ENOENT') });
  const out = await check(r);
  assert.ok(out && out.startsWith(`${UNCHECKED_REFUSAL}: `), String(out));
  assert.match(out!, /Windows PowerShell: spawn powershell\.exe ENOENT; PowerShell 7: spawn pwsh ENOENT/);
  /* electron-updater wraps the refusal in its own error; the updater recognises it there. */
  const err = Object.assign(new Error(`New version 0.18.3 is not signed by the application owner: ${out}`), { code: 'ERR_UPDATER_INVALID_SIGNATURE' });
  assert.equal(isUncheckedRefusal(err), true);
  assert.equal(isUncheckedRefusal(new Error('net::ERR_INTERNET_DISCONNECTED')), false);
  assert.match(String(await verifyUpdateSignature([], FILE, { run: r.run, env: {}, running: RUNNING, log: r.log })), new RegExp(`^${UNCHECKED_REFUSAL}: the App lists no publisher`));
});

test('the programs are asked without PSModulePath, in any spelling, and with the path as a literal', async () => {
  const r = runner({ 'powershell.exe': failed('x'), pwsh: failed('y') });
  await check(r, { PSModulePath: 'C:\\pwsh7\\Modules', psmodulepath: 'z', Path: 'C:\\Windows' });
  for (const c of r.calls) {
    assert.deepEqual(Object.keys(c.env).filter((k) => k.toUpperCase() === 'PSMODULEPATH'), []);
    assert.equal(c.env.Path, 'C:\\Windows', 'nothing else is dropped');
  }
  assert.deepEqual(asked({ SystemRoot: 'C:\\Windows' }).map((a) => a.exe), ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'pwsh'], 'Windows PowerShell by its full path, never the search path');
  assert.equal(windowsPowerShell({ SYSTEMROOT: 'D:\\WINNT\\' }), 'D:\\WINNT\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'any spelling, no doubled separator');
  assert.equal(windowsPowerShell({}), 'powershell.exe', 'no SystemRoot at all: the bare name');
  const args = verdictArgs("C:\\it's\\x.exe");
  assert.deepEqual(args.slice(0, 5), ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command']);
  assert.match(args[5], /Get-AuthenticodeSignature -LiteralPath 'C:\\it''s\\x\.exe';/, 'single-quoted, its quote doubled');
  /* PowerShell also ends a single-quoted string at the typographic quotes, so each is doubled too: a user name like O’Brien. */
  for (const q of ['\u2018', '\u2019', '\u201a', '\u201b']) {
    const a5 = verdictArgs(`C:\\Users\\O${q}Brien\\x.exe`)[5];
    assert.ok(a5.includes(`-LiteralPath 'C:\\Users\\O${q}${q}Brien\\x.exe';`), `U+${q.charCodeAt(0).toString(16)} doubled`);
  }
  assert.deepEqual(withoutModulePath({ A: '1', PSMODULEPATH: 'x' }), { A: '1' });
});

test('the verdict is read from the last JSON line; anything else is no verdict', () => {
  assert.deepEqual(parseVerdict('Active code page: 65001\r\n{"status":"Valid","subject":"CN=a","path":"C:\\\\x"}\r\n'), { status: 'Valid', subject: 'CN=a', path: 'C:\\x', version: '' });
  for (const bad of ['', 'garbage', '{}', '{"status":""}', '{"status":0}', '[1]']) assert.equal(parseVerdict(bad), null, bad);
  assert.equal(judge({ status: 'Valid', subject: OURS, path: '', version: '1.0.0' }, FILE, LIST, '1.0.0'), null, 'no path given: the subject still decides');
  assert.equal(judge({ status: 'Valid', subject: OURS, path: FILE.toUpperCase(), version: '1.0.0' }, FILE, LIST, '1.0.0'), null, 'Windows paths compare without case');
  assert.equal(subjectMatches(OURS, ['CN=Pulsar Labs, O=Pulsar Labs, C=KY']), true, 'every listed key, not every subject key');
  assert.equal(subjectMatches('CN=Pulsar Labs', ['Pulsar Labs']), false, 'a bare name is no DN: never matched by CN alone');
});

test('installed on Windows only, and only on an updater that takes it', () => {
  const fn = async () => null;
  for (const p of ['darwin', 'linux', 'freebsd', '']) {
    const u = { verifyUpdateCodeSignature: 'library' as unknown };
    assert.equal(installSignatureCheck(u, p, fn), false, p);
    assert.equal(u.verifyUpdateCodeSignature, 'library', `${p}: untouched`);
  }
  assert.equal(installSignatureCheck({}, 'win32', fn), false, 'an updater without the setting');
  const w = { verifyUpdateCodeSignature: 'library' as unknown };
  assert.equal(installSignatureCheck(w, 'win32', fn), true);
  assert.equal(w.verifyUpdateCodeSignature, fn);
});

test("electron-updater's NsisUpdater takes it, and hands it the packaged list and the file", async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { NsisUpdater } = require('electron-updater/out/NsisUpdater');
  const seen: unknown[] = [];
  const self = {
    _verifyUpdateCodeSignature: null as unknown,
    configOnDisk: { value: Promise.resolve({ publisherName: OURS }) },
    _logger: { info() {}, warn() {}, error() {} },
  };
  const ours = async (names: string[], file: string) => { seen.push(names, file); return `${UNCHECKED_REFUSAL}: test`; };
  assert.equal(installSignatureCheck(Object.assign(Object.create(NsisUpdater.prototype), self), 'win32', ours), true);
  Object.getOwnPropertyDescriptor(NsisUpdater.prototype, 'verifyUpdateCodeSignature')!.set!.call(self, ours);
  const out = await NsisUpdater.prototype.verifySignature.call(self, FILE);
  assert.deepEqual(seen, [[OURS], FILE], 'a single packaged name arrives as a list');
  assert.equal(out, `${UNCHECKED_REFUSAL}: test`, 'our refusal is what the updater acts on');
});

test('wiring: main installs it, an unchecked refusal becomes the release-page offer, and the pill says why', () => {
  const updater = fs.readFileSync('src/main/updater.ts', 'utf8');
  assert.match(updater, /installSignatureCheck\(autoUpdater, process\.platform, \(names, file\) => verifyUpdateSignature\(names, file, \{ run: nodeRun, env: process\.env, running: app\.getVersion\(\), log: ulog \}\)\)/);
  const onError = /autoUpdater\.on\('error', \(err\) => \{[\s\S]*?\n {2}\}\);/.exec(updater)?.[0] ?? '';
  assert.match(onError, /if \(isUncheckedRefusal\(err\)\) \{\n\s*offered\.version = fetching\.version;[\s\S]*?emit\('offer', \{ version: fetching\.version, unchecked: true \}\);\n\s*return;\n\s*\}\n\s*emit\('error'/);
  assert.match(updater, /autoUpdater\.on\('update-available', \(info\) => \{\n\s*fetching\.version = String\(info\.version \|\| ''\);/);
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  assert.match(app, /else if \(channel === 'offer'\) showUpdatePill\(\(payload \|\| \{\}\)\.version, 'offer', null, \(payload \|\| \{\}\)\.unchecked === true\);/);
  assert.match(app, /pill\.title = t\(unchecked \? 'update\.tipUnchecked' : 'update\.tipOffer', \{ version: version \|\| '' \}\);/);
  assert.match(app, /if \(pill\.dataset\.state === 'offer'\) \{ await window\.glassShell\.updaterOpenDownload\(\); return; \}/, 'a click opens the release page, never installs');
  for (const l of ['en', 'es', 'fr', 'el', 'pt-br']) {
    const s = JSON.parse(fs.readFileSync(`src/i18n/locales/${l}.json`, 'utf8')) as Record<string, string>;
    assert.ok(s['update.tipUnchecked']?.includes('{version}'), `${l}: update.tipUnchecked`);
  }
});
