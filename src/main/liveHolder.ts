/**
 * The live process that already holds a transcript, asked before the App starts `claude --resume <id>` (#299), and how to
 * get to it. The rules are core/liveHolder's; this reads the registry, the process table and tmux.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import { inAppSessionIds, listRunningAgents, paneOfSessions } from './aios';
import { withToolDirs } from './toolPath';
import type { NameEntry } from '@the-aios/surface-core/nameHolder';
import { attachCommand, parseProcRows, tmuxHost, tmuxTarget, TMUX_PANES } from '../core/liveHolder';

export interface LiveHolder {
  name: string;
  pid: number;
  /** It runs inside this App; `pane` is its tab, when known. */
  inApp: boolean;
  pane?: number;
  /** It runs in tmux: the line that opens that same session in a tab. */
  attach?: string;
}

/** A program's output, or '' when it could not run or did not answer in time. */
function read(bin: string, args: string[]): Promise<string> {
  const env = { ...process.env, PATH: withToolDirs(process.env.PATH, os.homedir(), process.platform, (d) => fs.existsSync(d)) };   // tmux from Homebrew
  return new Promise((res) => { execFile(bin, args, { env, timeout: 3000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, out) => res(err ? '' : String(out ?? ''))); });
}

export async function liveHolder(sessionId: string): Promise<LiveHolder | null> {
  const all = listRunningAgents();
  const h = sessionId ? all.find((a) => a.sessionId === sessionId) : undefined;
  if (!h) return null;
  const pane = paneOfSessions(all).get(sessionId);
  const at = { name: h.name, pid: h.pid, inApp: inAppSessionIds(all).has(sessionId), ...(pane !== undefined ? { pane } : {}) };
  if (at.inApp || process.platform === 'win32') return at;
  const host = tmuxHost(h.pid, parseProcRows(await read('ps', ['-axo', 'pid=,ppid=,args='])));
  if (!host) return at;
  const target = tmuxTarget(await read('tmux', [...host.socket, 'list-panes', '-a', '-F', TMUX_PANES]), host);
  return target ? { ...at, attach: attachCommand(target, host.socket) } : at;
}

/** The same for a session found by its NAME (#491): `held` is the live one outside the App that has it. */
export async function namedHolder(held: NameEntry): Promise<LiveHolder> {
  const h = await liveHolder(held.sessionId);
  const attach = h?.pid === held.pid ? h.attach : undefined;
  return { name: held.name, pid: held.pid, inApp: false, ...(attach ? { attach } : {}) };
}
