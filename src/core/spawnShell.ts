/**
 * The syntax of the shell a Glass terminal runs, for the command lines Glass TYPES into it. Pure:
 * no vscode, no fs.
 *
 * Glass types `spawn …` and `claude …` into a fresh integrated terminal. On macOS and Linux that is
 * zsh or bash, and the `spawn` there is the function install-wrappers.sh writes, which takes GNU
 * flags (`--model x`). On Windows it is PowerShell, and the `spawn` there is the function
 * install-wrappers.ps1 writes, an advanced function whose parameters are `-Model`, `-Effort`,
 * `-Advisor`, `-AddDir` and `-InheritModel`. PowerShell does not read `--model` as a parameter: in
 * command mode a word that starts with two dashes is a plain string, so `spawn --model x worker
 * 'task'` binds `--model` to -Name, `x` to -Task, and refuses the rest ("A positional parameter
 * cannot be found that accepts argument …"): the worker is never started. Quoting differs too: POSIX
 * escapes a quote inside single quotes as '\'' and PowerShell as '', and PowerShell also ends a
 * single-quoted string at a typographic quote (U+2018 to U+201B), so a task holding "don't" or
 * "don’t" was split into several arguments.
 *
 * The App never meets this: it starts `claude` directly, with flags the binary takes on every
 * platform. Glass goes through the operator's `spawn` wrapper, so it must speak the wrapper's
 * dialect. The Windows answer is PowerShell, the same assumption bus/wrapperCaps makes when it reads
 * the PowerShell profiles for the wrapper, unless the terminal's own shell is a POSIX one: a Windows
 * editor whose default terminal is Git Bash runs bash, which reads 'don''t' as `dont` (aios-glass#62).
 */

export type TypedShell = 'posix' | 'powershell';

/** The shells that read POSIX quoting, by their program name (Git Bash's bash.exe and git-bash.exe among them). */
const POSIX_SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'git-bash']);

/** WSL's launchers: `System32\bash.exe` and `wsl.exe` start a Linux shell, where a Windows path and a Windows `claude`
 *  mean nothing. Not a POSIX shell Glass types for: a Windows terminal running one is treated like any unknown shell. */
export function isWslLauncher(shellPath: string | undefined): boolean {
  const p = String(shellPath ?? '').replace(/\//g, '\\').toLowerCase();
  return /\\system32\\bash\.exe$/.test(p) || /(^|\\)wsl(\.exe)?$/.test(p);
}

/**
 * Which dialect a Glass terminal speaks: POSIX on macOS and Linux; on Windows PowerShell, unless
 * `shellPath`, the terminal's own shell (the editor's default profile), is a POSIX one such as Git
 * Bash. With no shell named, the platform decides, as it always has (the App starts its own shell).
 */
export function typedShellFor(platform: NodeJS.Platform, shellPath?: string): TypedShell {
  if (platform !== 'win32') return 'posix';
  if (isWslLauncher(shellPath)) return 'powershell';
  const prog = String(shellPath ?? '').split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, '');
  return POSIX_SHELLS.has(prog) ? 'posix' : 'powershell';
}

/**
 * Would the shell hand this word to a NATIVE program (claude.exe, an npm `.cmd` shim) as more than
 * one argument, or changed? Such a word is sent by file instead (aios-glass#62).
 *
 * PowerShell: Windows PowerShell 5.1, and pwsh 7.3+ when the target is a `.cmd`, build the command
 * line by wrapping a word that holds a space in double quotes WITHOUT escaping a `"` inside it, so
 * the program splits the word there; and a trailing backslash escapes the closing quote.
 * An npm `.cmd` is also read by cmd.exe, which expands a `%VAR%` inside quotes too, and acts on `&`, `|`, `<`,
 * `>` and `^` in a word PowerShell left bare because it holds no space.
 *
 * A POSIX shell on Windows (Git Bash): the MSYS runtime escapes a `"` as `\"` on the command line it
 * builds, which cmd.exe does not read as an escape. When `claude` is npm's `claude.cmd`, cmd.exe runs
 * it, so after such a quote a `&`, `|`, `<`, `>` or `^` can act and a `%VAR%` or `!VAR!` expands
 * (from the review; the Windows lane binds it live). Pass `platform` to apply it; elsewhere a POSIX
 * shell passes any word intact.
 */
export function splitsAsNativeArg(s: string, shell: TypedShell, platform?: NodeJS.Platform): boolean {
  if (shell === 'powershell') return /["%]|\\$/.test(s) || (!s.includes(' ') && /[&|<>^]/.test(s));
  return platform === 'win32' && /["%&|<>^!]/.test(s);
}

/** The `spawn` wrapper options Glass may type, and their PowerShell parameter names. */
const PS_PARAM = {
  model: 'Model',
  effort: 'Effort',
  advisor: 'Advisor',
  'add-dir': 'AddDir',
  'inherit-model': 'InheritModel',
} as const;

export type SpawnOption = keyof typeof PS_PARAM;

/** The options a typed `spawn` may carry, for the tests that hold them to the real installers. */
export const SPAWN_OPTIONS = Object.keys(PS_PARAM) as SpawnOption[];

/** An option of the `spawn` wrapper as the shell's wrapper declares it: `--model` or `-Model`. */
export function spawnOption(opt: SpawnOption, shell: TypedShell): string {
  return shell === 'powershell' ? `-${PS_PARAM[opt]}` : `--${opt}`;
}

/** PowerShell ends a single-quoted string at any of these, and reads two in a row as one. */
const PS_SINGLE_QUOTES = /['‘’‚‛]/g;

/** One word in single quotes, safe to type into that shell whatever it holds (no newlines). */
export function quoteFor(s: string, shell: TypedShell): string {
  return shell === 'powershell'
    ? `'${s.replace(PS_SINGLE_QUOTES, (q) => q + q)}'`
    : `'${s.replace(/'/g, `'\\''`)}'`;
}
