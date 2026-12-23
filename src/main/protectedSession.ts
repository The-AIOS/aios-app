/**
 * Opening a protected session, and keeping it protected when it is reopened (core/protectedSession says why).
 *
 * Everything here fails CLOSED: with no answer from the framework's script there is no session, and the operator is told. The
 * one thing it cannot see is a `claude --resume` typed by hand in a terminal, or claude's own picker.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as aios from './aios';
import { grantBusCwd } from './busCwd';
import { transcriptPath } from './transcriptSince';
import { getLocale } from '../i18n';
import { typedShellFor } from '../core/spawnShell';
import { firstCwd, parseProtectedPlan, protectedOpenCmd, protectedResumeCmd, refusalReason, resumedId, type ProtectedPlan } from '../core/protectedSession';

export type Launch = { cmd: string; cwd: string; asksTrust?: boolean } | { refused: true; why: string };

const PLAN_TIMEOUT_MS = 20_000;
const HEAD_BYTES = 256 * 1024;

const real = (p: string): string => { try { return fs.realpathSync(p); } catch { return ''; } };
const same = (a: string, b: string): boolean => {
  const x = real(a) || path.resolve(a); const y = real(b) || path.resolve(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
};
const within = (p: string, root: string): boolean => {
  const r = path.relative(real(root) || root, real(p) || p);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
};

/** Whether to offer one: the framework ships the session's opening words, and this is not Windows, where Claude Code has no
 *  sandbox for commands and the script always refuses. A Windows AIOS inside WSL2 is a Linux one. */
export function hasProtectedSession(platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'win32') return false;
  const r = aios.frameworkRoot();
  if (!r) return false;
  try { return fs.statSync(path.join(r, 'plugins', 'aios', 'commands', 'protected.md')).isFile(); } catch { return false; }
}

/** Ask the framework to prepare the folder, or its reason for not doing it. The folder must exist when it says it does. */
async function askPlan(): Promise<ProtectedPlan | string> {
  const root = aios.frameworkRoot();
  const py = aios.pythonRunner();
  if (!root || !py) return '';
  const script = path.join(root, 'hooks', 'install', 'defenses.py');
  let why = '';
  const out = await new Promise<string>((res) => {
    execFile(py.bin, [...py.args, script, '--protected-session', '--lang', getLocale()], { cwd: root, timeout: PLAN_TIMEOUT_MS, windowsHide: true, maxBuffer: 1 << 20 },
      (err, stdout, stderr) => {
        if (err) why = refusalReason(String(stderr));
        if (err) console.warn('[protected] the framework did not prepare a session: ' + String(stderr || err.message).trim().slice(0, 300));
        res(err ? '' : String(stdout));
      });
  });
  const plan = parseProtectedPlan(out);
  if (!plan) return why;
  try { if (!fs.statSync(plan.cwd).isDirectory()) return ''; } catch { return ''; }
  return plan;
}

/* The folder, remembered after the first answer: if the script cannot answer later (an older framework, no Python), a session
   that belongs there must still be refused rather than opened bare. */
const memo = (dataDir: string): string => path.join(dataDir, 'protected-session.json');
function remember(dataDir: string, cwd: string): void {
  try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(memo(dataDir), JSON.stringify({ cwd: real(cwd) || cwd }), { mode: 0o600 }); }
  catch (e) { console.warn('[protected] could not remember the folder: ' + (e as Error).message); }
}
function remembered(dataDir: string): string {
  try { const c = (JSON.parse(fs.readFileSync(memo(dataDir), 'utf8')) as { cwd?: unknown }).cwd; return typeof c === 'string' ? c : ''; } catch { return ''; }
}

async function plan(dataDir: string): Promise<ProtectedPlan | string> {
  const p = await askPlan();
  if (typeof p === 'string') return p;
  remember(dataDir, p.cwd);
  grantBusCwd(real(p.cwd));   // it lives outside the explorer's roots, and pty:spawn starts nothing there without this
  return p;
}

const shell = (): ReturnType<typeof typedShellFor> => typedShellFor(process.platform);   // the App starts its own shell; $SHELL is whatever launched the App

/** Will Claude Code ask "Trust this folder?" before the session starts? It does the first time it sees one. The App does not
 *  answer for the operator; it says what the question is about, because it reads alarming right after "I don't trust this". */
export function asksTrust(cwd: string, userJson: string): boolean {
  try {
    const projects = (JSON.parse(userJson) as { projects?: Record<string, { hasTrustDialogAccepted?: unknown }> }).projects ?? {};
    return projects[cwd]?.hasTrustDialogAccepted !== true;
  } catch { return true; }
}
const claudeUserJson = (): string => { try { return fs.readFileSync(aios.claudeJsonDefault(), 'utf8'); } catch { return ''; } };

/** A new protected session, or a refusal. */
export async function openProtected(dataDir: string): Promise<Launch> {
  const p = await plan(dataDir);
  return typeof p !== 'string' ? { cmd: protectedOpenCmd(aios.shellSettings().claudeCmd, p, shell()), cwd: p.cwd, asksTrust: asksTrust(real(p.cwd), claudeUserJson()) } : { refused: true, why: p };
}

function startedIn(sessionId: string): string {
  const f = transcriptPath(sessionId);
  if (!f) return '';
  let fd: number | undefined;
  try {
    fd = fs.openSync(f, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    return firstCwd(buf.toString('utf8', 0, fs.readSync(fd, buf, 0, HEAD_BYTES, 0)));
  } catch { return ''; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

/** What to run instead of `cmd` when it reopens a protected session; null when it does not, which is nearly always, and then
 *  no script runs: a session that started inside the AIOS folder is never one. */
export async function protectReopen(cmd: string, dataDir: string): Promise<Launch | null> {
  const id = resumedId(cmd);
  if (!id) return null;
  const from = startedIn(id);
  const root = aios.frameworkRoot();
  if (!from || (root && within(from, root))) return null;
  const known = remembered(dataDir);
  const wasProtected = !!known && same(from, known);
  if (!wasProtected && !hasProtectedSession()) return null;
  const p = await plan(dataDir);
  if (typeof p === 'string') return wasProtected ? { refused: true, why: p } : null;
  return wasProtected || same(from, p.cwd) ? { cmd: protectedResumeCmd(cmd, p, shell()), cwd: p.cwd } : null;
}
