/**
 * #182: a bus-started session that stops on Claude Code's folder-trust question must be noticed.
 * The rule is run here; the wiring (main's watch, the bus dead letter) is checked by reading the
 * source, because the failure was silence and only the wiring breaks it.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { isTrustPrompt, watchesForTrust, trustBlockedReason, trustRunLine, plainForTrust, trustSessionStarted } from '../core/trustPrompt';
import { typedShellFor } from '../core/spawnShell';
import { buildSpawnCmd, buildResumeCmd } from '../core/commandBus';

test('the added-directory question is recognised, however the terminal wraps it', () => {
  const screen = 'Adding a new directory: /Users/x/.aios/run/handoff-ab12\n\n  Is this a directory you\n   created or one you trust?\n\n ❯ 1. Yes\n   2. No';
  assert.equal(isTrustPrompt(screen), true);
});

test('the added-directory question as Claude Code 2.1.331 draws it (unnumbered "Yes, add it") is recognised', () => {
  /* The real byte stream of that prompt for a fresh handoff folder, words placed by cursor moves,
     choices unnumbered and "No, exit" preselected. Only the home path was changed. */
  const raw = '\x1b[2G\x1b[38;2;255;193;7m\x1b[1mAdding\x1b[9Ga\x1b[11Gnew\x1b[15Gdirectory:\x1b[22m\x1b[39m\r\r\n'
    + '\x1b[2G\x1b[1m/Users/x/.aios/run/handoff-b1c1ebf14e836bc5\x1b[22m\r\r\n'
    + "\x1b[2GThis\x1b[7Gsession\x1b[15Ghasn't\x1b[22Gworked\x1b[29Ghere\x1b[34Gbefore.\x1b[42GIs\x1b[45Gthis\x1b[50Ga\x1b[52Gdirectory\x1b[62Gyou\x1b[66Gcreated\x1b[74Gor\x1b[77Gone\r\r\n"
    + '\x1b[2Gyou\x1b[6Gtrust?\r\r\n'
    + '\x1b[2G\x1b]8;id=zaxmda;https://code.claude.com/docs/en/security\x07\x1b[38;2;153;153;153mSecurity guide\x1b[39m\x1b]8;;\x07\r\r\n'
    + '\x1b[4G\x1b[38;2;153;153;153mNo,\x1b[8Gexit\x1b[39m\r\r\n'
    + '\x1b[4G\x1b[38;2;153;153;153mYes,\x1b[9Gadd\x1b[13Git\x1b[39m\r\r\n'
    + '\x1b[2G\x1b[38;2;153;153;153mEnter\x1b[8Gto\x1b[11Gconfirm\x1b[19G·\x1b[21GEsc\x1b[25Gto\x1b[28Gcancel\x1b[39m\r\r\n'
    + '\x1b[>0q\x1b[?u\x1b]7501;?\x07\x1b[c\r\x1b[1C\x1b[3A\x1b[38;2;177;185;249m❯\x1b[4GNo, exit\r\x1b[3C\x1b[1B\x1b[39mYes, add it\r\r\n';
  const plain = plainForTrust(raw);
  assert.equal(isTrustPrompt(plain), true);
  assert.equal(/\b1\.\s*Yes\b/i.test(plain.replace(/\s+/g, ' ')), false,
    'negative control: the numbered-choice rule alone (0.16.0 to 0.17.1) missed this screen');
});

test('the working-folder question is recognised too', () => {
  assert.equal(isTrustPrompt('Do you trust the files in this folder?\n ❯ 1. Yes, proceed\n   2. No, exit'), true);
  assert.equal(isTrustPrompt('❯ 1. Yes, I trust this folder\n  2. No, exit'), true);
});

test('the shell echoing an inline task that mentions the question is not the question (review of #182)', () => {
  const echo = "claude --add-dir '/x/.aios/run/handoff-1' --name w 'Check why the App says: do you trust the files in this folder?'";
  assert.equal(isTrustPrompt(echo), false);
});

test('ordinary session output is not the question', () => {
  for (const s of ['Welcome to Claude Code', 'I trust you will like this folder layout.', 'Read /Users/x/.aios/run/handoff-1/task.md', '']) {
    assert.equal(isTrustPrompt(s), false, s);
  }
});

