/**
 * The publisher the App checks before it installs a Windows update, and the release lane's check of it (#295).
 *
 * `build.win.signtoolOptions.publisherName` goes into the packaged `app-update.yml`; electron-updater then accepts a
 * downloaded installer only when Windows calls its Authenticode signature Valid and the signer matches a listed DN.
 * Without the list it accepts any file whose checksum matches the feed. `scripts/verify-publisher.cjs` runs the same
 * rule on the files the release lane is about to ship.
 *
 * The subject below is what Windows itself reported for 0.18.0's app, installer and upgraded install, in that
 * release's lane (Get-AuthenticodeSignature), and what an offline Authenticode read of the published installer gives.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const vp = require(path.resolve('scripts/verify-publisher.cjs'));
const SUBJECT = 'CN=Pulsar Labs, O=Pulsar Labs, L=George Town, C=KY';
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const LIST: string[] = pkg.build.win.signtoolOptions.publisherName;

test('package.json lists the publisher as a full DN, which the lane accepts', () => {
  assert.deepEqual(LIST, [SUBJECT]);
  assert.deepEqual(vp.configuredPublishers(pkg), { list: [SUBJECT] });
});

test('a missing, empty, bare-name or CN-only list is refused: a CN alone matches any certificate with that name', () => {
  const withList = (l: unknown) => ({ build: { win: { signtoolOptions: { publisherName: l } } } });
  assert.match(vp.configuredPublishers({}).error, /non-empty list/);
  assert.match(vp.configuredPublishers(withList([])).error, /non-empty list/);
  assert.match(vp.configuredPublishers(withList('CN=Pulsar Labs, O=Pulsar Labs, C=KY')).error, /non-empty list/, 'a list from day one, so a renewed certificate can be added beside the old one');
  assert.match(vp.configuredPublishers(withList(['Pulsar Labs'])).error, /missing CN, O, C/);
  assert.match(vp.configuredPublishers(withList(['CN=Pulsar Labs'])).error, /missing O, C/);
});

test("the signer matches the way electron-updater compares: every listed key equal in the subject", () => {
  assert.equal(vp.subjectMatches(SUBJECT, LIST), true);
  assert.equal(vp.subjectMatches('CN=Pulsar Labs, O=Pulsar Labs, L=George Town, S=Grand Cayman, C=KY', LIST), true, 'an extra key in the subject is allowed, as the updater allows it');
  assert.equal(vp.subjectMatches('CN=Pulsar Labs, O=Someone Else, L=George Town, C=KY', LIST), false, 'same common name, another organization');
  assert.equal(vp.subjectMatches('CN=Pulsar Labs', LIST), false, 'a certificate with the common name alone');
  assert.equal(vp.subjectMatches('CN=Pulsar Labs, O=Pulsar Labs, L=George Town, C=US', LIST), false, 'another country');
  assert.equal(vp.subjectMatches('', LIST), false, 'no signer');
});

test("electron-updater's own verifier, fed Windows' answer, accepts the listed signer and refuses another", async () => {
  /* The real windowsExecutableCodeSignatureVerifier, with only its PowerShell call answered here: the list format we
     ship is checked by the code that will check it on the operator's machine, not by a copy of its rule. */
  const cp = require('child_process');
  const real = cp.execFile;
  const file = path.resolve('AIOS-x64.exe');
  let subject = SUBJECT;
  cp.execFile = (_exe: string, _args: string[], _opts: unknown, cb: (e: Error | null, out: string, err: string) => void) => {
    cb(null, JSON.stringify({ Status: 0, Path: file, SignerCertificate: { Subject: subject } }), '');
  };
  try {
    const { verifySignature } = require('electron-updater/out/windowsExecutableCodeSignatureVerifier');
    const warns: string[] = [];
    const logger = { info: () => {}, warn: (m: string) => warns.push(m), error: () => {}, debug: () => {} };
    assert.equal(await verifySignature(LIST, file, logger), null, 'the listed signer is accepted');
    assert.ok(!warns.some((w) => /only CN/.test(w)), 'matched on the full DN, not the common name alone');
    subject = 'CN=Pulsar Labs, O=Someone Else, L=George Town, C=KY';
    const refused = await verifySignature(LIST, file, logger);
    assert.equal(typeof refused, 'string', 'another organization with the same common name is refused');
  } finally { cp.execFile = real; }
});

test('the packaged app-update.yml is read as written, a single name or a list', () => {
  assert.deepEqual(vp.packagedPublishers(`owner: The-AIOS\nrepo: aios-app\nprovider: github\npublisherName:\n  - ${SUBJECT}\n`), [SUBJECT]);
  assert.deepEqual(vp.packagedPublishers(`provider: github\npublisherName: ${SUBJECT}\n`), [SUBJECT]);
  assert.deepEqual(vp.packagedPublishers('provider: github\n'), []);
});

