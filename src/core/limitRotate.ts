/**
 * Rotate on the limit message (#357). When a session stops on Claude Code's usage limit, the App applies the quota watcher's
 * own rule and, if an account qualifies, switches to it and resumes each session that stopped. Pure: no file, no clock, no
 * process; main (src/main/limitRotate.ts) reads the transcripts, the account answer and the swap log, and acts.
 *
 * WHERE THE SIGNAL COMES FROM. Not the terminal's text: a session can print the phrase while quoting a file or another
 * session. Claude Code records the limit in the session's own transcript as a synthetic API error, and only there:
 *   {"type":"assistant","isApiErrorMessage":true,"error":"rate_limit","message":{"content":[{"text":"You've hit your 5-hour
 *   limit · resets 1:30pm (America/Monterrey)"}]}}
 * A quoted copy is a tool result or assistant text, never that record, so it can never trigger a switch.
 *
 * Moves into @the-aios/surface-core with its 0.1.1 publish (#372), so Glass decides the same way (aios-glass#90).
 */
import type { AccountRow } from '@the-aios/surface-core/accounts';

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

/**
 * Which stopped sessions to resume now: those that stopped under an account that is no longer the current one, once the
 * change has settled (Remote Control reattaches in the same seconds). A change by the App or by the watcher counts the same.
 */
export function toResume(stopped: ReadonlyMap<string, Stopped>, current: string, changedAt: number, now: number, settleMs = 5000): string[] {
  if (!current || now - changedAt < settleMs) return [];
  return [...stopped].filter(([, s]) => s.account && s.account !== current).map(([id]) => id);
}
