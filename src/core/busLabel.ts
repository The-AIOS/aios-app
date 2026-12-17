/**
 * Chat view labels a user message "delivered by the bus" (or "from <name>") when its text matches a text a surface
 * typed for the bus, by fingerprint, in ~/.aios/bus-sent.jsonl. A fingerprint is only the TEXT, so on its own it
 * matched any message with the same words at any time: the bus once typed "hello" into a session, and every "hello"
 * the operator typed afterwards, in any session, was drawn as a bus delivery (0.20.1 hand test, A4).
 *
 * The rule is canonical's (hooks/context/bus_log.py, `is_bus_prompt`): a fingerprint counts for 14 days. Here the 14
 * days are measured back from the MESSAGE's own time, not from now, so history drawn later is labelled as it would
 * have been when it arrived. A few minutes after the message are allowed too, for clocks a little apart. A message
 * with no time falls back to now, which is canonical's measure. A label is a claim, never an identity (contract 4):
 * nothing acts on it.
 */
export const BUS_LABEL_KEEP_SECONDS = 14 * 86400;
export const BUS_LABEL_SLACK_SECONDS = 300;

export interface BusSentEntry { at: number; from?: string }

/** The label for a message the fingerprint matched, or null when no entry for it is close enough in time. */
export function busLabelFor(entries: readonly BusSentEntry[] | undefined, messageTs: string | undefined, nowMs: number): { from: string } | null {
  if (!entries || !entries.length) return null;
  const parsed = typeof messageTs === 'string' ? Date.parse(messageTs) : NaN;
  const atSec = (Number.isFinite(parsed) ? parsed : nowMs) / 1000;
  let best: BusSentEntry | null = null;
  for (const e of entries) {
    if (typeof e.at !== 'number' || !Number.isFinite(e.at)) continue;
    if (e.at < atSec - BUS_LABEL_KEEP_SECONDS || e.at > atSec + BUS_LABEL_SLACK_SECONDS) continue;
    if (!best || e.at > best.at) best = e;
  }
  return best ? { from: best.from ?? '' } : null;
}
