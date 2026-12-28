/**
 * Where a session that runs outside the App can be reached (#299).
 *
 * A transcript has one live process at a time: a second `claude --resume` on it forks the conversation in silence. So the App
 * never starts one. It goes to the session instead, and the one outside place a terminal tab can go to is tmux: a session
 * started in the background (a service, a launcher, by hand) runs under a tmux server, and `attach` shows that same session.
 *
 * Pure: main reads the process table and asks tmux (main/liveHolder.ts).
 */

export interface ProcRow { pid: number; ppid: number; args: string }

/** `ps -axo pid=,ppid=,args=` */
export function parseProcRows(text: string): ProcRow[] {
  const out: ProcRow[] = [];
  for (const line of String(text ?? '').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), args: m[3] });
  }
  return out;
}

export interface TmuxHost {
  /** The session's process and everything above it, up to the tmux server: one of them is the process of the pane. */
  under: number[];
  /** Which server, as it was started: `-L name` or `-S path`; empty for the default one. */
  socket: string[];
}

/** The tmux server `pid` runs under, or null when there is none. */
export function tmuxHost(pid: number, rows: readonly ProcRow[]): TmuxHost | null {
  const by = new Map(rows.map((r) => [r.pid, r]));
  const under: number[] = [];
  for (let at = by.get(pid); at && at.pid > 1 && !under.includes(at.pid); at = by.get(at.ppid)) {
    const words = at.args.split(/\s+/);
    if (at.pid !== pid && /^(?:.*\/)?tmux:?$/.test(words[0])) return { under, socket: socketOf(words.slice(1)) };
    under.push(at.pid);
  }
  return null;
}

/* tmux's own flags come before its command. These take a value, joined to the letter or as the next word. */
function socketOf(words: readonly string[]): string[] {
  for (let i = 0; i < words.length; i++) {
    const m = /^-[A-Za-z0-9]*?([cfLST])(.*)$/.exec(words[i]);
    if (!m) { if (/^-[A-Za-z0-9]+$/.test(words[i])) continue; break; }
    const value = m[2] || words[++i] || '';
    if (value && (m[1] === 'L' || m[1] === 'S')) return ['-' + m[1], value];
  }
  return [];
}

/** What tmux is asked: each pane's process, and the ids that name the pane. */
export const TMUX_PANES = '#{pane_pid} #{session_id}:#{window_id}.#{pane_id}';

/** The pane the session is in, from tmux's answer, or ''. Ids only (`$3:@2.%5`): nothing a name could smuggle in. */
export function tmuxTarget(panes: string, host: TmuxHost): string {
  for (const line of String(panes ?? '').split('\n')) {
    const m = /^(\d+) (\$\d+:@\d+\.%\d+)$/.exec(line.trim());
    if (m && host.under.includes(Number(m[1]))) return m[2];
  }
  return '';
}

/** The line that opens that session in a tab. `exec`: leaving tmux ends the tab, not the session. `env -u TMUX`: tmux
 *  refuses to attach from a terminal it believes is already inside it, and the App may itself have been started from one. */
export function attachCommand(target: string, socket: readonly string[]): string {
  const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
  return ['exec env -u TMUX tmux', ...socket.map((s, i) => (i ? q(s) : s)), 'attach-session -t', q(target)].join(' ');
}
