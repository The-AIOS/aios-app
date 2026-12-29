/**
 * termEnv invariant (Glass parity — runner.ts). Every terminal the app launches
 * routes through the single pty:spawn chokepoint, whose env MUST clear the
 * inherited CLAUDE_CODE_CHILD_SESSION marker (left set, it turns OFF transcript
 * saving + the session registry → sessions come up invisible + non-resumable:
 * "Transcript saving is off — inherited CLAUDE_CODE_CHILD_SESSION marker"). Static assertion so a refactor can't silently
 * regress it (main.ts imports electron, so we assert against the source).
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';

test('INVARIANT: termEnv clears CLAUDE_CODE_CHILD_SESSION, and sets nothing about saving a session', () => {
  const src = fs.readFileSync('src/main/main.ts', 'utf8');
  assert.match(src, /function termEnv\(/, 'a termEnv() chokepoint must exist');
  const fn = /function termEnv\([\s\S]*?\n\}/.exec(src)?.[0] ?? '';
  assert.match(fn, /withSessionIdentity\(env, cmd, name\);\n\s*return env;/, 'must CLEAR the inherited session variables (sessionEnv.ts), last, on the env it returns');
  for (const f of ['src/main/main.ts', 'src/core/protectedSession.ts', 'src/core/sessionEnv.ts']) assert.doesNotMatch(fs.readFileSync(f, 'utf8').replace(/^\s*(?:\/\/|\*).*$/gm, ''), /FORCE_SESSION_PERSIST/, f + ': the operator\'s own value, if any, is left alone (aios-glass#74)');
  assert.match(src, /env:\s*held\?\.env \?\? termEnv\(opts\.cmd,\s*opts\.name\),/, 'pty:spawn must route env through termEnv and pass the name EXPLICITLY — deriving it from the command string is what let resume ship unnamed');
});

test('INVARIANT: termEnv sets CLAUDE_AGENT_NAME so the session ritual runs', () => {
  // The `spawn` wrapper exports CLAUDE_AGENT_NAME; without it a launched session has
  // no identity and skips CLAUDE.md's Session Start Ritual (agent match + context).
  const src = fs.readFileSync('src/main/main.ts', 'utf8');
  const core = fs.readFileSync('src/core/sessionEnv.ts', 'utf8');
  assert.match(core, /env\.CLAUDE_AGENT_NAME\s*=/, 'must set CLAUDE_AGENT_NAME for named sessions');
  assert.match(core, /--name/, 'the command-embedded fallback must remain for callers that spell --name themselves');
  // the name is a PARAMETER now. Regex-over-the-command was the whole bug — a path
  // that never spells --name (every resume) came up unnamed with nothing reporting it.
  assert.match(src, /function termEnv\(cmd\?: string, name\?: string\)/, 'termEnv must accept the name explicitly, not only recover it from the command');
  assert.match(core, /const explicit = \(name \|\| ''\)/, 'the explicit name must take precedence over the command-derived fallback');
});

test('INVARIANT: every renderer pane passes its name to ptySpawn', () => {
  // The pane already knew its name for the tab; it just never reached the pty env.
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  assert.match(app, /ptySpawn\(\{[^}]*name[^}]*\}\)/, 'createPane must forward `name` to ptySpawn');
});

test('INVARIANT: a session launched with no task still gets a ritual bootstrap prompt', () => {
  // A bare `claude --name X` sits idle and never runs the ritual; the wrapper always
  // passes a bootstrap. Renderer + command bus must both supply one.
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  assert.match(app, /RITUAL_BOOTSTRAP/, 'renderer must pass a bootstrap prompt when no task is given');
  const bus = fs.readFileSync('src/main/commandBus.ts', 'utf8');
  assert.match(bus, /req\.task \|\| 'Start session'/, 'the bus must bootstrap a task-less spawn');
});

test('INVARIANT: paste is never hand-rolled — one write, bracketed', () => {
  // A custom Cmd+V handler pasted twice: returning false from attachCustomKeyEventHandler
  // stops xterm's KEY handling but not the native `paste` event it also listens for. It also
  // bypassed bracketed paste, so multi-line pastes submitted line by line.
  const app = fs.readFileSync('renderer/app.js', 'utf8');
  assert.doesNotMatch(app, /k === 'v'\s*\)\s*\{[^}]*ptyWrite/, 'Cmd+V must not write the clipboard itself');
  assert.match(app, /k === 'c'/, "Cmd+C must stay — xterm has no native copy for a terminal selection");
});
