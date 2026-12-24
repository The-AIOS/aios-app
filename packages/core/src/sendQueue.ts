import { randomBytes } from 'crypto';
import { needsPointer } from './busPayload';
/**
 * Spawn-inbox send queue — the pure decisions, ported from the Glass extension's
 * src/core/sendQueue.ts so the two fulfillers provably agree. Names and semantics are
 * kept IDENTICAL on purpose: if these functions ever disagree between surfaces, the
 * protocol is broken, and a diff should be the way to find out.
 *
 * The problem being solved (Glass hit it in production on 2026-07-25): the inbox has two
 * fulfillers and they RACE. A message meant for an IDE session was won by the App, which
 * consumed it (unlink on pickup), could not deliver it there, and left no trace at all.
 *
 * The fix is that the request FILE is the queue:
 *  - It is never deleted on pickup. It is CLAIMED — atomically renamed out of the
 *    watcher's `*.json` glob — and deleted only once delivery is VERIFIED.
 *  - So a race has exactly one winner (rename is atomic), a held message survives a
 *    restart (the claim is recovered), and giving up leaves a visible `.undelivered`
 *    artifact instead of silence.
 *
 * Two rules here must never soften:
 *  1. A BUSY target is never delivered into. Text sent mid-turn is dropped — it does not
 *     queue. When the hold budget runs out we report undeliverable; we do NOT "try
 *     anyway", which was Glass's 0.4.6 bug (the timeout path performed exactly the loss
 *     the gate existed to prevent).
 *  2. "The file is gone" only ever proved pickup. Delivery is proven in the TARGET'S
 *     transcript, by COUNTING occurrences — double delivery is the scariest failure mode
 *     this protocol can produce, so the expected count is exactly 1.
 *
 * Nothing here touches disk — see src/main/commandBus.ts for the IO that uses it.
 */

/** A live session as the registry reports it. */
export interface SendTarget {
  name: string;
  pid: number;
  status: string;
  sessionId: string;
}

export type SendDecision =
  | { do: 'deliver'; pid: number }
  | { do: 'hold'; reason: string }
  | { do: 'undeliverable'; reason: string };

/** Suffixes chosen so neither matches the watcher's `*.json` glob — a claimed or
 *  abandoned request must never be re-picked-up as a new one. */
export const HOLD_SUFFIX = '.holding';
export const UNDELIVERED_SUFFIX = '.undelivered';

export const holdPathFor = (requestPath: string): string => `${requestPath}${HOLD_SUFFIX}`;
export const undeliveredPathFor = (p: string): string =>
  `${p.endsWith(HOLD_SUFFIX) ? p.slice(0, -HOLD_SUFFIX.length) : p}${UNDELIVERED_SUFFIX}`;
export const isHoldPath = (p: string): boolean => p.endsWith(HOLD_SUFFIX);

export const isBusy = (status: string | undefined): boolean =>
  (status || '').trim().toLowerCase() === 'busy';

/**
 * Deliverability is an ALLOWLIST, not "anything that isn't busy".
 *
 * The registry emits more than two statuses — we measured 'shell' on a session mid-Bash —
 * so a denylist silently treats every uncharacterised state as ready, and the cost of being
 * wrong is a dropped message. An allowlist inverts that: an unknown status holds, which
 * costs seconds.
 *
 * 'shell' is on the list because it was MEASURED as safe, not assumed: a message delivered
 * to a session in that state landed as a user turn, and the target itself acknowledged
 * holding it until its background command finished. Glass 0.5.1 allowlists the same two, so
 * both surfaces now agree — add a status here only with a measurement behind it.
 */
const DELIVERABLE_STATUSES = new Set(['idle', 'shell']);
export const isDeliverable = (status: string | undefined): boolean =>
  DELIVERABLE_STATUSES.has((status || '').trim().toLowerCase());

/**
 * Deliver now, keep holding, or give up? A busy target is never delivered to; an expired
 * budget reports undeliverable rather than forcing it through.
 */
export function decideSend(
  target: SendTarget | undefined,
  heldForMs: number,
  maxHoldMs: number,
): SendDecision {
  if (!target) {
    return { do: 'undeliverable', reason: 'no live session by that name in the session registry' };
  }
  if (isDeliverable(target.status)) {
    return { do: 'deliver', pid: target.pid };
  }
  if (heldForMs < maxHoldMs) {
    /* NAME THE STATUS in the reason, and say when it is one we do not characterise. An
       uncharacterised status is exactly what wants surfacing in the log, so it can be measured
       and promoted into DELIVERABLE_STATUSES instead of guessed at forever. */
    const status = (target.status || '(none)').trim();
    const known = isBusy(status) ? '' : ' — status not yet characterised, holding to be safe';
    return { do: 'hold', reason: `'${target.name}' is ${status}${known}` };
  }
  return {
    do: 'undeliverable',
    reason: `'${target.name}' never became deliverable within ${Math.round(maxHoldMs / 60000)} min (last status: ${(target.status || '(none)').trim()}) — not delivering into a non-idle session, which would be dropped silently`,
  };
}

/**
 * A verification needle that survives `.jsonl` encoding: the longest leading run of
 * characters that are NOT escaped inside JSON, so a transcript match can't fail on
 * escaping alone.
 */
