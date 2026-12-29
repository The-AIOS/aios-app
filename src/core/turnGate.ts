/**
 * Busy, but only because background agents are running: the hole the #179 gate left open.
 *
 * Claude Code marks a session `busy` in its registry while a turn runs AND while any background agent, teammate or
 * workflow it started is unfinished; nothing in the registry says which of the two. So a session that runs its work
 * as background agents and sits idle at its prompt held every bus `send` to it until its last agent finished: up to
 * QUEUE_CEILING_MS (24 h), with nothing on disk saying why. #179's own cap (SUBAGENT_HOLD_MAX_MS, then a dead letter)
 * never fired, because the plain busy hold runs before it.
 *
 * The session's own transcript says which. This module decides from it, pure (the caller reads the file):
 *  · `turnState`: is a turn running, finished, or can the tail not tell?
 *  · `busyHoldStep`: for a target the registry calls busy, hold (a turn is running, or we cannot tell: exactly as
 *    before), type now (the sender opted in with `"deliver":"when-turn-idle"` and the turn is idle), or give up (held
 *    on background agents alone for SUBAGENT_HOLD_MAX_MS of counted time: a dead letter that says so).
 *  · `holdText` / `backgroundGiveUpReason`: what the held file and the dead letter tell the sender.
 */
import { SUBAGENT_HOLD_MAX_MS } from '@the-aios/surface-core/subagentGate';

export type TurnState = 'idle' | 'running' | 'unknown';

/** The one delivery mode a `send` may ask for. Absent: wait until the session is fully idle, as always. */
export const DELIVER_WHEN_TURN_IDLE = 'when-turn-idle';

/** Bookkeeping records lead with their type (`{"type":"api-request-blob",…`); conversation records lead with parentUuid. */
const LEADING_TYPE = /^\s*\{\s*"type"\s*:\s*"([^"]*)"/;
/** A request to the model is in flight. Recognised by the lead alone: these are the biggest lines in a transcript. */
const IN_FLIGHT = new Set(['api-request', 'api-request-blob']);
/** The records worth parsing. Every other leading type is skipped unparsed: it decides nothing. */
const PARSED = new Set(['user', 'assistant', 'system']);
/** What the operator's own local runs write as user records. They start no turn. */
const LOCAL_OUTPUT = /^\s*<(local-command-stdout|local-command-stderr|local-command-caveat|bash-stdout|bash-stderr)>/;
const INTERRUPT = /^\s*\[Request interrupted by user/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A user record's text: the string content, or its first text block. */
function userText(message: unknown): string {
  const c = isObj(message) ? message.content : undefined;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) for (const b of c) if (isObj(b) && b.type === 'text' && typeof b.text === 'string') return b.text;
  return '';
}

/**
 * Whether the session's main turn is running, from the last lines of its transcript (oldest first).
 *
 * Measured on Claude Code 2.1.3xx transcripts: a turn ends with the answer (`stop_reason: end_turn`), then
 * `system/stop_hook_summary`, then `system/turn_duration`, written once per finished turn. Only `turn_duration` is
 * taken as the end: Stop hooks run after the answer, and a blocking one continues the turn. Two endings write no
 * turn_duration and are taken as the end too: an API error (a synthetic assistant record) and an interrupt.
 * A turn is running again from anything that starts or continues one: a user record (a typed prompt, a message
 * from another session, a background agent's task notification, a tool result), a tool call, a request to the model,
 * or a scheduled task firing.
 * Everything else (away summaries, notices, local commands, compactions, attachments, records a later version adds)
 * decides nothing. Subagent (sidechain) records are not this session's turn.
 * Nor is a queue operation: Claude Code queues its background agents' notifications in this file too, and takes them
 * off again as `delivered_to_agent` or `absorbed_mid_turn`, seconds to minutes later, with the session's own turn idle
 * throughout. An item for the session itself is dequeued within a second and followed by its user record, which
 * decides.
 * Nothing decisive in the lines: 'unknown', which callers treat as a running turn.
 */
export function turnState(lines: readonly string[]): TurnState {
  let state: TurnState = 'unknown';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const lead = LEADING_TYPE.exec(line);
    if (lead && IN_FLIGHT.has(lead[1])) { state = 'running'; continue; }
    if (lead && !PARSED.has(lead[1])) continue;
    let d: unknown;
    try { d = JSON.parse(line); } catch { continue; }   // cut at the start of the window, or still being written
    if (!isObj(d) || d.isSidechain === true) continue;
    switch (d.type) {
      case 'assistant': {
        const msg = isObj(d.message) ? d.message : {};
        state = msg.model === '<synthetic>' || d.isApiErrorMessage === true ? 'idle' : 'running';
        break;
      }
      case 'user': {
        if (d.isCompactSummary === true) break;
        const text = userText(d.message);
        if (INTERRUPT.test(text)) state = 'idle';
        else if (!LOCAL_OUTPUT.test(text)) state = 'running';
        break;
      }
      case 'system':
        if (d.subtype === 'turn_duration') state = 'idle';
        else if (d.subtype === 'stop_hook_summary' || d.subtype === 'scheduled_task_fire') state = 'running';
        break;
      default:
        break;
    }
  }
  return state;
}

/** Bookkeeping and conversation records alike carry when they were written. */
const writtenAt = (d: Obj): number => Date.parse(String(d.timestamp ?? ''));

/**
 * #382: did the session's last turn end by itself after `since`, with nothing after it? True only on proof, read from the same
 * records as `turnState`: the last thing that decides is a `turn_duration` written at `since` or later.
 * False when, since then, a turn was stopped or failed, or a queued message was taken back (`popAll`, or a `remove` that gives no
 * reason): Claude Code can put that text back into its input box. `whole`: the lines are the file from its start; when they are
 * not, they must reach back past `since`, or something could have happened in the part not read.
 */
