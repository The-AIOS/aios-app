/**
 * A folder the operator typed, read the same way everywhere (#208): `~`, `~/x` and, on Windows, `~\x` mean the
 * home folder; anything else is resolved as given. Setup's folder (planSetupCwd), the framework root
 * (frameworkRoot) and the path Settings stores all go through this, so `~/dev/aios` is one folder to all three.
 * Pure: the home folder and the platform come in.
 */
import * as path from 'path';

export function expandHome(typed: string, home: string, platform: NodeJS.Platform = process.platform): string {
  const P = platform === 'win32' ? path.win32 : path.posix;
  const s = String(typed ?? '').trim();
  if (s === '~') return home;
  if (s.startsWith('~/') || (platform === 'win32' && s.startsWith('~\\'))) return P.join(home, s.slice(2));
  return P.resolve(s);
}

/** The framework's own repository, by any spelling git writes for it (https, ssh, scp-like; `.git` optional). */
export function isFrameworkRemote(url: string): boolean {
  return /^(?:https:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)github\.com[/:]the-aios\/aios(?:\.git)?\/?$/i.test(String(url ?? '').trim());
}

/** The `origin` URL in a `.git/config` text, or ''. */
export function originUrl(gitConfig: string): string {
  const m = /\[remote\s+"origin"\]([^[]*)/.exec(String(gitConfig ?? ''));
  const u = m ? /^\s*url\s*=\s*(\S+)\s*$/m.exec(m[1]) : null;
  return u ? u[1] : '';
}