test('the command the bus REALLY builds is watched (it quotes every argument)', () => {
  const spawn = buildSpawnCmd('claude', 'worker', { task: 'x', taskFile: '/Users/x/.aios/run/handoff-1/aios-spawn-task-worker.md' });
  assert.match(spawn, /--add-dir/, 'precondition: a task file adds --add-dir');
  assert.equal(watchesForTrust(spawn), true, spawn);
  const resume = buildResumeCmd('claude', 'abc-123', { taskFile: '/Users/x/.aios/run/handoff-2/aios-resume-task-w.md' });
  assert.equal(watchesForTrust(resume), true, resume);
  assert.equal(watchesForTrust(buildSpawnCmd('claude', 'worker', { task: 'short' })), false, 'no task file, no --add-dir, nothing to watch');
});

test('only tabs started with --add-dir are watched', () => {
  assert.equal(watchesForTrust("claude --add-dir '/Users/x/.aios/run/handoff-1' --name w 'Read …'"), true);
  assert.equal(watchesForTrust('claude --add-dir=/tmp/x --name w'), true);
  assert.equal(watchesForTrust("claude --name w 'Start session'"), false);
  assert.equal(watchesForTrust("claude --name w 'mention --add-dirs in prose'"), false);
  assert.equal(watchesForTrust(undefined), false);
});

test('the reason names the session, what to do now, and the one-time fix', () => {
  const r = trustBlockedReason('accountant-q1');
  assert.match(r, /'accountant-q1'/);
  assert.match(r, /has not started/);
  assert.match(trustBlockedReason('accountant-q1', 'posix'), /`cd ~\/\.aios\/run && claude`/);
  assert.match(trustBlockedReason('accountant-q1', 'powershell'), /`cd ~\/\.aios\/run; if \(\$\?\) \{ claude \}`/);
});

test('the question drawn with cursor moves instead of spaces is still recognised', () => {
  const raw = '\x1b[2J\x1b[1;1HIs\x1b[1Cthis\x1b[1Ca\x1b[1Cdirectory\x1b[1Cyou\x1b[2;3Hcreated\x1b[1Cor\x1b[1Cone\x1b[1Cyou\x1b[1Ctrust?\x1b]0;claude\x07\x1b[4;1H\x1b[36m❯\x1b[39m\x1b[1C1.\x1b[1CYes\x1b[5;3H2.\x1b[1CNo';
  assert.equal(isTrustPrompt(plainForTrust(raw)), true);
  assert.equal(isTrustPrompt(raw), false, 'negative control: without stripping, the escapes hide the words');
});

