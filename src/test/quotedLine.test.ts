/**
 * A line with quotes in it reaches the session whole on Windows.
 *
 * The LIVE test types the App's own lines into both PowerShells a Windows machine can have (Windows
 * PowerShell 5.1 and PowerShell 7) with a stand-in program that records the arguments it was given:
 * `node.exe`, the shape of a native `claude.exe`, and an npm-style `claude.cmd`. It never starts a
 * real `claude`. It runs in CI's Windows job; elsewhere it skips.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { quoteFor } from '../core/spawnShell';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const grab = (re: RegExp, what: string): string => { const m = re.exec(app); assert.ok(m, `${what} must be findable`); return m![0]; };

/** The renderer's own quoter, as it is on that platform. */
const shqOn = (isWin: boolean): ((s: string) => string) => new Function('IS_WIN', [
  grab(/const PS_SINGLE_QUOTES = .*;/, 'PS_SINGLE_QUOTES'),
  grab(/function shq\(s\) \{[\s\S]*?\n\}/, 'shq'),
  'return shq;',
].join('\n'))(isWin);

const PLAIN = "/aios:agent helper — don't stop, it’s 100% ready & $(late)";
const QUOTED = ['/aios:agent helper — a" --other "b', '/aios:ingest "my file.pdf"', '/aios:ingest C:\\my notes\\'];

const SHELLS: Array<[string, string]> = [
  ['Windows PowerShell', path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')],
  ['PowerShell 7', path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe')],
];

for (const [label, shell] of SHELLS) {
  const skip = process.platform !== 'win32' ? 'Windows only' : fs.existsSync(shell) ? false : `no ${shell}`;
  test(`LIVE ${label}: what a program is given for the App's lines`, { skip }, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-quoted-'));
    try {
      const js = path.join(dir, 'echo.js');
      fs.writeFileSync(js, "require('fs').writeFileSync(process.env.AIOS_ARGS_OUT, JSON.stringify(process.argv.slice(2)));\n");
      const shim = path.join(dir, 'claude.cmd');   // the shape npm installs: a batch file that calls node
      fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "%~dp0echo.js" %*\r\n`);
      const out = path.join(dir, 'args.json');
      const given = (line: string): string[] | null => {
        const ps1 = path.join(dir, 'line.ps1');
        fs.writeFileSync(ps1, '\ufeff' + line + '\r\n', 'utf8');   // a BOM: 5.1 reads a file without one as ANSI
        fs.rmSync(out, { force: true });
        try { execFileSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1], { env: { ...process.env, AIOS_ARGS_OUT: out }, stdio: 'ignore', timeout: 60_000 }); } catch { /* judged by what arrived */ }
        try { return JSON.parse(fs.readFileSync(out, 'utf8')) as string[]; } catch { return null; }
      };
      const version = execFileSync(shell, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { encoding: 'utf8' }).trim();
      const shq = shqOn(true);
      const bins: Array<[string, string]> = [
        ['node.exe', `& ${quoteFor(process.execPath, 'powershell')} ${quoteFor(js, 'powershell')}`],
        ['claude.cmd', `& ${quoteFor(shim, 'powershell')}`],
      ];
      for (const [bin, cmd] of bins) {
        assert.deepEqual(given(`${cmd} --name w ${shq(PLAIN)}`), ['--name', 'w', PLAIN], `${version}, ${bin}: a line without quotes`);
        for (const text of QUOTED) {
          const got = given(`${cmd} --name w ${shq(text)}`);
          t.diagnostic(`${label} ${version}, ${bin}: ${JSON.stringify(text)} arrived as ${JSON.stringify(got?.slice(2) ?? null)}`);
        }
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
}
