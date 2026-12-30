/**
 * Rotate on the limit message (aios-app#357). When a session stops on Claude Code's usage limit, the surface applies the quota
 * watcher's own rule and, if an account qualifies, switches to it and resumes each session that stopped. Pure: no file, no
 * clock, no process. The surface reads the transcripts, the account answer and the swap log, and acts.
 *
 * WHERE THE SIGNAL COMES FROM. Not the terminal's text: a session can print the phrase while quoting a file or another
 * session. Claude Code records the limit in the session's own transcript as a synthetic API error, and only there:
 *   {"type":"assistant","isApiErrorMessage":true,"error":"rate_limit","message":{"content":[{"text":"You've hit your 5-hour
 *   limit · resets 1:30pm (America/New_York)"}]}}
 * A quoted copy is a tool result or assistant text, never that record, so it can never trigger a switch.
 */
import type { AccountRow } from './accounts';

export type LimitKind = 'five_hour' | 'weekly';
export interface LimitHit { kind: LimitKind; resets: string }

/** The limit line's own words, as Claude Code writes them: the 5-hour limit, or a weekly one (plain or per model). */
const LIMIT_TEXT = /^You've hit your (5-hour|(?:[A-Za-z]+ )?weekly) limit(?:\s*[·∙•-]\s*resets\s+(.+?))?\s*$/i;

function recordText(rec: Record<string, unknown>): string {
  const msg = rec.message as { content?: unknown } | undefined;
  const c = msg?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : '')).join('');
  return '';
}

/** The limit, if this transcript record is Claude Code's own limit error; null for anything else. */
export function limitHitOf(rec: unknown): LimitHit | null {
  if (!rec || typeof rec !== 'object') return null;
  const r = rec as Record<string, unknown>;
  if (r.type !== 'assistant' || r.isApiErrorMessage !== true || r.error !== 'rate_limit') return null;
  const m = LIMIT_TEXT.exec(recordText(r).trim());
  if (!m) return null;
  return { kind: /weekly/i.test(m[1]) ? 'weekly' : 'five_hour', resets: (m[2] || '').trim() };
}

/** A prompt the operator (or the bus) typed: a user record that is not a tool result and not one Claude Code injected. */
function isTypedPrompt(r: Record<string, unknown>): boolean {
  if (r.type !== 'user' || r.isMeta === true) return false;
  const c = (r.message as { content?: unknown } | undefined)?.content;
  if (typeof c === 'string') return c.trim().length > 0;
  if (!Array.isArray(c)) return false;
  return c.some((p) => p && typeof p === 'object' && (p as { type?: unknown }).type === 'text') && !c.some((p) => p && typeof p === 'object' && (p as { type?: unknown }).type === 'tool_result');
}

/**
 * Read what a session appended, in order, and say where it now stands: stopped on a limit (the last thing it did was hit
 * one, and no prompt came after), moved on (a prompt came after a limit), or unchanged. Unparseable lines are skipped.
 */
export function scanAppended(text: string): { stopped: LimitHit | null; movedOn: boolean } {
  let stopped: LimitHit | null = null;
  let movedOn = false;
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let rec: unknown;
    try { rec = JSON.parse(line); } catch { continue; }
    const hit = limitHitOf(rec);
    if (hit) { stopped = hit; movedOn = false; continue; }
    if (rec && typeof rec === 'object' && isTypedPrompt(rec as Record<string, unknown>)) { if (stopped) movedOn = true; stopped = null; }
  }
  return { stopped, movedOn };
}

