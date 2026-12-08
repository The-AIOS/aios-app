/**
 * #285: a pane's env drops the session identity it inherited, and is named only by its own launch.
 * Runs the real function termEnv calls (src/core/sessionEnv.ts).
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { withSessionIdentity, launchName, INHERITED_SESSION_VARS } from '../core/sessionEnv';

const inherited = () => ({ PATH: '/usr/bin', CLAUDE_AGENT_NAME: 'outer', CLAUDE_CODE_CHILD_SESSION: '1' });

test('a plain tab (no name, no --name) starts with no agent name and no child-session marker', () => {
  const env = withSessionIdentity(inherited(), undefined, undefined);
  assert.equal('CLAUDE_AGENT_NAME' in env, false);
  assert.equal('CLAUDE_CODE_CHILD_SESSION' in env, false);
  assert.equal(env.PATH, '/usr/bin', 'nothing else is touched');
  assert.equal('CLAUDE_AGENT_NAME' in withSessionIdentity(inherited(), 'zsh', ''), false, 'an empty name is no name');
});

test("a plain shell's tab label is not a session name (New Terminal, open a terminal here, a restored terminal)", () => {
  for (const label of ['terminal', 'acme', 'aios']) {
    assert.equal('CLAUDE_AGENT_NAME' in withSessionIdentity(inherited(), undefined, label), false, label);
    assert.equal('CLAUDE_AGENT_NAME' in withSessionIdentity(inherited(), '  ', label), false, label);
  }
});

test('a named launch gets its own name, never the inherited one', () => {
  assert.equal(withSessionIdentity(inherited(), 'claude', 'accountant').CLAUDE_AGENT_NAME, 'accountant');
  assert.equal(withSessionIdentity(inherited(), "claude --name update '/aios:update'").CLAUDE_AGENT_NAME, 'update', 'the command-embedded --name is the fallback');
  assert.equal(withSessionIdentity(inherited(), 'claude --name cmd-name', 'explicit').CLAUDE_AGENT_NAME, 'explicit', 'the explicit name wins');
});

test('a launch name that is not a valid session name leaves the pane unnamed, not inherited', () => {
  const env = withSessionIdentity(inherited(), 'claude', 'two words');
  assert.equal('CLAUDE_AGENT_NAME' in env, false);
  assert.equal(launchName('claude --name "-x"'), '');
});

test('the list matches Glass (aios-glass src/core/terminalEnv.ts)', () => {
  assert.deepEqual([...INHERITED_SESSION_VARS], ['CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_AGENT_NAME']);
});