export function turnEndedSince(lines: readonly string[], since: number, whole: boolean): boolean {
  let ended = false, reaches = whole;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const lead = LEADING_TYPE.exec(line);
    if (lead && IN_FLIGHT.has(lead[1])) { ended = false; continue; }
    if (lead && !PARSED.has(lead[1]) && lead[1] !== 'queue-operation') continue;
    let d: unknown;
    try { d = JSON.parse(line); } catch { ended = false; continue; }   // still being written: something comes after
    if (!isObj(d) || d.isSidechain === true) continue;
    const at = writtenAt(d);
    if (at < since) { reaches = true; continue; }
    if (d.type === 'queue-operation') {
      if (d.operation === 'popAll' || (d.operation === 'remove' && !d.reason)) return false;
      continue;
    }
    if (d.type === 'system') { if (d.subtype === 'turn_duration') ended = at >= since; else if (d.subtype === 'stop_hook_summary' || d.subtype === 'scheduled_task_fire') ended = false; continue; }
    if (d.type === 'assistant') {
      const msg = isObj(d.message) ? d.message : {};
      if (msg.model === '<synthetic>' || d.isApiErrorMessage === true) return false;
      ended = false;
    } else if (d.type === 'user' && d.isCompactSummary !== true) {
      const text = userText(d.message);
      if (INTERRUPT.test(text)) return false;
      if (!LOCAL_OUTPUT.test(text)) ended = false;
    }
  }
  return ended && reaches;
}

/** A gap between two passes longer than this (the machine slept, the App was stalled) counts as this much. */
export const MAX_STEP_MS = 60 * 1000;

export type BusyHoldWhy = 'turn' | 'busy' | 'background';

/**
 * One pass of a send to a target the registry calls busy.
 *  - turn running → hold, as always (`why: 'turn'`); the background clock pauses.
 *  - turn unknown → hold, as always (`why: 'busy'`): the transcript could not tell, so it is treated as a turn.
 *  - turn idle → busy only on background agents (`why: 'background'`): with the opt-in, type now; otherwise hold,
 *    counting the time, and give up once SUBAGENT_HOLD_MAX_MS of it has added up.
 * The clock counts only time spent with the turn idle, across the whole send: a host whose agents finish one by
 * one, each starting a short turn, still reaches the cap. Returns the clock to keep for the next pass.
 */
export function busyHoldStep(s: {
  turn: TurnState; whenTurnIdle: boolean; backgroundMs: number; lastBackgroundAt: number; now: number; maxBackgroundMs?: number;
}): { do: 'hold' | 'type' | 'give-up'; why: BusyHoldWhy; backgroundMs: number; lastBackgroundAt: number } {
  if (s.turn !== 'idle') return { do: 'hold', why: s.turn === 'running' ? 'turn' : 'busy', backgroundMs: s.backgroundMs, lastBackgroundAt: 0 };
  const step = s.lastBackgroundAt ? Math.min(Math.max(0, s.now - s.lastBackgroundAt), MAX_STEP_MS) : 0;
  const backgroundMs = s.backgroundMs + step;
  const out = { why: 'background' as const, backgroundMs, lastBackgroundAt: s.now };
  if (s.whenTurnIdle) return { do: 'type', ...out };
  return { do: backgroundMs >= (s.maxBackgroundMs ?? SUBAGENT_HOLD_MAX_MS) ? 'give-up' : 'hold', ...out };
}

export type HoldWhy = BusyHoldWhy | 'status' | 'queue' | 'subagents' | 'draft';

/** Why a held send is waiting, as written into its `.holding` file (`_hold.text`). `detail`: the registry reason
 *  (status) or the message it waits behind (queue); `status`: the registry status, for its own hint. */
export function holdText(why: HoldWhy, name: string, detail = '', status = ''): string {
  const cap = `${Math.round(SUBAGENT_HOLD_MAX_MS / 60000)} min`;
  switch (why) {
    case 'turn': return `'${name}' is in the middle of a turn; this message is typed at its next idle (up to 24 h).`;
    case 'busy': return `'${name}' is busy and its transcript does not show whether a turn is running, so this message waits as for a turn (up to 24 h).`;
    case 'background': return `'${name}' is idle at its prompt but has background agents running; this message waits for them up to ${cap} in all, then is dead-lettered. To have it typed while they run, send it again from the same sender with "deliver":"when-turn-idle" and "replaces":"${detail || '<this file>'}": a new message without "replaces" waits behind this one, since messages to one session go out oldest first.`;
    case 'status': return `${detail}${status.trim().toLowerCase() === 'waiting' ? ' (a dialog or a prompt is open in it, and someone has to answer it at that terminal)' : ''}; this message waits until it can be typed (up to 24 h).`;
    case 'queue': return `behind an older message to '${name}' (${detail}); messages to one session go out oldest first.`;
    case 'subagents': return `'${name}' has background subagents running; this message waits for them up to ${cap}, then is dead-lettered.`;
    case 'draft': return `the input box of '${name}' holds text that was not sent; this message waits until the box is empty (up to 24 h).`;
  }
}

/** The dead letter for a send held on background agents alone until the cap. */
export function backgroundGiveUpReason(name: string, heldMs: number, typedOnce: boolean): string {
  const min = Math.round(heldMs / 60000);
  if (typedOnce) {
    return `this message was typed into '${name}' once and never appeared in that session's transcript; '${name}' then stayed idle at its prompt `
      + `with background agents running for ${min} min, so it was not typed again.`;
  }
  return `'${name}' was idle at its prompt but kept background agents running for ${min} min, so this message was not typed into it. `
    + `Send it again once those agents finish, or send with "deliver":"when-turn-idle" to have it typed while they run.`;
}