/** The whole lane check with its effects answered here. */
function lane(o: { status?: string; subject?: string; yml?: string; updater?: (l: string[], f: string) => Promise<unknown>; logs?: string[] } = {}) {
  const yml = o.yml ?? `provider: github\npublisherName:\n  - ${SUBJECT}\n`;
  const calls: string[] = [];
  return {
    calls,
    go: () => vp.verify({
      pkg, unpacked: 'dist/win-unpacked', files: ['dist/win-unpacked/AIOS.exe', 'dist/AIOS-x64.exe'],
      read: () => yml,
      exec: (cmd: string) => { assert.equal(cmd, 'powershell.exe'); return `${o.status ?? 'Valid'}|${o.subject ?? SUBJECT}`; },
      updaterVerify: o.updater ?? (async (_l: string[], f: string) => { calls.push(f); return null; }),
      log: (m: string) => { o.logs?.push(m); },
    }) as Promise<string[] & { accepted: number; skipped: number }>,
  };
}

test('the lane: a build signed by the listed publisher, with the list packaged, passes, and the updater checked both files', async () => {
  const l = lane();
  assert.deepEqual(await l.go(), []);
  assert.deepEqual(l.calls, ['dist/win-unpacked/AIOS.exe', 'dist/AIOS-x64.exe']);
});

test('the lane refuses: not Valid, another signer, a packaged list that differs, or the updater saying no', async () => {
  assert.match((await lane({ status: 'NotSigned' }).go()).join('\n'), /status is NotSigned, not Valid/);
  assert.match((await lane({ status: 'HashMismatch' }).go()).join('\n'), /status is HashMismatch/);
  assert.match((await lane({ subject: 'CN=Pulsar Labs, O=Someone Else, C=KY' }).go()).join('\n'), /not a listed publisher/);
  assert.match((await lane({ yml: 'provider: github\n' }).go()).join('\n'), /packaged app-update\.yml lists \[\]/, 'a build that lost the list ships an App that checks nothing');
  assert.match((await lane({ updater: async () => 'publisherNames: …, raw info: …' }).go()).join('\n'), /electron-updater refuses it/);
  assert.match((await lane({ updater: async () => { throw new Error('powershell gone'); } }).go()).join('\n'), /verifier failed: powershell gone/);
});

test('powershell.exe gets no PSModulePath, in any spelling: inherited from pwsh 7 it cannot load Get-AuthenticodeSignature', () => {
  /* 0.18.2's lane: the verify step runs in pwsh, the check starts powershell.exe 5.1, and with 7's module path
     inherited every file read "unknown". electron-updater clears the variable for the App's own check
     (electron-builder#7127); the lane must do the same, or a correctly signed build cannot ship. */
  assert.deepEqual(vp.ps51Env({ PATH: 'p', PSModulePath: 'C:\\pwsh7\\Modules', psmodulepath: 'x' }), { PATH: 'p' });
  const before = process.env.PSModulePath;
  process.env.PSModulePath = 'C:\\Program Files\\PowerShell\\7\\Modules';
  try {
    let seen: Record<string, string> | undefined;
    const v = vp.authenticode('dist/AIOS-x64.exe', (cmd: string, _a: string[], opts: { env: Record<string, string> }) => {
      assert.equal(cmd, 'powershell.exe'); seen = opts.env; return `Valid|${SUBJECT}`;
    });
    assert.deepEqual(v, { status: 'Valid', subject: SUBJECT });
    assert.ok(seen, 'the call passes an explicit environment');
    assert.ok(!Object.keys(seen!).some((k) => k.toUpperCase() === 'PSMODULEPATH'), 'and it has no PSModulePath');
    assert.ok(seen!.PATH !== undefined || seen!.Path !== undefined, 'everything else is kept');
  } finally {
    if (before === undefined) delete process.env.PSModulePath; else process.env.PSModulePath = before;
  }
});

