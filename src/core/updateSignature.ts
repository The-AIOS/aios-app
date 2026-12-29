/**
 * The App's own check of a Windows update before it is installed (#318). electron-updater calls it through
 * `verifyUpdateCodeSignature` (src/main/updater.ts) with the packaged `publisherName` list and the downloaded installer;
 * `null` accepts it, a string refuses it, and electron-updater then installs nothing.
 *
 * The rule is electron-updater's own: Windows' Authenticode verdict on that very file is Valid, and the signer's subject
 * matches an entry of the list key for key (every key of the listed DN has the same value in the subject), read with
 * electron-updater's DN parser. The release lane checks every build with the same rule (scripts/verify-publisher.cjs).
 *
 * What is the App's: the version, who answers, and what happens when nobody can.
 *   - The version inside the file (its ProductVersion, which the signature covers) must not be lower than the running App's.
 *     The same version passes. A version that can't be read is refused.
 *   - Windows PowerShell is asked first, with PSModulePath removed, as electron-updater does (electron-builder#7127):
 *     started with PowerShell 7's module path it cannot load its own Get-AuthenticodeSignature.
 *   - If it cannot run or gives no verdict, PowerShell 7 (`pwsh`) is asked.
 *   - If neither gives a verdict, the update is REFUSED. electron-updater, when its PowerShell cannot run, logs
 *     "Ignoring signature validation" and installs the update with only its checksum checked. The App does not.
 *     The refusal starts with UNCHECKED_REFUSAL, so the updater can offer the release page instead (src/main/updater.ts).
 *
 * The programs run without a shell (execFile), so the file path is never read by cmd.exe; inside the PowerShell
 * command it is a single-quoted literal with every quote PowerShell reads as one doubled (' and ‘ ’ ‚ ‛, the
 * shared quoteFor in core/spawnShell): the download path holds the Windows user name, which can hold one.
 * Windows PowerShell is started from System32 by its full path (%SystemRoot%), never found through the search path.
 */
import { execFile } from 'node:child_process';
import * as path from 'node:path';
import { parseDn } from 'builder-util-runtime';
import { quoteFor } from './spawnShell';

/** Every refusal for lack of a verdict starts with this. */
export const UNCHECKED_REFUSAL = 'the signature could not be checked';

/** What one PowerShell said: ok with its output, or why it gave none. */
export interface RunResult { ok: boolean; stdout: string; stderr: string; error?: string }
export type Run = (exe: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<RunResult>;

export interface Verdict { status: string; subject: string; path: string; version: string }

export interface Asked { label: string; exe: string }

/** Windows PowerShell's own path under %SystemRoot%; the bare name only when the environment names no SystemRoot. */
export function windowsPowerShell(env: NodeJS.ProcessEnv): string {
  const root = Object.entries(env).find(([k, v]) => k.toUpperCase() === 'SYSTEMROOT' && v)?.[1];
  return root ? `${root.replace(/[\\/]+$/, '')}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe` : 'powershell.exe';
}

/** Who is asked, in order: Windows PowerShell by its full path, then PowerShell 7, whose place varies, by name. */
export function asked(env: NodeJS.ProcessEnv): Asked[] {
  return [
    { label: 'Windows PowerShell', exe: windowsPowerShell(env) },
    { label: 'PowerShell 7', exe: 'pwsh' },
  ];
}

export const TIMEOUT_MS = 20_000;

/** The environment for the check, without PSModulePath in any spelling (Windows keys are case-insensitive). */
export function withoutModulePath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const e = { ...env };
  for (const k of Object.keys(e)) if (k.toUpperCase() === 'PSMODULEPATH') delete e[k];
  return e;
}

/** The PowerShell command: one JSON line with the status name, the signer's subject, the path Windows read and the file's version. */
export function verdictCommand(file: string): string {
  const lit = quoteFor(String(file), 'powershell');
  return '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ' +
    `$s = Get-AuthenticodeSignature -LiteralPath ${lit}; ` +
    'ConvertTo-Json -Compress @{ status = [string]$s.Status; subject = [string]$s.SignerCertificate.Subject; path = [string]$s.Path; ' +
    `version = [string](Get-Item -LiteralPath ${lit}).VersionInfo.ProductVersion }`;
}

export function verdictArgs(file: string): string[] {
  return ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', verdictCommand(file)];
}

/** The verdict in a PowerShell's output, or null when there is none to read. */
export function parseVerdict(stdout: string): Verdict | null {
  const line = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
  try {
    const o = JSON.parse(line) as Record<string, unknown>;
    if (!o || typeof o.status !== 'string' || !o.status) return null;
    return { status: o.status, subject: typeof o.subject === 'string' ? o.subject : '', path: typeof o.path === 'string' ? o.path : '',
      version: typeof o.version === 'string' ? o.version : '' };
  } catch { return null; }
}

