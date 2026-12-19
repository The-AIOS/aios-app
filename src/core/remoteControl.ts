/**
 * #288: a `/remote-control` send is settled by the target's registry entry, not by its transcript.
 *
 * The framework's rc-reconnect writes `/remote-control` for a session whose registry entry
 * (~/.claude/sessions/<pid>.json) has lost its `bridgeSessionId`, and a busy target can hold that
 * request for many minutes. Two things follow, and the registry answers both:
 *
 * - Before it is typed: a target that shows a `bridgeSessionId` again already has Remote Control
 *   (another request or the operator reconnected it). Typing the bare command into it would open the
 *   Remote Control panel and leave the session waiting on "Continue", so the request is done
 *   without typing.
 * - After it is typed: from Claude Code 2.1.347 the command writes no `local_command` record into
 *   the transcript, so a transcript count never moves and the send ended as a false dead letter
 *   30 min later. A `bridgeSessionId` in the registry after the typing is the proof it worked.
 *
 * Only for the bare `/remote-control` (or its alias `/rc`), which is what rc-reconnect sends. With text
 * after it (from Claude Code 2.1.347 that text is a message to Claude), a send is typed and verified by
 * its transcript like any other: an attachment that predates the typing proves nothing about it. Every
 * other send is verified as before.
 */

/** Whether a prompt is Claude Code's `/remote-control` command (or `/rc`), with or without an argument. */
export const isRemoteControlSend = (prompt: string): boolean => /^\s*\/(?:remote-control|rc)(?:\s|$)/.test(prompt);

/** The bare command, with nothing after it: the only form that is done untyped when Remote Control is attached. */
export const isBareRemoteControl = (prompt: string): boolean => /^\s*\/(?:remote-control|rc)\s*$/.test(prompt);

/** What the registry settles for one send: nothing, done before typing, or delivered after it. */
export type RemoteControlSettle = 'none' | 'satisfied' | 'delivered';

/**
 * `typed`: the send has been typed at least once. `bridged`: the target's registry entry holds a
 * `bridgeSessionId` now (undefined when there is no live target, which settles nothing).
 */
export function remoteControlSettle(prompt: string, typed: boolean, bridged: boolean | undefined): RemoteControlSettle {
  if (!isBareRemoteControl(prompt) || bridged !== true) return 'none';
  return typed ? 'delivered' : 'satisfied';
}
