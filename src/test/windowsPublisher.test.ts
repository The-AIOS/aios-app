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
function lane(o: { status?: string; subject?: string; yml?: string; updater?: (l: string[], f: string) => Promise<string | null> } = {}) {
  const yml = o.yml ?? `provider: github\npublisherName:\n  - ${SUBJECT}\n`;
  const calls: string[] = [];
  return {
    calls,
    go: () => vp.verify({
      pkg, unpacked: 'dist/win-unpacked', files: ['dist/win-unpacked/AIOS.exe', 'dist/AIOS-x64.exe'],
      read: () => yml,
      exec: (cmd: string) => { assert.equal(cmd, 'pwsh'); return `${o.status ?? 'Valid'}|${o.subject ?? SUBJECT}`; },
      updaterVerify: o.updater ?? (async (_l: string[], f: string) => { calls.push(f); return null; }),
      log: () => {},
    }) as Promise<string[]>,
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

test("Authenticode is read by pwsh, never powershell.exe: 5.1 cannot load it on the runner image", () => {
  /* 0.18.2's lane, twice: powershell.exe could not load Microsoft.PowerShell.Security on windows-2025, with or without
     PSModulePath, and every file read "unknown". The 0.18.1 lane read signatures in pwsh and that worked. */
  let seen = '';
  const v = vp.authenticode('dist/AIOS-x64.exe', (cmd: string) => { seen = cmd; return `Valid|${SUBJECT}`; });
  assert.equal(seen, 'pwsh');
  assert.deepEqual(v, { status: 'Valid', subject: SUBJECT });
  const src = fs.readFileSync('scripts/verify-publisher.cjs', 'utf8');
  assert.doesNotMatch(src, /exec\('powershell\.exe'/, 'no call to Windows PowerShell 5.1');
});

test("electron-updater's null after 'Ignoring signature validation' is not counted as the App accepting the file", async () => {
  const out: string[] = [];
  const skips = vp.watchedUpdater(async (_l: string[], _f: string, log: { warn: (m: string) => void }) => {
    log.warn('Cannot execute Get-AuthenticodeSignature: x. Ignoring signature validation due to unsupported powershell version.');
    return null;
  }, (m: string) => out.push(m));
  assert.equal(await skips.verify([SUBJECT], 'a.exe'), null, 'the lane still ships on the Authenticode check above');
  assert.deepEqual([skips.state.ran, skips.state.skipped], [0, 1]);
  assert.ok(out.some((m) => /::warning::a\.exe: electron-updater's own check could not run here/.test(m)));
  const real = vp.watchedUpdater(async () => null, () => {});
  await real.verify([SUBJECT], 'b.exe');
  assert.deepEqual([real.state.ran, real.state.skipped], [1, 0]);
  const no = vp.watchedUpdater(async () => 'publisherNames: …', () => {});
  assert.equal(await no.verify([SUBJECT], 'c.exe'), 'publisherNames: …', 'a refusal still refuses');
});

test("Windows CI runs the lane's real signature read on the runner, not only a stub", () => {
  const ci = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
  const job = ci.slice(ci.indexOf('Windows build + packaged verify'), ci.indexOf('name: Secret scan'));
  const at = job.indexOf("- name: The release lane's signature read works on this runner");
  assert.ok(at > 0, 'the step is in the Windows job');
  const step = job.slice(at);
  assert.match(step, /require\('\.\/scripts\/verify-publisher\.cjs'\)[\s\S]*vp\.authenticode\([^)]*explorer\.exe', execFileSync\)/, 'it calls the real authenticode() with the real exec');
  assert.match(step, /own\.status !== 'Valid'[\s\S]*process\.exit\(1\)/, 'and fails unless Windows says Valid');
});

test("the lane's check is wired where the release cannot skip it", () => {
  const wf = fs.readFileSync('.github/workflows/release-windows.yml', 'utf8');
  const verify = wf.slice(wf.indexOf('- name: Verify the Windows signatures'), wf.indexOf('- name: Keep the installer'));
  assert.match(verify, /if: env\.ESIGNER == 'yes'/);
  assert.match(verify, /node scripts\/verify-publisher\.cjs dist\\win-unpacked @files/);
  // A run started by hand takes this workflow from main but builds the tag: the check must come from the workflow's commit.
  assert.match(verify, /git fetch --quiet --depth 1 origin "\$env:GITHUB_SHA"[\s\S]*git show "\$\(\$env:GITHUB_SHA\):scripts\/verify-publisher\.cjs" > scripts\/verify-publisher\.cjs[\s\S]*node scripts\/verify-publisher\.cjs/,
    "the check is taken from the workflow's own commit before it runs");
  assert.doesNotMatch(verify, /-notmatch 'Pulsar Labs'/, 'no substring match on a name: any subject containing it passed');
  // An unsigned build never gets past the lane at all (it fails closed in "Say plainly … and stop").
  assert.match(wf, /- name: Say plainly when this build is unsigned, and stop\n\s+if: env\.ESIGNER != 'yes'[\s\S]*?exit 1/);
});
