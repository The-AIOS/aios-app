/**
 * The session identity every pane's environment carries (#285). Pure, so a test can run it; termEnv
 * (src/main/main.ts) calls it for every terminal the App opens.
 *
 * An App started from inside a Claude Code session inherits that session's variables. Two of them change
 * a `claude` started in a pane:
 *
 *   - CLAUDE_CODE_CHILD_SESSION: the session runs as a child of the outer one. It keeps no transcript and
 *     no session registry entry, so it comes up invisible and cannot be resumed.
 *   - CLAUDE_AGENT_NAME: `whoami`'s fallback, so a session started without `--name` would answer with the
 *     outer session's name and take its role.
 *
 * Both are removed, then CLAUDE_AGENT_NAME is set again only from the launch's own name. Same list as
 * Glass (aios-glass src/core/terminalEnv.ts, INHERITED_SESSION_VARS).
 */
export const INHERITED_SESSION_VARS = ['CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_AGENT_NAME'] as const;

/**
 * The launch's own session name: the caller's explicit `name` first, else a `--name` the command spells
 * itself (rituals, agents, the command bus). '' when neither names a valid session, and '' for a launch
 * that runs no command: a plain shell (New Terminal, "open a terminal here", a restored terminal) passes
 * its tab label as `name`, and a label is not a session name. A `claude` typed there starts unnamed.
 *
 * The name arrives EXPLICITLY from the caller. It used to be recovered by regex from the command string
 * only, and that is how resume shipped unnamed for months: `claude --resume` spells no `--name`, so the
 * regex found nothing and said nothing. The command-embedded form is the fallback, not the mechanism.
 */
export function launchName(cmd?: string, name?: string): string {
  if (!(cmd || '').trim()) return '';
  const explicit = (name || '').trim();
  const m = /--name\s+("[^"]+"|'[^']+'|\S+)/.exec(cmd || '');
  const derived = m ? m[1].replace(/^["']|["']$/g, '') : '';
  const chosen = explicit || derived;
  return chosen && /^[a-z0-9][a-z0-9-]*$/i.test(chosen) ? chosen : '';
}

/** Removes the inherited session variables from `env`, then names the session from the launch alone. */
export function withSessionIdentity(env: Record<string, string>, cmd?: string, name?: string): Record<string, string> {
  for (const k of INHERITED_SESSION_VARS) delete env[k];
  const chosen = launchName(cmd, name);
  if (chosen) env.CLAUDE_AGENT_NAME = chosen;
  return env;
}
