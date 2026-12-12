/**
 * #200: runs the framework's shared star check for What's New (see core/starAsk). The renderer only asks; main runs the
 * script, remembers the verdict it got, and stars, declines or opens only what that verdict named.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { shell } from 'electron';
import { frameworkRoot } from './aios';
import { withToolDirs } from './toolPath';
import { windowsPowerShell } from '../core/windowsTools';
import { parseStarAnswer, parseStarResult, starAskFor, starArgs, type StarAction, type StarAsk } from '../core/starAsk';

let last: StarAsk = { kind: 'none' };

function script(root: string): string | null {
  const f = path.join(root, 'hooks', 'pipeline', process.platform === 'win32' ? 'aios-star-check.ps1' : 'aios-star-check');
  return fs.existsSync(f) ? f : null;
}

/** What the script printed, or null when it could not run. Its exit code is not the verdict; `--star` exits 1 on a failure. */
function run(action: StarAction, timeout: number): Promise<string | null> {
  const root = frameworkRoot();
  const file = root ? script(root) : null;
  if (!root || !file) return Promise.resolve(null);
  const args = starArgs(action, process.platform);
  /* The framework's own scripts are unsigned, as runScript says; the App's two setup scripts are the signed ones. */
  const [bin, argv] = process.platform === 'win32'
    ? [windowsPowerShell(process.env), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file, ...args]]
    : ['bash', [file, ...args]];
  const env = {
    ...process.env,
    /* The decline and link-shown records live in THIS framework's tracker, wherever the framework is. */
    AIOS_TRACKER: path.join(root, '.aios-update'),
    /* `gh` from Homebrew is on a login shell's PATH, not the one a Finder launch inherits (toolPath). */
    ...(process.platform === 'win32' ? {} : { PATH: withToolDirs(process.env.PATH, os.homedir(), process.platform, (d) => fs.existsSync(d)) }),
  };
  return new Promise((res) => {
    execFile(bin, argv, { env, timeout, windowsHide: true }, (err, out) => {
      const text = String(out ?? '');
      res(err && !text ? null : text);
    });
  });
}

/** The verdict for What's New, as what to show. Anything but a clean `unstarred` or `link` shows nothing. */
export async function starCheck(): Promise<StarAsk> {
  last = starAskFor(parseStarAnswer(await run({ check: true }, 30_000)));
  return last;
}

/** Yes: star each repo the last `unstarred` verdict named, and report what the script confirmed. */
export async function starRepos(): Promise<{ starred: string[]; failed: string[] } | null> {
  if (last.kind !== 'ask') return null;
  const repos = last.repos;
  last = { kind: 'none' };
  let out = '';
  for (const r of repos) out += (await run({ star: r }, 20_000)) ?? '';
  return parseStarResult(out, repos);
}

/** No: the decline, recorded by the script in `.aios-update`, so it travels with the vault. */
export async function starDecline(): Promise<boolean> {
  if (last.kind === 'none') return false;
  last = { kind: 'none' };
  return (await run({ decline: true }, 15_000)) !== null;
}

/** The `link` verdict was shown: recorded once, so it is not shown again. */
export async function starShown(): Promise<boolean> {
  if (last.kind !== 'link') return false;
  return (await run({ shown: true }, 15_000)) !== null;
}

/** Open the App repo's page from the last `link` verdict, in the default browser. */
export async function starOpen(): Promise<boolean> {
  if (last.kind !== 'link' || !last.urls[0]) return false;
  await shell.openExternal(last.urls[0]);
  return true;
}