/** A stop read earlier, put in front of what the session appends: the shared scan calls a prompt "moved on" only after a limit. */
const A_STOP = JSON.stringify({ type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', message: { content: "You've hit your 5-hour limit" } });
/** User records that start no turn: a local command (/login, /usage), its output, and Esc. The session is still stopped after them. */
const NO_TURN = /^\s*(<command-name>|<local-command-|\[Request interrupted)/;

/**
 * Where a session stands after what it appended: stopped on a limit in it, moved on (a prompt, or an answer, came after its
 * limit), or null for no change. `was`: it had stopped before, in something read earlier. This is what a surface asks.
 */
export function afterAppended(text: string, was: boolean): LimitHit | 'movedOn' | null {
  let limit = false, answered = false;
  const kept = text.split('\n').filter((line) => {
    let r: { type?: string; isSidechain?: boolean; isApiErrorMessage?: boolean; message?: { model?: string; content?: unknown } } | null;
    try { r = JSON.parse(line); } catch { return false; }
    if (limitHitOf(r)) { limit = true; answered = false; } else if (r?.type === 'assistant' && !r.isApiErrorMessage && !r.isSidechain && r.message?.model !== '<synthetic>') answered = true;
    const c = r?.message?.content, said = Array.isArray(c) ? (c.find((p) => p?.type === 'text') as { text?: unknown } | undefined)?.text : c;
    return !(r?.type === 'user' && typeof said === 'string' && NO_TURN.test(said));
  });
  if (!limit && !was) return null;
  const s = scanAppended([...(was ? [A_STOP] : []), ...kept].join('\n'));
  return answered || s.movedOn ? 'movedOn' : limit ? s.stopped : null;
}

/** The quota watcher's cooldown after a swap: _watch.py COOLDOWN_SECS. The framework owns it; this mirrors it. */
export const SWAP_COOLDOWN_SECS = 900;

/** When the account last actually changed, from the framework's swap log (newest wins): a `rotate` row with rc 0, as the
 *  watcher reads it. A hand switch through claude-identity.sh writes one too. 0 when there is none. */
export function lastSwapAt(swapLog: string): number {
  let at = 0;
  for (const line of String(swapLog ?? '').split('\n')) {
    let r: { action?: unknown; rc?: unknown; ts?: unknown };
    try { r = JSON.parse(line); } catch { continue; }
    if (r && r.action === 'rotate' && r.rc === 0 && typeof r.ts === 'number' && r.ts > at) at = r.ts;
  }
  return at;
}

export interface LimitRuleInput {
  /** The stored rotation setting's `enabled` (#430), or null when the framework does not send it. */
  rotationEnabled: boolean | null;
  /** The watcher's pause, epoch seconds, or null. */
  pausedUntil: number | null;
  /** The framework's account answer (`switch --availability`): it decides who is available, by its own thresholds. */
  rows: AccountRow[];
  current: string;
  /** lastSwapAt(swap log), epoch seconds. */
  lastSwap: number;
  now: number;
}
export type LimitDecision =
  | { act: 'switch'; to: string }
  | { act: 'stay'; why: 'unknown' | 'off' | 'paused' | 'cooldown' | 'none' };

/**
 * The watcher's rule, applied to a limit the session already hit. Switch only when rotation is on, not paused, the cooldown
 * has passed, and the framework calls another account available (in rotation, under its thresholds). A framework that cannot
 * say (no rotation setting, or rows of unknown state) switches nothing: guessing is how an account the rotation would pass
 * over gets used.
 */
export function limitDecision(i: LimitRuleInput): LimitDecision {
  if (i.rotationEnabled === null || i.rows.some((r) => r.state === 'unknown')) return { act: 'stay', why: 'unknown' };
  if (!i.rotationEnabled) return { act: 'stay', why: 'off' };
  if (i.pausedUntil !== null && i.pausedUntil > i.now) return { act: 'stay', why: 'paused' };
  if (i.lastSwap > 0 && i.now - i.lastSwap < SWAP_COOLDOWN_SECS) return { act: 'stay', why: 'cooldown' };
  const to = i.rows.find((r) => r.state === 'available' && r.rotation && r.email !== i.current);
  return to ? { act: 'switch', to: to.email } : { act: 'stay', why: 'none' };
}

/** What a stopped session is sent once the account has changed: one line, so the operator does not prompt each one again. */
export const RESUME_LINE = 'continue';

export interface Stopped { hit: LimitHit; account: string; at: number }

/** What a surface remembers of the account between two looks. It starts as `{ last: '', changedAt: 0 }`. */
export interface AccountSeen { last: string; changedAt: number }

/**
 * The account at this look, and the one a stop read now belongs to (aios-app#466).
 *
 * Sessions stop seconds apart, and a surface looks every few seconds. A stop first read together with a new account happened
 * before the change, so it counts under the old one and is told to continue. If it did come after, that `continue` meets the
 * limit again and is then read right. Null when no account can be read just now: the surface leaves everything for the next
 * look, or a stop read at this one would belong to none.
 */
export function seeAccount(seen: AccountSeen, current: string, now: number): { seen: AccountSeen; stopsUnder: string } | null {
  if (!current) return null;
  const changed = seen.last !== '' && seen.last !== current;
  return { seen: { last: current, changedAt: changed ? now : seen.changedAt }, stopsUnder: seen.last || current };
}

/**
 * Which stopped sessions to resume now: those that stopped under an account that is no longer the current one, once the
 * change has settled (Remote Control reattaches in the same seconds). A change by the App or by the watcher counts the same.
 */
export function toResume(stopped: ReadonlyMap<string, Stopped>, current: string, changedAt: number, now: number, settleMs = 5000): string[] {
  if (!current || now - changedAt < settleMs) return [];
  return [...stopped].filter(([, s]) => s.account && s.account !== current).map(([id]) => id);
}
