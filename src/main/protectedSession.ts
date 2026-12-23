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
import { transcriptPath } from './transcriptSince';
import { getLocale } from '../i18n';
import { cleanShell, firstCwd, parseProtectedPlan, protectedEnv, protectedOpenCmd, protectedResumeCmd, refusalReason, resumedId, type ProtectedPlan } from '../core/protectedSession';

export type Launch = { cmd: string; cwd: string; asksTrust?: boolean } | { refused: true; why: string; unknown?: true };

const PLAN_TIMEOUT_MS = 20_000;
const CHUNK_BYTES = 256 * 1024;
const READ_MAX_BYTES = 64 * 1024 * 1024;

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
export function remembered(dataDir: string): string {
  try { const c = (JSON.parse(fs.readFileSync(memo(dataDir), 'utf8')) as { cwd?: unknown }).cwd; return typeof c === 'string' ? c : ''; } catch { return ''; }
}

async function plan(dataDir: string): Promise<ProtectedPlan | string> {
  const p = await askPlan();
  if (typeof p === 'string') return p;
  remember(dataDir, p.cwd);
  prepared = p;
  return p;
}

/* The last plan. pty:spawn takes the shell, the folder and the environment from here, so none of them passes through the page. */
let prepared: ProtectedPlan | null = null;

/** What a protected pane starts with. Throws when nothing was prepared for that folder: it must never start any other way. */
export function protectedStart(cwd: string | undefined): { shell: string; args: string[]; cwd: string; env: Record<string, string> } {
  const s = cleanShell((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
  if (!prepared || !s || !cwd || !same(cwd, prepared.cwd) || !real(prepared.cwd)) throw new Error('no protected session is prepared for this folder');
  return { ...s, cwd: prepared.cwd, env: protectedEnv(prepared) };
}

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
  return typeof p !== 'string' ? { cmd: protectedOpenCmd(p), cwd: p.cwd, asksTrust: asksTrust(real(p.cwd), claudeUserJson()) } : { refused: true, why: p };
}

function startedIn(sessionId: string): string {
  const f = transcriptPath(sessionId);
  if (!f) return '';
  let fd: number | undefined;
  try {
    fd = fs.openSync(f, 'r');
    const buf = Buffer.alloc(CHUNK_BYTES);
    /* whole lines only, until one has a folder: a first message with a picture in it can be megabytes long */
    let held: Buffer[] = [];
    for (let at = 0; at < READ_MAX_BYTES;) {
      const n = fs.readSync(fd, buf, 0, CHUNK_BYTES, at);
      const cut = n ? buf.lastIndexOf(10, n - 1) : -1;
      if (n && cut < 0) { held.push(Buffer.from(buf.subarray(0, n))); at += n; continue; }
      const c = firstCwd(Buffer.concat([...held, buf.subarray(0, n ? cut : 0)]).toString('utf8'));
      if (c || !n) return c;
      held = [Buffer.from(buf.subarray(cut + 1, n))]; at += n;
    }
    return '';
  } catch { return ''; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

/** What to run instead of `cmd` when it reopens a protected session; null when it does not, which is nearly always, and then
 *  no script runs: a session that started inside the AIOS folder is never one. */
export async function protectReopen(cmd: string, dataDir: string): Promise<Launch | null> {
  const id = resumedId(cmd);
  if (!id) return null;
  const from = startedIn(id);
  const root = aios.frameworkRoot();
  const known = remembered(dataDir);
  if (!from) return known ? { refused: true, why: '', unknown: true } : null;   // it may be the protected one: closed, not bare
  if (root && within(from, root)) return null;
  const wasProtected = !!known && same(from, known);
  if (!wasProtected && !hasProtectedSession()) return null;
  const p = await plan(dataDir);
  if (typeof p === 'string') return wasProtected ? { refused: true, why: p } : null;
  if (!wasProtected && !same(from, p.cwd)) return null;
  const c = protectedResumeCmd(cmd, p);
  return c ? { cmd: c, cwd: p.cwd } : { refused: true, why: '' };
}
