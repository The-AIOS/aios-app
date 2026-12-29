#!/usr/bin/env node
/**
 * rehearse-update-windows: the update rehearsal (rehearse-update.mjs) for Windows (#437).
 *
 * Proves that the signed installer we are about to publish can update itself on Windows.
 * The feed is on this computer. It offers the same installer again as the next version: same code, higher number, as the Mac
 * rehearsal does.
 * Only the feed's address changes in app-update.yml. The signer the App accepts must stay as shipped, so it is compared before
 * and after.
 * The version Windows shows stays the same, so the proof is that the files were replaced and are signed by us.
 * Not covered: the real download page, Windows' own warnings, an everyday account, open sessions.
 *
 * It installs the real AIOS, so it runs only on a new GitHub computer with no AIOS on it. Nothing skips that.
 *
 * Usage, in .github/workflows/rehearse-windows.yml:
 *   node scripts/rehearse-update-windows.mjs --which-run <run.json> <tag>   is this the release run that built the tag?
 *   node scripts/rehearse-update-windows.mjs <AIOS-x64.exe> <X.Y.Z> <the public installer of a lower version>
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import dns from 'node:dns/promises';
import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const TAG = /^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/** Why this computer must not be touched, or ''. `found`: every trace of an AIOS on it. */
export function mayNotRun({ platform, env, found }) {
  if (platform !== 'win32') return 'this rehearsal is for Windows';
  if (env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted') return 'it installs the real AIOS, so it runs only on a new GitHub computer';
  if (env.GH_TOKEN || env.GITHUB_TOKEN) return 'this step was given a GitHub token, and it starts the App: take the token out';
  if (found.length) return `this computer has an AIOS: ${found.join(', ')}`;
  return '';
}

/** Why `run` (the API's answer) is not the finished Windows release run that built `tag` in `repo`, or ''. */
export function notTheReleaseRun(run, repo, tag) {
  if (!TAG.test(tag)) return 'the tag is not a release tag';
  if (run?.repository?.full_name !== repo || run?.head_repository?.full_name !== repo) return 'the run is not from this repository';
  if (run.path !== '.github/workflows/release-windows.yml') return 'the run is not a Windows release run';
  const built = run.event === 'push' ? run.head_branch === tag : run.event === 'workflow_dispatch' && run.display_title === `Release (Windows) ${tag} from ${tag}`;
  if (!built) return `the run did not build ${tag}`;
  return run.status === 'completed' && run.conclusion === 'success' ? '' : 'the run has not finished green';
}

/** app-update.yml in its top-level settings, each with its lines as written. */
function settings(yml) {
  const out = new Map();
  let key = '';
  for (const line of yml.split(/\r?\n/)) {
    const m = /^([A-Za-z]\w*):/.exec(line);
    if (m) { key = m[1]; if (out.has(key)) throw new Error(`app-update.yml has ${key} twice`); out.set(key, [line]); }
    else if (line.trim()) { if (!key) throw new Error('app-update.yml does not start with a setting'); out.get(key).push(line); }
  }
  return out;
}
const ADDRESS = ['provider', 'owner', 'repo'], KEPT = ['publisherName', 'updaterCacheDirName'];

/** The shipped app-update.yml with another address and nothing else changed. */
export function withAddress(yml, url) {
  const s = settings(yml);
  for (const k of KEPT) if (!s.has(k)) throw new Error(`app-update.yml has no ${k}`);
  for (const k of s.keys()) if (!ADDRESS.includes(k) && !KEPT.includes(k)) throw new Error(`app-update.yml has a setting this rehearsal does not know: ${k}`);
  return ['provider: generic', `url: ${url}`, ...KEPT.flatMap((k) => s.get(k))].join('\n') + '\n';
}
/** The settings that must stay as shipped. */
export const keptSettings = (yml) => { const s = settings(yml); return KEPT.map((k) => (s.get(k) ?? []).join('\n')).join('\n'); };

/** Is `subject` the listed signer? Every part of the listed name has the same value in it. */
export function signedBy(subject, listed) {
  const parts = (dn) => new Map(dn.split(/,\s*/).map((p) => { const i = p.indexOf('='); return [p.slice(0, i).trim(), p.slice(i + 1).trim()]; }));
  const got = parts(String(subject)), want = parts(listed);
  return ['CN', 'O', 'C'].every((k) => want.get(k)) && [...want].every(([k, v]) => got.get(k) === v);
}

export const nextVersion = (v) => { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v); return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`; };

/** latest.yml, with the fields a release writes; checksum and size are those of the file that is served. */
export function feedFile(version, name, bytes, date = new Date()) {
  const sha512 = createHash('sha512').update(bytes).digest('base64');
  return `version: ${version}\nfiles:\n  - url: ${name}\n    sha512: ${sha512}\n    size: ${bytes.length}\npath: ${name}\nsha512: ${sha512}\nreleaseDate: '${date.toISOString()}'\n`;
}

/** Every line this rehearsal must reach. One that is missing is a failure, whatever ended the run. */
export const LINES = [
  'the installer is signed by us', 'nothing here reaches the count', 'installed', 'only the address changed',
  'refused: signed by someone else', 'refused: not signed', 'refused: ours, with one byte changed',
  'refused: ours, but a lower version',
  'offered and downloaded', 'its signature was accepted', 'the App closed', 'the files were replaced', 'the new files are signed by us', 'no count is on',
];
/** `reopened`: 'yes', 'no' or 'not seen'. Only 'yes' passes. */
export function result(steps, reopened) {
  const bad = LINES.filter((l) => !steps.some((s) => s.name === l) || steps.some((s) => s.name === l && !s.ok));
  if (bad.length) return { ok: false, text: `FAIL: ${bad.join('; ')}` };
  if (reopened === 'yes') return { ok: true, text: 'PASS' };
  return { ok: false, text: reopened === 'no' ? 'FAIL: the App did not stay open after the update' : 'NOT A PASS: everything else is right, but the App was not seen opening again after the update. Check that by hand.' };
}

/* ── on the GitHub computer ─────────────────────────────────────────────── */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (seconds, f) => { for (let end = Date.now() + seconds * 1000; ;) { const v = await f(); if (v || Date.now() > end) return v; await sleep(1000); } };
/* Without PSModulePath: Windows PowerShell started from PowerShell 7 inherits 7's and cannot check a signature. */
const plainEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(PSMODULEPATH|CI|GH_.*|GITHUB_.*|ACTIONS_.*|RUNNER_.*|AIOS.*|GLASS.*|CLAUDE.*)$/i.test(k)));
const ps = (s) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', s], { encoding: 'utf8', env: plainEnv(), timeout: 90_000 }).trim();
const quoted = (s) => `'${String(s).replace(/'/g, "''")}'`;
const signature = (file) => JSON.parse(ps(`$s = Get-AuthenticodeSignature -LiteralPath ${quoted(file)}; ConvertTo-Json -Compress @{ status = [string]$s.Status; signer = [string]$s.SignerCertificate.Subject; version = [string](Get-Item -LiteralPath ${quoted(file)}).VersionInfo.ProductVersion }`));
const entries = () => JSON.parse(ps(`ConvertTo-Json -Compress @(Get-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*, HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*, HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'AIOS*' } | Select-Object DisplayName, DisplayVersion, DisplayIcon)`) || '[]');
const running = () => JSON.parse(ps(`ConvertTo-Json -Compress @(Get-Process AIOS -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })`) || '[]');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function tracesOfAios() {
  const { LOCALAPPDATA: local = '', APPDATA: roaming = '', ProgramFiles: pf = '' } = process.env;
  return [path.join(local, 'Programs', 'aios-app'), path.join(local, 'Programs', 'AIOS'), path.join(pf, 'aios-app'), path.join(pf, 'AIOS'), path.join(roaming, 'AIOS'), path.join(local, 'aios-app-updater'), path.join(os.homedir(), 'aios'), path.join(os.homedir(), '.aios')]
    .filter((p) => fs.existsSync(p)).concat(entries().map((e) => `${e.DisplayName} in Windows' list of apps`));
}

