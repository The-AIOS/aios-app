/**
 * Windows: a quit ends the App's own terminals first, or it may never end.
 *
 * node-pty keeps one thread per terminal that waits, with no limit, for the shell to exit, and joins that thread when Node
 * is torn down at the end of a quit (SetupExitCallback in its conpty.cc). A shell that outlives the window therefore holds
 * the main thread for good. What is left is an App with no window that still has the storage folder open, so the next one
 * starts without its saved order, settings or sessions, although all of it is on disk.
 *
 * Only the shells are ended, by the pid node-pty gave us. Windows then closes each console, and with it what runs in it. A
 * whole-tree kill would also take a window the person opened from a terminal, with whatever they had not saved.
 *
 * macOS and Linux are left alone: closing the terminal there hangs up the shell.
 */
import type { IPty } from 'node-pty';

type Shell = Pick<IPty, 'pid' | 'onExit'>;
const alive = new Set<Shell>();

/** Every terminal, from the moment it starts. A closed tab stays here until its shell has really gone. */
export function trackShell(p: Shell): void {
  alive.add(p);
  p.onExit(() => { alive.delete(p); });
}

/** For the end of a real quit, once the windows are gone: the page must never see its sessions end and save that. */
export function endShellsOnQuit(platform: NodeJS.Platform = process.platform, end: (pid: number) => void = (pid) => { process.kill(pid); }): void {
  if (platform !== 'win32') return;
  for (const p of alive) { try { if (p.pid > 0) end(p.pid); } catch { /* already gone */ } }
}
