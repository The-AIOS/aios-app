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
import { quoteFor, type TypedShell } from './spawnShell';

export const PROTECTED_NAME = 'protected';

export interface ProtectedPlan { cwd: string; args: string[]; prompt: string }

const CONTROL = /[\u0000-\u001f\u007f]/;
const line = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && !CONTROL.test(v);

/** The script's one JSON line, or null for anything else. Null means open nothing: a session that only LOOKS protected is
 *  worse than none, so a missing flag list, an unknown contract or a relative folder is not patched up here. */
export function parseProtectedPlan(stdout: string): ProtectedPlan | null {
  let j: unknown;
  try { j = JSON.parse(String(stdout ?? '').trim()); } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  const { contract, cwd, args, prompt } = j as Record<string, unknown>;
  if (contract !== 1) return null;
  if (!line(cwd) || !/^(?:\/|[A-Za-z]:[\\/])/.test(cwd)) return null;
  if (!Array.isArray(args) || !args.length || !args.every(line) || !args[0].startsWith('--')) return null;
  if (!line(prompt) || !prompt.startsWith('/')) return null;
  return { cwd, args, prompt };
}

/** Why the framework refused, in its own words, or ''. It is shown to the operator, so one plain line and nothing else. */
export function refusalReason(stderr: string): string {
  const m = /no protected session was prepared: ([^\r\n]+)/.exec(String(stderr ?? ''));
  return m ? m[1].replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 240) : '';
}

/** The session a command reopens, or '' when it reopens none by id (`--resume` alone is claude's own picker). */
export function resumedId(cmd: string): string {
  const m = /(?:^|\s)--resume(?:=|\s+)(["']?)([A-Za-z0-9-]{8,})\1(?=\s|$)/.exec(String(cmd ?? ''));
  return m ? m[2] : '';
}

/** The environment a protected session starts in. Its settings give it a temporary folder of its own, because the shared one holds
 *  other sessions' files and is closed to it. An inherited setting wins over the settings file, and then every command fails;
 *  the App has one when it was itself started from a Claude session. */
export function protectedEnv(env: Record<string, string>): Record<string, string> {
  const { CLAUDE_TMPDIR: _a, CLAUDE_CODE_TMPDIR: _b, ...rest } = env;
  return rest;
}

/** The command that opens a new protected session. The flags come first: some take a list, and `--name` ends it. */
export function protectedOpenCmd(claudeCmd: string, plan: ProtectedPlan, shell: TypedShell): string {
  const q = (w: string): string => quoteFor(w, shell);
  return [claudeCmd || 'claude', ...plan.args.map(q), '--name', PROTECTED_NAME, q(plan.prompt)].join(' ');
}

/** A resume command with the protection put back, right before `--resume` (which ends a list-taking flag). */
export function protectedResumeCmd(cmd: string, plan: ProtectedPlan, shell: TypedShell): string {
  const at = /(^|\s)--resume(?=\s|=)/.exec(cmd);
  if (!at) return cmd;
  const i = at.index + at[1].length;
  return cmd.slice(0, i) + plan.args.map((w) => quoteFor(w, shell)).join(' ') + ' ' + cmd.slice(i);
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
