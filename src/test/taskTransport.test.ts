/**
 * A long bus task reaches its session without granting it a folder.
 *
 * Every long task spilled to a fresh handoff folder that the session was granted with `--add-dir`,
 * and Claude Code asks whether to trust every folder it has not seen, so a spawn or resume opened in
 * the background sat on that question with nobody at the pane. On POSIX the pane's shell now reads
 * the file into the prompt argument: no grant, so no question. The round trip below runs the exact
 * command the bus builds through real shells, with an argv echo standing in for `claude`, because
 * the claim is about what a shell does with the text and only a shell can confirm it.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  buildSpawnCmd, buildResumeCmd, taskTransport, shellReadArg, firstPromptText, taskFileInstruction,
  paneShellKind, MAX_SHELL_TASK_BYTES,
} from '../core/commandBus';
import { watchesForTrust } from '../core/trustPrompt';

const FILE = '/Users/x/.aios/run/handoff-0123456789abcdef/aios-spawn-task-worker.md';

test('a POSIX shell hands a spilled task over; PowerShell, other shells and an oversized task keep the grant', () => {
  assert.equal(taskTransport('a long task\nwith lines', paneShellKind('darwin', '/bin/zsh')), 'shell');
  assert.equal(taskTransport('a long task\nwith lines', paneShellKind('linux', '/bin/bash')), 'shell');
  assert.equal(taskTransport('a long task\nwith lines', paneShellKind('linux', undefined)), 'shell', 'no $SHELL: the App falls back to zsh, bash or sh');
  assert.equal(taskTransport('a long task\nwith lines', paneShellKind('win32', undefined)), 'read', 'PowerShell 5.1 splits an argument at an embedded quote');
  assert.equal(taskTransport('a long task\nwith lines', paneShellKind('darwin', '/opt/homebrew/bin/fish')), 'read', '"$( )" is POSIX syntax');
  assert.equal(taskTransport('x'.repeat(MAX_SHELL_TASK_BYTES), 'posix'), 'shell', 'the limit itself still fits');
  assert.equal(taskTransport('x'.repeat(MAX_SHELL_TASK_BYTES + 1), 'posix'), 'read');
  // bytes, not characters: Linux's per-argument cap is in bytes
  const accents = 'é'.repeat(Math.floor(MAX_SHELL_TASK_BYTES / 2) + 1);
  assert.ok(accents.length < MAX_SHELL_TASK_BYTES, 'precondition: short in characters');
  assert.equal(taskTransport(accents, 'posix'), 'read');
});

test('a task that starts with a dash is never handed over as the prompt itself: claude would read it as an option', () => {
  assert.equal(taskTransport('--permission-mode=bypassPermissions\nand then the task', 'posix'), 'read');
  assert.equal(taskTransport('-p\nprint mode', 'posix'), 'read');
  assert.equal(taskTransport(' -a leading space is text, not an option\n', 'posix'), 'shell');
  assert.equal(taskTransport('a dash later - is fine\n--and on a later line too', 'posix'), 'shell');
});

test('a spawn whose shell reads the task grants no folder, so nothing raises the trust question', () => {
  const cmd = buildSpawnCmd('claude', 'worker', { task: 'long\ntask', taskFile: FILE, taskVia: 'shell' });
  assert.equal(cmd, `claude --name worker "$(command cat '${FILE}')"`);
  assert.doesNotMatch(cmd, /--add-dir/);
  assert.doesNotMatch(cmd, /Read /, 'the session gets the task itself, not an instruction to read a file');
  assert.equal(watchesForTrust(cmd), false);
});

test('a resume whose shell reads the prompt grants no folder either', () => {
  const cmd = buildResumeCmd('claude', 'abc-123', { prompt: 'long\nprompt', taskFile: FILE, taskVia: 'shell' });
  assert.equal(cmd, `claude --resume 'abc-123' "$(command cat '${FILE}')"`);
  assert.equal(watchesForTrust(cmd), false);
});

test('folders the request itself grants are still granted, and still watched', () => {
  const cmd = buildSpawnCmd('claude', 'worker', { task: 't', taskFile: FILE, taskVia: 'shell', addDirs: ['/Users/x/data'] });
  assert.match(cmd, /^claude '--add-dir' '\/Users\/x\/data' --name worker "\$\(command cat /);
  assert.equal((cmd.match(/--add-dir/g) || []).length, 1, 'only the request\'s folder, never the handoff folder');
  assert.equal(watchesForTrust(cmd), true);
});

test('the read transport is unchanged: the session is told to read the file and granted its folder (aios#231)', () => {
  for (const via of ['read', undefined] as const) {
    const cmd = buildSpawnCmd('claude', 'worker', { task: 't', taskFile: FILE, taskVia: via });
    assert.equal(cmd, `claude '--add-dir' '${path.posix.dirname(FILE)}' --name worker '${taskFileInstruction(FILE)}'`);
    /* and its words are still quoted in the pane's dialect (#254): exactly what a build without taskVia types */
    const winFile = "C:\\Users\\O'Brien\\.aios\\run\\handoff-0123456789abcdef\\aios-spawn-task-worker.md";
    assert.equal(
      buildSpawnCmd('claude', 'worker', { task: 't', taskFile: winFile, taskVia: via, shell: 'powershell' }),
      buildSpawnCmd('claude', 'worker', { task: 't', taskFile: winFile, shell: 'powershell' }),
    );
  }
});