async function pageValue(expression) {
  const list = await (await fetch('http://127.0.0.1:9333/json/list', { signal: AbortSignal.timeout(5000) })).json();
  const target = list.find((t) => t.type === 'page' && /renderer\/index\.html/.test(t.url));
  if (!target) return undefined;
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  try {
    return await Promise.race([sleep(5000), new Promise((res, rej) => {
      ws.onerror = rej; ws.onclose = () => res(undefined);
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
      ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === 1) res(d.result?.result?.value); };
    })]);
  } finally { ws.close(); }
}
const pill = () => pageValue(`(() => { const p = document.getElementById('updPill'); return p && !p.hidden ? { state: p.dataset.state, version: p.dataset.version } : null; })()`).catch(() => undefined);

async function rehearse(installer, version, lower) {
  const why = mayNotRun({ platform: process.platform, env: process.env, found: process.platform === 'win32' ? tracesOfAios() : [] });
  if (why) { console.error(`rehearse: stopped before doing anything: ${why}`); return 2; }
  if (!lower || !fs.existsSync(lower)) { console.error('rehearse: stopped before doing anything: the public installer of a lower version is missing'); return 2; }

  const steps = [];
  let reopened = 'not seen', server;
  const step = (name, ok, detail) => { steps.push({ name, ok: !!ok }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`); if (!ok) throw new Error(name); };
  const ours = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).build.win.signtoolOptions.publisherName[0];
  const isOurs = (s) => s.status === 'Valid' && signedBy(s.signer, ours);
  const isVersion = (v) => v === version || v === `${version}.0`;
  const next = nextVersion(version), data = path.join(process.env.APPDATA, 'AIOS'), updaterLog = path.join(data, 'updater.log');
  const logged = (from = 0) => { try { return fs.readFileSync(updaterLog, 'utf8').slice(from); } catch { return ''; } };

  try {
    const bytes = fs.readFileSync(installer), s = signature(installer);
    console.log(`the installer: AIOS ${version}, sha256 ${sha256(bytes)}\n  This must be the sha256 of AIOS-x64.exe on the draft. This run cannot see the draft, so a person compares the two.`);
    step(LINES[0], isOurs(s) && isVersion(s.version), s);

    /* The count is off until someone says yes, and nobody does here. This is for the App the installer opens, which gets its
       settings from the Windows user, not from this process. */
    ps(`[Environment]::SetEnvironmentVariable('DO_NOT_TRACK', '1', 'User')`);
    fs.appendFileSync(path.join(process.env.SystemRoot, 'System32', 'drivers', 'etc', 'hosts'), '\r\n127.0.0.1 count.the-aios.com\r\n::1 count.the-aios.com\r\n');
    let goes = [];
    const blocked = await until(20, async () => { goes = (await dns.lookup('count.the-aios.com', { all: true }).catch(() => [])).map((a) => a.address); return goes.length > 0 && goes.every((a) => a === '127.0.0.1' || a === '::1'); });
    step(LINES[1], blocked && ps(`[Environment]::GetEnvironmentVariable('DO_NOT_TRACK', 'User')`) === '1', { 'its address leads to': goes });

    execFileSync(installer, ['/S'], { timeout: 180_000, env: plainEnv() });
    const exe = await until(90, () => { const f = String(entries()[0]?.DisplayIcon ?? '').replace(/,\d+$/, '').replace(/^"|"$/g, ''); return f && fs.existsSync(f) ? f : ''; });
    const list = entries(), folder = path.dirname(exe || '.'), yml = path.join(folder, 'resources', 'app-update.yml'), marker = path.join(folder, 'rehearsal-marker.txt');
    step(LINES[2], exe && list.length === 1 && list[0].DisplayVersion === version && isOurs(signature(exe)), list);
    await sleep(3000);
    if (running().length) await closeApp();

    const shipped = fs.readFileSync(yml, 'utf8'), feed = { version: next, name: 'none.exe', bytes: Buffer.alloc(0), served: [] };
    server = http.createServer((req, res) => {
      const name = new URL(req.url, 'http://x').pathname.slice(1);
      const body = name === 'latest.yml' ? Buffer.from(feedFile(feed.version, feed.name, feed.bytes)) : name === feed.name ? feed.bytes : null;
      feed.served.push(`${name} ${body ? 200 : 404}`);
      res.writeHead(body ? 200 : 404, body ? { 'content-length': body.length } : {}); res.end(req.method === 'HEAD' ? undefined : body ?? undefined);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    fs.writeFileSync(yml, withAddress(shipped, `http://127.0.0.1:${server.address().port}/`));
    fs.writeFileSync(marker, 'put here before the update\n');
    step(LINES[3], keptSettings(fs.readFileSync(yml, 'utf8')) === keptSettings(shipped), keptSettings(shipped).split('\n'));

    /** What Windows has in the App's folder now. */
    const onDisk = () => { const st = fs.statSync(exe, { bigint: true }); return JSON.stringify({ id: String(st.ino), size: String(st.size), created: String(st.birthtimeMs), settings: sha256(fs.readFileSync(yml)), marker: fs.existsSync(marker), entry: entries(), ...signature(exe) }); };
    const start = () => { const c = spawn(exe, ['--remote-debugging-port=9333'], { env: { ...plainEnv(), DO_NOT_TRACK: '1' }, stdio: 'ignore', detached: true }); c.unref(); return c; };
    const offer = (name, body) => { feed.name = name; feed.bytes = body; feed.served = []; return logged().length; };

    /* Four installers the App must refuse. Each has its right checksum in the feed, so the App's own check is what refuses. The
       last one is ours and signed; only the version inside it is lower. */
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rehearsal-'));
    const theirs = path.join(tmp, 'theirs.exe'), unsigned = path.join(tmp, 'unsigned.exe'), changed = path.join(tmp, 'changed.exe');
    fs.copyFileSync(path.join(process.env.SystemRoot, 'System32', 'notepad.exe'), theirs);
    ps(`Add-Type -OutputAssembly ${quoted(unsigned)} -OutputType ConsoleApplication -TypeDefinition 'class P { static void Main() { } }'`);
    const other = Buffer.from(bytes); other[Math.floor(other.length / 2)] ^= 1; fs.writeFileSync(changed, other);
    for (const [line, file, status, reason] of [
      [LINES[4], theirs, 'Valid', /refused: signed by .*Microsoft.*not a listed publisher/],
      [LINES[5], unsigned, 'NotSigned', /refused: Authenticode status is NotSigned/],
      [LINES[6], changed, 'HashMismatch', /refused: Authenticode status is HashMismatch/],
      [LINES[7], lower, 'Valid', /refused: the version inside the file is [\d.]+, lower than the running [\d.]+/],
    ]) {
      const is = signature(file).status, before = onDisk(), from = offer(`${path.basename(file, '.exe')}-setup.exe`, fs.readFileSync(file));
      start();
      const refused = await until(120, () => reason.exec(logged(from))?.[0]);
      await sleep(3000);
      const seen = await pill();
      await closeApp();
      await sleep(3000);
      step(line, is === status && refused && !/accepted: /.test(logged(from)) && seen?.state !== 'ready' && onDisk() === before && !running().length, { is, refused, button: seen, unchanged: onDisk() === before });
    }

    /* The candidate, offered to itself as the next version, and accepted with the button a person uses. */
    const before = JSON.parse(onDisk()), from = offer('AIOS-x64.exe', bytes), first = start();
    const ready = await until(180, async () => { const p = await pill(); return p?.state === 'ready' ? p : null; });
    step(LINES[8], ready?.version === next && feed.served.includes('AIOS-x64.exe 200'), { button: ready, served: feed.served });
    const accepted = /accepted: (\w+), (.*)/.exec(logged(from));
    step(LINES[9], accepted && isOurs({ status: accepted[1], signer: accepted[2].trim() }), accepted?.[0]);
    await pageValue(`window.confirm = () => true; document.getElementById('updPill').click(); 1`).catch(() => undefined);   // the page goes away
    const alive = () => { try { process.kill(first.pid, 0); return true; } catch { return false; } };
    step(LINES[10], await until(60, () => !alive()));
    const replaced = await until(180, () => {
      try { return fs.readFileSync(yml, 'utf8') === shipped && !fs.existsSync(marker) && String(fs.statSync(exe, { bigint: true }).ino) !== before.id && entries().length === 1; } catch { return false; }
    });
    const after = JSON.parse(onDisk());
    step(LINES[11], replaced, { 'app-update.yml as shipped': after.settings === sha256(Buffer.from(shipped)), 'the marker is gone': !after.marker, 'AIOS.exe is another file': after.id !== before.id, 'Windows lists': after.entry });
    step(LINES[12], isOurs(after) && isVersion(after.version), { status: after.status, signer: after.signer, version: after.version });

    const started = () => (logged(from).match(/ started \(win32 /g) ?? []).length > 1;
    if (await until(90, () => started() && running().length > 0)) { await sleep(8000); reopened = running().length ? 'yes' : 'no'; } else if (started()) reopened = 'no';
    console.log(`     the App opened again by itself: ${reopened}`);

    const count = path.join(data, 'install-count.json');   // never printed: with a yes, it holds a secret
    const on = fs.existsSync(count) && (() => { try { const c = JSON.parse(fs.readFileSync(count, 'utf8')); return !!c.secret || c.noticeAck === true; } catch { return true; } })();
    step(LINES[13], !on);
  } catch (e) { console.log(`     stopped at: ${e.message}`); }
  finally {
    try { await closeApp(); } catch { /* the computer is thrown away */ }
    server?.close(); server?.closeAllConnections();
  }
  const r = result(steps, reopened);
  if (!r.ok) console.log(`\nupdater.log, up to the App's last check:\n${logged(0).split('\n').filter((l) => !/ is not available /.test(l)).slice(-60).join('\n')}`);
  const text = `AIOS ${version}, offered to itself as ${next}: ${r.text}`;
  console.log(`\n${text}\nNot covered: the real download page, Windows' own warnings, an everyday account, open sessions.`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `**${text}**\n\n${LINES.map((l) => `- ${steps.find((s) => s.name === l)?.ok ? 'ok' : 'not reached or failed'}: ${l}`).join('\n')}\n- the App opened again by itself: ${reopened}\n\nInstaller sha256: \`${sha256(fs.readFileSync(installer))}\`. Compare it with AIOS-x64.exe on the draft.\n\nNot covered: the real download page, Windows' own warnings, an everyday account, open sessions.\n`);
  return r.ok ? 0 : 1;
}

/** Close the App the way a person does; by force only if it stays. */
async function closeApp() {
  ps(`Get-Process AIOS -ErrorAction SilentlyContinue | ForEach-Object { $_.CloseMainWindow() | Out-Null }`);
  if (await until(20, () => !running().length)) return;
  console.log('     (closed by force)');
  ps(`Get-Process AIOS -ErrorAction SilentlyContinue | Stop-Process -Force`);
  await until(20, () => !running().length);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [a, b, c] = process.argv.slice(2);
  if (a === '--which-run') {
    const why = notTheReleaseRun(JSON.parse(fs.readFileSync(b, 'utf8')), process.env.GITHUB_REPOSITORY, c);
    console.log(why ? `::error::${why}` : `the Windows release run of ${c}`);
    process.exit(why ? 1 : 0);
  }
  if (!a || !TAG.test(`v${b}`)) { console.error('usage: rehearse-update-windows.mjs <AIOS-x64.exe> <X.Y.Z> <the public installer of a lower version>'); process.exit(2); }
  process.exit(await rehearse(path.resolve(a), b, c ? path.resolve(c) : ''));
}
