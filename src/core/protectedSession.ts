/**
 * A PROTECTED SESSION: one session for something the operator does not trust, while every other session keeps its internet,
 * its connectors and its updates. The framework owns the rules (`hooks/install/defenses.py --protected-session`): it prepares
 * a folder of its own whose settings hold them, and answers with where to start claude and with which flags. The App names no
 * rule. It starts the session there, and starts it there AGAIN on every reopen.
 *
 * WHY REOPENING IS THE HARD PART. The rules live in that folder and in the flags, and `claude --resume <id>` works from any
 * folder. Measured on 2.1.357: the same conversation, reopened from its folder, is still held; from another folder it opens
 * with nothing around it, and nothing says so. So a session that STARTED in the protected folder goes back to it, or stays shut.
 *
 * Pure. main/protectedSession.ts runs the script and reads the transcript.
 */
import { quoteFor } from './spawnShell';

export const PROTECTED_NAME = 'protected';

export interface ProtectedPlan { cwd: string; args: string[]; prompt: string; env: Record<string, string> }

const CONTROL = /[\u0000-\u001f\u007f]/;
const line = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && !CONTROL.test(v);

/** The script's one JSON line, or null for anything else. Null means open nothing: a session that only LOOKS protected is
 *  worse than none, so a missing flag list, an unknown contract or a relative folder is not patched up here. Contract 1 had no
 *  `env`, so a session under it would inherit the App's: it opens nothing. */
export function parseProtectedPlan(stdout: string): ProtectedPlan | null {
  let j: unknown;
  try { j = JSON.parse(String(stdout ?? '').trim()); } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  const { contract, cwd, args, prompt, env } = j as Record<string, unknown>;
  if (contract !== 2) return null;
  if (!line(cwd) || !/^(?:\/|[A-Za-z]:[\\/])/.test(cwd)) return null;
  if (!Array.isArray(args) || !args.length || !args.every(line) || !args[0].startsWith('--')) return null;
  if (!line(prompt) || !prompt.startsWith('/')) return null;
  if (!env || typeof env !== 'object' || Array.isArray(env)) return null;
  const e = env as Record<string, unknown>;
  if (!Object.entries(e).every(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string' && !CONTROL.test(v))) return null;
  if (!['PATH', 'HOME', 'TMPDIR'].every((k) => line(e[k]))) return null;
  return { cwd, args, prompt, env: e as Record<string, string> };
}

/** Why the framework refused, in its own words, or ''. It is shown to the operator, so one plain line and nothing else. */
export function refusalReason(stderr: string): string {
  const m = /no protected session was prepared: ([^\r\n]+)/.exec(String(stderr ?? ''));
  const why = m ? m[1].replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 240) : '';
  return why.charAt(0).toUpperCase() + why.slice(1);   // it follows a full stop
}

/** The session a command reopens, or '' when it reopens none by id (`--resume` alone is claude's own picker). */
export function resumedId(cmd: string): string {
  const m = /(?:^|\s)--resume(?:=|\s+)(["']?)([A-Za-z0-9-]{8,})\1(?=\s|$)/.exec(String(cmd ?? ''));
  return m ? m[2] : '';
}

/** The environment of a protected pane: the plan's, plus the names the App gives every session. Nothing is inherited, because the
 *  App's own environment holds whatever the operator's shell profile exports, keys included. */
export function protectedEnv(plan: ProtectedPlan): Record<string, string> {
  return { ...plan.env, CLAUDE_CODE_FORCE_SESSION_PERSIST: '1', AIOS_GLASS_TERM: '1', CLAUDE_AGENT_NAME: PROTECTED_NAME };
}

/** The shell a protected pane types its command into, with no startup file: a profile would export the keys again, and can
 *  alias `claude`. Never $SHELL: only these two are known to start clean. Null when neither is there, and nothing opens. */
export function cleanShell(isFile: (p: string) => boolean): { shell: string; args: string[] } | null {
  const z = ['/bin/zsh', '/usr/bin/zsh'].find(isFile);
  if (z) return { shell: z, args: ['-f'] };
  const b = ['/bin/bash', '/usr/bin/bash'].find(isFile);
  return b ? { shell: b, args: ['--noprofile', '--norc'] } : null;
}

const q = (w: string): string => quoteFor(w, 'posix');   // cleanShell is zsh or bash, and nothing opens on Windows

/** The command that opens a new protected session. Plain `claude`, found on the plan's PATH: the operator's own claude command
 *  (Settings) can carry flags. The plan's flags come first: some take a list, and `--name` ends it. */
export function protectedOpenCmd(plan: ProtectedPlan): string {
  return ['claude', ...plan.args.map(q), '--name', PROTECTED_NAME, q(plan.prompt)].join(' ');
}

/** A command line's words as zsh and bash read them, quotes taken off, so `'--settings'` is seen for what it is. Null for an open
 *  quote, for a `$` the shell would fill in (a long task is read from its file that way, and its text could be a flag), or for
 *  anything outside quotes that is more than plain words (`;`, `|`, a line break). */
function shellWords(s: string): string[] | null {
  const out: string[] = [];
  let w: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") { const e = s.indexOf("'", i + 1); if (e < 0) return null; w = (w ?? '') + s.slice(i + 1, e); i = e; }
    else if (c === '"') {
      w ??= '';
      for (i++; s[i] !== '"'; i++) { if (i >= s.length || s[i] === '$' || s[i] === '`') return null; if (s[i] === '\\') i++; w += s[i] ?? ''; }
    }
    else if (c === '\\') w = (w ?? '') + (s[++i] ?? '');
    else if (c === ' ' || c === '\t') { if (w !== null) out.push(w); w = null; }
    else if (/[;&|<>()`$*?[\]{}~#!\r\n]/.test(c)) return null;
    else w = (w ?? '') + c;
  }
  if (w !== null) out.push(w);
  return out;
}

/** A resume with the protection put back, or null when it asks for something that could undo it. What stood before `--resume` is
 *  dropped (added folders, the operator's own flags). After it only a name and an effort may follow: a bus request can carry
 *  `--settings`, and a second one would replace the plan's. */
export function protectedResumeCmd(cmd: string, plan: ProtectedPlan): string | null {
  const at = /(?:^|\s)(--resume(?=\s|=)[\s\S]*)$/.exec(cmd);
  if (!at) return null;
  const flags = shellWords(at[1])?.filter((w) => w.startsWith('-'));
  if (!flags || !flags.every((f) => /^--(?:resume|name|effort)(?:=|$)/.test(f)) || flags.filter((f) => f.startsWith('--resume')).length !== 1) return null;
  return ['claude', ...plan.args.map(q), at[1]].join(' ');
}

/** The folder a transcript STARTED in: its first `cwd`. Later lines can carry another one, when somebody reopened the session
 *  elsewhere by hand; where it started is what says whether it was protected. */
export function firstCwd(head: string): string {
  for (const l of String(head ?? '').split('\n')) {
    if (!l.includes('"cwd"')) continue;
    try { const c = (JSON.parse(l) as { cwd?: unknown }).cwd; if (typeof c === 'string' && c) return c; } catch { /* a line cut by the read */ }
  }
  return '';
}