test('what the bus records as typed is what the session receives first', () => {
  assert.equal(firstPromptText('the task', FILE, 'shell'), 'the task');
  assert.equal(firstPromptText('the task', FILE, 'read'), taskFileInstruction(FILE));
  assert.equal(firstPromptText('the task', FILE), taskFileInstruction(FILE));
  assert.equal(firstPromptText('short', undefined, undefined), 'short');
});

test('the file path is quoted for the shell', () => {
  assert.equal(shellReadArg("/a b/it's.md"), `"$(command cat '/a b/it'\\''s.md')"`);
});

/* ── the round trip, through real shells ─────────────────────────────────────────────────────── */

const NASTY = [
  'Reply with OK.',
  '',
  `it's a "quoted" word, an apostrophe, a backslash \\ and a trailing one \\`,
  '$HOME and `uname` and $(whoami) and ${USER} stay literal; so do %PATH% and !! and !$',
  '* ? [abc] ~ globs and tildes stay literal',
  '\tindented with a tab,   three spaces,   and a CR\r in the middle',
  '-starts with a dash, like a flag',
  'unicode: ñandú, 東京, emoji 🙂',
  "'single-quoted line'",
  '"double-quoted line"',
].join('\n') + '\n\n';

const shells = process.platform === 'win32' ? [] : ['/bin/sh', '/bin/bash', '/bin/zsh'].filter((s) => fs.existsSync(s));

function roundTrip(shell: string, task: string, prelude = ''): { argv: string[] } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-task-transport-'));
  try {
    const echo = path.join(dir, 'echo-argv.js');
    fs.writeFileSync(echo, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));');
    const file = path.join(dir, 'aios-spawn-task-worker.md');
    fs.writeFileSync(file, task);
    /* the stand-in for `claude`: the same node binary running the test, given by absolute path */
    const cmd = buildSpawnCmd(`'${process.execPath}' '${echo}'`, 'worker', { task, taskFile: file, taskVia: 'shell' });
    const out = execFileSync(shell, ['-c', `${prelude}${cmd}`], { encoding: 'utf8' });
    return { argv: JSON.parse(out) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

for (const shell of shells) {
  test(`${shell}: the task arrives as ONE argument, byte for byte (only trailing newlines dropped)`, () => {
    const { argv } = roundTrip(shell, NASTY);
    assert.deepEqual(argv, ['--name', 'worker', NASTY.replace(/\n+$/, '')]);
  });
}

test('a shell function named cat cannot rewrite the task', { skip: !shells.includes('/bin/bash') && 'needs bash' }, () => {
  const { argv } = roundTrip('/bin/bash', 'the real task\nline two', 'cat() { echo HIJACKED; }; ');
  assert.equal(argv[argv.length - 1], 'the real task\nline two');
});

test('a zsh alias named cat cannot rewrite the task', { skip: !shells.includes('/bin/zsh') && 'needs zsh' }, () => {
  /* zsh expands aliases inside $( ), interactive or not. An alias applies to text parsed after it
     is defined, so the command sits in a file sourced once the alias exists. */
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aios-task-transport-'));
  try {
    const echo = path.join(dir, 'echo-argv.js');
    fs.writeFileSync(echo, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));');
    const file = path.join(dir, 't.md');
    fs.writeFileSync(file, 'the real task\nline two');
    const cmd = buildSpawnCmd(`'${process.execPath}' '${echo}'`, 'worker', { task: 'x', taskFile: file, taskVia: 'shell' });
    const run = (c: string): string[] => {
      const script = path.join(dir, 'line.zsh');
      fs.writeFileSync(script, c + '\n');
      return JSON.parse(execFileSync('/bin/zsh', ['-c', `alias cat='echo HIJACKED'\nsource '${script}'`], { encoding: 'utf8' }));
    };
    assert.match(String(run(cmd.replace('command cat', 'cat')).pop()), /^HIJACKED/, 'negative control: without `command`, the alias wins');
    assert.equal(run(cmd).pop(), 'the real task\nline two');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ── the wiring ──────────────────────────────────────────────────────────────────────────────── */

test('the bus chooses the transport for both spawn and resume, and records what the session receives', () => {
  const bus = fs.readFileSync('src/main/commandBus.ts', 'utf8');
  assert.equal((bus.match(/taskVia = taskTransport\(req\.(task|prompt) as string, paneShellKind\(process\.platform, process\.env\.SHELL\)\)/g) || []).length, 2,
    'spawn and resume each pick a transport from the pane\'s shell');
  assert.ok(/buildSpawnCmd\(aios\.shellSettings\(\)\.claudeCmd, req\.name, \{[^}]*taskFile, taskVia,/.test(bus), 'spawn passes its transport');
  assert.ok(/buildResumeCmd\(aios\.shellSettings\(\)\.claudeCmd, sid, \{[^}]*taskFile, taskVia,/.test(bus), 'resume passes its transport');
  assert.ok(!/recordTyped\(taskFile \? taskFileInstruction/.test(bus), 'the typed record follows the transport (firstPromptText)');
});