test("the lane's check is wired where the release cannot skip it", () => {
  const wf = fs.readFileSync('.github/workflows/release-windows.yml', 'utf8');
  const verify = wf.slice(wf.indexOf('- name: Verify the Windows signatures'), wf.indexOf('- name: Keep the installer'));
  assert.match(verify, /if: env\.ESIGNER == 'yes'/);
  assert.match(verify, /node scripts\/verify-publisher\.cjs dist\\win-unpacked @files/);
  // Windows PowerShell runs the step, so node (and the powershell.exe it starts) never inherits pwsh 7's module path. A run
  // started by hand takes this workflow from main but the script from the tag, so the step must hold on its own.
  assert.match(verify, /\n\s+shell: powershell\n/, 'the check runs under Windows PowerShell, not pwsh');
  const upgrade = wf.slice(wf.indexOf('- name: Upgrade over the last published release'), wf.indexOf('- name: No arm64 binaries'));
  assert.match(upgrade, /\n\s+shell: powershell\b/, 'the upgrade step runs the check too, under Windows PowerShell');
  assert.match(upgrade, /node scripts\/verify-publisher\.cjs/);
  assert.doesNotMatch(verify, /-notmatch 'Pulsar Labs'/, 'no substring match on a name: any subject containing it passed');
  // An unsigned build never gets past the lane at all (it fails closed in "Say plainly … and stop").
  assert.match(wf, /- name: Say plainly when this build is unsigned, and stop\n\s+if: env\.ESIGNER != 'yes'[\s\S]*?exit 1/);
});

/* #319: electron-updater answers null (its "accepted") when its PowerShell call cannot run, after logging "Ignoring
   signature validation". That null is not the App accepting the file. */
test("#319: a skipped updater check is a warning, not an acceptance; a real null still counts", async () => {
  const logs: string[] = [];
  let n = 0;
  const one = await lane({ updater: async () => (n++ === 0 ? { result: null, skipped: true } : null), logs }).go();
  assert.deepEqual([...one], [], 'one file skipped: the Authenticode and publisher checks above passed, so it is a warning, not a failure');
  assert.deepEqual([one.accepted, one.skipped], [1, 1], 'and the skipped one is not counted as accepted');
  assert.equal(logs.filter((m) => /^::warning::.*electron-updater's own check could not run here, so it is not counted as accepted/.test(m)).length, 1);
  const all = await lane({ updater: async () => ({ result: null, skipped: true }) }).go();
  assert.match(all.join('\n'), /could not run for any of the 2 file\(s\): nothing shows the App would accept this release/, 'every file skipped: the lane stops');
  assert.deepEqual([all.accepted, all.skipped], [0, 2]);
  const real = await lane().go();
  assert.deepEqual([real.accepted, real.skipped], [2, 0], 'a plain null is still its acceptance');
  const wrapped = await lane({ updater: async () => ({ result: null, skipped: false }) }).go();
  assert.deepEqual([wrapped.accepted, wrapped.skipped], [2, 0]);
  assert.match((await lane({ updater: async () => ({ result: 'publisherNames: …', skipped: false }) }).go()).join('\n'), /electron-updater refuses it/);
});

test("#319: watchedUpdater tells a skipped check from a real one, by electron-updater's own log line", async () => {
  const printed: string[] = [];
  const skip = vp.watchedUpdater(async (_l: string[], _f: string, log: { warn: (m: string) => void }) => {
    log.warn('Cannot execute Get-AuthenticodeSignature: x. Ignoring signature validation due to unsupported powershell version.');
    return null;
  }, (m: string) => printed.push(m));
  assert.deepEqual(await skip([SUBJECT], 'a.exe'), { result: null, skipped: true });
  assert.ok(printed.some((m) => /updater: .*Ignoring signature validation/.test(m)), 'its words are shown');
  const ok = vp.watchedUpdater(async (_l: string[], _f: string, log: { warn: (m: string) => void }) => { log.warn('something else'); return null; }, () => {});
  assert.deepEqual(await ok([SUBJECT], 'a.exe'), { result: null, skipped: false });
  const no = vp.watchedUpdater(async () => 'refused', () => {});
  assert.deepEqual(await no([SUBJECT], 'a.exe'), { result: 'refused', skipped: false }, 'a refusal is never a skip');
  const fresh = vp.watchedUpdater(async (_l: string[], f: string, log: { warn: (m: string) => void }) => { if (f === 'a.exe') log.warn('Ignoring signature validation'); return null; }, () => {});
  await fresh([SUBJECT], 'a.exe');
  assert.deepEqual(await fresh([SUBJECT], 'b.exe'), { result: null, skipped: false }, 'per file: one skip does not mark the next');
});

test('#319: the final line counts what the App\'s own check accepted', () => {
  const src = fs.readFileSync('scripts/verify-publisher.cjs', 'utf8');
  assert.match(src, /the App's own check accepted \$\{problems\.accepted\}`\n\s*\+ \(problems\.skipped \? ` and could not run for \$\{problems\.skipped\}` : ''\)/);
  assert.match(src, /updaterVerify: \(\(watched\) => \(list, file\) => watched\(list, path\.resolve\(file\)\)\)\(watchedUpdater\(verifySignature,/, 'main watches the real verifier');
});