test('wiring: main watches a bus tab, or one opened behind the others, started with --add-dir and leaves a dead letter, never an answer', () => {
  const main = fs.readFileSync('src/main/main.ts', 'utf8');
  const bus = fs.readFileSync('src/main/commandBus.ts', 'utf8');
  assert.match(main, /\(opts\.bus === true \|\| opts\.behind === true\) && watchesForTrust\(opts\.cmd\)/, 'only tabs nobody is looking at are watched (review of #182, #221)');
  assert.match(fs.readFileSync('renderer/app.js', 'utf8'), /ptySpawn\(\{[^}]*\bbehind: background\b/, 'the page says which tab it opens behind');
  assert.match(main, /clearTrustLetterWhenLive\(String\(opts\.name\), spawnedAt\)/, 'the dead letter is removed once the session starts');
  assert.match(main, /const live = trustSessionStarted\(aios\.listRunningAgents\(\), name, spawnedAt,/, 'cleared through the tested rule');
  assert.match(bus, /export function clearTrustBlocked/);
  assert.equal((bus.match(/'terminal', \{ name: req\.name, cmd, background: true, \.\.\.where, group: req\.group, color: req\.groupColor, bus: true \}/g) || []).length, 2, 'spawn and resume mark their tabs');
  assert.match(main, /isTrustPrompt\(plainForTrust\(/, 'the stream is stripped before matching');
  assert.match(main, /reportTrustBlocked\(/, 'a match is reported to the bus');
  assert.match(bus, /export function reportTrustBlocked/, 'the bus owns the dead letter');
  assert.match(bus, /trustBlockedReason\(/, 'the dead letter carries the reason');
  const watchBlock = main.slice(main.indexOf('const trustWatch'), main.indexOf('reportTrustBlocked(String'));
  assert.ok(watchBlock.length > 100, 'the watch block was found');
  assert.equal(/\.write\(/.test(watchBlock), false, 'the App must never answer the trust question itself');
});

test('the notice for a waiting tab is said in the person\'s language: which tab, that they answer, and how not to be asked again', () => {
  const main = fs.readFileSync('src/main/main.ts', 'utf8');
  assert.match(main, /t\('trust\.waiting', \{ name: String\(opts\.name\), command: trustRunLine\(typedShellFor\(process\.platform\)\) \}\)/);
  const said = new Set<string>();
  for (const l of ['en', 'es', 'pt-br', 'fr', 'el']) {
    const b = JSON.parse(fs.readFileSync(`src/i18n/locales/${l}.json`, 'utf8')) as Record<string, string>, x = b['trust.waiting'];
    said.add(x);
    for (const part of ['{name}', '{command}', 'Claude Code', 'Yes', '/exit', 'AIOS']) assert.ok(x.includes(part), l + ': ' + part);
    if (l !== 'en') assert.doesNotMatch(b['chat.skin.prompt.trust'] + b['chat.skin.dlg.kind.trust'], /asks whether/, l);
  }
  assert.equal(said.size, 5);
});

test('third review of #182: the letter clears only for the session that tab started, once it has really started', () => {
  const T = 1_800_000_000_000;
  const row = (name: string, startedAt: number, sessionId: string) => ({ name, startedAt, sessionId });
  const mt = (m: Record<string, number>) => (sid: string) => m[sid];
  assert.equal(trustSessionStarted([row('w', T + 1000, 's1')], 'w', T, mt({ s1: T + 9000 })), true, 'started after the tab, transcript written since');
  assert.equal(trustSessionStarted([row('w', T + 1000, 's1')], 'w', T, mt({})), false, 'no transcript yet: still on the question');
  assert.equal(trustSessionStarted([row('w', T - 3_600_000, 's0')], 'w', T, mt({ s0: T + 9000 })), false, 'another, older session of that name');
  assert.equal(trustSessionStarted([row('w', T + 1000, 's2')], 'w', T, mt({ s2: T - 86_400_000 })), false, 'a resumed session whose old transcript has not grown');
  assert.equal(trustSessionStarted([row('x', T + 1000, 's3')], 'w', T, mt({ s3: T + 9000 })), false, 'a different name');
  assert.equal(trustSessionStarted([row('w', T, 's4')], 'w', T, mt({ s4: T })), true, 'on the boundary: written the moment the tab opened counts (a >= turned > fails here)');
});

test('#195 review: the trust instruction is one line every shell the App opens can run, Windows PowerShell 5.1 included', () => {
  const line = (shell: 'posix' | 'powershell') => /run `([^`]+)`/.exec(trustBlockedReason('x', shell))?.[1] ?? '';
  assert.equal(line('powershell'), 'cd ~/.aios/run; if ($?) { claude }');
  assert.doesNotMatch(line('powershell'), /&&|\|\|/, 'PowerShell 5.1 has no && or ||: the instruction would fail to parse there');
  assert.equal(line('posix'), 'cd ~/.aios/run && claude');
  assert.equal(trustBlockedReason('x'), trustBlockedReason('x', typedShellFor(process.platform)), 'by default, the dialect of the shell the App types into');
});

test('#291: claude starts only when the cd into ~/.aios/run succeeded, in both dialects', () => {
  for (const shell of ['posix', 'powershell'] as const) {
    const cmd = trustRunLine(shell);
    assert.doesNotMatch(cmd, /cd [^;&]+;\s*claude/, `${shell}: a bare ; would start claude in whatever folder the cd left`);
    assert.doesNotMatch(cmd, /if \(cd /, `${shell}: if (cd …) is always false in PowerShell (Set-Location writes nothing), so claude would never start`);
  }
});
