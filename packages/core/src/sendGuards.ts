/**
 * The guards a surface checks right before it types a bus message into a session.
 *
 * `sendQueue` decides whether a target is deliverable (idle, or running a shell command) and what
 * a verification miss means. Around that, the App asks three more things at the moment of typing,
 * and Glass asked none of them: it looked at the status and typed. A message could land in the
 * middle of a draft the operator was writing, inside one of the session's background subagents,
 * or a second time after the first copy had arrived late.
 *
 *   1. landedBeforeRetype   has the earlier type already arrived? (before every re-type)
 *   2. mustWaitForBox       does its prompt box hold text that was not sent?
 *   3. the subagent guard   is a background subagent still running? (module `subagentGate`)
 *
 * The second needs the screen, read by `promptBox`. A surface whose sessions run in an editor's
 * terminals cannot always see it: `operatorAtTerminal` is what it asks then; it protects less,
 * and says where.
 * Pure: each surface supplies what it can observe.
 */
import { verifyVerdict } from './sendQueue';

/**
 * Re-type, or has the earlier type already landed? Asked right before EVERY re-type.
 *
 * 26 Oct 2026, measured: a send went to a session that turned busy during verification. The
 * verdict was 'wait', the loop held until the target was idle again, and then typed the message a
 * second time, because the late-arrival check ran only once the attempts were spent. By then the
 * first copy was in the transcript: the operator got the same message twice, 33 s apart, and the
 * App's own counter logged DUPLICATE DELIVERY. A busy target finishes its turn and writes the text
 * it was given; the only safe moment to decide on a re-type is after re-reading.
 *
 * It changes no decision table, only WHEN a surface re-reads before it types again.
 */
export function landedBeforeRetype(typedOnce: boolean, before: number, now: number): boolean {
  return typedOnce && verifyVerdict(before, now) !== 'pending';
}

/**
 * #81 (an operator saw sessions "jump in" while typing). Is the operator writing in the target's
 * pane? The renderer reports its own keystrokes: composing = keys since the last Enter / Ctrl-C; `at` = the last key. A bus message is never typed into a draft (it lands inside it), so
 * the bus treats a composing target like a busy one: it holds, through its own budgets and
 * readiness checks, and never types from anywhere else.
 */
export const COMPOSE_QUIET_MS = 8000;
/** A draft with no key for this long is abandoned, not being written: a lone Esc, Shift-Tab or a digit
 *  answering a prompt leaves "composing" set with no Enter to clear it, and at 30 min (or never, in the
 *  pane) that held a session's messages for up to the queue's 24 h ceiling, silently. 3 min covers a
 *  real pause mid-sentence. A `send` does not use this limit: it waits for the box (mustWaitForBox). */
export const COMPOSE_STALE_MS = 3 * 60 * 1000;
export function operatorComposing(rec: { composing: boolean; at: number } | undefined, now: number, staleMs: number = COMPOSE_STALE_MS): boolean {
  return !!rec && ((rec.composing && now - rec.at < staleMs) || now - rec.at < COMPOSE_QUIET_MS);
}

/**
 * What the session's prompt box holds, as the surface reads it on its screen. `text`: something that was not sent. `empty`:
 * nothing, or only Claude Code's own grey suggestion. `unknown`: the box is not on screen, or cannot be read.
 */
export type PromptBox = 'empty' | 'text' | 'unknown';

/**
 * Must a bus message wait before it is typed into this session? While the box holds text that was not sent it waits, however
 * long ago the last key was: nothing is typed onto that text, and nothing moves it out of the way. The queue's ceiling is the
 * only end to the wait, and past it the message comes back as not delivered. A key in the last few seconds is a wait too: the
 * box may be about to hold something. When the box cannot be read, the keys decide: `keysSinceSend` says something was typed
 * after the last Enter or Ctrl-C.
 */
export function mustWaitForBox(s: { box: PromptBox; keysSinceSend: boolean; sinceKeyMs: number }): boolean {
  if (s.sinceKeyMs < COMPOSE_QUIET_MS) return true;
  return s.box === 'text' || (s.box === 'unknown' && s.keysSinceSend);
}

/**
 * The nearest guard for a surface that cannot see keystrokes.
 *
 * `operatorComposing` needs to know that keys were pressed, and when. A terminal hosted by an
 * editor does not say: the editor's extension API tells which terminal is the active one and
 * whether the window has focus, never what is being typed into it, nor that a draft sits in the
 * box. So this asks the nearest thing: is the operator AT that terminal (it is the active
 * terminal of a focused window)?
 *
 *   · While the operator is there, the message waits, up to `staleMs`, counted from when this
 *     guard first found the operator there (`holdSince`: pass back what is returned, on every
 *     look, including looks where something else is holding the message). If a look finds the
 *     operator gone, the count starts again at the next visit.
 *   · When the operator is not there, the message goes.
 *
 * WHICH CAP. `COMPOSE_STALE_MS` (three minutes).
 *
 * WHAT IT DOES NOT PROTECT:
 *   · a draft the operator LEFT in the box. The App reads the box (mustWaitForBox) and waits for
 *     it to be empty, wherever the focus goes. Here, the operator writes half a
 *     prompt, switches to another tab to copy something, and the message is typed onto the draft
 *     at once.
 *   · a draft being written when the cap runs out. This cap counts from when the operator was
 *     first found there, not from the last key, so it can end in the middle of a sentence.
 * And it holds when it need not: the operator is at the terminal, reading. That is why the hold
 * is capped at all; a cap that is not a finite number is treated as no hold.
 *
 * A caller that looks only every so often may miss an absence shorter than its interval: the
 * count then carries on from the first look.
 */
export function operatorAtTerminal(s: { present: boolean; holdSince: number | undefined; now: number; staleMs: number }): { do: 'go' | 'hold'; holdSince: number | undefined } {
  if (!s.present) return { do: 'go', holdSince: undefined };
  // A start in the future (the clock stepped back) would hold past the cap: count from now instead.
  const since = typeof s.holdSince === 'number' && s.holdSince <= s.now ? s.holdSince : s.now;
  const capped = Number.isFinite(s.staleMs) && s.now - since < s.staleMs;
  return capped ? { do: 'hold', holdSince: since } : { do: 'go', holdSince: since };
}
