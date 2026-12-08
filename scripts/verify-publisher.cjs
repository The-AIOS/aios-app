/**
 * The Windows release lane refuses a build the installed App would not accept as an update (#295).
 *
 * The App checks every Windows update before installing it: electron-updater asks Windows for the installer's
 * Authenticode signature and accepts it only when it is Valid and its signer matches an entry of `publisherName`,
 * which the build writes into `resources/app-update.yml` from `build.win.signtoolOptions.publisherName` in
 * package.json. This script runs that same rule in the release lane, on the files about to ship, so a build signed by
 * anyone else, or a build whose config lost the list, never reaches the draft. It checks:
 *
 *   1. package.json's list: at least one entry, each a full distinguished name (CN, O and C at least). A bare name is
 *      matched by CN alone, which any certificate issued to the same common name would pass.
 *   2. The packaged `app-update.yml` carries exactly that list: what the App will check is what the config says.
 *   3. For each file (the app inside, the installer): Windows' own verdict is Valid, and the signer's subject matches
 *      a listed DN key for key, the way electron-updater compares them (every key of the listed DN equal in the
 *      subject), read with electron-updater's own DN parser.
 *   4. electron-updater's own verifier, called on each file with that list, accepts it.
 *
 * Usage (Windows, after `npm run dist:win`):
 *   node scripts/verify-publisher.cjs <dist/win-unpacked> <file> [<file> …]
 *
 * The decisions are pure functions with their effects injected (exec, read), so the tests run them on any platform.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

/** The same DN reader electron-updater uses when it compares a signer with publisherName. */
function parseDn(s) {
  return require('builder-util-runtime').parseDn(String(s || ''));
}

/** package.json's list, or the reason it is unusable. */
function configuredPublishers(pkg) {
  const list = pkg && pkg.build && pkg.build.win && pkg.build.win.signtoolOptions && pkg.build.win.signtoolOptions.publisherName;
  if (!Array.isArray(list) || list.length === 0) return { error: 'build.win.signtoolOptions.publisherName must be a non-empty list' };
  for (const name of list) {
    const dn = parseDn(name);
    const missing = ['CN', 'O', 'C'].filter((k) => !dn.get(k));
    if (missing.length) return { error: `publisherName entry ${JSON.stringify(name)} is not a full distinguished name (missing ${missing.join(', ')})` };
  }
  return { list: list.map(String) };
}

/** electron-updater's rule for a DN entry: every key of the listed DN has the same value in the signer's subject. */
function subjectMatches(subject, list) {
  const got = parseDn(subject);
  return list.some((name) => {
    const want = parseDn(name);
    return want.size > 0 && [...want.keys()].every((k) => want.get(k) === got.get(k));
  });
}

/** The list the build wrote into app-update.yml, as written. */
function packagedPublishers(appUpdateYml) {
  const doc = require('js-yaml').load(appUpdateYml) || {};
  const p = doc.publisherName;
  return p == null ? [] : (Array.isArray(p) ? p : [p]).map(String);
}

/** The environment for powershell.exe, without PSModulePath. Windows PowerShell 5.1 started from PowerShell 7 (the
 *  lane's `shell: pwsh` steps) inherits 7's module path, cannot load its own Microsoft.PowerShell.Security, and so
 *  never runs Get-AuthenticodeSignature: every file read "unknown" in the 0.18.2 lane. electron-updater clears the
 *  same variable before its own call (electron-builder#7127); this check does what the App does. Windows keys are
 *  case-insensitive, so every spelling goes. */
function ps51Env(env) {
  const e = { ...env };
  for (const k of Object.keys(e)) if (k.toUpperCase() === 'PSMODULEPATH') delete e[k];
  return e;
}