/** electron-updater's rule for a DN entry: every key of the listed DN has the same value in the signer's subject. */
export function subjectMatches(subject: string, publisherNames: readonly string[]): boolean {
  const got = parseDn(String(subject || ''));
  return publisherNames.some((name) => {
    const want = parseDn(String(name || ''));
    return want.size > 0 && [...want.keys()].every((k) => want.get(k) === got.get(k));
  });
}

/** A version as numbers, or null when it is not two to four numbers with dots between them. */
export function versionParts(v: string): number[] | null {
  const s = String(v || '').trim();
  return /^\d{1,9}(\.\d{1,9}){1,3}$/.test(s) ? s.split('.').map(Number) : null;
}

/** Why the version inside the file stops the update, or null: it must be readable, and not lower than the running one. */
export function versionRefusal(inFile: string, running: string): string | null {
  const a = versionParts(inFile), b = versionParts(running);
  if (!a) return `the version inside the file can't be read (${JSON.stringify(inFile)})`;
  if (!b) return `the running App's version can't be read (${JSON.stringify(running)})`;
  for (let i = 0; i < 4; i++) {   // a missing number is 0: a file may say 0.22.0.0
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d < 0 ? `the version inside the file is ${inFile.trim()}, lower than the running ${running}` : null;
  }
  return null;
}

/** A verdict on `file` against the list and the running version: null accepts, a string says why not. */
export function judge(v: Verdict, file: string, publisherNames: readonly string[], running: string): string | null {
  if (v.status !== 'Valid') return `Authenticode status is ${v.status}, not Valid`;
  if (v.path && path.win32.normalize(v.path).toLowerCase() !== path.win32.normalize(file).toLowerCase()) {
    return `Windows read ${v.path}, not the downloaded ${file}`;
  }
  if (!subjectMatches(v.subject, publisherNames)) return `signed by ${JSON.stringify(v.subject)}, which is not a listed publisher (${publisherNames.join(' | ')})`;
  return versionRefusal(v.version, running);
}

/** The check electron-updater calls. Never throws: a failure to ask is a refusal, never an acceptance. */
export async function verifyUpdateSignature(
  publisherNames: readonly string[], file: string,
  deps: { run: Run; env: NodeJS.ProcessEnv; running: string; log: (level: 'info' | 'warn', m: string) => void; asked?: Asked[] },
): Promise<string | null> {
  if (!publisherNames.length) return `${UNCHECKED_REFUSAL}: the App lists no publisher to check it against`;
  const env = withoutModulePath(deps.env);
  const why: string[] = [];
  for (const { label, exe } of deps.asked ?? asked(deps.env)) {
    let r: RunResult;
    try { r = await deps.run(exe, verdictArgs(file), env, TIMEOUT_MS); }
    catch (e) { r = { ok: false, stdout: '', stderr: '', error: (e as Error)?.message || String(e) }; }
    const v = r.ok ? parseVerdict(r.stdout) : null;
    if (!v) {
      const reason = r.error || (r.ok ? `no verdict in its output (${(r.stdout || r.stderr).trim().slice(0, 200) || 'empty'})` : (r.stderr.trim().slice(0, 200) || 'it did not run'));
      why.push(`${label}: ${reason}`);
      deps.log('warn', `update signature: ${label} gave no verdict: ${reason}`);
      continue;
    }
    const refusal = judge(v, file, publisherNames, deps.running);
    deps.log(refusal ? 'warn' : 'info', `update signature (${label}): ${refusal ? `refused: ${refusal}` : `accepted: ${v.status}, ${v.subject}`}`);
    return refusal;
  }
  return `${UNCHECKED_REFUSAL}: ${why.join('; ')}`;
}

/** True when an updater error is this check's refusal for lack of a verdict. */
export function isUncheckedRefusal(err: unknown): boolean {
  const m = String((err as { message?: unknown })?.message ?? err ?? '');
  return m.includes(UNCHECKED_REFUSAL);
}

/** The real runner: the program itself, no shell, its window hidden. */
export const nodeRun: Run = (exe, args, env, timeoutMs) => new Promise((resolve) => {
  execFile(exe, args, { env, timeout: timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
    resolve({ ok: !error, stdout: String(stdout || ''), stderr: String(stderr || ''), error: error ? error.message : undefined });
  });
});

/**
 * Installs the check on an updater that takes one (electron-updater's NsisUpdater), on Windows only. True when
 * installed. Anywhere else nothing changes.
 */
export function installSignatureCheck(
  updater: object, platform: string,
  check: (publisherNames: string[], file: string) => Promise<string | null>,
): boolean {
  if (platform !== 'win32') return false;
  if (!('verifyUpdateCodeSignature' in updater)) return false;
  (updater as { verifyUpdateCodeSignature: typeof check }).verifyUpdateCodeSignature = check;
  return true;
}