export function safeNeedle(text: string): string {
  const m = text.match(/[A-Za-z0-9 ,.\-—:;()!?']{24,}/);
  return (m ? m[0] : text.slice(0, 24)).slice(0, 48);
}

/**
 * Delivery verification, as pure functions — ported from Glass's module of the same names
 * so both sides can be diffed, and so the counting rule is UNIT-TESTED rather than trusted.
 *
 * Why a baseline: the marker appears in the transcript more than once per delivery (measured:
 * 1 user turn + 2 assistant messages quoting it back = 5 raw substring hits). And on a
 * re-attempt — sibling handoff, adopted hold — it is already there from the first try. So
 * presence proves nothing; only an INCREASE in user-turn count proves that THIS attempt landed.
 */
const isUserRecord = (rec: unknown): boolean => {
  if (!rec || typeof rec !== 'object') return false;
  const r = rec as { type?: unknown; message?: { role?: unknown } };
  return r.type === 'user' || r.message?.role === 'user';
};

const recordText = (rec: unknown): string => contentText((rec as { message?: { content?: unknown } }).message?.content);

const contentText = (c: unknown): string => {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c.map((blk) => (blk && typeof blk === 'object' ? String((blk as { text?: unknown }).text ?? '') : '')).join(' ');
  }
  return '';
};

/**
 * The text of a message Claude Code took in the MIDDLE of a turn, or null for any other record.
 *
 * Such a message never becomes a user record: it is an `attachment` of type `queued_command`, and that is all the
 * evidence there is that it arrived. Counting user records alone read it as missing and typed it again once the target
 * was idle: measured over 60 transcripts, 12 of 29 such messages were typed twice, all 12 by the bus (aios-app#436).
 *
 * The same record type carries what nobody typed (a background task's notification, another agent's message). Only
 * `commandMode: "prompt"` counts, from the person at the prompt (`origin.kind: "human"`, which is also what a typed bus
 * message is; older versions wrote no origin), and never a meta one.
 */
const midTurnText = (rec: unknown): string | null => {
  const r = rec as { type?: unknown; isMeta?: unknown; attachment?: { type?: unknown; commandMode?: unknown; isMeta?: unknown; origin?: { kind?: unknown } | null; prompt?: unknown } | null } | null;
  const a = r?.type === 'attachment' ? r.attachment : null;
  if (!a || a.type !== 'queued_command' || a.commandMode !== 'prompt' || a.isMeta === true || r?.isMeta === true) return null;
  if (a.origin !== undefined && a.origin?.kind !== 'human') return null;
  return contentText(a.prompt);
};

/**
 * The record's own wall-clock, used to bound counting to OUR attempt.
 *
 * Measured 2026-08-14: 11,152 of 11,152 user records across twelve transcripts carried a
 * parseable ISO `timestamp`. Undefined means the field was absent or unparseable, which the
 * caller treats as NOT-OURS — see the fail-closed note below.
 */
const recordTimeMs = (rec: unknown): number | undefined => {
  const ts = (rec as { timestamp?: unknown }).timestamp;
  if (typeof ts !== 'string') return undefined;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : undefined;
};

/**
 * Count user turns containing `needle` — optionally only those at or after `sinceMs`. A message taken in the middle of
 * a turn (midTurnText) is one of them.
 *
 * WHY `sinceMs` EXISTS, and why its absence was a correctness bug rather than noise.
 *
 * `safeNeedle` returns the first run of >=24 safe characters, or the first 24 characters when
 * there is no such run. A slash command is shorter than that, so for a slash-command send the
 * needle IS THE WHOLE COMMAND — `safeNeedle('/config')` === `'/config'`. That needle identifies
 * the COMMAND, never THIS DELIVERY: measured on real transcripts, 7 of 10 slash-command sends had
 * a needle also present in other user records, one pair of `/config` invocations forty minutes
 * apart and another five hours apart.
 *
 * Both directions were live, and the noisy one was the harmless one:
 *   · FALSE VERIFIED — the dangerous direction. Any other invocation of the same command inside
 *     the verification window raises the count, the bus concludes ITS send landed, and it deletes
 *     the request. Nothing was delivered and nobody is told: a silently lost message, strictly
 *     worse than delivering twice.
 *   · FALSE DUPLICATE — two invocations inside the window read as `now - before > 1`, logging
 *     `DUPLICATE DELIVERY … INVESTIGATE` for a delivery that was perfectly fine. Since the bus
 *     trail became durable this misinformation persists and will mislead the next investigation.
 *
 * Bounding the count to records at or after the claim shrinks the window from the transcript's
 * ENTIRE history to our own hold — seconds or minutes instead of hours or days.
 *
 * FAIL CLOSED on a missing timestamp: a record we cannot place in time is not counted as ours.
 * The asymmetry is deliberate and matches `DELIVERABLE_STATUSES` — counting it could mean a
 * silent loss, while not counting it means a retry and, at worst, a LOUD `.undelivered` the
 * operator can see. Prefer the noisy failure to the quiet one.
 *
 * WHAT THIS DOES NOT FIX: someone invoking the same slash command inside our own hold window is
 * still indistinguishable, because the needle cannot be made unique without altering the text we
 * type, and a slash command with a marker appended is no longer that slash command.
 */
export function countUserTurnsContaining(jsonl: string, needle: string, sinceMs?: number): number {
  if (!needle) return 0;
  let n = 0;
  for (const line of jsonl.split('\n')) {
    if (!line.includes(needle)) continue;   // cheap prefilter before JSON.parse
    let rec: unknown;
    try { rec = JSON.parse(line); } catch { continue; }
    const text = isUserRecord(rec) ? recordText(rec) : midTurnText(rec);
    if (text === null) continue;            // assistant echoes must not count
    if (sinceMs !== undefined) {
      const t = recordTimeMs(rec);
      if (t === undefined || t < sinceMs) continue;   // not ours, or unplaceable in time
    }
    if (text.includes(needle)) n++;
  }
  return n;
}

/**
 * The slash command a delivered text IS, or null. `/remote-control`, `/rename x`,
 * `/aios:today` → the command word; anything else → null.
 */
export function slashCommandOf(text: string): string | null {
  const m = /^\s*(\/[A-Za-z0-9][\w:.-]*)(?:\s|$)/.exec(String(text ?? ''));
  return m ? m[1] : null;
}

/**
 * Count `system`/`local_command` records naming `command`, at or after `sinceMs`.
 *
 * A BUILT-IN slash command is handled inside Claude Code and never becomes a user turn. Measured
 * on real transcripts: `/remote-control` writes `{"type":"system","subtype":"local_command",
 * "content":"<command-name>/remote-control</command-name>…"}` and nothing else, so a send of it
 * could never verify by user turns: every successful Remote Control re-attach sat `.holding`
 * for the whole hold budget and ended as a false `.undelivered`, which /today then reported as
 * work owed. Same time bound and same fail-closed rule as countUserTurnsContaining.
 */
export function countLocalCommands(jsonl: string, command: string, sinceMs?: number): number {
  if (!command) return 0;
  const tag = `<command-name>${command}</command-name>`;
  let n = 0;
  for (const line of jsonl.split('\n')) {
    if (!line.includes(tag)) continue;
    let rec: unknown;
    try { rec = JSON.parse(line); } catch { continue; }
    const r = rec as { type?: unknown; subtype?: unknown; content?: unknown };
    if (r.type !== 'system' || r.subtype !== 'local_command' || typeof r.content !== 'string' || !r.content.includes(tag)) continue;
    if (sinceMs !== undefined) {
      const t = recordTimeMs(rec);
      if (t === undefined || t < sinceMs) continue;
    }
    n++;
  }
  return n;
}

const collapse = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * Count the runs of the slash command `text` IS, with the same arguments, at or after `sinceMs` (aios-app#414).
 *
 * Claude Code does not record a command as it was typed. It writes the name and the arguments apart,
 * `<command-name>/model</command-name>` … `<command-args>the-id</command-args>`, in a `user` record or in a
 * `system`/`local_command` one depending on the command and the version. So `/model the-id` appears nowhere, and a send
 * that had worked was watched for 30 minutes and ended as `.undelivered`, with every later message waiting behind it.
 *
 * A send with arguments counts only a run with exactly those (spacing aside): the same command run with others is not
 * this delivery. A send without any counts every run of the command, as countLocalCommands always has. The record's text
 * must BEGIN with the command tags, so a message that quotes them is not a run. The two record kinds are counted apart
 * and the larger is returned, so a command that writes both is never read as two.
 */
export function countCommandRuns(jsonl: string, text: string, sinceMs?: number): number {
  const command = slashCommandOf(text);
  if (!command) return 0;
  const args = collapse(text.trim().slice(command.length));
  const tag = `<command-name>${command}</command-name>`;
  let user = 0, system = 0;
  for (const line of jsonl.split('\n')) {
    if (!line.includes(tag)) continue;
    let rec: unknown;
    try { rec = JSON.parse(line); } catch { continue; }
    if (!rec || typeof rec !== 'object') continue;
    const r = rec as { type?: unknown; subtype?: unknown; content?: unknown; isMeta?: unknown };
    const isSystem = r.type === 'system' && r.subtype === 'local_command';
    if (!isSystem && (!isUserRecord(rec) || r.isMeta === true)) continue;
    const said = isSystem ? contentText(r.content) : recordText(rec);
    if (!/^\s*<command-(?:name|message)>/.test(said) || !said.includes(tag)) continue;
    if (args && collapse(/<command-args>([\s\S]*)<\/command-args>/.exec(said)?.[1] ?? '') !== args) continue;
    if (sinceMs !== undefined) {
      const t = recordTimeMs(rec);
      if (t === undefined || t < sinceMs) continue;
    }
    if (isSystem) system++; else user++;
  }
  return Math.max(user, system);
}

/**
 * How many times `deliverText` has landed in this transcript since `sinceMs` — the number both
 * fulfillers verify a `send` with. For a slash command, whichever record the command produces counts
 * (countCommandRuns, or a user turn holding it as typed); the larger is taken, never the sum, so one
 * delivery is never read as two.
 */
export function countDeliveries(jsonl: string, deliverText: string, needle: string, sinceMs?: number): number {
  const turns = countUserTurnsContaining(jsonl, needle, sinceMs);
  return Math.max(turns, countCommandRuns(jsonl, deliverText, sinceMs));
}

/** Verdict for a verification poll, given the baseline taken BEFORE delivering. */
export type VerifyVerdict = 'pending' | 'verified' | 'duplicate';

export function verifyVerdict(before: number, now: number): VerifyVerdict {
  if (now <= before) return 'pending';
  return now - before > 1 ? 'duplicate' : 'verified';
}

/* ══════════════════════════════════════════════════════════════════════════════
   CONTRACT 2 — the multi-fulfiller protocol
   Claim-by-rename makes a race SAFE but not ADDRESSABLE, and it opens three new ways to
   be wrong: stealing another surface's live hold, failing a request a sibling could have
   delivered, and letting a request for an absent surface rot forever. Contract 2 closes
   all four. It is ADDITIVE — a request with no `surface` behaves exactly as contract 1.
   ══════════════════════════════════════════════════════════════════════════════ */

/* Contract 3 adds the `resume` verb and — the part that needs a version number — changes
   what an UNRECOGNISED action means. Contract 2 degraded any unknown verb to `spawn`; contract 3
   refuses it. That matters across versions: a contract-2 fulfiller handed `{"action":"resume"}`
   would SPAWN A DUPLICATE of the session the caller asked to reopen. Both surfaces ship this in
   lockstep, so the mixed window is a single update apart — and while it lasts, the README's
   contract stamp is how a reading agent can tell which rule the fulfiller on this machine
   follows, and `"surface"` is how it can insist on one. Still ADDITIVE for every contract-1/2
   request: absent `action` means spawn, exactly as before.
   Contract 4 (canonical inbox-contract-4.md, App 0.11.0 / Glass 0.5.11) adds three OPTIONAL fields —
   `from` (send/resume), `effort` and `advisor` (spawn/resume) — and the queue amendment.
   Stamped 4 only now that BOTH surfaces honour every field; an older surface reading a contract-4
   README refuses to downgrade it (shouldWriteDoc). Additive: a contract-3 request is unchanged. */
export const INBOX_CONTRACT = 5;   // contract 5: the `open` verb (framework inbox-contract-5.md), stamped once both surfaces implement it

/* ── Protocol TIMINGS — these are CONTRACT, not local tuning ──────────────────
   Every fulfiller must use the same four numbers, because they decide *cross-process
   ownership*. Measured by the AIOS App on 2026-07-25: with Glass holding at 45 min and
   the App at 15, there is a 30-minute window where Glass believes it owns a hold the App
   considers stale and adopts — and BOTH deliver. That is the double delivery contract 2
   exists to prevent, reachable with neither implementation wrong on its own terms.
   Change these only in lockstep across every fulfiller, and update the inbox README so
   the next one inherits them. */
export const TIMINGS = {
  /** A `.holding` older than this may be adopted even if its claimer still lives. Must exceed the
   *  WORST-CASE legitimate hold, QUEUE_CEILING_MS + MAX_HOLD_MS (a send typed at the ceiling is then
   *  watched for verification): adopting a live hold earlier is the cross-surface double delivery.
   *  24 h 45 m — a 15-minute margin past 24 h 30 m (review should-fix 7). */
  HOLD_STALE_MS: 24 * 60 * 60 * 1000 + 45 * 60 * 1000,
  /** How long a `send` waits for a LIVE but busy target to reach its next idle. Was the
   *  30-min MAX_HOLD_MS, which killed coordinator messages to builders that stayed busy for an
   *  hour (5 in one day). Never typed into a busy session either way; this only bounds patience. */
  QUEUE_CEILING_MS: 24 * 60 * 60 * 1000,
  /** After the FIRST time a message is typed: how long to keep watching for it to verify.
   *  Measured from the first type, not the claim — a message that queued for hours must still
   *  get its full verification window. */
  MAX_HOLD_MS: 30 * 60 * 1000,
  /** A request addressed to a surface that never took it is retired after this. */
  RETIRE_TTL_MS: 10 * 60 * 1000,
  /** Sibling-window handoffs before a request is declared undeliverable. */
  MAX_RELEASES: 2,
  /** How many times a fulfiller may actually TYPE a message before it stops re-sending and
   *  only watches for a late arrival. Bounded because double delivery is the worst outcome
   *  this protocol can produce — explicitly worse than latency. Exhausting it is NOT a
   *  failure: the fulfiller keeps waiting out MAX_HOLD_MS in silence. */
  MAX_DELIVERY_ATTEMPTS: 3,
} as const;

/**
 * Whose turn is it? Held `send`s to one target go out OLDEST FIRST, by the fulfiller's own first-claim
 * time (`_queuedAt`), never a file time, which whoever writes the request sets.
 *
 * #266, nothing lost by default: several messages from one sender (`from`, contract 4) to one busy
 * target are all delivered. The oldest goes first and carries the newer ones from the same sender
 * with it, as ONE prompt (`batchFor`, `batchText`, `batchDelivery`); they wait behind it until then.
 *
 * Replacing is explicit and names its target: `"replaces": "<file name>"` replaces the one held
 * request of that name, and only when that request is a send to the same target from the same
 * sender. `from` is a claim, not an identity, so a send can never replace another sender's message
 * by claiming its `from` loosely: it must name the file, and the file must say the same `from`.
 * A replaced message is archived as `.superseded`, never dropped silently. Without `from`, nothing is
 * carried and nothing replaced. Pure: the caller lists the held sends it can see (both surfaces').
 */
export interface QueuedSend {
  key: string; target: string; from?: string; queuedAt: number;
  /** The file name, as its sender wrote it (`w-1.json`), of the held request this one replaces. */
  replaces?: string;
  /** A plain `send` whose text can join another's prompt (not a slash command, not a resume). */
  batchable?: boolean;
  /** UTF-8 bytes of its text, for the batch bound. Absent counts as 0. */
  bytes?: number;
}
export type QueueTurn = { do: 'go' } | { do: 'wait'; behind: string } | { do: 'superseded'; by: string };

/** #266, point 7: a batch carries at most this many parts (the carrier included) and this many bytes of text. */
export const BATCH_MAX_PARTS = 10;
export const BATCH_MAX_BYTES = 65536;

const queueOrder = (a: QueuedSend, b: QueuedSend) => a.queuedAt - b.queuedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** A held file's name as its sender wrote it: `w-1.json.holding` → `w-1.json`. */
export const writtenName = (key: string): string => key.replace(/\.holding$/, '');

/** Does `o` replace `h`? Only by naming h's file, from the same sender, to the same target. */
function replacesIt(o: QueuedSend, h: QueuedSend): boolean {
  return typeof o.replaces === 'string' && !!o.replaces && o.key !== h.key && o.replaces === writtenName(h.key)
    && !!h.from && o.from === h.from && o.target === h.target;
}

/** The newest message that replaces `h`, if any. */
function replacerOf(h: QueuedSend, all: readonly QueuedSend[]): QueuedSend | undefined {
  return all.filter((o) => replacesIt(o, h)).sort(queueOrder).pop();
}

export function queueTurn(me: QueuedSend, held: readonly QueuedSend[]): QueueTurn {
  const same = held.filter((h) => h.key !== me.key && h.target === me.target);
  const all = same.concat(me);
  const by = replacerOf(me, all);
  if (by) return { do: 'superseded', by: by.key };
  /* An older entry only blocks if it is still going to be delivered: one a newer message replaces is
     about to retire, and must not hold the line. */
  const live = same.filter((h) => !replacerOf(h, all));
  const ahead = live.filter((h) => queueOrder(h, me) < 0).sort(queueOrder)[0];
  return ahead ? { do: 'wait', behind: ahead.key } : { do: 'go' };
}

/**
 * #266: the newer messages `me` carries when it goes, oldest first: still waiting, same target, same
 * sender, not replaced, and batchable. The run stops at the first one that cannot join (a slash
 * command), so nothing goes out of the order it was sent in, and before the part that would pass
 * BATCH_MAX_PARTS or BATCH_MAX_BYTES; what is left keeps its own turn.
 */
export function batchFor(me: QueuedSend, held: readonly QueuedSend[]): string[] {
  if (!me.from || !me.batchable) return [];
  const all = held.filter((h) => h.key !== me.key).concat(me);
  if (replacerOf(me, all)) return [];   // it is about to retire: it carries nothing
  const mine = all.filter((h) => h.key !== me.key && h.target === me.target && h.from === me.from && queueOrder(h, me) > 0 && !replacerOf(h, all))
    .sort(queueOrder);
  const out: string[] = [];
  let bytes = me.bytes ?? 0;
  for (const h of mine) {
    if (!h.batchable) break;
    if (out.length + 2 > BATCH_MAX_PARTS || bytes + (h.bytes ?? 0) > BATCH_MAX_BYTES) break;
    bytes += h.bytes ?? 0;
    out.push(h.key);
  }
  return out;
}

/**
 * The older hold `me` replaces: the one it names, when that is a send to the same target from the
 * same sender. The NEWER message retires it itself, just before it types. Measured on aiostest
 * (0.11.0 test 6.4): supersession used to be decided only by the OLDER message's own check, so when
 * the newer one was delivered and removed first, the older one found nothing newer and was delivered
 * too. Retiring at the moment the replacement goes out makes it independent of timing.
 */
export function supersedes(me: QueuedSend, held: readonly QueuedSend[]): QueuedSend[] {
  return held.filter((h) => replacesIt(me, h));
}

/**
 * #266: what the carrier must retire for the parts it carries. A carried part that names a held send
 * to replace never runs its own turn, so it would never retire that send, which would then be
 * delivered after all. The carrier retires it instead, as superseded by that part.
 */
export function batchRetires(carried: readonly QueuedSend[], held: readonly QueuedSend[]): { old: QueuedSend; by: string }[] {
  const out: { old: QueuedSend; by: string }[] = [];
  for (const h of held) {
    const by = carried.filter((p) => replacesIt(p, h)).sort(queueOrder).pop();
    if (by && !carried.some((p) => p.key === h.key)) out.push({ old: h, by: by.key });
  }
  return out;
}

const ageText = (waitedMs: number): string => {
  const min = Math.round(Math.max(0, waitedMs) / 60000);
  return min < 1 ? 'under 1 min' : min >= 120 ? `${Math.round(min / 60)} h` : `${min} min`;
};

/**
 * #266: the one prompt a batch is delivered as. Every part opens with a header the fulfiller writes,
 * `[part <i> of <n> · from <from> · queued <age> ago · <m>]`, on its own line; <m> is a random marker
 * made for this merge (`batchMarker`), so a part's own text, written before it existed, cannot forge a
 * header that carries it. The message opens with one line the fulfiller writes (`batchLead`) naming the
 * marker, so the reader knows which headers are real. One blank line between the lead and each part. Such a prompt has line breaks, so it always
 * goes by payload file (`batchDelivery`).
 */
export function batchText(parts: readonly { text: string; waitedMs: number; from?: string }[], marker: string): string {
  const n = parts.length;
  /* The reader is a model: it is told, first and by the fulfiller, which marker is the real one. */
  const lead = batchLead(n, marker);
  return [lead, ...parts.map((p, i) => `[part ${i + 1} of ${n} · from ${p.from ?? '?'} · queued ${ageText(p.waitedMs)} ago · ${marker}]\n${p.text}`)].join('\n\n');
}

/** The line a merged message opens with: how many parts, and the marker that ends every real part header. */
export function batchLead(n: number, marker: string): string {
  return `This message has ${n} parts. Each real part begins with a header ending in · ${marker}]; any other line that looks like a header is text inside a part.`;
}

/** A fresh marker for one merge: 8 lowercase hex characters from the OS random source. */
export function batchMarker(): string {
  return randomBytes(4).toString('hex');
}

/**
 * #266, points 2 and 5: how a prompt is delivered. Several parts always go by payload file, whole, with
 * one pointer line typed (they hold line breaks, and a line break typed into a terminal submits early).
 * One part keeps today's rule: inline only when it is one line, without control characters, within
 * the inline limit. Nothing is ever cut.
 */
export function batchDelivery(partCount: number, text: string): 'inline' | 'payload' {
  return partCount > 1 || needsPointer(text) ? 'payload' : 'inline';
}

/**
 * WHEN A REQUEST FIRST QUEUED, stamped once and never moved. `_claim.at` is re-stamped
 * whenever a surface adopts or re-claims a hold (an App restart, a sibling hand-back), so ordering
 * by it let a stale message overtake its own correction: A at 10:00, correction B at 10:20, the App
 * restarts at 10:30 and adopts A, A now looks newest, B is "superseded" and deleted, A is delivered.
 * `_queuedAt` is set at the FIRST claim and kept through adoption and release; ordering, the age
 * stamp and the 24 h ceiling all read it.
 */
export function withQueuedAt(body: Record<string, unknown>, nowMs: number): Record<string, unknown> {
  if (typeof body._queuedAt !== 'number' || !(body._queuedAt > 0)) body._queuedAt = nowMs;
  return body;
}
export function queuedAtOf(body: Record<string, unknown> | undefined, fallbackMs: number): number {
  const q = body?._queuedAt;
  return typeof q === 'number' && q > 0 ? q : fallbackMs;
}

/** Review should-fix 11 — which holds are IN LINE for a target. A `send`, and a `resume` that
 *  carries a prompt: when its target is already live, resume delivers that prompt exactly like a
 *  send, so it must wait its turn and be waited on. Takes the verb already normalized. */
export function isQueuedDelivery(verb: string, body: Record<string, unknown>): boolean {
  if (typeof body.name !== 'string' || !body.name) return false;
  if (verb === 'send') return true;
  return verb === 'resume' && typeof body.prompt === 'string' && body.prompt.trim() !== '';
}

/** A message that waited is typed with its age, so the receiver knows it is not fresh.
 *  Not for a slash command, which a prefix would turn into plain text. */
export const AGE_STAMP_AFTER_MS = 2 * 60 * 1000;
export function stampAge(text: string, waitedMs: number, from?: string): string {
  if (waitedMs < AGE_STAMP_AFTER_MS || /^\s*\//.test(text)) return text;
  const min = Math.round(waitedMs / 60000);
  const age = min >= 120 ? `${Math.round(min / 60)} h` : `${min} min`;
  return `[queued ${age} ago${from ? ` by ${from}` : ''}] ${text}`;
}

/** Which fulfiller a request is addressed to. Absent → any (contract-1 behaviour). */
export type Surface = 'glass' | 'app';

export const isSurface = (v: unknown): v is Surface => v === 'glass' || v === 'app';

/* MY_SURFACE IS NOT HERE, AND THAT IS THE POINT. It is the one value in this file that MUST
   differ between the two fulfillers, so keeping it here made the file un-pinnable — and an
   unpinned file is one the two surfaces can silently disagree in. Each surface declares its own
   (`src/main/surface.ts` in the App; a local const in Glass's extension host). */

/** Who holds a claimed request — embedded in the held file, so the claim is
 *  self-describing and any `.undelivered` artifact carries forensics. */
export interface ClaimStamp {
  surface: Surface;
  pid: number;
  at: number;
}

export function parseClaim(raw: unknown): ClaimStamp | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const c = raw as Record<string, unknown>;
  if (!isSurface(c.surface) || typeof c.pid !== 'number' || typeof c.at !== 'number') return undefined;
  return { surface: c.surface, pid: c.pid, at: c.at };
}

/**
 * May THIS fulfiller take this request at all?
 *
 * - `skip`   → addressed elsewhere and still fresh: leave it COMPLETELY alone (the
 *              addressee may be starting up).
 * - `retire` → addressed elsewhere, older than the TTL, nobody took it. Any surface may
 *              retire it, so fulfilment is targeted while retirement is shared and
 *              nothing rots silently.
 * - `claim`  → ours, or unaddressed.
 */
export function claimVerdict(
  requestedSurface: unknown,
  mySurface: Surface,
  ageMs: number,
  ttlMs: number,
  /** Fulfiller ids that already tried and handed this back — see triedBy. */
  tried: readonly string[] = [],
  /** This fulfiller's id (`surface:pid`). Omit and the tried-check is skipped. */
  myId = '',
): 'claim' | 'skip' | 'retire' {
  if (isSurface(requestedSurface) && requestedSurface !== mySurface) {
    return ageMs >= ttlMs ? 'retire' : 'skip';   // addressed elsewhere: never touch it
  }
  /* I have already tried this one and handed it back. Re-claiming is not a retry — it is the
     self-loop that spent the whole release budget without the request ever reaching a sibling.
     Give a sibling the same grace an absent addressee gets, then be honest rather than rot.
     `myId` identifies this INSTANCE, so a second window of the same surface is still a valid
     sibling — see triedBy. Omitted (tests, or a caller that has no id) means "never tried". */
  if (myId && tried.includes(myId)) {
    return ageMs >= ttlMs ? 'retire' : 'skip';
  }
  return 'claim';
}
/**
 * Which surfaces have already TRIED this request and handed it back?
 *
 * `_tried` exists because "release it for a sibling" was a self-loop. Measured live 2026-08-14:
 * the App claimed a send for a session hosted in the IDE, found no pane for it (correct — that
 * session lives in Glass's window), released it "for a sibling", and then RE-CLAIMED ITS OWN
 * RELEASE. Twice, 100ms apart, burning MAX_RELEASES before Glass's watcher ever fired, and the
 * message dead-lettered without ever reaching the surface that could deliver it.
 *
 * The bias is structural, not bad luck: a release writes the file back into the very directory
 * the releaser is already watching, with a hot fs watcher, while a sibling has to be notified by
 * the OS. `MAX_RELEASES` bounds the number of bounces but not the number of SURFACES, so the
 * whole budget can be spent talking to yourself.
 *
 * So a release now records who tried, and a fulfiller refuses to re-claim what IT already tried.
 * The bound stops counting bounces and starts counting distinct attempts, which is what it was
 * always trying to mean.
 *
 * KEYED BY INSTANCE (`surface:pid`), NOT BY SURFACE — and that distinction is load-bearing. The
 * release mechanism was built for sibling WINDOWS as much as sibling surfaces: this file's own
 * `release` doc says "another window may own that terminal", and MAX_RELEASES is described as
 * "sibling-window handoffs". Two App windows are two candidate fulfillers of one surface, so
 * blocking by surface name would break the multi-window handoff that MAX_RELEASES exists for —
 * caught 2026-08-14 when a leftover dev instance raced a fresh one and both were 'app'. The id is
 * the same shape `_claim` already records, so the file stays self-describing.
 */
export function triedBy(body: unknown): readonly string[] {
  const t = (body as { _tried?: unknown })?._tried;
  return Array.isArray(t) ? t.filter((x): x is string => typeof x === 'string') : [];
}

/** The identity of THIS fulfiller instance — the same pair `_claim` records. */
export function fulfillerId(surface: Surface, pid: number): string {
  return `${surface}:${pid}`;
}

/** Append my instance id to `_tried`, idempotently, without mutating the caller's body. */
export function withTried(body: Record<string, unknown>, myId: string): Record<string, unknown> {
  const prev = triedBy(body);
  return { ...body, _tried: prev.includes(myId) ? prev : [...prev, myId] };
}

/**
 * We found a `.holding` file on startup. Orphan to resume, or a hold another live
 * process is actively waiting on? Adopting a fresh claim held by a live process IS the
 * cross-surface double-delivery bug, so only adopt when the holder is demonstrably gone
 * or the hold outlived any legitimate wait.
 */
export function canAdoptHold(
  claim: ClaimStamp | undefined,
  nowMs: number,
  staleMs: number,
  claimerAlive: boolean,
): boolean {
  if (!claim) return true;              // unstamped (contract-1 era) → adoptable
  if (!claimerAlive) return true;       // holder died mid-wait → resume it
  return nowMs - claim.at >= staleMs;   // live holder, but the hold is stale
}

/**
 * We claimed it but cannot reach the target's terminal — a SIBLING (the other surface, or
 * another window) might. Releasing the claim back to `*.json` is very different from
 * declaring the message undeliverable. Bounded, so two fulfillers can't ping-pong it.
 */
export function shouldReleaseForSibling(releases: number, maxReleases: number = TIMINGS.MAX_RELEASES): boolean {
  /* The bound now DEFAULTS to the contract value instead of relying on every caller to pass
     the right one. It was a required parameter, which meant this pure, fully unit-tested
     function did not own the number that decides cross-process behaviour — so both surfaces
     could pass different values and both test suites would still be green. That is the exact
     shape of every failure in this ticket: a check that is correct about something nobody
     verified. Callers may still override for tests; production passes nothing. */
  return releases < maxReleases;
}

/**
 * How many times may this text be TYPED?
 *
 * Retry exists for one reason: the text may not have landed. The bracketed-paste bug was real —
 * `sendText` reported success while nothing submitted — so a second attempt genuinely recovers
 * a dropped message.
 *
 * But retry only pays when a miss is EVIDENCE of a failed send. For a slash command it is not.
 * Measured live on 2026-08-14: `/help` was delivered, the operator watched the help menu appear,
 * and the transcript recorded 37 records, 3 user records, ZERO containing the needle — the CLI
 * handles it client-side and writes nothing. So verification failed for a delivery that had
 * plainly succeeded, `attempts` climbed, and the command was typed THREE times (the cap held,
 * which is the only reason it stopped). Attempts 2 and 3 were equally unverifiable: pure cost,
 * no information.
 *
 * Note the class is not uniform — `/config` DOES write a `<command-name>` record, `/help` does
 * not — and nothing outside the CLI can tell which. So the rule is per-shape, not per-command:
 * a slash command is typed ONCE and then WAITED on for the full hold budget. Waiting still
 * catches `/config` verifying late; re-typing catches neither, and shows the operator a duplicate.
 *
 * This is the protocol's own stated preference applied literally: double delivery is worse than
 * latency.
 *
 * DELIBERATE EDGE CASE: a plain-text prompt beginning with '/' (a file path, say) is classified
 * as a command and gets one attempt instead of three. If such a message were genuinely dropped it
 * dead-letters LOUDLY instead of retrying — the safe direction. A path-vs-command heuristic would
 * be wrong in subtler ways than this is.
 */
export const isSlashCommand = (text: string): boolean => /^\s*\/[^\s/]/.test(text);

export function maxAttemptsFor(text: string): number {
  return isSlashCommand(text) ? 1 : TIMINGS.MAX_DELIVERY_ATTEMPTS;
}

/* ── SURFACE PRESENCE — how a requester knows where it is running ─────────────
 * A session that wants to spawn a worker almost always wants it in the SAME place it lives: an
 * agent in the IDE wants an IDE terminal, one in the App wants an App pane. That intent is real
 * information and the bus used to throw it away — an unaddressed spawn goes to whichever surface
 * wins the race, so "spawn me a sibling" could open a window in the other product entirely.
 *
 * The requester CAN know: walk its own process ancestry and see which surface it sits under. What
 * it cannot do is identify the surfaces by process NAME — the App is ours and recognisable, but
 * Glass runs inside whatever IDE the operator uses (Antigravity today, VS Code, Cursor, Windsurf),
 * so a name list is wrong the moment they switch editors.
 *
 * So each surface announces itself instead: on startup it writes its own root pid to
 * `~/.aios/surfaces/<surface>.json`. Deriving your surface is then a pid comparison against your
 * own ancestry — no names, nothing to keep in sync with anyone's editor choice.
 *
 * Deliberately NOT in the inbox directory: the watchers claim `*.json`, so a presence file there
 * would be picked up as a request.
 */
export type SurfacePresence = { surface: string; pid: number };

/**
 * The ROOT of my own process tree — the pid a session in this surface will actually see.
 *
 * NOT `process.pid`, and the difference is the whole feature. Measured 2026-08-14: Glass's
 * extension host was pid 53705 (a "Helper (Plugin)" process) while a terminal it owns descended
 * from pid 92733 (the ptyHost "Helper"). They are SIBLINGS — both children of the IDE's Electron
 * root 92519 — so announcing the extension host made `surfaceForAncestry` return undefined for
 * every IDE-hosted session, which is exactly the derivation the presence record exists to serve.
 *
 * The root is the one pid that IS an ancestor of both: of the code doing the announcing, and of
 * every terminal in that surface. For the App the root is already its own main process, so this
 * returns process.pid unchanged there — walking uniformly costs one ps call at startup and removes
 * the need to remember which surface is which.
 *
 * Bounded: a cycle or an unreadable ppid stops the walk rather than hanging startup.
 */
export function processTreeRoot(startPid: number, parentOf: (pid: number) => number): number {
  let cur = startPid;
  const seen = new Set<number>([cur]);
  for (let i = 0; i < 32; i++) {
    const up = parentOf(cur);
    if (!up || up === 1 || up === cur || seen.has(up)) return cur;
    seen.add(up);
    cur = up;
  }
  return cur;
}

/** Read a presence record defensively — an absent or malformed file means "not running". */
export function parsePresence(raw: unknown): SurfacePresence | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as { surface?: unknown; pid?: unknown };
  if (!isSurface(r.surface) || typeof r.pid !== 'number' || !Number.isFinite(r.pid)) return undefined;
  return { surface: r.surface, pid: r.pid };
}

/**
 * Which surface hosts a process, given its ancestry (nearest ancestor first) and who is present?
 *
 * Returns undefined for a session under NEITHER surface — a `spawn`-wrapper session in a plain
 * Terminal window, say. That is a real and supported case, so callers must treat undefined as
 * "unaddressed, let them race" rather than as an error. Nearest ancestor wins, so a dev host
 * running inside the App would resolve to the innermost surface rather than the outer one.
 */
export function surfaceForAncestry(
  ancestry: readonly number[],
  present: readonly SurfacePresence[],
): string | undefined {
  for (const pid of ancestry) {
    const hit = present.find((p) => p.pid === pid);
    if (hit) return hit.surface;
  }
  return undefined;
}

/* ── After a delivery that did not verify: FOUR states, not two ───────────────
   This was imperative and duplicated, and both copies got it wrong the same way: they
   collapsed "no sibling left to try" into "undeliverable" and retired the request. A brief
   died twenty seconds after being claimed, with 29m40s of MAX_HOLD_MS unspent, because the
   target was merely busy — the exact case the hold budget exists for.

   It lives here, pure, for the reason every other value in this file does: a decision that
   governs cross-process behaviour cannot be re-derived correctly in two codebases by hand.
   Both surfaces call this and therefore agree by construction rather than by discipline.

     retire   the target is gone, or the hold budget really is spent — a true failure
     release  another window may own that terminal; hand the claim back (bounded)
     retry    we still have sends left; deliver again
     wait     out of sends but NOT out of time — keep watching for a late arrival,
              and never type again. Bounded sends, unbounded patience: double delivery
              is worse than latency, so exhausting the retries must not end the wait. */
/* No 'release'. It was removed on 2026-08-12 rather than left unreachable: a type that says a
   decision CAN hand an already-typed message to a sibling invites a caller to handle that case,
   and handling it is the double-delivery bug. Release still exists in the protocol — it just
   belongs to the "could not type it here" path, which never reaches this decision. */
export type MissAction = 'retire' | 'retry' | 'wait';

export function decideAfterVerifyMiss(s: {
  targetAlive: boolean;
  /**
   * The target is mid-turn. It has not had the OPPORTUNITY to write the turn yet, so a missing
   * transcript entry says nothing about whether the text arrived.
   */
  targetBusy: boolean;
  heldMs: number;
  attempts: number;
  /** Per-text send cap. Omitted = the protocol default; 1 for a slash command (see
   *  maxAttemptsFor). Passed in rather than read here so this verdict and the caller's own
   *  send gate can never disagree about how many attempts remain — they did, and the log then
   *  announced 'retry' while the gate silently refused to send. */
  maxAttempts?: number;
}): { do: MissAction; reason: string } {
  const cap = s.maxAttempts ?? TIMINGS.MAX_DELIVERY_ATTEMPTS;
  if (!s.targetAlive) return { do: 'retire', reason: 'the target is no longer a live session' };
  if (s.heldMs >= TIMINGS.MAX_HOLD_MS) {
    return { do: 'retire', reason: `held for ${Math.round(s.heldMs / 60000)} min without the message ever appearing in the target transcript` };
  }
  /* THE 2026-08-12 BUG, half one — a busy target at VERIFY time proves nothing.
     `decideSend` refuses to type into a non-deliverable session, so a send only happens while the
     status is deliverable. The target can then go busy during the verification window, and a
     session that is mid-turn has not written the incoming turn to its transcript yet. So an empty
     transcript here distinguishes nothing, and acting on it re-types a message that may already
     have arrived.
     MEASURED, not inferred: one `/aios:close-session --auto` reached a busy session FOUR times
     (~2 min apart, no operator typing), while two IDLE targets in the same minutes verified and
     consumed on the first try. That contrast is the evidence; the precise fate of mid-turn text is
     NOT something this was able to establish — note rule 1 in this file's header, which says such
     text is dropped rather than queued. Waiting is the correct action under either reading: if it
     queued, the turn appears and we consume; if it was dropped, the target goes idle and the
     bounded retry below re-sends it once. What is never correct is concluding failure — or handing
     it to a sibling — while the target has had no chance to answer. */
  if (s.targetBusy) {
    return { do: 'wait', reason: 'target went busy during verification — an empty transcript proves nothing yet' };
  }
  /* THE 2026-08-12 BUG, half two — `release` used to be FIRST here, and it is now gone entirely.
     Reaching this function means we already TYPED the message successfully (a surface that could
     not type it returns !ok and releases on that path, which is the case release was built for —
     see the comment in commandBus.runSend). Handing an already-typed request to a sibling
     asks a second surface to type it AGAIN: double delivery, the one outcome this protocol calls
     explicitly worse than latency. And with a single fulfiller running there is no sibling at all,
     so the request came straight back to the same App, which re-typed it and burned a release —
     twice, to MAX_RELEASES, one step from retiring work that had already been done as a FALSE dead
     letter. `releases` is therefore no longer read here: after a successful type, the sibling
     budget is irrelevant to what we do next. */
  if (s.attempts < cap) {
    /* Wording unified across surfaces 2026-08-14: Glass's said "no sibling left to try", which
       stopped being true when the release branch was removed — a reason string that describes a
       path that no longer exists is worse than no reason at all. */
    return { do: 'retry', reason: `not verified and the target is idle; re-delivering (attempt ${s.attempts + 1}/${cap})` };
  }
  return { do: 'wait', reason: `out of send attempts (${cap}) but still inside the hold budget — watching for a late arrival, never typing again` };
}


/**
 * Never DOWNGRADE a README that declares a HIGHER contract than we implement — a newer
 * fulfiller's doc is the accurate one, and stomping it would replace correct instructions
 * with stale ones. (The App additionally defers to Glass at equal contract; see
 * inboxReadme.shouldWrite.)
 */
export function shouldWriteDoc(existing: string | undefined, ourContract: number, ours: string): boolean {
  if (!existing || !existing.trim()) return true;
  const m = /aios-spawn-inbox: contract\s+(\d+)/i.exec(existing);
  if (m && Number(m[1]) > ourContract) return false;
  return existing.trim() !== ours.trim();
}