/** Windows' verdict on one file: status and signer subject. */
function authenticode(file, exec) {
  const ps = `$s = Get-AuthenticodeSignature -LiteralPath '${String(file).replace(/'/g, "''")}'; "$($s.Status)|$($s.SignerCertificate.Subject)"`;
  const out = String(exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', env: ps51Env(process.env) })).trim();
  const i = out.indexOf('|');
  return i < 0 ? { status: out, subject: '' } : { status: out.slice(0, i), subject: out.slice(i + 1) };
}

/** One file against the list: '' when it passes, else why not. */
function checkFile(file, verdict, list) {
  if (verdict.status !== 'Valid') return `${file}: Authenticode status is ${verdict.status || 'unknown'}, not Valid`;
  if (!subjectMatches(verdict.subject, list)) return `${file}: signed by ${JSON.stringify(verdict.subject)}, which is not a listed publisher (${list.join(' | ')})`;
  return '';
}

/** The whole check, effects injected. Returns the problems found; empty means the build may ship. The array also carries
 *  `accepted` (files electron-updater's own check accepted) and `skipped` (files it could not check at all). */
async function verify({ pkg, unpacked, files, read, exec, updaterVerify, log }) {
  const problems = Object.defineProperties([], { accepted: { value: 0, writable: true }, skipped: { value: 0, writable: true } });   // counters, not problems: not enumerated
  const cfg = configuredPublishers(pkg);
  if (cfg.error) return [cfg.error];
  const list = cfg.list;
  let packaged = [];
  try { packaged = packagedPublishers(read(path.join(unpacked, 'resources', 'app-update.yml'))); }
  catch (e) { problems.push(`cannot read the packaged app-update.yml: ${e && e.message}`); }
  if (JSON.stringify(packaged) !== JSON.stringify(list)) {
    problems.push(`the packaged app-update.yml lists ${JSON.stringify(packaged)}, package.json lists ${JSON.stringify(list)}`);
  }
  if (!files.length) problems.push('no files to check');
  for (const file of files) {
    const v = authenticode(file, exec);
    log(`${file}: ${v.status} · ${v.subject}`);
    const why = checkFile(file, v, list);
    if (why) { problems.push(why); continue; }
    // The updater's own verdict, with the list the App ships: null is its "accepted". `updaterVerify` answers the verdict,
    // or { result, skipped } when it can tell that electron-updater did not check at all (see watchedUpdater).
    let answer;
    try { answer = await updaterVerify(list, file); } catch (e) { answer = `the updater's verifier failed: ${e && e.message}`; }
    const { result, skipped } = answer && typeof answer === 'object' && 'result' in answer ? answer : { result: answer, skipped: false };
    if (skipped) {
      /* Its null came without a check: not the App accepting the file. Said, and not counted; checks 1 to 3 above, which
         already passed for this file, stand on their own for it. */
      problems.skipped++;
      log(`::warning::${file}: electron-updater's own check could not run here, so it is not counted as accepted`);
      continue;
    }
    if (result != null) problems.push(`${file}: electron-updater refuses it: ${String(result).split('\n')[0]}`);
    else problems.accepted++;
  }
  /* One skipped file is a warning; ALL of them skipped means nothing proved the App's own check would accept this
     release, so the lane stops. */
  if (files.length && problems.skipped === files.length) {
    problems.push(`electron-updater's own check could not run for any of the ${files.length} file(s): nothing shows the App would accept this release`);
  }
  return problems;
}

/** electron-updater's own check, watched. When its PowerShell call cannot run it logs "Ignoring signature validation" and
 *  answers null, its "accepted", without having checked anything; that answer is reported as skipped. */
function watchedUpdater(verifySignature, print) {
  return async (list, file) => {
    let ignored = false;
    const logger = {
      info: () => {}, debug: () => {},
      warn: (m) => { print(`  updater: ${m}`); if (/Ignoring signature validation/i.test(String(m))) ignored = true; },
      error: (m) => print(`  updater: ${m}`),
    };
    const result = await verifySignature(list, file, logger);
    return { result, skipped: result == null && ignored };
  };
}

async function main(argv) {
  const [unpacked, ...files] = argv;
  if (!unpacked) { console.error('usage: node scripts/verify-publisher.cjs <dist/win-unpacked> <file> [<file> …]'); return 2; }
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const { verifySignature } = require('electron-updater/out/windowsExecutableCodeSignatureVerifier');
  const problems = await verify({
    pkg, unpacked, files,
    read: (p) => fs.readFileSync(p, 'utf8'),
    exec: childProcess.execFileSync,
    updaterVerify: ((watched) => (list, file) => watched(list, path.resolve(file)))(watchedUpdater(verifySignature, (m) => console.log(m))),
    log: (m) => console.log(m),
  });
  for (const p of problems) console.error(`::error::${p}`);
  if (!problems.length) {
    console.log(`ok: ${files.length} file(s) signed by a listed publisher; the App's own check accepted ${problems.accepted}`
      + (problems.skipped ? ` and could not run for ${problems.skipped}` : ''));
  }
  return problems.length ? 1 : 0;
}

if (require.main === module) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e); process.exit(1); });

module.exports = { configuredPublishers, subjectMatches, packagedPublishers, ps51Env, authenticode, checkFile, verify, watchedUpdater, main };
