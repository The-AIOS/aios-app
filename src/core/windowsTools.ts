/**
 * Windows' own tools by their full path under %SystemRoot%, never by name. A bare name is searched for, and libuv
 * looks in the App's working folder before the system folders, so a `where.exe` or `powershell.exe` left there would
 * run in their place. The bare name only when the environment names no SystemRoot.
 */
import { windowsPowerShell } from './updateSignature';

export { windowsPowerShell };

function systemRoot(env: NodeJS.ProcessEnv): string | undefined {
  const root = Object.entries(env).find(([k, v]) => k.toUpperCase() === 'SYSTEMROOT' && v)?.[1];
  return root ? root.replace(/[\\/]+$/, '') : undefined;
}

/** `where.exe`, Windows' PATH lookup, under %SystemRoot%\System32. */
export function windowsWhere(env: NodeJS.ProcessEnv): string {
  const root = systemRoot(env);
  return root ? `${root}\\System32\\where.exe` : 'where.exe';
}
